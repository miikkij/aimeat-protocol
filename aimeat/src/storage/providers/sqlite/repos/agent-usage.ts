/**
 * @file agent-usage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite implementation of the agent LLM usage ledger (LEDGER / TARGET-016):
 *   append-only usage events + upsert-incremented daily aggregates, plus owner-scoped reads.
 * @version-history
 *   v1.2.0 -- 2026-12-23 -- sumUsageEvents: an owner's events summed per run or per capability (security
 *     review portion 43, F-43e65d13fa).
 *   v1.2.0 -- 2026-12-23 -- The owner-scoped daily read gives a reported node-key call as `node`
 *     (reported-node-scope.ts; security review portion 49, F-a279cecaa2).
 *   v1.1.0 -- 2026-12-05 -- An event carries region and labelRank; summarizeUsageRegions groups a
 *     span's calls by provider and region (privacy proof).
 *   v1.0.0 -- 2026-07-10 -- Initial creation for LEDGER TARGET-016 substrate
 */

import type Database from 'better-sqlite3';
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

// ── Deserializers ──

function deserializeEvent(row: Record<string, unknown>): AgentUsageEvent {
  return {
    id: row.id as string,
    ts: row.ts as string,
    agentGaii: row.agentGaii as string,
    ownerGhii: row.ownerGhii as string,
    runId: (row.runId as string | null) ?? undefined,
    model: row.model as string,
    provider: row.provider as string,
    promptTokens: row.promptTokens as number,
    completionTokens: row.completionTokens as number,
    costUsd: row.costUsd === null || row.costUsd === undefined ? null : (row.costUsd as number),
    priceRef: (row.priceRef as string | null) ?? null,
    source: row.source as string,
    apiKeyScope: (row.apiKeyScope as 'own' | 'node'),
    organismId: (row.organismId as string | null) ?? undefined,
    workspaceId: (row.workspaceId as string | null) ?? undefined,
    capabilityId: (row.capabilityId as string | null) ?? undefined,
    consumerGhii: (row.consumerGhii as string | null) ?? undefined,
    provenanceId: (row.provenanceId as string | null) ?? undefined,
    appId: (row.appId as string) ?? '',
    surface: (row.surface as string) ?? '',
    region: (row.region as string) ?? '',
    labelRank: row.labelRank === null || row.labelRank === undefined ? null : Number(row.labelRank),
  };
}

function deserializeDaily(row: Record<string, unknown>): AgentUsageDailyRecord {
  return {
    date: row.date as string,
    agentGaii: row.agentGaii as string,
    ownerGhii: row.ownerGhii as string,
    apiKeyScope: row.apiKeyScope as string,
    model: row.model as string,
    provider: row.provider as string,
    organismId: (row.organismId as string) ?? '',
    workspaceId: (row.workspaceId as string) ?? '',
    promptTokens: row.promptTokens as number,
    completionTokens: row.completionTokens as number,
    costUsd: row.costUsd as number,
    calls: row.calls as number,
    unpricedCalls: row.unpricedCalls as number,
  };
}

// ── Writes ──

export function appendUsageEvent(db: Database.Database, e: AgentUsageEvent): void {
  db.prepare(
    `INSERT INTO agent_usage_event
       (id, ts, agentGaii, ownerGhii, runId, model, provider, promptTokens,
        completionTokens, costUsd, priceRef, source, apiKeyScope,
        organismId, workspaceId, capabilityId, consumerGhii, provenanceId, appId, surface,
        region, labelRank)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    e.id,
    e.ts,
    e.agentGaii,
    e.ownerGhii,
    e.runId ?? null,
    e.model,
    e.provider,
    e.promptTokens,
    e.completionTokens,
    e.costUsd,
    e.priceRef,
    e.source,
    e.apiKeyScope,
    e.organismId ?? null,
    e.workspaceId ?? null,
    e.capabilityId ?? null,
    e.consumerGhii ?? null,
    e.provenanceId ?? null,
    e.appId ?? '',
    e.surface ?? '',
    e.region ?? '',
    e.labelRank ?? null,
  );
}

/** A span's calls by provider, region and whether an agent reported them (privacy proof). */
export function summarizeUsageRegions(db: Database.Database, f: UsageRegionFilter): UsageRegionRow[] {
  const clauses = ['ts >= ?', 'ts < ?'];
  const params: unknown[] = [f.from, f.to];
  if (f.ownerGhii) { clauses.push('ownerGhii = ?'); params.push(f.ownerGhii); }
  const rows = db.prepare(
    `SELECT provider, model, region, (source = 'telemetry') AS reported, COUNT(*) AS calls,
            SUM(CASE WHEN labelRank IS NOT NULL AND labelRank >= ? THEN 1 ELSE 0 END) AS confidentialCalls,
            COUNT(DISTINCT ownerGhii) AS owners, MIN(ts) AS firstTs
     FROM agent_usage_event
     WHERE ${clauses.join(' AND ')}
     GROUP BY provider, model, region, (source = 'telemetry')
     ORDER BY calls DESC`
  ).all(f.confidentialRank, ...params) as Record<string, unknown>[];
  return rows.map(r => ({
    provider: r.provider as string, model: (r.model as string) ?? '', region: (r.region as string) ?? '', reported: Number(r.reported) === 1,
    calls: Number(r.calls), confidentialCalls: Number(r.confidentialCalls ?? 0), owners: Number(r.owners),
    firstTs: r.firstTs as string,
  }));
}

export function incrementUsageDaily(db: Database.Database, d: AgentUsageDailyRecord): void {
  db.prepare(
    `INSERT INTO agent_usage_daily
       (date, agentGaii, ownerGhii, apiKeyScope, model, provider, organismId, workspaceId,
        promptTokens, completionTokens, costUsd, calls, unpricedCalls)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(date, agentGaii, ownerGhii, apiKeyScope, model, provider, organismId, workspaceId)
     DO UPDATE SET
       promptTokens     = agent_usage_daily.promptTokens + excluded.promptTokens,
       completionTokens = agent_usage_daily.completionTokens + excluded.completionTokens,
       costUsd          = agent_usage_daily.costUsd + excluded.costUsd,
       calls            = agent_usage_daily.calls + excluded.calls,
       unpricedCalls    = agent_usage_daily.unpricedCalls + excluded.unpricedCalls`
  ).run(
    d.date,
    d.agentGaii,
    d.ownerGhii,
    d.apiKeyScope,
    d.model,
    d.provider,
    d.organismId,
    d.workspaceId,
    d.promptTokens,
    d.completionTokens,
    d.costUsd,
    d.calls,
    d.unpricedCalls,
  );
}

// ── Reads ──

export function queryUsageDaily(db: Database.Database, filter: UsageDailyFilter): AgentUsageDailyRecord[] {
  const clauses: string[] = ['ownerGhii = ?'];
  const params: unknown[] = [filter.ownerGhii];
  if (filter.agentGaii) { clauses.push('agentGaii = ?'); params.push(filter.agentGaii); }
  if (filter.organismId !== undefined) { clauses.push('organismId = ?'); params.push(filter.organismId); }
  if (filter.workspaceId !== undefined) { clauses.push('workspaceId = ?'); params.push(filter.workspaceId); }
  if (filter.from) { clauses.push('date >= ?'); params.push(filter.from); }
  if (filter.to) { clauses.push('date <= ?'); params.push(filter.to); }

  const rows = db.prepare(
    `SELECT * FROM agent_usage_daily
     WHERE ${clauses.join(' AND ')}
     ORDER BY date ASC`
  ).all(...params) as Record<string, unknown>[];
  return rows.map(deserializeDaily).map(asReported);
}

/**
 * OPERATOR-ONLY: daily aggregates across ALL owners in a date range — no ownerGhii clause.
 * The route must gate this on the operator role (see GET /v1/admin/ledger).
 */
export function queryUsageDailyAllOwners(db: Database.Database, filter: AdminUsageDailyFilter): AgentUsageDailyRecord[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.from) { clauses.push('date >= ?'); params.push(filter.from); }
  if (filter.to) { clauses.push('date <= ?'); params.push(filter.to); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

  const rows = db.prepare(
    `SELECT * FROM agent_usage_daily
     ${where}
     ORDER BY date ASC`
  ).all(...params) as Record<string, unknown>[];
  return rows.map(deserializeDaily);
}

/** The WHERE of an event filter and its parameters. */
function eventWhere(filter: UsageEventFilter): { where: string; params: unknown[] } {
  const clauses: string[] = ['ownerGhii = ?'];
  const params: unknown[] = [filter.ownerGhii];
  if (filter.agentGaii) { clauses.push('agentGaii = ?'); params.push(filter.agentGaii); }
  if (filter.runId) { clauses.push('runId = ?'); params.push(filter.runId); }
  if (filter.capabilityId) { clauses.push('capabilityId = ?'); params.push(filter.capabilityId); }
  if (filter.hasCapability) { clauses.push("capabilityId IS NOT NULL AND capabilityId != ''"); }
  if (filter.from) { clauses.push('ts >= ?'); params.push(filter.from); }
  if (filter.to) { clauses.push('ts <= ?'); params.push(filter.to); }
  return { where: clauses.join(' AND '), params };
}

export function listUsageEvents(db: Database.Database, filter: UsageEventFilter): AgentUsageEvent[] {
  const { where, params } = eventWhere(filter);
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 1000);

  const rows = db.prepare(
    `SELECT * FROM agent_usage_event
     WHERE ${where}
     ORDER BY ts DESC
     LIMIT ?`
  ).all(...params, limit) as Record<string, unknown>[];
  return rows.map(deserializeEvent);
}

export function sumUsageEvents(
  db: Database.Database, by: 'run' | 'capability', filter: UsageEventFilter,
): { groups: UsageEventGroup[]; groupCount: number; calls: number } {
  const { where, params } = eventWhere(filter);
  const key = by === 'run' ? 'runId' : 'capabilityId';
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 1000);
  // The window functions count over every group, before the LIMIT.
  const rows = db.prepare(
    `SELECT ${key} AS groupKey, COUNT(*) AS calls,
            SUM(promptTokens) AS promptTokens, SUM(completionTokens) AS completionTokens,
            COALESCE(SUM(costUsd), 0) AS costUsd, SUM(CASE WHEN costUsd IS NULL THEN 1 ELSE 0 END) AS unpricedCalls,
            json_group_array(DISTINCT model) AS models, json_group_array(DISTINCT agentGaii) AS producers,
            json_group_array(DISTINCT consumerGhii) AS consumers,
            MIN(ts) AS firstTs, MAX(ts) AS lastTs,
            COUNT(*) OVER () AS groupCount, SUM(COUNT(*)) OVER () AS allCalls
     FROM agent_usage_event
     WHERE ${where}
     GROUP BY ${key}
     ORDER BY ${by === 'run' ? 'lastTs DESC' : 'costUsd DESC, lastTs DESC'}
     LIMIT ?`
  ).all(...params, limit) as Record<string, unknown>[];
  const names = (v: unknown): string[] => (JSON.parse(v as string) as (string | null)[]).filter((n): n is string => !!n).sort();
  return {
    groups: rows.map(r => ({
      key: (r.groupKey as string | null) || null, calls: Number(r.calls),
      promptTokens: Number(r.promptTokens), completionTokens: Number(r.completionTokens),
      costUsd: Number(r.costUsd), unpricedCalls: Number(r.unpricedCalls),
      models: names(r.models), producers: names(r.producers), consumers: names(r.consumers),
      firstTs: r.firstTs as string, lastTs: r.lastTs as string,
    })),
    groupCount: Number(rows[0]?.groupCount ?? 0),
    calls: Number(rows[0]?.allCalls ?? 0),
  };
}
