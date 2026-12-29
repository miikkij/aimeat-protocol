/**
 * @file src/storage/types/usage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Record types for usage telemetry: the hot call stream, the archive rows, and the
 *   discriminated serving rollup with its fold watermark. Design and rationale:
 *   docs/internal/telemetria/02-design.md
 *
 *   THE ONE RULE THAT MAKES THE ROLLUP WORK. A dimension outside a cut holds `''`, never null or
 *   undefined. The unique key is therefore total, and the upsert is a plain
 *   `ON CONFLICT DO UPDATE SET x = x + excluded.x`. A nullable dimension makes the conflict target
 *   unreachable — the same trap AgentUsageDailyRecord documents for its context dims.
 * @structure
 *   - UsageCallRecord / UsageCallInput   -- layer 1, one row per observable call
 *   - UsageCallFilter                    -- the operator's raw drill
 *   - UsageRollupRow / UsageRollupDelta  -- layer 3, the serving table
 *   - UsageRollupFilter                  -- how a read names a cut and a window
 *   - UsageRollupCursor                  -- the fold's per-stream watermark
 *   - UsageArchiveResult                 -- what one archive sweep moved
 *   - USAGE_FOLDED_VISITOR / APP_VISIT_ROLLUP_CUTS / APP_USE_CUT / UsageVisitFoldResult
 *                                        -- the thirteen-month fold of a visitor's account
 * @usage
 *   import type { UsageCallInput } from '../storage/interface.js';
 * @version-history
 *   2026-12-30 — The surface `skill`: which skill an AI loaded.
 *   2026-12-25 — USAGE_ROLLUP_READ_MAX, the most rows one rollup read answers (security review, item E7).
 *   2026-12-24 — UsageRollupFilter.appIds: the rows of several apps in one read, for the statistics of
 *     all of one owner's apps (services/app/statistics.ts).
 *   2026-12-16 — UsageCallFilter.mcpServerId: the calls on one remote MCP server by its id, which a grant's
 *     call cap counts (security review portion 21, coherence C3).
 *   2026-12-13 — The surface `federation`: a tool call forwarded to or run for a member-account node.
 *   2026-11-24 — A call carries `answerChars`, the size of the text it answered with, and the rollup
 *     its sum, its maximum and the count of answers over the tool answer budget
 *     (models/answer-budget.ts): which tool's answers grow is read from the usage report.
 *   v1.3.0 — 2026-10-11 — Comment only: `chargedUnits` in morsels is pacing, never a price.
 *   v1.2.0 — 2026-09-25 — The visit-retention fold: the marker a folded row carries instead of the
 *     account, the cuts it folds, and what one sweep reports.
 *   v1.1.0 — 2026-09-16 — UsageSurface gains 'mcp-remote': a call the node proxied OUT to a remote
 *     MCP server, kept apart from 'mcp', which is a call somebody made IN.
 *   v1.0.0 — 2026-08-14 — Initial: three-layer usage telemetry substrate.
 */

/** Which door a call came through. Widening this list is additive; the rollup stores it verbatim. */
export type UsageSurface =
  | 'mcp'
  | 'apptool'
  | 'exchange'
  | 'capability'
  | 'app'
  | 'extension'
  /**
   * A call this node PROXIED to a remote MCP server. Its own surface rather than 'mcp', because
   * 'mcp' means a call somebody made INTO this node and this is a call the node made out of it:
   * folding them together would make the busiest surface on the node unreadable, and would answer
   * "how much are we using what people attached" with our own traffic mixed in.
   */
  | 'mcp-remote'
  /**
   * A tool call a person's home node forwarded to a node where they have a member account, or ran
   * there for one (federation phase 3). Both nodes write one row under the same request id, each
   * with the other node's signature (decision V7 of 2026-12-13). Its coordinate is `<tool>@<node>`,
   * the node being the other one.
   */
  | 'federation'
  /**
   * A skill whose instructions an AI was given (services/skill/load-usage.ts). Its coordinate is the
   * skill (`skill:node:<name>`). A row beside the call that asked for it, because that one is
   * recorded under the tool's name.
   */
  | 'skill'
  | 'http'
  | 'operator';

/** What kind of principal acted. `anon` covers an unauthenticated public app open. */
export type UsageActorKind = 'owner' | 'agent' | 'app' | 'eco' | 'operator' | 'anon';

/**
 * How a call ended. `refused` and `error` are different on purpose: a refusal is the system working
 * (no entitlement, budget reached, scope missing) and is a demand signal; an error is the system
 * failing. Collapsing them would hide the more useful of the two.
 */
export type UsageOutcome = 'ok' | 'refused' | 'error';

/**
 * One observable call, whichever door it came through. Written through the buffered recorder
 * (services/usage/usage-buffer.ts), never directly from a route — a call must not wait on a
 * metrics write.
 */
export interface UsageCallRecord {
  id: string;
  /** ISO 8601 UTC. Together with `id` this is the fold's total order over the stream. */
  ts: string;
  /**
   * The human whose account this belongs to: the payer for a priced call, the app owner's user for
   * an app open. Always a GHII, never a bare owner name, so it joins the LLM ledger.
   */
  ownerGhii: string;
  /** The exact principal. `ownerGhii` answers whose, this answers which of theirs. */
  actorGaii: string;
  actorKind: UsageActorKind;
  surface: UsageSurface;
  /** The MCP tool name, `ext/action`, or the app filename. */
  coordinate: string;
  /** `owner/filename` when app-related, else ''. */
  appId: string;
  /** The provider bought from on an exchange call; the inspected owner on an operator drill. */
  counterpartyGhii: string;
  outcome: UsageOutcome;
  /** Refusal kind or error code. '' on a clean call. */
  reason: string;
  durationMs: number;
  /**
   * Characters of text the call answered with (an MCP tool result's text parts). 0 where the code
   * path does not measure it. A column and not a `meta` key, because the rollup sums it.
   */
  answerChars: number;
  /**
   * 0 for a call that moved nothing. Denominated by `unit`, and morsels and money minor units never
   * mix: `money` is what the call was paid, `morsels` the PACING the caller's owner was debited, which
   * is never a price (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). A call
   * with only morsels on it is a free call that was paced.
   */
  chargedUnits: number;
  unit: 'morsels' | 'money' | '';
  currency: string;
  entitlementId: string;
  runId: string;
  /** Detail the fold never reads. Anything the rollup aggregates gets a column instead. */
  meta: Record<string, unknown>;
}

/**
 * What a door supplies. Everything optional defaults at the recorder, so a door names only what it
 * knows — that is what keeps six call sites from each re-deriving the same empty strings.
 */
export interface UsageCallInput {
  ownerGhii: string;
  surface: UsageSurface;
  coordinate: string;
  actorGaii?: string;
  actorKind?: UsageActorKind;
  appId?: string;
  counterpartyGhii?: string;
  outcome?: UsageOutcome;
  reason?: string;
  durationMs?: number;
  answerChars?: number;
  chargedUnits?: number;
  unit?: 'morsels' | 'money' | '';
  currency?: string;
  entitlementId?: string;
  runId?: string;
  meta?: Record<string, unknown>;
  /** Override the timestamp (tests and backfills only; the recorder stamps now otherwise). */
  ts?: string;
}

/**
 * The operator's raw drill. NOT owner-scoped by construction — the calling route MUST gate on the
 * operator role, and it must record its own inspection as a UsageCall (see the design's audit rule).
 */
export interface UsageCallFilter {
  ownerGhii?: string;
  actorGaii?: string;
  surface?: UsageSurface;
  appId?: string;
  outcome?: UsageOutcome;
  /**
   * Calls on this remote MCP server (surface `mcp-remote`): the rows whose `meta.serverId` is this id,
   * and the rows that name no server, which were written before 2026-12-16 under the slug alone and
   * still count for every server of their slug. Pair it with the slug as the coordinate prefix.
   */
  mcpServerId?: string;
  /** Inclusive ISO bounds. */
  from?: string;
  to?: string;
  limit?: number;
}

/** The fold's cursor over one raw stream. */
export interface UsageRollupCursor {
  stream: 'llm' | 'call';
  lastTs: string;
  lastId: string;
  updatedAt: string;
}

/** The dimension columns. Every one is present and every one defaults to ''. */
export interface UsageRollupDims {
  ownerGhii: string;
  actorGaii: string;
  appId: string;
  model: string;
  provider: string;
  surface: string;
  outcome: string;
  coordinate: string;
  counterpartyGhii: string;
}

/**
 * The metric columns. All add on conflict except `durationMsMax` and `answerCharsMax`, which take
 * the greater.
 */
export interface UsageRollupMetrics {
  calls: number;
  errors: number;
  refusals: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  unpricedCalls: number;
  chargedUnits: number;
  durationMsSum: number;
  durationMsMax: number;
  /** Characters answered, summed over the calls; with `calls` it gives the average answer. */
  answerCharsSum: number;
  /** The largest single answer in the bucket, in characters. Takes the greater on conflict. */
  answerCharsMax: number;
  /** Calls whose answer was larger than the tool answer budget (models/answer-budget.ts). */
  answersOverBudget: number;
  /**
   * Distinct actors within ONE fold batch, summed across batches: an approximation from below,
   * because an actor seen in two batches counts twice as one each. Served with that caveat, and
   * never used for billing.
   */
  actorsSeen: number;
}

/** One delta the fold writes. `extra` merges additively by key, for a metric without a column yet. */
export interface UsageRollupDelta extends UsageRollupDims, UsageRollupMetrics {
  cut: string;
  grain: 'hour' | 'day';
  bucket: string;
  extra?: Record<string, number>;
}

/** One stored row. Identical to a delta plus its identity and freshness. */
export interface UsageRollupRow extends UsageRollupDims, UsageRollupMetrics {
  id: string;
  cut: string;
  grain: 'hour' | 'day';
  bucket: string;
  extra: Record<string, number>;
  updatedAt: string;
}

/**
 * How a read names what it wants. `cut` is required: a query that does not name its cut would scan
 * every cut in the table, which is the whole thing this layer exists to prevent.
 */
export interface UsageRollupFilter {
  cut: string;
  grain?: 'hour' | 'day';
  /** Inclusive bucket bounds, in the grain's own format. */
  from?: string;
  to?: string;
  /** Owner scoping. Absent means cross-owner and MUST be operator-gated by the caller. */
  ownerGhii?: string;
  appId?: string;
  /** Any of these apps. An empty list matches nothing. */
  appIds?: string[];
  actorGaii?: string;
  counterpartyGhii?: string;
  limit?: number;
}

/**
 * The most rows one queryUsageRollup answers: one more than a report reads (USAGE_REPORT_ROWS_MAX in
 * services/usage/usage-read.ts), so a report sees that the store holds more. Also the default.
 */
export const USAGE_ROLLUP_READ_MAX = 50_001;

/** What one archive sweep moved, per table. */
export interface UsageArchiveResult {
  usageCalls: number;
  usageEvents: number;
  hourRollupsPruned: number;
}

/**
 * What an app-open record says in place of the visitor's account once the name has been folded
 * away (services/app/visit-retention.ts). It says one thing: somebody was signed in. Not empty,
 * because '' already means "nobody was signed in" and the owner's split between the two must
 * survive the fold. Written with parentheses because no account name, GHII, GAII or GEAI can
 * contain them, so it can never be mistaken for a person. The storage providers write it into SQL
 * as a literal (the partial indexes that find the named rows need a constant), so it carries no
 * quote character and must never change: a new value would leave every folded row under the old.
 */
export const USAGE_FOLDED_VISITOR = '(signed-in)';

/**
 * The rollup cuts whose rows are app visits and nothing else: keyed by the visitor's account AND by
 * the surface, and folded only where `surface = 'app'`. services/usage/internal/rollup-cuts.ts declares them;
 * test/unit/visit-retention.test.ts fails when a new cut keyed by a person is left undecided.
 */
export const APP_VISIT_ROLLUP_CUTS = ['call.app.visitor', 'call.owner.tool', 'call.owner.surface'] as const;

/**
 * The cut that keys a person to an app WITHOUT the surface, so one row holds their opens and their
 * paid tool calls on that app together. Only the opens leave the name; how many there were is read
 * from the `call.owner.tool` row of the same person, day and app, whose coordinate is the app id.
 */
export const APP_USE_CUT = 'call.owner.app';

/** What one visit-retention sweep folded. */
export interface UsageVisitFoldResult {
  /** Raw open rows in the hot table that lost the account. */
  hotRows: number;
  /** Raw open rows in the archive that lost the account. */
  archiveRows: number;
  /** Rollup rows of APP_VISIT_ROLLUP_CUTS folded into the unnamed row beside them. */
  rollupRows: number;
  /** `call.owner.app` rows whose opens were moved to the unnamed row. */
  appUseRows: number;
}
