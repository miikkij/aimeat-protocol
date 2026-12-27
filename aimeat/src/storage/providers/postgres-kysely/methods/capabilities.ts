/**
 * @file src/storage/providers/postgres-kysely/methods/capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Capability domain for the Postgres+Kysely backend (Capability / CapabilityLog): agent
 *   capability CRUD, listing/filtering with pagination, invocation stats, execution logs, operator
 *   overrides, and trust/vouch tracking. `stats`, `trust`, `operatorOverride` (and the schema/exports/
 *   cost/examples/tags JSON columns) are stored as JSONB, so the increment/trust mutators are
 *   read-modify-write on the JSON blob — identical semantics to the Prisma (Mongo/PG) implementation.
 * @version-history
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-27 — listCapabilities: leaveOutWithheld (consumer accounts phase 5).
 *   2026-12-25 — ofAccount is exported: the extension instances of an account are read by it too.
 *   2026-12-22 — An account's calls and vouches are listed and removed, old log rows are removed by age,
 *     and a source ref two rows name answers the node's own row first; the statistics keep whose
 *     words the last error text is (security review portion 33).
 *   2026-12-23 — listCapabilities: ownerSideOf lists what the person and their agents registered.
 *   2026-12-16 — listCapabilities: alsoVisibilities opens active entries of the network words a caller reaches (federation phase C.2), and networkVisible lists only entries for a network (C.3).
 *   v1.3.0 — 2026-11-13 — updateCapability writes named columns only, the set the SQLite provider
 *     writes. It passed every key of `updates` to set(), so a key was used as a column name.
 *   2026-11-08 — publicOrOwner lists another owner's entry only when it is public AND active: a draft,
 *     an entry waiting for review and a rejected one were listed to every signed-in account.
 *   2026-11-04 — getCapabilitiesBySourceRefs: many source refs in one read (codebase analysis
 *     2026-11-03, item C7).
 *   v1.2.0 — 2026-10-13 — A stored `cost.morsels` reads as `cost.toll_morsels` (utils/toll-name.ts;
 *     decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 *   v1.1.0 — 2026-09-09 — deleteCapabilityLogsBefore and setCapabilityTrust deleted: no caller.
 *   v1.0.0 — 2026-07-15 — Phase 5: capability layer on Postgres+Kysely.
 */
import { randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { CapabilityRecord, CapabilityLogEntry, CapabilityOverride, CapabilityTrust, CapabilityFilter } from '../../../interface.js';
import type { CapabilityVouchEntry } from '../../../repositories/capability.repository.js';
import type { Capability, CapabilityLog } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb, dbError } from '../helpers.js';
import { tollNameOnRead } from '../../../../utils/toll-name.js';
import { withheldCapabilitySources, withheldForSql } from '../../../withheld-state.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

const DEFAULT_TRUST: CapabilityTrust = { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null };
const DEFAULT_STATS: CapabilityRecord['stats'] = { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null };

function toCapability(r: Selectable<Capability>): CapabilityRecord {
  return {
    id: r.id,
    name: r.name,
    summary: r.summary ?? '',
    ownerGhii: r.ownerGhii,
    visibility: (r.visibility ?? 'private') as CapabilityRecord['visibility'],
    scope: 'local',
    status: (r.status ?? 'draft') as CapabilityRecord['status'],
    rejectionReason: r.rejectionReason ?? null,
    deprecationMessage: r.deprecationMessage ?? null,
    replacedBy: r.replacedBy ?? null,
    source: { type: r.sourceType as CapabilityRecord['source']['type'], ref: r.sourceRef, version: r.sourceVersion ?? '' },
    authRequired: (r.authRequired ?? 'registered') as CapabilityRecord['authRequired'],
    callable: r.callable ?? false,
    inputSchema: (r.inputSchema ?? null) as CapabilityRecord['inputSchema'],
    outputSchema: (r.outputSchema ?? null) as CapabilityRecord['outputSchema'],
    exports: (r.exports ?? null) as CapabilityRecord['exports'],
    usage: r.usage ?? '',
    whenToUse: r.whenToUse ?? '',
    whenNotToUse: r.whenNotToUse ?? '',
    examples: (r.examples ?? []) as CapabilityRecord['examples'],
    dependencies: (r.dependencies ?? []) as unknown as CapabilityRecord['dependencies'],
    schemaHash: r.schemaHash ?? '',
    webhookUrl: r.webhookUrl ?? null,
    // A row stored before 4.0.0 names the pacing amount `morsels`; it reads as toll_morsels.
    cost: tollNameOnRead(r.cost ?? null, 'morsels') as CapabilityRecord['cost'],
    trustRequired: r.trustRequired ?? null,
    trust: (r.trust ?? DEFAULT_TRUST) as CapabilityRecord['trust'],
    redactedFields: (r.redactedFields ?? []) as CapabilityRecord['redactedFields'],
    operatorOverride: (r.operatorOverride ?? null) as CapabilityRecord['operatorOverride'],
    stats: (r.stats ?? DEFAULT_STATS) as CapabilityRecord['stats'],
    tags: (r.tags ?? []) as CapabilityRecord['tags'],
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
}

/** Which row a source ref answers when two rows name it: the node's own (id = ref), then the oldest. */
const REF_ROW_FIRST = sql`CASE WHEN "id" = "sourceRef" THEN 0 ELSE 1 END`;

/** The rows whose identity column names the account `ghii` or an identity under it (`<name>#<ghii>`). */
export const ofAccount = (column: 'callerGhii' | 'userGhii' | 'ownerGhii' | 'createdBy', ghii: string) => {
  const under = `#${ghii}`;
  return sql<boolean>`(${sql.ref(column)} = ${ghii} OR right(${sql.ref(column)}, length(${under}::text)) = ${under})`;
};

function toLogEntry(r: Selectable<CapabilityLog>): CapabilityLogEntry {
  return {
    id: r.id,
    capabilityId: r.capabilityId,
    callerGhii: r.callerGhii,
    input: (r.input ?? {}) as CapabilityLogEntry['input'],
    status: r.status as CapabilityLogEntry['status'],
    durationMs: r.durationMs,
    error: r.error ?? null,
    timestamp: iso(r.timestamp),
  };
}

export const capabilityMethods = {
  async createCapability(this: PostgresKyselyStorage, record: CapabilityRecord): Promise<CapabilityRecord> {
    await this.db.insertInto('Capability').values({
      id: record.id, name: record.name, summary: record.summary,
      ownerGhii: record.ownerGhii, visibility: record.visibility, scope: record.scope,
      status: record.status, rejectionReason: record.rejectionReason ?? null,
      deprecationMessage: record.deprecationMessage ?? null, replacedBy: record.replacedBy ?? null,
      sourceType: record.source.type, sourceRef: record.source.ref, sourceVersion: record.source.version,
      authRequired: record.authRequired, callable: record.callable,
      inputSchema: jsonb(record.inputSchema ?? null), outputSchema: jsonb(record.outputSchema ?? null),
      exports: jsonb(record.exports ?? null), usage: record.usage,
      whenToUse: record.whenToUse, whenNotToUse: record.whenNotToUse,
      examples: jsonb(record.examples), dependencies: jsonb(record.dependencies),
      schemaHash: record.schemaHash, webhookUrl: record.webhookUrl ?? null,
      cost: jsonb(record.cost ?? null), trustRequired: record.trustRequired ?? null,
      trust: jsonb(record.trust), redactedFields: jsonb(record.redactedFields),
      operatorOverride: jsonb(record.operatorOverride ?? null),
      stats: jsonb(record.stats), tags: jsonb(record.tags),
      createdAt: new Date(record.createdAt), updatedAt: new Date(record.updatedAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return record;
  },

  async getCapability(this: PostgresKyselyStorage, id: string): Promise<CapabilityRecord | null> {
    const r = await this.db.selectFrom('Capability').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toCapability(r) : null;
  },

  async updateCapability(this: PostgresKyselyStorage, id: string, updates: Partial<CapabilityRecord>): Promise<CapabilityRecord | null> {
    // Named columns only, the set the SQLite provider's UPDATE names: a key of `updates` is never
    // used as a column name, and a key that is no field of CapabilityRecord is not written. A field
    // that is undefined stays as stored. id, scope and createdAt are never updated.
    const data: Record<string, unknown> = {};
    for (const f of ['name', 'summary', 'ownerGhii', 'visibility', 'status', 'rejectionReason', 'deprecationMessage',
      'replacedBy', 'authRequired', 'callable', 'usage', 'whenToUse', 'whenNotToUse', 'schemaHash', 'webhookUrl',
      'trustRequired'] as const) {
      if (updates[f] !== undefined) data[f] = updates[f];
    }
    // The source object is the only way to the three source columns; a partial one keeps the rest.
    if (updates.source) {
      if (updates.source.type !== undefined) data.sourceType = updates.source.type;
      if (updates.source.ref !== undefined) data.sourceRef = updates.source.ref;
      if (updates.source.version !== undefined) data.sourceVersion = updates.source.version;
    }
    // nullable JSONB columns (value or null)
    for (const f of ['inputSchema', 'outputSchema', 'exports', 'cost', 'operatorOverride'] as const) {
      if (updates[f] !== undefined) data[f] = jsonb(updates[f] ?? null);
    }
    // required JSONB columns
    for (const f of ['examples', 'dependencies', 'trust', 'stats', 'tags', 'redactedFields'] as const) {
      if (updates[f] !== undefined) data[f] = jsonb(updates[f]);
    }
    data.updatedAt = updates.updatedAt ? new Date(updates.updatedAt) : new Date();
    try {
      const rows = await this.db.updateTable('Capability').set(data as never).where('id', '=', id).returningAll().execute();
      return rows[0] ? toCapability(rows[0]) : null;
    } catch (err) { throw dbError('updateCapability', err); }
  },

  async deleteCapability(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('Capability').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async listCapabilities(this: PostgresKyselyStorage, filters: CapabilityFilter): Promise<{ capabilities: CapabilityRecord[]; total: number }> {
    const page = filters.page || 1;
    const perPage = filters.perPage || 20;
    let base = this.db.selectFrom('Capability');
    if (filters.ownerGhii) base = base.where('ownerGhii', '=', filters.ownerGhii);
    if (filters.ownerSideOf) {
      // Compared as an ending, not with LIKE: an account name may hold a LIKE wildcard ("_").
      const agentEnding = `#${filters.ownerSideOf}`;
      base = base.where(eb => eb.or([
        eb('ownerGhii', '=', filters.ownerSideOf!),
        sql<boolean>`right("ownerGhii", ${agentEnding.length}::int) = ${agentEnding}`,
      ]));
    }
    // The network words a caller reaches (federation phase C.2) open active entries beside the filter.
    const also = (filters.alsoVisibilities ?? []).slice(0, 50);
    if (filters.visibility) {
      const v = filters.visibility;
      base = also.length
        ? base.where(eb => eb.or([eb('visibility', '=', v), eb.and([eb('visibility', 'in', also), eb('status', '=', 'active')])]))
        : base.where('visibility', '=', v);
    }
    // Another owner's entry is listed only when it is public AND active, the same rule a single read and
    // the MCP search apply (services/capabilities-record/reach.ts); the caller's own entries in any state.
    if (filters.publicOrOwner) base = base.where(eb => eb.or([
      eb.and([eb('visibility', '=', 'public'), eb('status', '=', 'active')]),
      eb('ownerGhii', '=', filters.publicOrOwner!),
      ...(also.length ? [eb.and([eb('visibility', 'in', also), eb('status', '=', 'active')])] : []),
    ]));
    if (filters.networkVisible) base = base.where(eb => eb.or([eb('visibility', '=', 'network'), eb('visibility', 'like', 'tag:%')]));
    if (filters.leaveOutWithheld) {
      const { accounts, ids } = withheldForSql('action');
      if (accounts.length) base = base.where(sql<boolean>`regexp_replace("ownerGhii", '^.*#', '') <> ALL(${accounts}::text[])`);
      // An action's row is `action:<provider>:<action id>`, a decided one is `<provider>::<action id>`; its provider's account still lists it.
      if (ids.length) base = base.where(sql<boolean>`("sourceType" <> 'action' OR "ownerGhii" || '::' || substr("sourceRef", length("ownerGhii") + 9) <> ALL(${ids}::text[])
        OR regexp_replace("ownerGhii", '^.*#', '') = regexp_replace(${filters.publicOrOwner ?? ''}::text, '^.*#', ''))`);
      // The same for the extension, the cortex or the app a row comes from: `<word>:<name>` and what follows.
      const sources = withheldCapabilitySources();
      if (sources.length) base = base.where(sql<boolean>`(split_part("sourceRef", ':', 1) || ':' || split_part("sourceRef", ':', 2) <> ALL(${sources}::text[])
        OR regexp_replace("ownerGhii", '^.*#', '') = regexp_replace(${filters.publicOrOwner ?? ''}::text, '^.*#', ''))`);
    }
    if (filters.status) base = base.where('status', '=', filters.status);
    if (filters.sourceType) base = base.where('sourceType', '=', filters.sourceType);
    if (filters.authRequired) base = base.where('authRequired', '=', filters.authRequired);
    if (filters.callable !== undefined) base = base.where('callable', '=', filters.callable);
    if (filters.search) base = base.where(eb => eb.or([eb('name', 'ilike', `%${filters.search}%`), eb('summary', 'ilike', `%${filters.search}%`)]));
    const rows = await base.selectAll().orderBy('updatedAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    const totalRow = await base.select(this.db.fn.countAll<number>().as('n')).executeTakeFirst();
    let caps = rows.map(toCapability);
    if (filters.tags?.length) {
      caps = caps.filter(c => filters.tags!.some(t => c.tags.includes(t)));
    }
    return { capabilities: caps, total: Number(totalRow?.n ?? 0) };
  },

  async listCapabilitiesByOwner(this: PostgresKyselyStorage, ownerGhii: string): Promise<CapabilityRecord[]> {
    const rows = await this.db.selectFrom('Capability').selectAll().where('ownerGhii', '=', ownerGhii).orderBy('updatedAt', 'desc').execute();
    return rows.map(toCapability);
  },

  async listCapabilitiesOfAccount(this: PostgresKyselyStorage, ghii: string): Promise<CapabilityRecord[]> {
    const rows = await this.db.selectFrom('Capability').selectAll().where(ofAccount('ownerGhii', ghii)).orderBy('updatedAt', 'desc').orderBy('id').execute();
    return rows.map(toCapability);
  },

  async getCapabilityBySourceRef(this: PostgresKyselyStorage, sourceRef: string): Promise<CapabilityRecord | null> {
    const r = await this.db.selectFrom('Capability').selectAll().where('sourceRef', '=', sourceRef)
      .orderBy(REF_ROW_FIRST).orderBy('createdAt').orderBy('id').limit(1).executeTakeFirst();
    return r ? toCapability(r) : null;
  },

  async getCapabilitiesBySourceRefs(this: PostgresKyselyStorage, sourceRefs: string[]): Promise<CapabilityRecord[]> {
    // Chunked like getMemoryForOwners, so a node-wide scan stays well inside the bind limit.
    const out: CapabilityRecord[] = [];
    for (let i = 0; i < sourceRefs.length; i += 1000) {
      const rows = await this.db.selectFrom('Capability').selectAll().where('sourceRef', 'in', sourceRefs.slice(i, i + 1000))
        .orderBy(REF_ROW_FIRST).orderBy('createdAt').orderBy('id').execute();
      out.push(...rows.map(toCapability));
    }
    return out;
  },

  async listCapabilitiesBySourceType(this: PostgresKyselyStorage, sourceType: string): Promise<CapabilityRecord[]> {
    const rows = await this.db.selectFrom('Capability').selectAll().where('sourceType', '=', sourceType).orderBy('createdAt').orderBy('id').execute();
    return rows.map(toCapability);
  },

  async incrementCapabilityStats(this: PostgresKyselyStorage, id: string, delta: { success: number; error: number; totalMs: number; lastError?: string; lastErrorReported?: boolean }): Promise<void> {
    const cap = await this.getCapability(id);
    if (!cap) return;
    const s = cap.stats;
    const reported = delta.lastError === undefined ? s.lastErrorReported : delta.lastErrorReported;
    const newTotal = s.totalInvocations + delta.success + delta.error;
    const totalMs = (s.avgResponseMs * s.totalInvocations) + delta.totalMs;
    const updated = {
      totalInvocations: newTotal,
      successCount: s.successCount + delta.success,
      errorCount: s.errorCount + delta.error,
      lastInvokedAt: new Date().toISOString(),
      avgResponseMs: newTotal > 0 ? Math.round(totalMs / newTotal) : 0,
      lastError: delta.lastError ?? s.lastError,
      ...(reported ? { lastErrorReported: true as const } : {}),
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await this.db.updateTable('Capability').set({ stats: jsonb(updated) } as any).where('id', '=', id).execute();
  },

  async addCapabilityLog(this: PostgresKyselyStorage, entry: CapabilityLogEntry): Promise<void> {
    await this.db.insertInto('CapabilityLog').values({
      capabilityId: entry.capabilityId, callerGhii: entry.callerGhii,
      input: jsonb(entry.input), status: entry.status,
      durationMs: entry.durationMs, error: entry.error ?? null,
      timestamp: new Date(entry.timestamp),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
  },

  async listCapabilityLogs(this: PostgresKyselyStorage, capabilityId: string, filters: { status?: 'success' | 'error'; page?: number; perPage?: number }): Promise<{ logs: CapabilityLogEntry[]; total: number }> {
    const page = filters.page || 1;
    const perPage = filters.perPage || 50;
    let base = this.db.selectFrom('CapabilityLog').where('capabilityId', '=', capabilityId);
    if (filters.status) base = base.where('status', '=', filters.status);
    const rows = await base.selectAll().orderBy('timestamp', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    const totalRow = await base.select(this.db.fn.countAll<number>().as('n')).executeTakeFirst();
    return { logs: rows.map(toLogEntry), total: Number(totalRow?.n ?? 0) };
  },

  async listCapabilityLogsOfAccount(this: PostgresKyselyStorage, ghii: string, opts: { limit: number; offset: number }): Promise<CapabilityLogEntry[]> {
    const rows = await this.db.selectFrom('CapabilityLog').selectAll().where(ofAccount('callerGhii', ghii))
      .orderBy('timestamp', 'desc').orderBy('id').limit(opts.limit).offset(opts.offset).execute();
    return rows.map(toLogEntry);
  },

  async deleteCapabilityLogsBefore(this: PostgresKyselyStorage, before: string): Promise<number> {
    const r = await this.db.deleteFrom('CapabilityLog').where('timestamp', '<', new Date(before)).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },

  async setCapabilityOverride(this: PostgresKyselyStorage, id: string, override: CapabilityOverride | null): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await this.db.updateTable('Capability').set({ operatorOverride: jsonb(override ?? null) } as any).where('id', '=', id).execute();
  },

  // ── Vouches are ROWS. The unique (capabilityId, userGhii) index is the dedup: one person, one
  //    vouch, and the count is derived — never a number anyone increments. The trust-blob copy is
  //    refreshed after every change so listings that read the blob stay truthful without a join.

  async addCapabilityVouch(this: PostgresKyselyStorage, capabilityId: string, userGhii: string, comment?: string): Promise<boolean> {
    const cap = await this.getCapability(capabilityId);
    if (!cap) return false;
    const res = await this.db.insertInto('CapabilityVouch')
      .values({ id: randomUUID(), capabilityId, userGhii, comment: comment ?? null })
      .onConflict((oc) => oc.columns(['capabilityId', 'userGhii']).doNothing())
      .executeTakeFirst();
    await syncVouchCount(this, capabilityId);
    return (res.numInsertedOrUpdatedRows ?? 0n) > 0n;
  },

  async removeCapabilityVouch(this: PostgresKyselyStorage, capabilityId: string, userGhii: string): Promise<boolean> {
    const res = await this.db.deleteFrom('CapabilityVouch')
      .where('capabilityId', '=', capabilityId).where('userGhii', '=', userGhii)
      .executeTakeFirst();
    await syncVouchCount(this, capabilityId);
    return (res.numDeletedRows ?? 0n) > 0n;
  },

  async countCapabilityVouches(this: PostgresKyselyStorage, capabilityId: string): Promise<number> {
    const row = await this.db.selectFrom('CapabilityVouch')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('capabilityId', '=', capabilityId)
      .executeTakeFirst();
    return row ? Number(row.n) : 0;
  },

  async listCapabilityVouchesOfAccount(this: PostgresKyselyStorage, ghii: string): Promise<CapabilityVouchEntry[]> {
    const rows = await this.db.selectFrom('CapabilityVouch').selectAll().where(ofAccount('userGhii', ghii))
      .orderBy('createdAt').orderBy('capabilityId').execute();
    return rows.map(r => ({ capabilityId: r.capabilityId, userGhii: r.userGhii, comment: r.comment ?? null, createdAt: iso(r.createdAt) }));
  },

  async deleteCapabilityUseOfAccount(this: PostgresKyselyStorage, ghii: string): Promise<{ logs: number; vouches: number }> {
    const vouched = new Set((await this.listCapabilityVouchesOfAccount(ghii)).map(v => v.capabilityId));
    const logs = await this.db.deleteFrom('CapabilityLog').where(ofAccount('callerGhii', ghii)).executeTakeFirst();
    const vouches = await this.db.deleteFrom('CapabilityVouch').where(ofAccount('userGhii', ghii)).executeTakeFirst();
    for (const id of vouched) await syncVouchCount(this, id);
    return { logs: Number(logs.numDeletedRows ?? 0), vouches: Number(vouches.numDeletedRows ?? 0) };
  },
};

/** Refresh the trust blob's derived vouch count from the rows — one truth, copied for cheap reads. */
async function syncVouchCount(storage: PostgresKyselyStorage, capabilityId: string): Promise<void> {
  const cap = await storage.getCapability(capabilityId);
  if (!cap) return;
  const row = await storage.db.selectFrom('CapabilityVouch')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('capabilityId', '=', capabilityId)
    .executeTakeFirst();
  const trust = { ...cap.trust, vouchCount: row ? Number(row.n) : 0 };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await storage.db.updateTable('Capability').set({ trust: jsonb(trust) } as any).where('id', '=', capabilityId).execute();
}
