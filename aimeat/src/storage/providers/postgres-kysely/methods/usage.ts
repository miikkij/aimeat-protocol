/**
 * @file src/storage/providers/postgres-kysely/methods/usage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres implementation of usage telemetry's three layers: the hot call stream, the
 *   archive sweep, and the discriminated serving rollup with its transactional fold.
 *   Design: docs/internal/telemetria/02-design.md
 *
 *   BIGINT ARRIVES AS A STRING. node-postgres returns int8 as text to avoid silent precision loss,
 *   so every metric read goes through `num()`. Reading them raw would put "42" where 42 belongs and
 *   turn a sum into concatenation, which is exactly the kind of defect a chart makes look plausible.
 * @structure
 *   - usageMethods.appendUsageCall / listUsageCalls / *ForFold
 *   - usageMethods.listOwnerUsageCalls / listOwnerUsageEvents (one account's rows, hot or archived)
 *   - usageMethods.archiveUsageRows
 *   - usageMethods.foldNamedAppVisits (+ addIntoRow, moveOpensOutOfAppUse)
 *   - usageMethods.getUsageCursor / setUsageCursor / advanceUsageRollup
 *   - usageMethods.queryUsageRollup / clearUsageRollupRange
 * @usage Object.assign(PostgresKyselyStorage.prototype, usageMethods) in ../index.ts
 * @version-history
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   2026-12-25 — queryUsageRollup answers the newest rows when there are more than its limit (security review, item E7).
 *   2026-12-24 — queryUsageRollup takes UsageRollupFilter.appIds.
 *   2026-12-23 — listFederationMoneyCalls: the calls between two servers metered in money, hot or archived, by (ts, id)
 *     pages, for the settlement's money statement (security review portion 47, F-996a1caa48).
 *   2026-12-23 — advanceUsageRollup locks the cursor and compares it with the one the rows were read
 *     from; archiveUsageRows can leave the rows no fold has counted (security review portion 49, F-7a422a1862).
 *   2026-12-16 — listUsageCalls and countUsageCalls take UsageCallFilter.mcpServerId (meta.serverId, or no
 *     server named), so a grant's call cap counts its own server's calls (security review portion 21, C3).
 *   2026-12-13 — listOwnerUsageCalls and listOwnerUsageEvents: one account's rows of the hot table or
 *     the archive by (ts, id) pages, for the account's data export.
 *   2026-11-24 — A call's answerChars, and the rollup's answerCharsSum, answerCharsMax and
 *     answersOverBudget (migration 0137).
 *   2026-10-15 — countUsageCalls: how many calls match, counted by the database, optionally under a
 *     coordinate prefix; the MCP grant call cap counted a list capped at 200 rows (feature-list audit 13).
 *   v1.1.0 — 2026-09-25 — foldNamedAppVisits: after thirteen months an app open keeps its count and
 *     loses the visitor's account, in the hot table, the archive and the rollups.
 *   v1.0.0 — 2026-08-14 — Initial: three-layer usage telemetry substrate.
 */
import { jsonText } from '../json-text.js';
import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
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
import type { DB } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';

/** int8 comes back as a string; anything unparseable is 0 rather than NaN reaching a chart. */
function num(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') { const n = Number(v); return Number.isFinite(n) ? n : 0; }
  return 0;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function numObj(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(obj(v))) out[k] = num(val);
  return out;
}

/**
 * UsageCallFilter.mcpServerId: the rows whose meta names this server, and the rows that name none
 * (written under the slug alone before 2026-12-16).
 */
function mcpServerMatch(serverId: string) {
  return sql<boolean>`("meta"->>'serverId' = ${serverId} OR "meta"->>'serverId' IS NULL)`;
}

function toCall(r: Record<string, unknown>): UsageCallRecord {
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
    meta: obj(r.meta),
  };
}

function toRollup(r: Record<string, unknown>): UsageRollupRow {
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

/** The LLM-ledger row shape the fold consumes. Kept local — the ledger's own mapper is private. */
function toEvent(r: Record<string, unknown>): AgentUsageEvent & { appId?: string; surface?: string } {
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
  };
}

// ── The thirteen-month visit fold ──

/**
 * "An app open that still names an account", written with literals: the partial indexes of
 * migration 0082 are used only when a query's own WHERE clause writes the same terms, and a bound
 * parameter would not. USAGE_FOLDED_VISITOR carries no quote character, which makes inlining it safe.
 */
const NAMED_OPEN = sql.raw(`"surface" = 'app' AND "ownerGhii" <> '' AND "ownerGhii" <> '${USAGE_FOLDED_VISITOR}'`);
const VISIT_CUTS = sql.raw(APP_VISIT_ROLLUP_CUTS.map(c => `'${c}'`).join(', '));

/** The metrics that add. The two maxima take the greater, and actorsSeen is set per fold. */
const ADDING_METRICS = [
  'calls', 'errors', 'refusals', 'tokensIn', 'tokensOut', 'costUsd', 'unpricedCalls',
  'chargedUnits', 'durationMsSum', 'answerCharsSum', 'answersOverBudget',
] as const;
type AddingMetric = typeof ADDING_METRICS[number];
type FoldMetrics = Record<AddingMetric, number> & { durationMsMax: number; answerCharsMax: number; actorsSeen: number };

function addingMetricsOf(r: UsageRollupRow): Record<AddingMetric, number> {
  const out = {} as Record<AddingMetric, number>;
  for (const m of ADDING_METRICS) out[m] = r[m];
  return out;
}

/**
 * Add `metrics` into the row with the given key, creating it if it is not there. `actorsSeen` is
 * the number of accounts folded into it, which on a folded row is exact: every named row it absorbs
 * was one person, because the account is part of the key it came from.
 */
async function addIntoRow(
  db: Kysely<DB>,
  key: Pick<UsageRollupRow, 'cut' | 'grain' | 'bucket'> & UsageRollupDims,
  m: FoldMetrics,
  updatedAt: string,
): Promise<void> {
  await db.insertInto('UsageRollup').values({
    id: randomUUID(),
    cut: key.cut, grain: key.grain, bucket: key.bucket,
    ownerGhii: key.ownerGhii, actorGaii: key.actorGaii, appId: key.appId,
    model: key.model, provider: key.provider, surface: key.surface,
    outcome: key.outcome, coordinate: key.coordinate, counterpartyGhii: key.counterpartyGhii,
    calls: m.calls, errors: m.errors, refusals: m.refusals,
    tokensIn: m.tokensIn, tokensOut: m.tokensOut, costUsd: m.costUsd,
    unpricedCalls: m.unpricedCalls, chargedUnits: m.chargedUnits,
    durationMsSum: m.durationMsSum, durationMsMax: m.durationMsMax,
    answerCharsSum: m.answerCharsSum, answerCharsMax: m.answerCharsMax,
    answersOverBudget: m.answersOverBudget,
    actorsSeen: m.actorsSeen,
    extra: '{}',
    updatedAt,
  }).onConflict(oc => oc
    .columns(['cut', 'grain', 'bucket', 'ownerGhii', 'actorGaii', 'appId', 'model',
              'provider', 'surface', 'outcome', 'coordinate', 'counterpartyGhii'])
    .doUpdateSet({
      calls: sql`"UsageRollup"."calls" + ${m.calls}`,
      errors: sql`"UsageRollup"."errors" + ${m.errors}`,
      refusals: sql`"UsageRollup"."refusals" + ${m.refusals}`,
      tokensIn: sql`"UsageRollup"."tokensIn" + ${m.tokensIn}`,
      tokensOut: sql`"UsageRollup"."tokensOut" + ${m.tokensOut}`,
      costUsd: sql`"UsageRollup"."costUsd" + ${m.costUsd}`,
      unpricedCalls: sql`"UsageRollup"."unpricedCalls" + ${m.unpricedCalls}`,
      chargedUnits: sql`"UsageRollup"."chargedUnits" + ${m.chargedUnits}`,
      durationMsSum: sql`"UsageRollup"."durationMsSum" + ${m.durationMsSum}`,
      durationMsMax: sql`GREATEST("UsageRollup"."durationMsMax", ${m.durationMsMax})`,
      answerCharsSum: sql`"UsageRollup"."answerCharsSum" + ${m.answerCharsSum}`,
      answerCharsMax: sql`GREATEST("UsageRollup"."answerCharsMax", ${m.answerCharsMax})`,
      answersOverBudget: sql`"UsageRollup"."answersOverBudget" + ${m.answersOverBudget}`,
      actorsSeen: sql`"UsageRollup"."actorsSeen" + ${m.actorsSeen}`,
      updatedAt,
    })).execute();
}

/**
 * The opens inside one person's APP_USE_CUT row for one app and day, moved to the unnamed row.
 * `opens` is that person's `call.owner.tool` row for the app's surface, whose coordinate is the app
 * id and whose numbers are the opens and nothing else. Clamped to what the row holds, so a history
 * the two cuts disagree about can lose a name but never go below zero. Returns 1 when a row moved.
 */
async function moveOpensOutOfAppUse(db: Kysely<DB>, opens: UsageRollupRow, updatedAt: string): Promise<number> {
  const found = await db.selectFrom('UsageRollup').selectAll()
    .where('cut', '=', APP_USE_CUT).where('grain', '=', 'day').where('bucket', '=', opens.bucket)
    .where('ownerGhii', '=', opens.ownerGhii).where('actorGaii', '=', '').where('appId', '=', opens.coordinate)
    .where('model', '=', '').where('provider', '=', '').where('surface', '=', '').where('outcome', '=', '')
    .where('coordinate', '=', '').where('counterpartyGhii', '=', '')
    .executeTakeFirst();
  if (!found) return 0;
  const use = toRollup(found as unknown as Record<string, unknown>);

  const moved = {} as Record<AddingMetric, number>;
  const left = {} as Record<AddingMetric, number>;
  for (const m of ADDING_METRICS) {
    moved[m] = Math.min(use[m], opens[m]);
    left[m] = use[m] - moved[m];
  }
  if (ADDING_METRICS.every(m => left[m] === 0)) {
    await db.deleteFrom('UsageRollup').where('id', '=', use.id).execute();
  } else {
    await db.updateTable('UsageRollup').set({ ...left, updatedAt }).where('id', '=', use.id).execute();
  }
  await addIntoRow(db, {
    cut: APP_USE_CUT, grain: 'day', bucket: use.bucket, ownerGhii: USAGE_FOLDED_VISITOR, actorGaii: '',
    appId: use.appId, model: '', provider: '', surface: '', outcome: '', coordinate: '', counterpartyGhii: '',
  }, { ...moved, durationMsMax: opens.durationMsMax, answerCharsMax: opens.answerCharsMax, actorsSeen: 1 }, updatedAt);
  return 1;
}

export const usageMethods = {
  // ── Layer 1 ──

  async appendUsageCall(this: PostgresKyselyStorage, rows: UsageCallRecord[]): Promise<void> {
    if (!rows.length) return;
    await this.db.insertInto('UsageCall').values(rows.map(r => ({
      id: r.id, ts: r.ts, ownerGhii: r.ownerGhii,
      actorGaii: r.actorGaii, actorKind: r.actorKind, surface: r.surface,
      coordinate: r.coordinate, appId: r.appId, counterpartyGhii: r.counterpartyGhii,
      outcome: r.outcome, reason: r.reason, durationMs: r.durationMs,
      chargedUnits: r.chargedUnits, unit: r.unit, currency: r.currency,
      entitlementId: r.entitlementId, runId: r.runId,
      meta: jsonText(r.meta),
      answerChars: r.answerChars ?? 0,
    }))).execute();
  },

  async listUsageCalls(this: PostgresKyselyStorage, filter: UsageCallFilter): Promise<UsageCallRecord[]> {
    // NOT owner-scoped unless the filter says so: the route gates this on the operator role and
    // records its own inspection (design: the audit rule).
    let q = this.db.selectFrom('UsageCall').selectAll();
    if (filter.ownerGhii) q = q.where('ownerGhii', '=', filter.ownerGhii);
    if (filter.actorGaii) q = q.where('actorGaii', '=', filter.actorGaii);
    if (filter.surface) q = q.where('surface', '=', filter.surface);
    if (filter.appId) q = q.where('appId', '=', filter.appId);
    if (filter.outcome) q = q.where('outcome', '=', filter.outcome);
    if (filter.from) q = q.where('ts', '>=', filter.from);
    if (filter.to) q = q.where('ts', '<=', filter.to);
    if (filter.mcpServerId) q = q.where(mcpServerMatch(filter.mcpServerId));
    const limit = Math.min(Math.max(filter.limit ?? 200, 1), 2000);
    const rows = await q.orderBy('ts', 'desc').limit(limit).execute();
    return rows.map(r => toCall(r as unknown as Record<string, unknown>));
  },

  async countUsageCalls(this: PostgresKyselyStorage, filter: UsageCallFilter, coordinatePrefix?: string): Promise<number> {
    // Counted by the database rather than over a capped list (feature-list audit 13).
    let q = this.db.selectFrom('UsageCall').select(sql<string>`count(*)`.as('n'));
    if (filter.ownerGhii) q = q.where('ownerGhii', '=', filter.ownerGhii);
    if (filter.actorGaii) q = q.where('actorGaii', '=', filter.actorGaii);
    if (filter.surface) q = q.where('surface', '=', filter.surface);
    if (filter.appId) q = q.where('appId', '=', filter.appId);
    if (filter.outcome) q = q.where('outcome', '=', filter.outcome);
    if (filter.from) q = q.where('ts', '>=', filter.from);
    if (filter.to) q = q.where('ts', '<=', filter.to);
    // left() rather than LIKE, so a '_' or '%' in the prefix is not a wildcard.
    if (coordinatePrefix) q = q.where(sql<boolean>`left("coordinate", ${coordinatePrefix.length}) = ${coordinatePrefix}`);
    if (filter.mcpServerId) q = q.where(mcpServerMatch(filter.mcpServerId));
    const row = await q.executeTakeFirst();
    return Number(row?.n ?? 0);
  },

  async listUsageCallsForFold(this: PostgresKyselyStorage, c: UsageFoldCursor): Promise<UsageCallRecord[]> {
    // Strictly AFTER (lastTs, lastId) in the stream's total order. A row-value comparison, so the
    // second field only decides ties — the plain `ts > x OR (ts = x AND id > y)` written out.
    const rows = await this.db.selectFrom('UsageCall').selectAll()
      .where(sql<boolean>`("ts", "id") > (${c.lastTs}, ${c.lastId})`)
      .orderBy('ts', 'asc').orderBy('id', 'asc')
      .limit(Math.min(Math.max(c.limit, 1), 20_000))
      .execute();
    return rows.map(r => toCall(r as unknown as Record<string, unknown>));
  },

  async listUsageEventsForFold(this: PostgresKyselyStorage, c: UsageFoldCursor): Promise<AgentUsageEvent[]> {
    const rows = await this.db.selectFrom('AgentUsageEvent').selectAll()
      .where(sql<boolean>`("ts", "id") > (${c.lastTs}, ${c.lastId})`)
      .orderBy('ts', 'asc').orderBy('id', 'asc')
      .limit(Math.min(Math.max(c.limit, 1), 20_000))
      .execute();
    return rows.map(r => toEvent(r as unknown as Record<string, unknown>));
  },

  // One account's raw rows, hot or archived, by (ts, id) pages: its data export reads every call and
  // AI usage event the erasure deletes. The table is one of two names per kind, never caller text.
  async listOwnerUsageCalls(this: PostgresKyselyStorage, q: OwnerUsagePage): Promise<UsageCallRecord[]> {
    let s = this.db.selectFrom(q.archive ? 'UsageCallArchive' : 'UsageCall').selectAll().where('ownerGhii', '=', q.ownerGhii);
    if (q.after) s = s.where(sql<boolean>`("ts", "id") > (${q.after.ts}, ${q.after.id})`);
    const rows = await s.orderBy('ts', 'asc').orderBy('id', 'asc').limit(Math.min(Math.max(q.limit, 1), 2000)).execute();
    return rows.map(r => toCall(r as unknown as Record<string, unknown>));
  },

  async listOwnerUsageEvents(this: PostgresKyselyStorage, q: OwnerUsagePage): Promise<AgentUsageEvent[]> {
    let s = this.db.selectFrom(q.archive ? 'AgentUsageEventArchive' : 'AgentUsageEvent').selectAll().where('ownerGhii', '=', q.ownerGhii);
    if (q.after) s = s.where(sql<boolean>`("ts", "id") > (${q.after.ts}, ${q.after.id})`);
    const rows = await s.orderBy('ts', 'asc').orderBy('id', 'asc').limit(Math.min(Math.max(q.limit, 1), 2000)).execute();
    return rows.map(r => toEvent(r as unknown as Record<string, unknown>));
  },

  async listFederationMoneyCalls(this: PostgresKyselyStorage, q: FederationMoneyPage): Promise<UsageCallRecord[]> {
    let s = this.db.selectFrom(q.archive ? 'UsageCallArchive' : 'UsageCall').selectAll()
      .where('ts', '>=', q.from).where('ts', '<', q.to)
      .where('surface', '=', 'federation').where('unit', '=', 'money').where('chargedUnits', '>', 0 as never);
    const end = q.node ? `@${q.node}` : '';
    // right() rather than LIKE, so a '_' or '%' in a node id is not a wildcard.
    if (end) s = s.where(sql<boolean>`right("coordinate", ${end.length}) = ${end}`);
    if (q.after) s = s.where(sql<boolean>`("ts", "id") > (${q.after.ts}, ${q.after.id})`);
    const rows = await s.orderBy('ts', 'asc').orderBy('id', 'asc').limit(Math.min(Math.max(q.limit, 1), 2000)).execute();
    return rows.map(r => toCall(r as unknown as Record<string, unknown>));
  },

  // ── Layer 2 ──

  async archiveUsageRows(
    this: PostgresKyselyStorage,
    args: { before: string; pruneHourBefore: string; batch: number; countedOnly?: boolean },
  ): Promise<UsageArchiveResult> {
    const batch = Math.min(Math.max(args.batch, 1), 20_000);
    // The rows the rollup has counted: at or before the stream's fold cursor.
    const countedBy = (stream: 'llm' | 'call', table: 'UsageCall' | 'AgentUsageEvent') => sql<boolean>`EXISTS (
      SELECT 1 FROM "UsageRollupState" s WHERE s."stream" = ${stream}
        AND (${sql.ref(`${table}.ts`)} < s."lastTs"
          OR (${sql.ref(`${table}.ts`)} = s."lastTs" AND ${sql.ref(`${table}.id`)} <= s."lastId")))`;
    const archivedAt = new Date().toISOString();

    // INSERT … SELECT then DELETE, per table, inside one transaction each: a crash between the two
    // halves must not leave a row in both places or in neither. `ON CONFLICT DO NOTHING` makes a
    // replayed batch idempotent (the id is the archive's primary key too).
    //
    // COLUMNS ARE NAMED, not `SELECT *`. A positional copy works until someone ALTERs the hot table,
    // and then it either fails loudly or, if the new column happens to type-match, writes values
    // into the wrong columns of a table nobody looks at.
    const usageCalls = await this.transaction(async () => {
      const picked = await this.db.selectFrom('UsageCall').select('id')
        .where('ts', '<', args.before).$if(args.countedOnly === true, q => q.where(countedBy('call', 'UsageCall')))
        .orderBy('ts', 'asc').limit(batch).execute();
      const ids = picked.map(p => p.id);
      if (!ids.length) return 0;
      await sql`
        INSERT INTO "UsageCallArchive" (
          "id","ts","ownerGhii","actorGaii","actorKind","surface","coordinate","appId",
          "counterpartyGhii","outcome","reason","durationMs","chargedUnits","unit","currency",
          "entitlementId","runId","meta","answerChars","archivedAt")
        SELECT
          "id","ts","ownerGhii","actorGaii","actorKind","surface","coordinate","appId",
          "counterpartyGhii","outcome","reason","durationMs","chargedUnits","unit","currency",
          "entitlementId","runId","meta","answerChars", ${archivedAt}
        FROM "UsageCall" WHERE "id" = ANY(${ids})
        ON CONFLICT ("id") DO NOTHING
      `.execute(this.db);
      await this.db.deleteFrom('UsageCall').where('id', 'in', ids).execute();
      return ids.length;
    });

    const usageEvents = await this.transaction(async () => {
      const picked = await this.db.selectFrom('AgentUsageEvent').select('id')
        .where('ts', '<', args.before).$if(args.countedOnly === true, q => q.where(countedBy('llm', 'AgentUsageEvent')))
        .orderBy('ts', 'asc').limit(batch).execute();
      const ids = picked.map(p => p.id);
      if (!ids.length) return 0;
      await sql`
        INSERT INTO "AgentUsageEventArchive" (
          "id","ts","agentGaii","ownerGhii","runId","model","provider","promptTokens",
          "completionTokens","costUsd","priceRef","source","apiKeyScope","organismId",
          "workspaceId","capabilityId","consumerGhii","provenanceId","appId","surface","region","labelRank","archivedAt")
        SELECT
          "id","ts","agentGaii","ownerGhii","runId","model","provider","promptTokens",
          "completionTokens","costUsd","priceRef","source","apiKeyScope","organismId",
          "workspaceId","capabilityId","consumerGhii","provenanceId","appId","surface","region","labelRank", ${archivedAt}
        FROM "AgentUsageEvent" WHERE "id" = ANY(${ids})
        ON CONFLICT ("id") DO NOTHING
      `.execute(this.db);
      await this.db.deleteFrom('AgentUsageEvent').where('id', 'in', ids).execute();
      return ids.length;
    });

    // Hour-grain rollups are the live-dashboard resolution and are not kept: the day grain carries
    // the history. Deleted rather than archived — it is derived data, rebuildable from raw.
    const pruned = await this.db.deleteFrom('UsageRollup')
      .where('grain', '=', 'hour').where('bucket', '<', args.pruneHourBefore)
      .executeTakeFirst();

    return { usageCalls, usageEvents, hourRollupsPruned: Number(pruned?.numDeletedRows ?? 0) };
  },

  async pruneUsageArchive(
    this: PostgresKyselyStorage, before: string,
  ): Promise<{ usageCalls: number; usageEvents: number }> {
    const calls = await this.db.deleteFrom('UsageCallArchive').where('ts', '<', before).executeTakeFirst();
    const events = await this.db.deleteFrom('AgentUsageEventArchive').where('ts', '<', before).executeTakeFirst();
    return {
      usageCalls: Number(calls?.numDeletedRows ?? 0),
      usageEvents: Number(events?.numDeletedRows ?? 0),
    };
  },

  async foldNamedAppVisits(
    this: PostgresKyselyStorage,
    args: { beforeDay: string; batch: number },
  ): Promise<UsageVisitFoldResult> {
    const batch = Math.min(Math.max(args.batch, 1), 20_000);
    const beforeTs = `${args.beforeDay}T00:00:00.000Z`;

    // The raw rows keep the open and lose the account. The time goes to the start of its day: a
    // count per app per day is what the promise leaves, and a time to the millisecond beside the
    // same person's other calls would say who it was without the name.
    const foldRaw = (table: 'UsageCall' | 'UsageCallArchive'): Promise<number> => this.transaction(async () => {
      const picked = await sql<{ id: string }>`
        SELECT "id" FROM ${sql.table(table)} WHERE ${NAMED_OPEN} AND "ts" < ${beforeTs}
        ORDER BY "ts" ASC LIMIT ${batch}
      `.execute(this.db);
      const ids = picked.rows.map(r => r.id);
      if (!ids.length) return 0;
      await sql`
        UPDATE ${sql.table(table)}
        SET "ownerGhii" = ${USAGE_FOLDED_VISITOR}, "actorGaii" = ${USAGE_FOLDED_VISITOR}, "meta" = '{}'::jsonb,
            "ts" = substr("ts", 1, 10) || 'T00:00:00.000Z'
        WHERE "id" = ANY(${ids})
      `.execute(this.db);
      return ids.length;
    });

    const hotRows = await foldRaw('UsageCall');
    const archiveRows = await foldRaw('UsageCallArchive');

    const { rollupRows, appUseRows } = await this.transaction(async () => {
      const picked = await sql<Record<string, unknown>>`
        SELECT * FROM "UsageRollup" WHERE ${NAMED_OPEN} AND "grain" = 'day' AND "bucket" < ${args.beforeDay}
          AND "cut" IN (${VISIT_CUTS}) ORDER BY "bucket" ASC LIMIT ${batch}
      `.execute(this.db);
      const named = picked.rows.map(toRollup);
      const updatedAt = new Date().toISOString();
      let moved = 0;
      for (const r of named) {
        // The person's row that mixes this app's opens with its paid calls, BEFORE the row that says
        // how many opens there were is gone.
        if (r.cut === 'call.owner.tool' && r.coordinate) moved += await moveOpensOutOfAppUse(this.db, r, updatedAt);
        await addIntoRow(this.db, { ...r, ownerGhii: USAGE_FOLDED_VISITOR },
          { ...addingMetricsOf(r), durationMsMax: r.durationMsMax, answerCharsMax: r.answerCharsMax, actorsSeen: 1 }, updatedAt);
        await this.db.deleteFrom('UsageRollup').where('id', '=', r.id).execute();
      }
      return { rollupRows: named.length, appUseRows: moved };
    });

    return { hotRows, archiveRows, rollupRows, appUseRows };
  },

  // ── Layer 3 ──

  async getUsageCursor(this: PostgresKyselyStorage, stream: 'llm' | 'call'): Promise<UsageRollupCursor | null> {
    const row = await this.db.selectFrom('UsageRollupState').selectAll()
      .where('stream', '=', stream).executeTakeFirst();
    if (!row) return null;
    return { stream, lastTs: row.lastTs, lastId: row.lastId, updatedAt: row.updatedAt };
  },

  async setUsageCursor(this: PostgresKyselyStorage, stream: 'llm' | 'call', lastTs: string, lastId: string): Promise<void> {
    const updatedAt = new Date().toISOString();
    await this.db.insertInto('UsageRollupState')
      .values({ stream, lastTs, lastId, updatedAt })
      .onConflict(oc => oc.column('stream').doUpdateSet({ lastTs, lastId, updatedAt }))
      .execute();
  },

  async advanceUsageRollup(
    this: PostgresKyselyStorage,
    args: { stream: 'llm' | 'call'; deltas: UsageRollupDelta[]; lastTs: string; lastId: string; expected?: { lastTs: string; lastId: string } },
  ): Promise<boolean> {
    const updatedAt = new Date().toISOString();
    // ONE transaction, and that is the whole exactly-once guarantee. A crash before commit replays
    // these rows; a crash after commit continues past them. Split the two halves and one of those
    // outcomes becomes a double count.
    return this.transaction(async () => {
      if (args.expected) {
        // The cursor row is locked before it is compared, so a second fold waits here and then reads
        // the cursor the first one wrote. A stream with no cursor yet gets an empty row to lock.
        await this.db.insertInto('UsageRollupState')
          .values({ stream: args.stream, lastTs: '', lastId: '', updatedAt })
          .onConflict(oc => oc.column('stream').doNothing()).execute();
        const now = await this.db.selectFrom('UsageRollupState').select(['lastTs', 'lastId'])
          .where('stream', '=', args.stream).forUpdate().executeTakeFirst();
        if ((now?.lastTs ?? '') !== args.expected.lastTs || (now?.lastId ?? '') !== args.expected.lastId) return false;
      }
      for (const d of args.deltas) {
        await this.db.insertInto('UsageRollup').values({
          id: randomUUID(),
          cut: d.cut, grain: d.grain, bucket: d.bucket,
          ownerGhii: d.ownerGhii, actorGaii: d.actorGaii, appId: d.appId,
          model: d.model, provider: d.provider, surface: d.surface,
          outcome: d.outcome, coordinate: d.coordinate, counterpartyGhii: d.counterpartyGhii,
          calls: d.calls, errors: d.errors, refusals: d.refusals,
          tokensIn: d.tokensIn, tokensOut: d.tokensOut, costUsd: d.costUsd,
          unpricedCalls: d.unpricedCalls, chargedUnits: d.chargedUnits,
          durationMsSum: d.durationMsSum, durationMsMax: d.durationMsMax,
          answerCharsSum: d.answerCharsSum ?? 0, answerCharsMax: d.answerCharsMax ?? 0,
          answersOverBudget: d.answersOverBudget ?? 0,
          actorsSeen: d.actorsSeen,
          extra: jsonText(d.extra ?? {}),
          updatedAt,
        }).onConflict(oc => oc
          .columns(['cut', 'grain', 'bucket', 'ownerGhii', 'actorGaii', 'appId', 'model',
                    'provider', 'surface', 'outcome', 'coordinate', 'counterpartyGhii'])
          .doUpdateSet({
            calls: sql`"UsageRollup"."calls" + ${d.calls}`,
            errors: sql`"UsageRollup"."errors" + ${d.errors}`,
            refusals: sql`"UsageRollup"."refusals" + ${d.refusals}`,
            tokensIn: sql`"UsageRollup"."tokensIn" + ${d.tokensIn}`,
            tokensOut: sql`"UsageRollup"."tokensOut" + ${d.tokensOut}`,
            costUsd: sql`"UsageRollup"."costUsd" + ${d.costUsd}`,
            unpricedCalls: sql`"UsageRollup"."unpricedCalls" + ${d.unpricedCalls}`,
            chargedUnits: sql`"UsageRollup"."chargedUnits" + ${d.chargedUnits}`,
            durationMsSum: sql`"UsageRollup"."durationMsSum" + ${d.durationMsSum}`,
            // A maximum is not a sum. These two are the metrics that do not add.
            durationMsMax: sql`GREATEST("UsageRollup"."durationMsMax", ${d.durationMsMax})`,
            answerCharsSum: sql`"UsageRollup"."answerCharsSum" + ${d.answerCharsSum ?? 0}`,
            answerCharsMax: sql`GREATEST("UsageRollup"."answerCharsMax", ${d.answerCharsMax ?? 0})`,
            answersOverBudget: sql`"UsageRollup"."answersOverBudget" + ${d.answersOverBudget ?? 0}`,
            actorsSeen: sql`"UsageRollup"."actorsSeen" + ${d.actorsSeen}`,
            extra: sql`"UsageRollup"."extra" || ${jsonText(d.extra ?? {})}::jsonb`,
            updatedAt,
          })).execute();
      }
      await this.db.insertInto('UsageRollupState')
        .values({ stream: args.stream, lastTs: args.lastTs, lastId: args.lastId, updatedAt })
        .onConflict(oc => oc.column('stream')
          .doUpdateSet({ lastTs: args.lastTs, lastId: args.lastId, updatedAt }))
        .execute();
      return true;
    });
  },

  async queryUsageRollup(this: PostgresKyselyStorage, filter: UsageRollupFilter): Promise<UsageRollupRow[]> {
    let q = this.db.selectFrom('UsageRollup').selectAll().where('cut', '=', filter.cut);
    if (filter.grain) q = q.where('grain', '=', filter.grain);
    if (filter.from) q = q.where('bucket', '>=', filter.from);
    if (filter.to) q = q.where('bucket', '<=', filter.to);
    if (filter.ownerGhii) q = q.where('ownerGhii', '=', filter.ownerGhii);
    if (filter.appId) q = q.where('appId', '=', filter.appId);
    // One array parameter for the whole list; an empty one matches nothing.
    if (filter.appIds) { const ids = filter.appIds; q = q.where(sql<boolean>`"appId" = ANY(${ids}::text[])`); }
    if (filter.actorGaii) q = q.where('actorGaii', '=', filter.actorGaii);
    if (filter.counterpartyGhii) q = q.where('counterpartyGhii', '=', filter.counterpartyGhii);
    const limit = Math.min(Math.max(filter.limit ?? USAGE_ROLLUP_READ_MAX, 1), USAGE_ROLLUP_READ_MAX);
    const rows = await q.orderBy('bucket', 'desc').limit(limit).execute();
    return rows.reverse().map(r => toRollup(r as unknown as Record<string, unknown>));
  },

  async clearUsageRollupRange(
    this: PostgresKyselyStorage,
    args: { from?: string; to?: string; grain?: 'hour' | 'day' },
  ): Promise<number> {
    let q = this.db.deleteFrom('UsageRollup');
    if (args.grain) q = q.where('grain', '=', args.grain);
    if (args.from) q = q.where('bucket', '>=', args.from);
    if (args.to) q = q.where('bucket', '<=', args.to);
    const res = await q.executeTakeFirst();
    return Number(res?.numDeletedRows ?? 0);
  },
};
