/**
 * @file src/storage/providers/postgres-kysely/methods/agent-usage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent LLM usage ledger (LEDGER / TARGET-016) for the Postgres+Kysely backend:
 *   append-only per-call events (AgentUsageEvent, the billing-audit source of truth) plus the
 *   upsert-incremented daily rollup (AgentUsageDaily) the UI reads. Translated 1:1 from the Prisma
 *   implementation; the `incrementUsageDaily` upsert ADDS deltas onto the existing daily row on
 *   conflict (composite unique key), mirroring Prisma's `{ increment }` semantics. Both `ts` and
 *   `date` are plain string columns and pass through untouched.
 * @version-history
 *   2026-12-26 — incrementUsageDaily holds a full token counter at the column's largest value, so the
 *     day's cost and calls are still counted (security review portion 73, F-f83fcfa1df).
 *   v1.2.0 — 2026-12-23 — sumUsageEvents: an owner's events summed per run or per capability (security
 *     review portion 43, F-43e65d13fa).
 *   v1.2.0 — 2026-12-23 — The owner-scoped daily read gives a reported node-key call as `node`
 *     (reported-node-scope.ts; security review portion 49, F-a279cecaa2).
 *   v1.1.0 — 2026-12-05 — An event carries region and labelRank (migration 0149); summarizeUsageRegions
 *     groups a span's calls by provider and region (privacy proof).
 *   v1.0.0 — 2026-07-15 — Phase 5: agent-usage ledger on Postgres+Kysely.
 */
import { randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type {
  AgentUsageEvent,
  AgentUsageDailyRecord,
  UsageDailyFilter,
  UsageEventFilter,
  UsageEventGroup,
  AdminUsageDailyFilter,
  UsageRegionFilter,
  UsageRegionRow,
} from '../../../interface.js';
import { asReported } from '../../../reported-node-scope.js';
import type { AgentUsageDaily, AgentUsageEvent as AgentUsageEventRow } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { addedWithinInt4 } from '../helpers.js';

function toDaily(r: Selectable<AgentUsageDaily>): AgentUsageDailyRecord {
  return {
    date: r.date,
    agentGaii: r.agentGaii,
    ownerGhii: r.ownerGhii,
    apiKeyScope: r.apiKeyScope,
    model: r.model,
    provider: r.provider,
    organismId: r.organismId ?? '',
    workspaceId: r.workspaceId ?? '',
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    costUsd: r.costUsd,
    calls: r.calls,
    unpricedCalls: r.unpricedCalls,
  };
}

function toEvent(r: Selectable<AgentUsageEventRow>): AgentUsageEvent {
  return {
    id: r.id,
    ts: r.ts,
    agentGaii: r.agentGaii,
    ownerGhii: r.ownerGhii,
    runId: r.runId ?? undefined,
    model: r.model,
    provider: r.provider,
    promptTokens: r.promptTokens,
    completionTokens: r.completionTokens,
    costUsd: r.costUsd == null ? null : r.costUsd,
    priceRef: r.priceRef ?? null,
    source: r.source,
    apiKeyScope: r.apiKeyScope as 'own' | 'node',
    organismId: r.organismId ?? undefined,
    workspaceId: r.workspaceId ?? undefined,
    capabilityId: r.capabilityId ?? undefined,
    consumerGhii: r.consumerGhii ?? undefined,
    provenanceId: r.provenanceId ?? undefined,
    appId: r.appId ?? '',
    surface: r.surface ?? '',
    region: r.region ?? '',
    labelRank: r.labelRank == null ? null : Number(r.labelRank),
  };
}

export const agentUsageMethods = {
  async appendUsageEvent(this: PostgresKyselyStorage, event: AgentUsageEvent): Promise<void> {
    await this.db.insertInto('AgentUsageEvent').values({
      id: event.id,
      ts: event.ts,
      agentGaii: event.agentGaii,
      ownerGhii: event.ownerGhii,
      runId: event.runId ?? null,
      model: event.model,
      provider: event.provider,
      promptTokens: event.promptTokens,
      completionTokens: event.completionTokens,
      costUsd: event.costUsd,
      priceRef: event.priceRef,
      source: event.source,
      apiKeyScope: event.apiKeyScope,
      organismId: event.organismId ?? null,
      workspaceId: event.workspaceId ?? null,
      capabilityId: event.capabilityId ?? null,
      consumerGhii: event.consumerGhii ?? null,
      provenanceId: event.provenanceId ?? null,
      appId: event.appId ?? '',
      surface: event.surface ?? '',
      region: event.region ?? '',
      labelRank: event.labelRank ?? null,
    }).execute();
  },

  async summarizeUsageRegions(this: PostgresKyselyStorage, f: UsageRegionFilter): Promise<UsageRegionRow[]> {
    // Without ownerGhii this reads every owner's calls: the calling route gates on the operator role.
    const owner = f.ownerGhii ? sql`AND "ownerGhii" = ${f.ownerGhii}` : sql``;
    const res = await sql<{ provider: string; model: string; region: string; reported: boolean; calls: string; confidentialCalls: string; owners: string; firstTs: string }>`
      SELECT "provider", "model", "region", ("source" = 'telemetry') AS "reported", COUNT(*) AS "calls",
             SUM(CASE WHEN "labelRank" IS NOT NULL AND "labelRank" >= ${f.confidentialRank} THEN 1 ELSE 0 END) AS "confidentialCalls",
             COUNT(DISTINCT "ownerGhii") AS "owners", MIN("ts") AS "firstTs"
      FROM "AgentUsageEvent"
      WHERE "ts" >= ${f.from} AND "ts" < ${f.to} ${owner}
      GROUP BY "provider", "model", "region", ("source" = 'telemetry')
      ORDER BY COUNT(*) DESC
    `.execute(this.db);
    return res.rows.map(r => ({
      provider: r.provider, model: r.model ?? '', region: r.region ?? '', reported: r.reported === true,
      calls: Number(r.calls), confidentialCalls: Number(r.confidentialCalls ?? 0), owners: Number(r.owners), firstTs: r.firstTs,
    }));
  },

  async incrementUsageDaily(this: PostgresKyselyStorage, d: AgentUsageDailyRecord): Promise<void> {
    // Upsert-ADD: insert a fresh row, or on the composite-unique conflict accumulate the deltas
    // onto the existing row (mirrors Prisma `{ increment }`), never overwriting the running totals.
    await this.db.insertInto('AgentUsageDaily').values({
      id: randomUUID(),
      date: d.date,
      agentGaii: d.agentGaii,
      ownerGhii: d.ownerGhii,
      apiKeyScope: d.apiKeyScope,
      model: d.model,
      provider: d.provider,
      organismId: d.organismId,
      workspaceId: d.workspaceId,
      promptTokens: d.promptTokens,
      completionTokens: d.completionTokens,
      costUsd: d.costUsd,
      calls: d.calls,
      unpricedCalls: d.unpricedCalls,
    }).onConflict((oc) => oc
      .columns(['date', 'agentGaii', 'ownerGhii', 'apiKeyScope', 'model', 'provider', 'organismId', 'workspaceId'])
      .doUpdateSet({
        // The token columns are integers: a full one stays full, and the cost and the calls go on.
        promptTokens: addedWithinInt4('AgentUsageDaily.promptTokens', d.promptTokens),
        completionTokens: addedWithinInt4('AgentUsageDaily.completionTokens', d.completionTokens),
        costUsd: sql`"AgentUsageDaily"."costUsd" + ${d.costUsd}`,
        calls: sql`"AgentUsageDaily"."calls" + ${d.calls}`,
        unpricedCalls: sql`"AgentUsageDaily"."unpricedCalls" + ${d.unpricedCalls}`,
      })).execute();
  },

  async queryUsageDaily(this: PostgresKyselyStorage, filter: UsageDailyFilter): Promise<AgentUsageDailyRecord[]> {
    let q = this.db.selectFrom('AgentUsageDaily').selectAll().where('ownerGhii', '=', filter.ownerGhii);
    if (filter.agentGaii) q = q.where('agentGaii', '=', filter.agentGaii);
    if (filter.organismId !== undefined) q = q.where('organismId', '=', filter.organismId);
    if (filter.workspaceId !== undefined) q = q.where('workspaceId', '=', filter.workspaceId);
    if (filter.from) q = q.where('date', '>=', filter.from);
    if (filter.to) q = q.where('date', '<=', filter.to);
    const rows = await q.orderBy('date', 'asc').execute();
    return rows.map(toDaily).map(asReported);
  },

  async queryUsageDailyAllOwners(this: PostgresKyselyStorage, filter: AdminUsageDailyFilter): Promise<AgentUsageDailyRecord[]> {
    // OPERATOR-ONLY: no ownerGhii filter — the calling route gates on the operator role.
    let q = this.db.selectFrom('AgentUsageDaily').selectAll();
    if (filter.from) q = q.where('date', '>=', filter.from);
    if (filter.to) q = q.where('date', '<=', filter.to);
    const rows = await q.orderBy('date', 'asc').execute();
    return rows.map(toDaily);
  },

  async listUsageEvents(this: PostgresKyselyStorage, filter: UsageEventFilter): Promise<AgentUsageEvent[]> {
    let q = this.db.selectFrom('AgentUsageEvent').selectAll().where('ownerGhii', '=', filter.ownerGhii);
    if (filter.agentGaii) q = q.where('agentGaii', '=', filter.agentGaii);
    if (filter.runId) q = q.where('runId', '=', filter.runId);
    if (filter.capabilityId) q = q.where('capabilityId', '=', filter.capabilityId);
    if (filter.hasCapability) q = q.where('capabilityId', 'is not', null);
    if (filter.from) q = q.where('ts', '>=', filter.from);
    if (filter.to) q = q.where('ts', '<=', filter.to);
    const limit = Math.min(Math.max(filter.limit ?? 200, 1), 1000);
    const rows = await q.orderBy('ts', 'desc').limit(limit).execute();
    return rows.map(toEvent);
  },

  async sumUsageEvents(
    this: PostgresKyselyStorage, by: 'run' | 'capability', filter: UsageEventFilter,
  ): Promise<{ groups: UsageEventGroup[]; groupCount: number; calls: number }> {
    const where = [sql`"ownerGhii" = ${filter.ownerGhii}`];
    if (filter.agentGaii) where.push(sql`"agentGaii" = ${filter.agentGaii}`);
    if (filter.runId) where.push(sql`"runId" = ${filter.runId}`);
    if (filter.capabilityId) where.push(sql`"capabilityId" = ${filter.capabilityId}`);
    if (filter.hasCapability) where.push(sql`"capabilityId" IS NOT NULL AND "capabilityId" <> ''`);
    if (filter.from) where.push(sql`"ts" >= ${filter.from}`);
    if (filter.to) where.push(sql`"ts" <= ${filter.to}`);
    const key = sql.ref(by === 'run' ? 'runId' : 'capabilityId');
    const order = by === 'run' ? sql`MAX("ts") DESC` : sql`COALESCE(SUM("costUsd"), 0) DESC, MAX("ts") DESC`;
    const limit = Math.min(Math.max(filter.limit ?? 200, 1), 1000);
    // The window functions count over every group, before the LIMIT. Counts and sums come back as
    // strings (bigint, numeric); they fit a JS number.
    const res = await sql<{
      groupKey: string | null; calls: string; promptTokens: string; completionTokens: string; costUsd: number;
      unpricedCalls: string; models: string[]; producers: string[]; consumers: (string | null)[];
      firstTs: string; lastTs: string; groupCount: string; allCalls: string;
    }>`
      SELECT ${key} AS "groupKey", COUNT(*) AS "calls",
             SUM("promptTokens") AS "promptTokens", SUM("completionTokens") AS "completionTokens",
             COALESCE(SUM("costUsd"), 0) AS "costUsd", SUM(CASE WHEN "costUsd" IS NULL THEN 1 ELSE 0 END) AS "unpricedCalls",
             array_agg(DISTINCT "model") AS "models", array_agg(DISTINCT "agentGaii") AS "producers",
             array_agg(DISTINCT "consumerGhii") AS "consumers",
             MIN("ts") AS "firstTs", MAX("ts") AS "lastTs",
             COUNT(*) OVER () AS "groupCount", SUM(COUNT(*)) OVER () AS "allCalls"
      FROM "AgentUsageEvent"
      WHERE ${sql.join(where, sql` AND `)}
      GROUP BY ${key}
      ORDER BY ${order}
      LIMIT ${limit}
    `.execute(this.db);
    // Sorted here, so the order does not depend on the database's collation.
    const names = (v: (string | null)[]): string[] => v.filter((n): n is string => !!n).sort();
    return {
      groups: res.rows.map(r => ({
        key: r.groupKey || null, calls: Number(r.calls),
        promptTokens: Number(r.promptTokens), completionTokens: Number(r.completionTokens),
        costUsd: Number(r.costUsd), unpricedCalls: Number(r.unpricedCalls),
        models: names(r.models), producers: names(r.producers), consumers: names(r.consumers),
        firstTs: r.firstTs, lastTs: r.lastTs,
      })),
      groupCount: Number(res.rows[0]?.groupCount ?? 0),
      calls: Number(res.rows[0]?.allCalls ?? 0),
    };
  },
};
