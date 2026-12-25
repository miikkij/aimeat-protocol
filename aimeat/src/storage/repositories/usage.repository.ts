/**
 * @file src/storage/repositories/usage.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for usage telemetry's three layers: the hot call stream, the
 *   archive sweep, and the discriminated serving rollup with its fold watermark.
 *   Design: docs/internal/telemetria/02-design.md
 *
 *   WHY `advanceUsageRollup` TAKES BOTH THE DELTAS AND THE CURSOR. The fold is exactly-once only if
 *   the deltas and the watermark that accounts for them commit together. Two separate methods and a
 *   caller-side transaction would work on Postgres and would be one refactor away from not working,
 *   so the contract itself is "apply these and move the cursor", and the provider owns the atomicity.
 * @structure
 *   - appendUsageCall / listUsageCalls          -- layer 1
 *   - archiveUsageRows                          -- layer 2, one bounded sweep
 *   - foldNamedAppVisits                        -- the thirteen-month visit fold, all three layers
 *   - getUsageCursor / advanceUsageRollup       -- layer 3 write, transactional
 *   - queryUsageRollup / clearUsageRollupRange  -- layer 3 read + rebuild
 *   - listUsageEventsForFold / listUsageCallsForFold -- raw cursor reads the fold consumes
 *   - listOwnerUsageCalls / listOwnerUsageEvents     -- one account's raw rows, hot or archived, for its data export
 *   - listFederationMoneyCalls                  -- the calls between two servers metered in money, by pages
 * @usage
 *   import type { UsageRepository } from './repositories/usage.repository.js';
 * @version-history
 *   2026-12-23 — listFederationMoneyCalls: the money rows of a settlement's statement, by pages (security review
 *     portion 47, F-996a1caa48).
 *   2026-12-23 — advanceUsageRollup takes the cursor the deltas were read from and answers whether it
 *     applied them; archiveUsageRows takes countedOnly (security review portion 49, F-7a422a1862).
 *   2026-12-13 — listOwnerUsageCalls and listOwnerUsageEvents: one account's calls and AI usage
 *     events, from the hot table or the archive, by (ts, id) pages, for the account's data export.
 *   2026-10-15 — countUsageCalls: how many calls match, counted by the database, optionally under a
 *     coordinate prefix; the MCP grant call cap counted a list capped at 200 rows (feature-list audit 13).
 *   v1.1.0 — 2026-09-25 — foldNamedAppVisits: the visitor's account leaves an app-open record
 *     after thirteen months, and the count stays.
 *   v1.0.0 — 2026-08-14 — Initial: three-layer usage telemetry substrate.
 */

import type {
  AgentUsageEvent,
  UsageCallRecord,
  UsageCallFilter,
  UsageRollupRow,
  UsageRollupDelta,
  UsageRollupFilter,
  UsageRollupCursor,
  UsageArchiveResult,
  UsageVisitFoldResult,
} from '../interface.js';

/** A fold cursor position. '' for both fields means "from the beginning of the stream". */
export interface UsageFoldCursor {
  lastTs: string;
  lastId: string;
  limit: number;
}

/** One page of one account's raw usage rows. `after` is the last row of the previous page. */
export interface OwnerUsagePage {
  ownerGhii: string;
  archive: boolean;
  after?: { ts: string; id: string };
  limit: number;
}

/**
 * One page of the calls between this server and other servers that were metered in money, in [from, to):
 * surface `federation`, unit `money`, a charge above 0. `node` keeps the calls with that server, whose id
 * is the end of the coordinate (`money:<tool>@<node>`). `after` is the last row of the previous page.
 */
export interface FederationMoneyPage {
  node?: string;
  from: string;
  to: string;
  archive: boolean;
  after?: { ts: string; id: string };
  limit: number;
}

export interface UsageRepository {
  // ── Layer 1: hot raw ──
  /** Append one call. Batched by the caller (services/usage/usage-buffer.ts), never per request. */
  appendUsageCall(rows: UsageCallRecord[]): Promise<void>;
  /**
   * OPERATOR-ONLY when `ownerGhii` is absent: this applies no caller restriction, so the route must
   * gate it on the operator role and record its own inspection (design: the audit rule).
   */
  listUsageCalls(filter: UsageCallFilter): Promise<UsageCallRecord[]>;
  /** How many stored calls match, counted by the database; `limit` is ignored. With `coordinatePrefix`,
   *  only calls whose coordinate starts with it. */
  countUsageCalls(filter: UsageCallFilter, coordinatePrefix?: string): Promise<number>;

  // ── The fold's raw reads: strictly ordered by (ts, id), strictly after the cursor ──
  listUsageCallsForFold(cursor: UsageFoldCursor): Promise<UsageCallRecord[]>;
  listUsageEventsForFold(cursor: UsageFoldCursor): Promise<AgentUsageEvent[]>;

  // ── One account's raw rows, for its data export: ordered by (ts, id), strictly after `after` ──
  /** The account's calls from the hot table, or from the archive with `archive`. */
  listOwnerUsageCalls(q: OwnerUsagePage): Promise<UsageCallRecord[]>;
  /** The account's AI usage events (its agents' included), from the hot table or the archive. */
  listOwnerUsageEvents(q: OwnerUsagePage): Promise<AgentUsageEvent[]>;

  // ── The money statement between two servers: ordered by (ts, id), strictly after `after`, at most 2000 a page ──
  /** The calls with other servers metered in money, from the hot table, or from the archive with `archive`. */
  listFederationMoneyCalls(q: FederationMoneyPage): Promise<UsageCallRecord[]>;

  // ── Layer 2: archive ──
  /**
   * Move raw rows older than `before` (ISO) into the archive tables, and prune hour-grain rollups
   * older than `pruneHourBefore` (bucket string). Bounded by `batch` per table so one sweep cannot
   * hold a long transaction. Returns what it moved; a caller loops until it returns zeroes.
   * `countedOnly`: only rows the fold has counted, up to and including each stream's cursor. The fold
   * reads the hot tables alone, so a row that is moved before it is counted is in no report.
   */
  archiveUsageRows(args: { before: string; pruneHourBefore: string; batch: number; countedOnly?: boolean }): Promise<UsageArchiveResult>;
  /**
   * Destroy archived rows older than `before` (ISO). NOT called by any scheduled job: these rows
   * are what answers a billing dispute or a legal question months later, so destroying them is an
   * explicit operator action with an explicit date. Returns what it deleted.
   */
  pruneUsageArchive(before: string): Promise<{ usageCalls: number; usageEvents: number }>;
  /**
   * Fold the visitor's account out of the app-open records of every day before `beforeDay`
   * (YYYY-MM-DD): one bounded sweep of the hot table, the archive and the rollups, each batch in its
   * own transaction. Returns what it folded; a caller loops until every count is zero.
   *
   * WHAT IT TOUCHES, and nothing else: a raw row with surface 'app' and an account on it keeps the
   * open, gets USAGE_FOLDED_VISITOR in place of the account and keeps its day and nothing finer; a
   * rollup row of APP_VISIT_ROLLUP_CUTS with surface 'app' that names somebody is added into the row
   * beside it that names nobody, and removed; and in the APP_USE_CUT row of that person, day and app
   * only the opens move, so a paid call stays with whoever paid. Every open is still counted
   * afterwards. services/usage/visit-retention.ts decides the day and says why.
   */
  foldNamedAppVisits(args: { beforeDay: string; batch: number }): Promise<UsageVisitFoldResult>;

  // ── Layer 3: serving ──
  getUsageCursor(stream: 'llm' | 'call'): Promise<UsageRollupCursor | null>;
  /**
   * Apply every delta as an upsert-add and advance the stream's cursor, ATOMICALLY. This is the
   * method the fold's exactly-once property rests on; splitting it makes a crash between the two
   * halves double-count or lose a batch.
   *
   * `expected` is the cursor the deltas were read from ('' and '' when the stream had none). The
   * cursor is locked and compared inside the transaction: when another fold or a rebuild moved it
   * meanwhile, nothing is written and the answer is false. Without `expected` the deltas are applied
   * as given and the answer is true.
   */
  advanceUsageRollup(args: {
    stream: 'llm' | 'call';
    deltas: UsageRollupDelta[];
    lastTs: string;
    lastId: string;
    expected?: { lastTs: string; lastId: string };
  }): Promise<boolean>;
  /**
   * The rows of one cut in a window, oldest bucket first. When the window holds more rows than `limit`
   * (at most and by default USAGE_ROLLUP_READ_MAX), the NEWEST are answered: the oldest are left out.
   */
  queryUsageRollup(filter: UsageRollupFilter): Promise<UsageRollupRow[]>;
  /** Rebuild support: drop a (cut-less) bucket range before re-folding it, since the fold adds. */
  clearUsageRollupRange(args: { from?: string; to?: string; grain?: 'hour' | 'day' }): Promise<number>;
  /** Rebuild support: rewind a stream's cursor so the fold reprocesses from `lastTs`. */
  setUsageCursor(stream: 'llm' | 'call', lastTs: string, lastId: string): Promise<void>;
}
