/**
 * @file src/storage/providers/sqlite/repos/usage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite implementation of usage telemetry's three layers: the hot call stream, the
 *   archive sweep, and the discriminated serving rollup with its transactional fold.
 *   Design: docs/internal/telemetria/02-design.md
 *
 *   SYNCHRONOUS BY NATURE. better-sqlite3 is sync, so these are plain functions; the storage class
 *   wraps them in the async Storage surface. The fold's atomicity therefore comes from
 *   db.transaction(), which better-sqlite3 runs synchronously — no await can slip between the
 *   deltas and the watermark, which is stronger than the Postgres side needs to be explicit about.
 * @structure
 *   - appendUsageCall / listUsageCalls / listUsageCallsForFold / listUsageEventsForFold
 *   - listOwnerUsageCalls / listOwnerUsageEvents (one account's rows, hot or archived)
 *   - archiveUsageRows
 *   - foldNamedAppVisits (+ addIntoRow, moveOpensOutOfAppUse)
 *   - getUsageCursor / setUsageCursor / advanceUsageRollup
 *   - queryUsageRollup / clearUsageRollupRange
 * @version-history
 *   2026-12-25 — queryUsageRollup answers the newest rows when there are more than its limit (security review, item E7).
 *   2026-12-24 — queryUsageRollup takes UsageRollupFilter.appIds.
 *   2026-12-23 — listFederationMoneyCalls: the calls between two servers metered in money, hot or archived, by (ts, id)
 *     pages, for the settlement's money statement (security review portion 47, F-996a1caa48).
 *   2026-12-23 — advanceUsageRollup compares the cursor with the one the rows were read from;
 *     archiveUsageRows can leave the rows no fold has counted (security review portion 49, F-7a422a1862).
 *   2026-12-16 — listUsageCalls and countUsageCalls take UsageCallFilter.mcpServerId (meta.serverId, or no
 *     server named), so a grant's call cap counts its own server's calls (security review portion 21, C3).
 *   2026-12-13 — listOwnerUsageCalls and listOwnerUsageEvents: one account's rows of the hot table or
 *     the archive by (ts, id) pages, for the account's data export.
 *   2026-11-24 — A call's answerChars, and the rollup's answerCharsSum, answerCharsMax and
 *     answersOverBudget (mirrors Postgres migration 0137).
 *   2026-10-15 — countUsageCalls: how many calls match, counted by the database, optionally under a
 *     coordinate prefix; the MCP grant call cap counted a list capped at 200 rows (feature-list audit 13).
 *   v1.1.0 — 2026-09-25 — foldNamedAppVisits: after thirteen months an app open keeps its count and
 *     loses the visitor's account, in the hot table, the archive and the rollups.
 *   v1.0.0 — 2026-08-14 — Initial: three-layer usage telemetry substrate.
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { logger } from '../../../../utils/logger.js';
import type {
  AgentUsageEvent,
  UsageCallRecord,
  UsageCallFilter,
  UsageRollupRow,
  UsageRollupDelta,
  UsageRollupDims,
  UsageRollupFilter,
  UsageRollupCursor,
  UsageArchiveResult,
  UsageVisitFoldResult,
  UsageFoldCursor,
  OwnerUsagePage,
  FederationMoneyPage,
  UsageSurface,
  UsageActorKind,
  UsageOutcome,
} from '../../../interface.js';
import { USAGE_FOLDED_VISITOR, APP_VISIT_ROLLUP_CUTS, APP_USE_CUT, USAGE_ROLLUP_READ_MAX } from '../../../types/usage.js';

type Row = Record<string, unknown>;

function num(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') { const n = Number(v); return Number.isFinite(n) ? n : 0; }
  return 0;
}

/** SQLite stores JSON as TEXT. A malformed blob is a lost detail, never a thrown read. */
function parseObj(v: unknown): Record<string, unknown> {
  if (typeof v !== 'string' || !v) return {};
  try {
    const p = JSON.parse(v) as unknown;
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  } catch (err) {
    // A malformed meta/extra blob costs ONE row its detail; throwing would cost the whole report.
    // Logged rather than swallowed: the only way this happens is a writer putting something other
    // than JSON in the column, and that is a defect someone should see.
    logger.warn('usage: unparseable JSON column, returning empty', { error: String(err) });
    return {};
  }
}

function numObj(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(parseObj(v))) out[k] = num(val);
  return out;
}

function toCall(r: Row): UsageCallRecord {
  return {
    id: r.id as string,
    ts: r.ts as string,
    ownerGhii: r.ownerGhii as string,
    actorGaii: (r.actorGaii as string) ?? '',
    actorKind: ((r.actorKind as string) || 'owner') as UsageActorKind,
    surface: r.surface as UsageSurface,
    coordinate: (r.coordinate as string) ?? '',
    appId: (r.appId as string) ?? '',
    counterpartyGhii: (r.counterpartyGhii as string) ?? '',
    outcome: ((r.outcome as string) || 'ok') as UsageOutcome,
    reason: (r.reason as string) ?? '',
    durationMs: num(r.durationMs),
    answerChars: num(r.answerChars),
    chargedUnits: num(r.chargedUnits),
    unit: ((r.unit as string) ?? '') as UsageCallRecord['unit'],
    currency: (r.currency as string) ?? '',
    entitlementId: (r.entitlementId as string) ?? '',
    runId: (r.runId as string) ?? '',
    meta: parseObj(r.meta),
  };
}

function toRollup(r: Row): UsageRollupRow {
  return {
    id: r.id as string,
    cut: r.cut as string,
    grain: r.grain as 'hour' | 'day',
    bucket: r.bucket as string,
    ownerGhii: (r.ownerGhii as string) ?? '',
    actorGaii: (r.actorGaii as string) ?? '',
    appId: (r.appId as string) ?? '',
    model: (r.model as string) ?? '',
    provider: (r.provider as string) ?? '',
    surface: (r.surface as string) ?? '',
    outcome: (r.outcome as string) ?? '',
    coordinate: (r.coordinate as string) ?? '',
    counterpartyGhii: (r.counterpartyGhii as string) ?? '',
    calls: num(r.calls),
    errors: num(r.errors),
    refusals: num(r.refusals),
    tokensIn: num(r.tokensIn),
    tokensOut: num(r.tokensOut),
    costUsd: num(r.costUsd),
    unpricedCalls: num(r.unpricedCalls),
    chargedUnits: num(r.chargedUnits),
    durationMsSum: num(r.durationMsSum),
    durationMsMax: num(r.durationMsMax),
    answerCharsSum: num(r.answerCharsSum),
    answerCharsMax: num(r.answerCharsMax),
    answersOverBudget: num(r.answersOverBudget),
    actorsSeen: num(r.actorsSeen),
    extra: numObj(r.extra),
    updatedAt: r.updatedAt as string,
  };
}

function toEvent(r: Row): AgentUsageEvent {
  return {
    id: r.id as string,
    ts: r.ts as string,
    agentGaii: r.agentGaii as string,
    ownerGhii: r.ownerGhii as string,
    runId: (r.runId as string | null) ?? undefined,
    model: r.model as string,
    provider: r.provider as string,
    promptTokens: num(r.promptTokens),
    completionTokens: num(r.completionTokens),
    costUsd: r.costUsd == null ? null : num(r.costUsd),
    priceRef: (r.priceRef as string | null) ?? null,
    source: r.source as string,
    apiKeyScope: r.apiKeyScope as 'own' | 'node',
    organismId: (r.organismId as string | null) ?? undefined,
    workspaceId: (r.workspaceId as string | null) ?? undefined,
    capabilityId: (r.capabilityId as string | null) ?? undefined,
    consumerGhii: (r.consumerGhii as string | null) ?? undefined,
    provenanceId: (r.provenanceId as string | null) ?? undefined,
    appId: (r.appId as string) ?? '',
    surface: (r.surface as string) ?? '',
  } as AgentUsageEvent;
}

// ── Layer 1 ──

export function appendUsageCall(db: Database.Database, rows: UsageCallRecord[]): void {
  if (!rows.length) return;
  const stmt = db.prepare(
    `INSERT INTO usage_calls
       (id, ts, ownerGhii, actorGaii, actorKind, surface, coordinate, appId, counterpartyGhii,
        outcome, reason, durationMs, chargedUnits, unit, currency, entitlementId, runId, meta,
        answerChars)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertAll = db.transaction((batch: UsageCallRecord[]) => {
    for (const r of batch) {
      stmt.run(r.id, r.ts, r.ownerGhii, r.actorGaii, r.actorKind, r.surface, r.coordinate,
        r.appId, r.counterpartyGhii, r.outcome, r.reason, r.durationMs, r.chargedUnits,
        r.unit, r.currency, r.entitlementId, r.runId, JSON.stringify(r.meta), r.answerChars ?? 0);
    }
  });
  insertAll(rows);
}

export function listUsageCalls(db: Database.Database, filter: UsageCallFilter): UsageCallRecord[] {
  // NOT owner-scoped unless the filter says so: the route gates on the operator role.
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.ownerGhii) { clauses.push('ownerGhii = ?'); params.push(filter.ownerGhii); }
  if (filter.actorGaii) { clauses.push('actorGaii = ?'); params.push(filter.actorGaii); }
  if (filter.surface) { clauses.push('surface = ?'); params.push(filter.surface); }
  if (filter.appId) { clauses.push('appId = ?'); params.push(filter.appId); }
  if (filter.outcome) { clauses.push('outcome = ?'); params.push(filter.outcome); }
  if (filter.from) { clauses.push('ts >= ?'); params.push(filter.from); }
  if (filter.to) { clauses.push('ts <= ?'); params.push(filter.to); }
  mcpServerClause(filter, clauses, params);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 2000);
  const rows = db.prepare(`SELECT * FROM usage_calls ${where} ORDER BY ts DESC LIMIT ?`)
    .all(...params, limit) as Row[];
  return rows.map(toCall);
}

/** How many stored calls match, counted here rather than over a capped list (feature-list audit 13). */
export function countUsageCalls(db: Database.Database, filter: UsageCallFilter, coordinatePrefix?: string): number {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.ownerGhii) { clauses.push('ownerGhii = ?'); params.push(filter.ownerGhii); }
  if (filter.actorGaii) { clauses.push('actorGaii = ?'); params.push(filter.actorGaii); }
  if (filter.surface) { clauses.push('surface = ?'); params.push(filter.surface); }
  if (filter.appId) { clauses.push('appId = ?'); params.push(filter.appId); }
  if (filter.outcome) { clauses.push('outcome = ?'); params.push(filter.outcome); }
  if (filter.from) { clauses.push('ts >= ?'); params.push(filter.from); }
  if (filter.to) { clauses.push('ts <= ?'); params.push(filter.to); }
  // substr rather than LIKE, so a '_' or '%' in the prefix is not a wildcard.
  if (coordinatePrefix) { clauses.push('substr(coordinate, 1, ?) = ?'); params.push(coordinatePrefix.length, coordinatePrefix); }
  mcpServerClause(filter, clauses, params);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const row = db.prepare(`SELECT COUNT(*) AS n FROM usage_calls ${where}`).get(...params) as { n: number };
  return Number(row.n);
}

/**
 * UsageCallFilter.mcpServerId: the rows whose meta names this server, and the rows that name none
 * (written under the slug alone before 2026-12-16).
 */
function mcpServerClause(filter: UsageCallFilter, clauses: string[], params: unknown[]): void {
  if (!filter.mcpServerId) return;
  clauses.push("(json_extract(meta, '$.serverId') = ? OR json_extract(meta, '$.serverId') IS NULL)");
  params.push(filter.mcpServerId);
}

/** Strictly after (lastTs, lastId) in the stream's total order. */
export function listUsageCallsForFold(db: Database.Database, c: UsageFoldCursor): UsageCallRecord[] {
  const limit = Math.min(Math.max(c.limit, 1), 20_000);
  const rows = db.prepare(
    `SELECT * FROM usage_calls
     WHERE ts > ? OR (ts = ? AND id > ?)
     ORDER BY ts ASC, id ASC LIMIT ?`
  ).all(c.lastTs, c.lastTs, c.lastId, limit) as Row[];
  return rows.map(toCall);
}

export function listUsageEventsForFold(db: Database.Database, c: UsageFoldCursor): AgentUsageEvent[] {
  const limit = Math.min(Math.max(c.limit, 1), 20_000);
  const rows = db.prepare(
    `SELECT * FROM agent_usage_event
     WHERE ts > ? OR (ts = ? AND id > ?)
     ORDER BY ts ASC, id ASC LIMIT ?`
  ).all(c.lastTs, c.lastTs, c.lastId, limit) as Row[];
  return rows.map(toEvent);
}

/**
 * One account's raw rows of one table, by (ts, id) pages: its data export reads every call and AI
 * usage event the erasure deletes, hot and archived. The table name comes from this fixed map only.
 */
const OWNER_USAGE_TABLES = {
  calls: { hot: 'usage_calls', archive: 'usage_calls_archive' },
  events: { hot: 'agent_usage_event', archive: 'agent_usage_event_archive' },
} as const;

function ownerUsageRows(db: Database.Database, kind: keyof typeof OWNER_USAGE_TABLES, q: OwnerUsagePage): Row[] {
  const table = OWNER_USAGE_TABLES[kind][q.archive ? 'archive' : 'hot'];
  const limit = Math.min(Math.max(q.limit, 1), 2000);
  const after = q.after ? ' AND (ts > ? OR (ts = ? AND id > ?))' : '';
  const args: unknown[] = [q.ownerGhii, ...(q.after ? [q.after.ts, q.after.ts, q.after.id] : []), limit];
  return db.prepare(`SELECT * FROM ${table} WHERE ownerGhii = ?${after} ORDER BY ts ASC, id ASC LIMIT ?`).all(...args) as Row[];
}

export function listOwnerUsageCalls(db: Database.Database, q: OwnerUsagePage): UsageCallRecord[] {
  return ownerUsageRows(db, 'calls', q).map(toCall);
}

export function listOwnerUsageEvents(db: Database.Database, q: OwnerUsagePage): AgentUsageEvent[] {
  return ownerUsageRows(db, 'events', q).map(toEvent);
}

/** The calls with other servers metered in money (UsageRepository.listFederationMoneyCalls). */
export function listFederationMoneyCalls(db: Database.Database, q: FederationMoneyPage): UsageCallRecord[] {
  const table = OWNER_USAGE_TABLES.calls[q.archive ? 'archive' : 'hot'];
  const limit = Math.min(Math.max(q.limit, 1), 2000);
  const end = q.node ? `@${q.node}` : '';
  const after = q.after ? ' AND (ts > ? OR (ts = ? AND id > ?))' : '';
  // substr rather than LIKE, so a '_' or '%' in a node id is not a wildcard.
  const args: unknown[] = [q.from, q.to, ...(end ? [-end.length, end] : []), ...(q.after ? [q.after.ts, q.after.ts, q.after.id] : []), limit];
  const rows = db.prepare(
    `SELECT * FROM ${table} WHERE ts >= ? AND ts < ? AND surface = 'federation' AND unit = 'money' AND chargedUnits > 0`
    + `${end ? ' AND substr(coordinate, ?) = ?' : ''}${after} ORDER BY ts ASC, id ASC LIMIT ?`,
  ).all(...args) as Row[];
  return rows.map(toCall);
}

// ── Layer 2 ──

/** Columns are NAMED rather than copied positionally, so a later ALTER on a hot table cannot
 *  silently shift values into the wrong archive columns. */
const CALL_COLS =
  'id, ts, ownerGhii, actorGaii, actorKind, surface, coordinate, appId, counterpartyGhii, ' +
  'outcome, reason, durationMs, chargedUnits, unit, currency, entitlementId, runId, meta, answerChars';
const EVENT_COLS =
  'id, ts, agentGaii, ownerGhii, runId, model, provider, promptTokens, completionTokens, ' +
  'costUsd, priceRef, source, apiKeyScope, organismId, workspaceId, capabilityId, ' +
  'consumerGhii, provenanceId, appId, surface, region, labelRank';

/** `AND the row is at or before the stream's fold cursor`: the rows the rollup has counted. */
function countedBy(stream: 'llm' | 'call', table: string): string {
  return ` AND EXISTS (SELECT 1 FROM usage_rollup_state s WHERE s.stream = '${stream}'
    AND (${table}.ts < s.lastTs OR (${table}.ts = s.lastTs AND ${table}.id <= s.lastId)))`;
}

export function archiveUsageRows(
  db: Database.Database,
  args: { before: string; pruneHourBefore: string; batch: number; countedOnly?: boolean },
): UsageArchiveResult {
  const batch = Math.min(Math.max(args.batch, 1), 20_000);
  const archivedAt = new Date().toISOString();

  const moveCalls = db.transaction(() => {
    const ids = (db.prepare(`SELECT id FROM usage_calls WHERE ts < ?${args.countedOnly ? countedBy('call', 'usage_calls') : ''} ORDER BY ts ASC LIMIT ?`)
      .all(args.before, batch) as Array<{ id: string }>).map(r => r.id);
    if (!ids.length) return 0;
    const holes = ids.map(() => '?').join(',');
    db.prepare(
      `INSERT OR IGNORE INTO usage_calls_archive (${CALL_COLS}, archivedAt)
       SELECT ${CALL_COLS}, ? FROM usage_calls WHERE id IN (${holes})`
    ).run(archivedAt, ...ids);
    db.prepare(`DELETE FROM usage_calls WHERE id IN (${holes})`).run(...ids);
    return ids.length;
  });

  const moveEvents = db.transaction(() => {
    const ids = (db.prepare(`SELECT id FROM agent_usage_event WHERE ts < ?${args.countedOnly ? countedBy('llm', 'agent_usage_event') : ''} ORDER BY ts ASC LIMIT ?`)
      .all(args.before, batch) as Array<{ id: string }>).map(r => r.id);
    if (!ids.length) return 0;
    const holes = ids.map(() => '?').join(',');
    db.prepare(
      `INSERT OR IGNORE INTO agent_usage_event_archive (${EVENT_COLS}, archivedAt)
       SELECT ${EVENT_COLS}, ? FROM agent_usage_event WHERE id IN (${holes})`
    ).run(archivedAt, ...ids);
    db.prepare(`DELETE FROM agent_usage_event WHERE id IN (${holes})`).run(...ids);
    return ids.length;
  });

  const usageCalls = moveCalls();
  const usageEvents = moveEvents();

  // Hour-grain rollups are the live-dashboard resolution; the day grain carries the history.
  // Deleted rather than archived — derived data, rebuildable from raw.
  const pruned = db.prepare("DELETE FROM usage_rollup WHERE grain = 'hour' AND bucket < ?")
    .run(args.pruneHourBefore);

  return { usageCalls, usageEvents, hourRollupsPruned: pruned.changes };
}

export function pruneUsageArchive(
  db: Database.Database, before: string,
): { usageCalls: number; usageEvents: number } {
  const calls = db.prepare('DELETE FROM usage_calls_archive WHERE ts < ?').run(before).changes;
  const events = db.prepare('DELETE FROM agent_usage_event_archive WHERE ts < ?').run(before).changes;
  return { usageCalls: calls, usageEvents: events };
}

// ── The thirteen-month visit fold ──

/**
 * "An app open that still names an account", written with literals: the partial indexes in
 * schema-tables-4.ts are used only when a query writes the same terms. USAGE_FOLDED_VISITOR carries
 * no quote character, which is what makes inlining it safe.
 */
const NAMED_OPEN = `surface = 'app' AND ownerGhii <> '' AND ownerGhii <> '${USAGE_FOLDED_VISITOR}'`;
const VISIT_CUTS_SQL = APP_VISIT_ROLLUP_CUTS.map(c => `'${c}'`).join(', ');

/** The metrics that add. The two maxima take the greater, and actorsSeen is set per fold. */
const ADDING_METRICS = [
  'calls', 'errors', 'refusals', 'tokensIn', 'tokensOut', 'costUsd', 'unpricedCalls',
  'chargedUnits', 'durationMsSum', 'answerCharsSum', 'answersOverBudget',
] as const;
type AddingMetric = typeof ADDING_METRICS[number];
type FoldMetrics = Record<AddingMetric, number> & { durationMsMax: number; answerCharsMax: number; actorsSeen: number };

/**
 * Add `metrics` into the row with the given key, creating it if it is not there. `actorsSeen` is
 * the number of accounts folded into it, which on a folded row is exact: every named row it absorbs
 * was one person, because the account is part of the key it came from.
 */
function addIntoRow(
  db: Database.Database,
  key: Pick<UsageRollupRow, 'cut' | 'grain' | 'bucket'> & UsageRollupDims,
  metrics: FoldMetrics,
  updatedAt: string,
): void {
  db.prepare(
    `INSERT INTO usage_rollup
       (id, cut, grain, bucket, ownerGhii, actorGaii, appId, model, provider, surface, outcome,
        coordinate, counterpartyGhii, calls, errors, refusals, tokensIn, tokensOut, costUsd,
        unpricedCalls, chargedUnits, durationMsSum, durationMsMax, answerCharsSum, answerCharsMax,
        answersOverBudget, actorsSeen, extra, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)
     ON CONFLICT(cut, grain, bucket, ownerGhii, actorGaii, appId, model, provider, surface,
                 outcome, coordinate, counterpartyGhii)
     DO UPDATE SET
       calls         = usage_rollup.calls + excluded.calls,
       errors        = usage_rollup.errors + excluded.errors,
       refusals      = usage_rollup.refusals + excluded.refusals,
       tokensIn      = usage_rollup.tokensIn + excluded.tokensIn,
       tokensOut     = usage_rollup.tokensOut + excluded.tokensOut,
       costUsd       = usage_rollup.costUsd + excluded.costUsd,
       unpricedCalls = usage_rollup.unpricedCalls + excluded.unpricedCalls,
       chargedUnits  = usage_rollup.chargedUnits + excluded.chargedUnits,
       durationMsSum = usage_rollup.durationMsSum + excluded.durationMsSum,
       durationMsMax = MAX(usage_rollup.durationMsMax, excluded.durationMsMax),
       answerCharsSum    = usage_rollup.answerCharsSum + excluded.answerCharsSum,
       answerCharsMax    = MAX(usage_rollup.answerCharsMax, excluded.answerCharsMax),
       answersOverBudget = usage_rollup.answersOverBudget + excluded.answersOverBudget,
       actorsSeen    = usage_rollup.actorsSeen + excluded.actorsSeen,
       updatedAt     = excluded.updatedAt`
  ).run(
    randomUUID(), key.cut, key.grain, key.bucket, key.ownerGhii, key.actorGaii, key.appId, key.model,
    key.provider, key.surface, key.outcome, key.coordinate, key.counterpartyGhii,
    metrics.calls, metrics.errors, metrics.refusals, metrics.tokensIn, metrics.tokensOut,
    metrics.costUsd, metrics.unpricedCalls, metrics.chargedUnits, metrics.durationMsSum,
    metrics.durationMsMax, metrics.answerCharsSum, metrics.answerCharsMax, metrics.answersOverBudget,
    metrics.actorsSeen, updatedAt,
  );
}

/**
 * The opens inside one person's APP_USE_CUT row for one app and day, moved to the unnamed row.
 * `opens` is that person's `call.owner.tool` row for the app's surface, whose coordinate is the app
 * id and whose numbers are the opens and nothing else. Clamped to what the row holds, so a history
 * the two cuts disagree about can lose a name but never go below zero. Returns 1 when a row moved.
 */
function moveOpensOutOfAppUse(db: Database.Database, opens: UsageRollupRow, updatedAt: string): number {
  const found = db.prepare(
    `SELECT * FROM usage_rollup WHERE cut = ? AND grain = 'day' AND bucket = ? AND ownerGhii = ?
       AND actorGaii = '' AND appId = ? AND model = '' AND provider = '' AND surface = ''
       AND outcome = '' AND coordinate = '' AND counterpartyGhii = ''`
  ).get(APP_USE_CUT, opens.bucket, opens.ownerGhii, opens.coordinate) as Row | undefined;
  if (!found) return 0;
  const use = toRollup(found);

  const moved = {} as Record<AddingMetric, number>;
  for (const m of ADDING_METRICS) moved[m] = Math.min(use[m], opens[m]);
  const left = ADDING_METRICS.map(m => use[m] - moved[m]);
  if (left.every(v => v === 0)) {
    db.prepare('DELETE FROM usage_rollup WHERE id = ?').run(use.id);
  } else {
    db.prepare(
      `UPDATE usage_rollup SET ${ADDING_METRICS.map(m => `${m} = ?`).join(', ')}, updatedAt = ? WHERE id = ?`
    ).run(...left, updatedAt, use.id);
  }
  addIntoRow(db, {
    cut: APP_USE_CUT, grain: 'day', bucket: use.bucket, ownerGhii: USAGE_FOLDED_VISITOR, actorGaii: '',
    appId: use.appId, model: '', provider: '', surface: '', outcome: '', coordinate: '', counterpartyGhii: '',
  }, { ...moved, durationMsMax: opens.durationMsMax, answerCharsMax: opens.answerCharsMax, actorsSeen: 1 }, updatedAt);
  return 1;
}

export function foldNamedAppVisits(
  db: Database.Database,
  args: { beforeDay: string; batch: number },
): UsageVisitFoldResult {
  const batch = Math.min(Math.max(args.batch, 1), 20_000);
  const beforeTs = `${args.beforeDay}T00:00:00.000Z`;

  // The raw rows keep the open and lose the account. The time goes to the start of its day: a
  // count per app per day is what the promise leaves, and a time to the millisecond beside the same
  // person's other calls would say who it was without the name.
  const foldRaw = (table: 'usage_calls' | 'usage_calls_archive'): number => db.transaction(() => {
    const ids = (db.prepare(`SELECT id FROM ${table} WHERE ${NAMED_OPEN} AND ts < ? ORDER BY ts ASC LIMIT ?`)
      .all(beforeTs, batch) as Array<{ id: string }>).map(r => r.id);
    if (!ids.length) return 0;
    const holes = ids.map(() => '?').join(',');
    db.prepare(
      `UPDATE ${table} SET ownerGhii = ?, actorGaii = ?, meta = '{}',
         ts = substr(ts, 1, 10) || 'T00:00:00.000Z' WHERE id IN (${holes})`
    ).run(USAGE_FOLDED_VISITOR, USAGE_FOLDED_VISITOR, ...ids);
    return ids.length;
  })();

  const foldRollups = db.transaction((): { rollupRows: number; appUseRows: number } => {
    const named = (db.prepare(
      `SELECT * FROM usage_rollup WHERE ${NAMED_OPEN} AND grain = 'day' AND bucket < ?
         AND cut IN (${VISIT_CUTS_SQL}) ORDER BY bucket ASC LIMIT ?`
    ).all(args.beforeDay, batch) as Row[]).map(toRollup);
    const updatedAt = new Date().toISOString();
    let appUseRows = 0;
    for (const r of named) {
      // The person's row that mixes this app's opens with its paid calls, BEFORE the row that says
      // how many opens there were is gone.
      if (r.cut === 'call.owner.tool' && r.coordinate) appUseRows += moveOpensOutOfAppUse(db, r, updatedAt);
      const metrics = {} as Record<AddingMetric, number>;
      for (const m of ADDING_METRICS) metrics[m] = r[m];
      addIntoRow(db, { ...r, ownerGhii: USAGE_FOLDED_VISITOR },
        { ...metrics, durationMsMax: r.durationMsMax, answerCharsMax: r.answerCharsMax, actorsSeen: 1 }, updatedAt);
      db.prepare('DELETE FROM usage_rollup WHERE id = ?').run(r.id);
    }
    return { rollupRows: named.length, appUseRows };
  });

  const hotRows = foldRaw('usage_calls');
  const archiveRows = foldRaw('usage_calls_archive');
  const { rollupRows, appUseRows } = foldRollups();
  return { hotRows, archiveRows, rollupRows, appUseRows };
}

// ── Layer 3 ──

export function getUsageCursor(db: Database.Database, stream: 'llm' | 'call'): UsageRollupCursor | null {
  const row = db.prepare('SELECT * FROM usage_rollup_state WHERE stream = ?').get(stream) as Row | undefined;
  if (!row) return null;
  return {
    stream,
    lastTs: (row.lastTs as string) ?? '',
    lastId: (row.lastId as string) ?? '',
    updatedAt: row.updatedAt as string,
  };
}

export function setUsageCursor(db: Database.Database, stream: 'llm' | 'call', lastTs: string, lastId: string): void {
  db.prepare(
    `INSERT INTO usage_rollup_state (stream, lastTs, lastId, updatedAt) VALUES (?, ?, ?, ?)
     ON CONFLICT(stream) DO UPDATE SET lastTs = excluded.lastTs, lastId = excluded.lastId,
       updatedAt = excluded.updatedAt`
  ).run(stream, lastTs, lastId, new Date().toISOString());
}

/**
 * Apply every delta and advance the cursor in ONE transaction. That is the whole exactly-once
 * guarantee: a crash before commit replays these rows, a crash after commit continues past them.
 * With `expected` it applies them only while the cursor still stands where they were read from, and
 * answers false otherwise.
 */
export function advanceUsageRollup(
  db: Database.Database,
  args: { stream: 'llm' | 'call'; deltas: UsageRollupDelta[]; lastTs: string; lastId: string; expected?: { lastTs: string; lastId: string } },
): boolean {
  const updatedAt = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO usage_rollup
       (id, cut, grain, bucket, ownerGhii, actorGaii, appId, model, provider, surface, outcome,
        coordinate, counterpartyGhii, calls, errors, refusals, tokensIn, tokensOut, costUsd,
        unpricedCalls, chargedUnits, durationMsSum, durationMsMax, answerCharsSum, answerCharsMax,
        answersOverBudget, actorsSeen, extra, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(cut, grain, bucket, ownerGhii, actorGaii, appId, model, provider, surface,
                 outcome, coordinate, counterpartyGhii)
     DO UPDATE SET
       calls         = usage_rollup.calls + excluded.calls,
       errors        = usage_rollup.errors + excluded.errors,
       refusals      = usage_rollup.refusals + excluded.refusals,
       tokensIn      = usage_rollup.tokensIn + excluded.tokensIn,
       tokensOut     = usage_rollup.tokensOut + excluded.tokensOut,
       costUsd       = usage_rollup.costUsd + excluded.costUsd,
       unpricedCalls = usage_rollup.unpricedCalls + excluded.unpricedCalls,
       chargedUnits  = usage_rollup.chargedUnits + excluded.chargedUnits,
       durationMsSum = usage_rollup.durationMsSum + excluded.durationMsSum,
       -- A maximum is not a sum. These two are the metrics that do not add.
       durationMsMax = MAX(usage_rollup.durationMsMax, excluded.durationMsMax),
       answerCharsSum    = usage_rollup.answerCharsSum + excluded.answerCharsSum,
       answerCharsMax    = MAX(usage_rollup.answerCharsMax, excluded.answerCharsMax),
       answersOverBudget = usage_rollup.answersOverBudget + excluded.answersOverBudget,
       actorsSeen    = usage_rollup.actorsSeen + excluded.actorsSeen,
       extra         = json_patch(usage_rollup.extra, excluded.extra),
       updatedAt     = excluded.updatedAt`
  );
  const cursor = db.prepare(
    `INSERT INTO usage_rollup_state (stream, lastTs, lastId, updatedAt) VALUES (?, ?, ?, ?)
     ON CONFLICT(stream) DO UPDATE SET lastTs = excluded.lastTs, lastId = excluded.lastId,
       updatedAt = excluded.updatedAt`
  );

  return db.transaction((): boolean => {
    if (args.expected) {
      const now = getUsageCursor(db, args.stream);
      if ((now?.lastTs ?? '') !== args.expected.lastTs || (now?.lastId ?? '') !== args.expected.lastId) return false;
    }
    for (const d of args.deltas) {
      upsert.run(
        randomUUID(), d.cut, d.grain, d.bucket, d.ownerGhii, d.actorGaii, d.appId, d.model,
        d.provider, d.surface, d.outcome, d.coordinate, d.counterpartyGhii,
        d.calls, d.errors, d.refusals, d.tokensIn, d.tokensOut, d.costUsd,
        d.unpricedCalls, d.chargedUnits, d.durationMsSum, d.durationMsMax,
        d.answerCharsSum ?? 0, d.answerCharsMax ?? 0, d.answersOverBudget ?? 0, d.actorsSeen,
        JSON.stringify(d.extra ?? {}), updatedAt,
      );
    }
    cursor.run(args.stream, args.lastTs, args.lastId, updatedAt);
    return true;
  // IMMEDIATE: the comparison and the write are one step for another process on the same file too.
  }).immediate();
}

export function queryUsageRollup(db: Database.Database, filter: UsageRollupFilter): UsageRollupRow[] {
  const clauses: string[] = ['cut = ?'];
  const params: unknown[] = [filter.cut];
  if (filter.grain) { clauses.push('grain = ?'); params.push(filter.grain); }
  if (filter.from) { clauses.push('bucket >= ?'); params.push(filter.from); }
  if (filter.to) { clauses.push('bucket <= ?'); params.push(filter.to); }
  if (filter.ownerGhii) { clauses.push('ownerGhii = ?'); params.push(filter.ownerGhii); }
  if (filter.appId) { clauses.push('appId = ?'); params.push(filter.appId); }
  // One bound parameter for the whole list, so its length never meets the limit on bound parameters.
  if (filter.appIds) { clauses.push('appId IN (SELECT value FROM json_each(?))'); params.push(JSON.stringify(filter.appIds)); }
  if (filter.actorGaii) { clauses.push('actorGaii = ?'); params.push(filter.actorGaii); }
  if (filter.counterpartyGhii) { clauses.push('counterpartyGhii = ?'); params.push(filter.counterpartyGhii); }
  const limit = Math.min(Math.max(filter.limit ?? USAGE_ROLLUP_READ_MAX, 1), USAGE_ROLLUP_READ_MAX);
  const rows = db.prepare(
    `SELECT * FROM usage_rollup WHERE ${clauses.join(' AND ')} ORDER BY bucket DESC LIMIT ?`
  ).all(...params, limit) as Row[];
  return rows.reverse().map(toRollup);
}

export function clearUsageRollupRange(
  db: Database.Database,
  args: { from?: string; to?: string; grain?: 'hour' | 'day' },
): number {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (args.grain) { clauses.push('grain = ?'); params.push(args.grain); }
  if (args.from) { clauses.push('bucket >= ?'); params.push(args.from); }
  if (args.to) { clauses.push('bucket <= ?'); params.push(args.to); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db.prepare(`DELETE FROM usage_rollup ${where}`).run(...params).changes;
}
