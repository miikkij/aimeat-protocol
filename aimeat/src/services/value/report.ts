/**
 * @file src/services/value/report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The value report: what the AI made, what happened to it, what it cost, and what it
 *   saved against the baseline the person gave, for one of four scopes. The same report answers
 *   aimeat_usage_report `report: "value"` (GET /v1/usage/summary), the operator's aimeat_admin_usage
 *   `report: "value"` (GET /v1/admin/usage/summary) and the organism's GET /v1/organisms/:id/value.
 *
 *   WHO SEES WHAT. `own`: the person's own numbers, per agent and per goal. `organism` and `workspace`:
 *   the organism's sums per feature, never per member or per agent, so a lead reading the team's
 *   numbers does not learn whose work was corrected. `node`: the operator's sums per feature, and a
 *   feature with fewer than VALUE_NODE_MIN_OWNERS owners behind it is left out and counted, so a small
 *   node does not name a person through a count.
 *
 *   THE SAVING is counted, not estimated: minutes per result times the results still standing, or
 *   minutes per week or month times the weeks or months that had one. A model reading the report
 *   interprets it; the report itself states only what the node counted.
 *
 *   THE TIME (`time_saved`, services/value/time-saved.ts) is the same count over the report's span,
 *   with a second source for work that has no goal: the person's default minutes per kind of result.
 *   The person's report gives the split, the date and the source of the defaults; the operator's
 *   gives the node's sum under the same five-owner rule. An organism's report carries no time.
 * @structure VALUE_NODE_MIN_OWNERS · ValueScope · ValueReport · readValueReport · goalValue
 * @version-history
 *   v1.1.1 — 2026-12-30 — A goal's result in a place the goal's owner may not read counts as gone
 *     (internal/goal-results.ts).
 *   v1.1.0 — 2026-12-05 — `time_saved` for the person and for the node, `saved_minutes` on the node's
 *     feature rows, and `rules.time` (wish-hy-tyraportti-kerran-kuussa-s-stetty-aika-ja-raportti-omista).
 *   v1.0.0 — 2026-11-20 — Initial (wish-ai-n-hy-ty-n-kyy-kulu-hy-ty-ja-k-yt-n-rytmi, phase 2).
 */
import type { Storage, ValueKeyRow, ValueSignal } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { VALUE_SIGNALS } from '../../storage/types/value.js';
import { listGoals } from '../goals/goals-store.js';
import type { GoalRecord } from '../goals/goals-types.js';
import { readUsageReport, dayNDaysAgo } from '../usage/usage-read.js';
import { valueRecordOf, VALUE_READ_ENDPOINTS, REJECTION_WINDOW_DAYS, flushValueSignals } from './signal-buffer.js';
import { goalResultStates } from './internal/goal-results.js';
import { rhythmOf, BURST_FACTOR, BURST_WINDOW } from './internal/rhythm.js';
import {
  ownTimeSaved, readNodeTimeSaved, familyCounts, isoWeek, TIME_RULE,
  type TimeSaved, type NodeTimeSaved, type NodeFamilyTime,
} from './time-saved.js';
import { TALLY_DOORS } from './write-tally-buffer.js';
import { logger } from '../../utils/logger.js';

/** A node-wide group with fewer owners behind it than this is left out of the operator's report. */
export const VALUE_NODE_MIN_OWNERS = 5;

export type ValueScope =
  | { kind: 'own'; ownerGhii: string }
  | { kind: 'organism'; orgId: string; wsId?: string }
  | { kind: 'node' };

type Signals = Record<ValueSignal, number>;
const zero = (): Signals => Object.fromEntries(VALUE_SIGNALS.map(s => [s, 0])) as Signals;

export interface GoalValue {
  goal_id: string;
  title: string;
  status: string;
  baseline: GoalRecord['baseline'] | null;
  /** Results the goal's works delivered. */
  results: number;
  /** Of those still standing: kept as they were, changed by someone else, opened by someone else. */
  as_is: number;
  corrected: number;
  used: number;
  /** Delivered and since deleted, never made by an AI the node watches, or in a place the goal's owner may not read. */
  gone: number;
  /** Counted from the baseline; null without one. */
  saving_minutes: number | null;
  cost_usd: number;
}

export interface ValueReport {
  report: 'value';
  scope: ValueScope['kind'];
  from: string;
  to: string;
  signals: Signals;
  correction_bytes: number;
  by_producer?: Array<{ producer: string } & Signals>;
  /** Node scope: `saved_minutes` and `saved_from` are the minutes that belong to the feature, null under the owner minimum. */
  by_family: Array<{ family: string; owners?: number } & Partial<NodeFamilyTime> & Signals>;
  /** Node scope: how many feature groups were left out for having too few owners behind them. */
  hidden_groups?: number;
  /**
   * The time counted as saved in the span and where it comes from (services/value/time-saved.ts):
   * the person's own with its split, defaults and kinds; the node's as sums. Absent on an organism's report.
   */
  time_saved?: TimeSaved | NodeTimeSaved;
  series: Array<{ day: string } & Signals>;
  rhythm: ReturnType<typeof rhythmOf>;
  cost_usd: number | null;
  goals?: GoalValue[];
  /** What the numbers cover and how each signal is told, so a reader does not take more from them. */
  rules: {
    rejection_window_days: number;
    burst: string;
    write_endpoints: readonly string[];
    read_endpoints: readonly string[];
    ai_is: string;
    /** How `time_saved` is counted. */
    time: string;
  };
}

function sumsBy<K extends string>(rows: Array<Record<string, unknown> & { signal?: ValueSignal; count: number }>, key: K): Map<string, Signals> {
  const out = new Map<string, Signals>();
  for (const r of rows) {
    const k = String(r[key] ?? '');
    const s = out.get(k) ?? zero();
    if (r.signal) s[r.signal] += r.count;
    out.set(k, s);
  }
  return out;
}

/** What one goal's works delivered and what happened to it since, for the goal's owner. */
export async function goalValue(deps: { storage: Storage; config?: AimeatConfig }, ownerGhii: string, goal: GoalRecord): Promise<GoalValue> {
  const delivered = goal.material.filter(m => m.kind === 'result' && m.ref && m.by);
  const pairs = delivered.map(m => valueRecordOf(m.by, m.ref));
  const states = await goalResultStates(deps, ownerGhii, pairs);
  const byPair = new Map<string, ValueKeyRow>(states.map(s => [`${s.ownerGaii}\u0000${s.key}`, s]));
  let asIs = 0, corrected = 0, used = 0, gone = 0;
  const periods = new Set<string>();
  for (const p of pairs) {
    const s = byPair.get(`${p.ownerGaii}\u0000${p.key}`);
    if (!s) { gone++; continue; }
    if (s.corrections > 0) corrected++; else asIs++;
    if (s.readsByOthers > 0) used++;
    periods.add(goal.baseline?.per === 'month' ? s.producedAt.slice(0, 7) : isoWeek(s.producedAt));
  }
  const b = goal.baseline ?? null;
  const standing = asIs + corrected;
  const saving = !b ? null : b.per === 'result' ? b.minutes * standing : b.minutes * periods.size;
  return {
    goal_id: goal.id, title: goal.title, status: goal.status, baseline: b,
    results: delivered.length, as_is: asIs, corrected, used, gone,
    saving_minutes: saving, cost_usd: Math.round((goal.spent?.usd ?? 0) * 10_000) / 10_000,
  };
}

/** The value report for one scope over a span (default the last 30 days). */
export async function readValueReport(
  deps: { storage: Storage; config?: AimeatConfig },
  scope: ValueScope,
  opts: { from?: string; to?: string } = {},
): Promise<ValueReport> {
  const { storage } = deps;
  // What waits in the buffer is written first, so the report counts the last seconds too.
  await flushValueSignals();
  const from = opts.from ?? dayNDaysAgo(30);
  const to = opts.to ?? dayNDaysAgo(0);
  const filter = scope.kind === 'own' ? { ownerGhii: scope.ownerGhii, from, to }
    : scope.kind === 'organism' ? { orgId: scope.orgId, ...(scope.wsId ? { wsId: scope.wsId } : {}), from, to }
      : { from, to };

  const bySignal = await storage.sumValueDaily(filter, ['signal']);
  const signals = zero();
  let correctionBytes = 0;
  for (const r of bySignal) {
    if (!r.signal) continue;
    signals[r.signal] += r.count;
    if (r.signal === 'corrected') correctionBytes += r.bytes;
  }

  const byDay = await storage.sumValueDaily(filter, ['day', 'signal']);
  const series = [...sumsBy(byDay as never, 'day').entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, s]) => ({ day, ...s }));
  const rhythm = rhythmOf(series.map(d => ({ day: d.day, count: d.produced + d.refined })));

  const byFamilyRows = await storage.sumValueDaily(filter, ['family', 'signal']);
  const familyOwners = scope.kind === 'node' ? await storage.sumValueDaily(filter, ['family']) : [];
  const ownersOf = new Map(familyOwners.map(r => [r.family ?? '', r.owners]));
  // The node's time: every person counted as in their own report, and only sums kept.
  const nodeTime = scope.kind === 'node' ? await readNodeTimeSaved(storage, { from, to }, VALUE_NODE_MIN_OWNERS, deps.config) : null;
  let hidden = 0;
  const by_family = [...sumsBy(byFamilyRows as never, 'family').entries()]
    .filter(([family]) => {
      if (scope.kind !== 'node') return true;
      const keep = (ownersOf.get(family) ?? 0) >= VALUE_NODE_MIN_OWNERS;
      if (!keep) hidden++;
      return keep;
    })
    .map(([family, s]) => ({
      family, ...s,
      ...(nodeTime ? { owners: ownersOf.get(family) ?? 0, ...(nodeTime.byFamily.get(family) ?? { saved_minutes: null, saved_from: null }) } : {}),
    }))
    .sort((a, b) => (b.produced + b.refined) - (a.produced + a.refined));

  const report: ValueReport = {
    report: 'value', scope: scope.kind, from, to, signals, correction_bytes: correctionBytes,
    by_family, series, rhythm, cost_usd: null,
    ...(nodeTime ? { hidden_groups: hidden, time_saved: nodeTime.time } : {}),
    rules: {
      rejection_window_days: REJECTION_WINDOW_DAYS,
      burst: `a day above ${BURST_FACTOR} times the median of the ${BURST_WINDOW} days before it`,
      write_endpoints: TALLY_DOORS,
      read_endpoints: VALUE_READ_ENDPOINTS,
      ai_is: 'an agent or a scheduled AI job; a person, an app the person uses and an extension are not',
      time: TIME_RULE,
    },
  };

  if (scope.kind === 'own') {
    const byProducer = await storage.sumValueDaily(filter, ['producer', 'signal']);
    report.by_producer = [...sumsBy(byProducer as never, 'producer').entries()]
      .map(([producer, s]) => ({ producer, ...s }))
      .sort((a, b) => (b.produced + b.refined) - (a.produced + a.refined));
    const goals = await listGoals({ storage }, scope.ownerGhii).catch((err: unknown) => {
      logger.warn('value report: the goals read failed, the report goes without them', { error: String(err) });
      return [] as GoalRecord[];
    });
    report.goals = await Promise.all(goals.filter(g => g.baseline || g.material.some(m => m.kind === 'result'))
      .map(g => goalValue(deps, scope.ownerGhii, g)));
    try {
      report.time_saved = await ownTimeSaved(storage, scope.ownerGhii, goals, familyCounts(byFamilyRows), { from, to }, deps.config);
    } catch (err) {
      logger.warn('value report: the time read failed, the report goes without it', { error: String(err) });
    }
  }

  if (scope.kind === 'own' || scope.kind === 'node') {
    try {
      const usage = await readUsageReport(storage, scope.kind === 'own'
        ? { report: 'day', scope: 'owner', ownerGhii: scope.ownerGhii, from, to }
        : { report: 'day', scope: 'node', from, to });
      report.cost_usd = Math.round(usage.totals.cost_usd * 10_000) / 10_000;
    } catch (err) {
      logger.warn('value report: the cost read failed, the report goes without it', { error: String(err) });
    }
  }
  return report;
}
