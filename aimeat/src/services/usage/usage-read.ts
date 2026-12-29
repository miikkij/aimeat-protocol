/**
 * @file src/services/usage/usage-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one read path over the serving layer. A caller names a REPORT and a scope; this
 *   resolves it to a declared cut, queries the precomputed rows, and returns them already grouped,
 *   sorted and totalled. Design: docs/internal/telemetria/02-design.md
 *
 *   WHY A REPORT NAME RATHER THAN A CUT NAME. A cut is an internal storage decision — which
 *   dimension set was materialised. A report is what someone wants to see. Keeping them apart means
 *   a cut can be split, renamed or given a finer grain without breaking a URL anyone bookmarked,
 *   and it means the owner and operator versions of the same question ("which models get used")
 *   resolve to DIFFERENT cuts behind ONE name, so neither door has to know about the other's.
 *
 *   OWNER SCOPING IS STRUCTURAL, NOT A FILTER SOMEONE REMEMBERED. An owner-scoped read resolves to
 *   a cut that carries ownerGhii and is always queried with it set. There is no code path here that
 *   takes an ownerGhii from a caller and trusts it: the route passes the resolved identity, and the
 *   cross-owner variants are separate report keys the operator door alone can reach.
 * @structure
 *   - OWNER_REPORTS / NODE_REPORTS -- report name to cut, per scope
 *   - readUsageReport(storage, args) -- the query, grouped and totalled
 *   - readUsageRollup(storage, filter, stream) -- one cut's rows, and whether older ones were left out
 *   - usageComputedThrough(storage) -- how fresh the serving layer is
 * @usage
 *   const report = await readUsageReport(storage, { report: 'model', ownerGhii, from, to });
 * @version-history
 *   2026-12-30 — The report `skill`: the rows of one surface of the tool cut (REPORT_SURFACE).
 *   2026-12-25 — A report reads the newest rows and says when older ones were left out: rows_left_out and
 *     complete_from (security review, item E7).
 *   2026-12-24 — A row not folded yet is matched against `appIds` too, as the stored rows are.
 *   2026-12-23 — A call being written from the buffer to the store is in the report
 *     (usage-buffer.ts readWithWaitingCalls, security review portion 49).
 *   2026-11-24 — Every group and the totals carry answer_chars_avg, answer_chars_max and
 *     answers_over_budget: the report on tools names the tool whose answers pass the budget.
 *   2026-11-14 — NODE_REPORTS moved unchanged to models/tool-input-vocabulary.ts and is re-exported:
 *     aimeat_admin_usage states the node reports.
 *   2026-11-14 — Every group carries `last_bucket`, the latest bucket with a call: `apps-used` then
 *     says when the person last used each app (My Apps' Recently opened and its six-month section).
 *   2026-10-25 — The hot window comes from the config (usage-settings.ts), not from process.env.
 *   2026-10-05 — OWNER_REPORTS moved unchanged to models/tool-input-vocabulary.ts and is re-exported:
 *     the tool catalog states it (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-08-14 — Initial: one read service over the precomputed rollups.
 */
import type {
  Storage, UsageCallRecord, UsageRollupRow, UsageRollupDelta, UsageRollupFilter,
} from '../../storage/interface.js';
import { USAGE_ROLLUP_READ_MAX } from '../../storage/types/usage.js';
import { findCut, type UsageDim } from './internal/rollup-cuts.js';
import { pendingRollupDeltas } from './rollup-engine.js';
import { readWithWaitingCalls } from './usage-buffer.js';
import { usageSettings } from './usage-settings.js';

// OWNER_REPORTS: reports an owner may ask about their OWN usage; every cut there carries ownerGhii.
// In models/ since 2026-10-05 (the tool catalog states it).
// NODE_REPORTS: reports across every owner. Operator-only: the calling route MUST gate on the
// operator role. In models/ since 2026-11-14 (aimeat_admin_usage states it).
import { OWNER_REPORTS, NODE_REPORTS, REPORT_SURFACE } from '../../models/tool-input-vocabulary.js';
export { OWNER_REPORTS, NODE_REPORTS };

/**
 * The separator inside an in-memory grouping key. A dimension value can contain a space, a slash or
 * a colon (`apptool:alice/app.html`, an owner GHII, a model id), so a printable separator would let
 * two DIFFERENT dimension tuples collide into one bucket and silently merge two rows' numbers. A
 * control character cannot appear in any of them. Written as an escape rather than a literal, so it
 * stays visible in an editor and the file stays text to grep.
 */
const DIM_SEPARATOR = '\u0000';

/**
 * Which dimension NAMES a row, for the display label. First match wins.
 *
 * `outcome` is deliberately absent. It qualifies a row rather than identifying one, and having it
 * as a fallback made an app-opens table label an unattributed row "ok" — a heading that reads like
 * an app name and is not one. A row none of these can name is honestly "(unattributed)".
 */
const LABEL_ORDER: UsageDim[] = [
  'model', 'appId', 'coordinate', 'actorGaii', 'surface', 'ownerGhii', 'counterpartyGhii', 'provider',
];

export interface UsageGroup {
  /** Display label for this row: the dimension that names it, or the bucket for a time series. */
  key: string;
  /** Every dimension this cut keyed on, so a client can drill without parsing `key`. */
  dims: Partial<Record<UsageDim, string>>;
  calls: number;
  errors: number;
  refusals: number;
  tokens_in: number;
  tokens_out: number;
  total_tokens: number;
  cost_usd: number;
  unpriced_calls: number;
  charged_units: number;
  duration_ms_avg: number;
  duration_ms_max: number;
  /**
   * The size of the answers, in characters of text: the average over the group's calls, the largest
   * single answer, and how many were over the tool answer budget (models/answer-budget.ts). Measured
   * on MCP tool calls; 0 on a code path that measures none.
   */
  answer_chars_avg: number;
  answer_chars_max: number;
  answers_over_budget: number;
  /** Distinct actors, undercounted across fold batches. Never use for billing. */
  actors_seen_approx: number;
  /**
   * The latest bucket inside the window that holds a call of this group (`YYYY-MM-DD`, or
   * `YYYY-MM-DDTHH` on the hour grain): on `apps-used`, the day the person last used each app.
   */
  last_bucket: string;
}

/** A group's sums, without what names the group or dates it: the shape of `totals`. */
type UsageSums = Omit<UsageGroup, 'key' | 'dims' | 'last_bucket'>;

export interface UsageReport {
  report: string;
  cut: string;
  grain: 'hour' | 'day';
  from: string;
  to: string;
  scope: 'owner' | 'node';
  owner: string | null;
  /** Buckets in chronological order, for a chart. Empty unless `series` was asked for. */
  series: Array<{ bucket: string; calls: number; cost_usd: number; total_tokens: number }>;
  groups: UsageGroup[];
  totals: UsageSums;
  /**
   * The oldest point both raw streams have been folded through. Everything after it may be missing
   * from these numbers. Stated rather than implied, because a dashboard that silently lags is a
   * dashboard people stop trusting the first time they notice.
   */
  computed_through: string | null;
  /** True when the window holds more rows than one report reads: the oldest are not in the figures. */
  rows_left_out: boolean;
  /** The first bucket from which every figure is whole; null when no bucket is read whole. */
  complete_from: string | null;
  /** True when the request asked for a window the archive holds and the hot tables no longer do. */
  beyond_hot_window: boolean;
}

function emptyTotals(): UsageSums {
  return {
    calls: 0, errors: 0, refusals: 0, tokens_in: 0, tokens_out: 0, total_tokens: 0,
    cost_usd: 0, unpriced_calls: 0, charged_units: 0,
    duration_ms_avg: 0, duration_ms_max: 0,
    answer_chars_avg: 0, answer_chars_max: 0, answers_over_budget: 0,
    actors_seen_approx: 0,
  };
}

/** YYYY-MM-DD `days` before today, UTC. */
export function dayNDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

export interface ReadUsageArgs {
  report: string;
  scope: 'owner' | 'node';
  /** Required when scope is 'owner'. Ignored — deliberately — when scope is 'node'. */
  ownerGhii?: string;
  from?: string;
  to?: string;
  grain?: 'hour' | 'day';
  /** Also return the per-bucket series (a chart wants it; a table does not). */
  series?: boolean;
  limit?: number;
}

export class UnknownReportError extends Error {
  available: string[];
  constructor(report: string, available: string[]) {
    super(`Unknown report "${report}". Available: ${available.join(', ')}`);
    this.name = 'UnknownReportError';
    this.available = available;
  }
}

/** The oldest point both streams have been folded through; null before the first fold. */
export async function usageComputedThrough(storage: Storage): Promise<string | null> {
  const [llm, call] = await Promise.all([
    storage.getUsageCursor('llm'),
    storage.getUsageCursor('call'),
  ]);
  const points = [llm?.lastTs, call?.lastTs].filter((t): t is string => !!t);
  if (points.length === 0) return null;
  // The OLDER of the two: a report is only as fresh as its least fresh input, and claiming the
  // newer would overstate exactly when one stream has fallen behind.
  return points.sort()[0];
}

/** The most stored rows one report reads. */
export const USAGE_REPORT_ROWS_MAX = USAGE_ROLLUP_READ_MAX - 1;

/** What readUsageRollup answers. */
export interface RollupRead {
  /** Oldest bucket first, then the rows the fold has not caught up on. */
  rows: UsageRollupRow[];
  /** The window holds more stored rows than were read: the oldest are not in `rows`. */
  rowsLeftOut: boolean;
  /** The first bucket read whole; the window's own start when nothing was left out. */
  completeFrom: string | null;
}

/** A delta carries no id or updatedAt; a reader only ever sums, so both are cosmetic here. */
function deltaAsRow(d: UsageRollupDelta): UsageRollupRow {
  return { ...d, id: '', extra: d.extra ?? {}, updatedAt: '' };
}

/** Does a not-yet-folded delta belong in the answer this filter asked for? */
function deltaMatches(d: UsageRollupDelta, filter: UsageRollupFilter, grain: 'hour' | 'day'): boolean {
  if (d.cut !== filter.cut || d.grain !== grain) return false;
  if (filter.from && d.bucket < filter.from) return false;
  if (filter.to && d.bucket > filter.to) return false;
  if (filter.ownerGhii && d.ownerGhii !== filter.ownerGhii) return false;
  if (filter.appId && d.appId !== filter.appId) return false;
  if (filter.appIds && !filter.appIds.includes(d.appId ?? '')) return false;
  if (filter.actorGaii && d.actorGaii !== filter.actorGaii) return false;
  if (filter.counterpartyGhii && d.counterpartyGhii !== filter.counterpartyGhii) return false;
  return true;
}

/**
 * Read a cut INCLUDING what the fold has not caught up on yet.
 *
 * The stored rows answer the history; the pending deltas answer the last few minutes. Merging them
 * here rather than making every caller do it is what lets both the owner reports and the two
 * operator aggregates be live and bounded at the same time — the alternative was either a stale
 * dashboard or the full-table scan this whole layer replaced.
 *
 * Exported because the operator aggregates (ledger-admin, ai-usage-admin) compose their own shapes
 * from the same cuts and must not accidentally read only the folded half.
 */
export async function readUsageRollup(
  storage: Storage,
  filter: UsageRollupFilter,
  stream: 'llm' | 'call',
): Promise<RollupRead> {
  const grain = filter.grain ?? 'day';
  const limit = Math.min(Math.max(filter.limit ?? USAGE_REPORT_ROWS_MAX, 1), USAGE_REPORT_ROWS_MAX);
  const read = (waiting: UsageCallRecord[]) => Promise.all([
    // One row past the limit says that the window holds more.
    storage.queryUsageRollup({ ...filter, grain, limit: limit + 1 }),
    pendingRollupDeltas(storage, stream, waiting),
  ]);
  // The buffer holds calls only; an AI event is stored at once.
  const [found, pending] = stream === 'call' ? (await readWithWaitingCalls({}, read)).stored : await read([]);
  const rowsLeftOut = found.length > limit;
  const stored = rowsLeftOut ? found.slice(found.length - limit) : found;
  // Oldest first: the bucket of the newest row left out is the one that can be read in part.
  const cut = rowsLeftOut ? found[found.length - limit - 1].bucket : '';
  const completeFrom = rowsLeftOut ? stored.find(r => r.bucket > cut)?.bucket ?? null : filter.from ?? null;
  const extra = pending.filter(d => deltaMatches(d, filter, grain)).map(deltaAsRow);
  return { rows: extra.length ? [...stored, ...extra] : stored, rowsLeftOut, completeFrom };
}

/** The rows of readUsageRollup alone, for a reader that has its own way to the older ones or needs none. */
export async function queryUsageRollupLive(
  storage: Storage,
  filter: UsageRollupFilter,
  stream: 'llm' | 'call',
): Promise<UsageRollupRow[]> {
  return (await readUsageRollup(storage, filter, stream)).rows;
}

/** Fold one stored row into a group accumulator. */
function addRow(target: UsageSums, r: UsageRollupRow, durationCalls: { n: number; sum: number; answer: number }): void {
  target.calls += r.calls;
  target.errors += r.errors;
  target.refusals += r.refusals;
  target.tokens_in += r.tokensIn;
  target.tokens_out += r.tokensOut;
  target.total_tokens += r.tokensIn + r.tokensOut;
  target.cost_usd += r.costUsd;
  target.unpriced_calls += r.unpricedCalls;
  target.charged_units += r.chargedUnits;
  target.actors_seen_approx += r.actorsSeen;
  if (r.durationMsMax > target.duration_ms_max) target.duration_ms_max = r.durationMsMax;
  durationCalls.n += r.calls;
  durationCalls.sum += r.durationMsSum;
  // A row folded before the columns existed, and a pending delta of the LLM stream, carry none.
  durationCalls.answer += r.answerCharsSum ?? 0;
  if ((r.answerCharsMax ?? 0) > target.answer_chars_max) target.answer_chars_max = r.answerCharsMax;
  target.answers_over_budget += r.answersOverBudget ?? 0;
}

/**
 * Read one report. The window defaults to the trailing 30 days; a `grain` the cut does not
 * materialise falls back to the one it does, rather than answering with an empty chart the caller
 * has no way to explain.
 */
export async function readUsageReport(storage: Storage, args: ReadUsageArgs): Promise<UsageReport> {
  const table = args.scope === 'owner' ? OWNER_REPORTS : NODE_REPORTS;
  const cutName = table[args.report];
  if (!cutName) throw new UnknownReportError(args.report, Object.keys(table));

  const cut = findCut(cutName);
  if (!cut) throw new UnknownReportError(args.report, Object.keys(table));

  const grain: 'hour' | 'day' = args.grain && cut.grains.includes(args.grain)
    ? args.grain
    : (cut.grains.includes('day') ? 'day' : cut.grains[0]);

  const from = args.from ?? dayNDaysAgo(30);
  const to = args.to ?? dayNDaysAgo(0);

  const { rows: read, rowsLeftOut, completeFrom } = await readUsageRollup(storage, {
    cut: cutName,
    grain,
    from,
    to: grain === 'hour' ? `${to}T23` : to,
    // The whole reason owner scoping is safe here: an owner report is a cut that CARRIES the
    // reader's own identity, and the value comes from the route's resolved identity, never from a
    // query parameter.
    //
    // WHICH dimension carries it depends on the question. Most cuts answer "what did I use" and pin
    // `ownerGhii`, the account the call was made FROM. A provider cut answers the other one — what
    // did people use OF MINE — and carries the reader as `counterpartyGhii` instead. Pinning
    // ownerGhii on that cut matched nothing at all, which is why the "what others bought" report
    // read zero on a node where 3,696 app opens were attributed over ninety days.
    ownerGhii: args.scope === 'owner' && cut.dims.includes('ownerGhii')
      ? args.ownerGhii : undefined,
    counterpartyGhii: args.scope === 'owner' && !cut.dims.includes('ownerGhii')
      && cut.dims.includes('counterpartyGhii')
      ? args.ownerGhii : undefined,
  }, cut.stream);
  // `skill` and `tool` read the same cut: a loaded skill is a row of its own surface beside the call that
  // asked for it, so each report leaves out the other's rows and the tool report names tools alone.
  const only = REPORT_SURFACE[args.report];
  const rows = only ? read.filter(r => r.surface === only)
    : args.report === 'tool' ? read.filter(r => !Object.values(REPORT_SURFACE).includes(r.surface))
      : read;

  // ── Group by the cut's dimension tuple ──
  const groups = new Map<string, { g: UsageGroup; d: { n: number; sum: number; answer: number } }>();
  const totals = emptyTotals();
  const totalDuration = { n: 0, sum: 0, answer: 0 };
  const series = new Map<string, { bucket: string; calls: number; cost_usd: number; total_tokens: number }>();

  // The dimensions a row is actually GROUPED by, after two removals.
  //
  //   ownerGhii, when the scope already pinned it. An owner-scoped read of `llm.owner` pins the only
  //   dimension that cut has, so what is left to distinguish one row from another is time — which is
  //   why "spend per day" groups by bucket instead of showing one row labelled with the reader's own
  //   identity.
  //
  //   outcome, always. It QUALIFIES a call, it does not identify one, and `refusals` and `errors`
  //   are already metrics on every row. Grouping by it too split one surface into an ok row and an
  //   error row that both read "mcp", which is a table that answers no question anyone asked.
  //
  // Derived rather than declared per report, so a new cut gets the right shape with nothing for its
  // author to remember.
  const groupDims = cut.dims.filter(d =>
    d !== 'outcome'
    && !(d === 'ownerGhii' && args.scope === 'owner')
    // Same removal for the provider cut: the scope has already pinned the reader, so grouping by it
    // would label every row with the reader's own identity and distinguish nothing.
    && !(d === 'counterpartyGhii' && args.scope === 'owner' && !cut.dims.includes('ownerGhii')));
  const isTimeSeries = groupDims.length === 0;

  for (const r of rows) {
    const dims: Partial<Record<UsageDim, string>> = {};
    for (const d of groupDims) {
      const value = r[d];
      if (value) dims[d] = value;
    }
    const key = isTimeSeries
      // Nothing but time distinguishes these rows, so the bucket IS the row's identity.
      ? r.bucket
      : (LABEL_ORDER.map(d => dims[d]).find(v => !!v) ?? '(unattributed)');
    const groupKey = isTimeSeries ? r.bucket : groupDims.map(d => r[d]).join(DIM_SEPARATOR);

    let entry = groups.get(groupKey);
    if (!entry) {
      entry = { g: { key, dims, ...emptyTotals(), last_bucket: r.bucket }, d: { n: 0, sum: 0, answer: 0 } };
      groups.set(groupKey, entry);
    }
    addRow(entry.g, r, entry.d);
    if (r.bucket > entry.g.last_bucket) entry.g.last_bucket = r.bucket;
    addRow(totals, r, totalDuration);

    if (args.series) {
      const s = series.get(r.bucket) ?? { bucket: r.bucket, calls: 0, cost_usd: 0, total_tokens: 0 };
      s.calls += r.calls;
      s.cost_usd += r.costUsd;
      s.total_tokens += r.tokensIn + r.tokensOut;
      series.set(r.bucket, s);
    }
  }

  for (const { g, d } of groups.values()) {
    g.duration_ms_avg = d.n > 0 ? Math.round(d.sum / d.n) : 0;
    g.answer_chars_avg = d.n > 0 ? Math.round(d.answer / d.n) : 0;
  }
  totals.duration_ms_avg = totalDuration.n > 0 ? Math.round(totalDuration.sum / totalDuration.n) : 0;
  totals.answer_chars_avg = totalDuration.n > 0 ? Math.round(totalDuration.answer / totalDuration.n) : 0;

  const limit = Math.min(Math.max(args.limit ?? 200, 1), 2000);
  const ordered = [...groups.values()].map(e => e.g).sort((a, b) => {
    // A time series reads chronologically; everything else reads worst-or-biggest first, which is
    // what someone opening a usage report is actually looking for.
    if (isTimeSeries) return a.key.localeCompare(b.key);
    if (b.cost_usd !== a.cost_usd) return b.cost_usd - a.cost_usd;
    return b.calls - a.calls;
  }).slice(0, limit);

  const hotWindowStart = dayNDaysAgo(usageSettings().usageHotDays);

  return {
    report: args.report,
    cut: cutName,
    grain,
    from,
    to,
    scope: args.scope,
    owner: args.scope === 'owner' ? (args.ownerGhii ?? null) : null,
    series: [...series.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
    groups: ordered,
    totals,
    computed_through: await usageComputedThrough(storage),
    rows_left_out: rowsLeftOut,
    complete_from: completeFrom,
    // The rollups themselves go back further than raw does. Saying so is what stops someone
    // drilling into an old month and reading an empty raw list as "nothing happened".
    beyond_hot_window: from < hotWindowStart,
  };
}
