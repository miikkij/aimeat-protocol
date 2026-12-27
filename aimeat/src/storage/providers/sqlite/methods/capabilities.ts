/**
 * @file src/storage/providers/sqlite/methods/capabilities.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/capabilities.ts (capabilityMethods),
 *   so a fix in one provider finds its twin by file name. Bodies moved verbatim from the files named in the
 *   version history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure capabilityMethods
 * @usage Object.assign(SqliteStorage.prototype, capabilityMethods) in ../index.ts
 * @version-history
 *   2026-12-27 — listCapabilities: leaveOutWithheld (consumer accounts phase 5).
 *   2026-12-25 — updateCapability and incrementCapabilityStats read the row they write with no await between
 *     them (security review portion 58, coherence C6).
 *   2026-12-25 — ofAccount and accountBinds are exported: the extension instances of an account are read
 *     by them too.
 *   2026-12-22 — An account's calls and vouches are listed and removed, old log rows are removed by age,
 *     and a source ref two rows name answers the node's own row first; the statistics keep whose
 *     words the last error text is (security review portion 33).
 *   2026-12-23 — listCapabilities: ownerSideOf lists what the person and their agents registered.
 *   2026-12-16 — listCapabilities: alsoVisibilities opens active entries of the network words a caller reaches (federation phase C.2), and networkVisible lists only entries for a network (C.3).
 *   v1.2.0 — 2026-11-13 — updateCapability merges the named fields only and answers the stored row,
 *     as the PostgreSQL provider does. It merged every key of `updates` and answered the merged
 *     object, so its answer could hold a key that was never stored.
 *   2026-11-08 — publicOrOwner lists another owner's entry only when it is public AND active: a draft,
 *     an entry waiting for review and a rejected one were listed to every signed-in account.
 *   2026-11-04 — getCapabilitiesBySourceRefs: many source refs in one read (codebase analysis
 *     2026-11-03, item C7).
 *   v1.0.0 — 2026-10-05 — 16 methods (deserializeCapability, createCapability, getCapability, …) moved here
 *     from capability-agents.ts so the file mirrors postgres-kysely/methods/capabilities.ts (secaudit
 *     2026-10, M8).
 *   v1.1.0 — 2026-10-13 — A stored `cost.morsels` reads as `cost.toll_morsels` (utils/toll-name.ts;
 *     decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 */
import type { CapabilityRecord, CapabilityLogEntry, CapabilityStats } from '../../../interface.js';
import type { CapabilityVouchEntry } from '../../../repositories/capability.repository.js';
import type { SqliteStorage } from '../index.js';
import { tollNameOnRead } from '../../../../utils/toll-name.js';
import { withheldCapabilitySources, withheldForSql } from '../../../withheld-state.js';
import { notWithheldSql } from '../repos/memory.js';

/** Refresh the trust blob's derived vouch count from the rows — one truth, copied for cheap reads. */
async function syncVouchCount(storage: SqliteStorage, capabilityId: string): Promise<void> {
  const cap = await storage.getCapability(capabilityId);
  if (!cap) return;
  const row = storage.db.prepare('SELECT COUNT(*) AS n FROM capability_vouches WHERE capabilityId = ?')
    .get(capabilityId) as { n: number } | undefined;
  const trust = { ...cap.trust, vouchCount: row ? row.n : 0 };
  storage.db.prepare('UPDATE capabilities SET trust = ?, updatedAt = ? WHERE id = ?')
    .run(JSON.stringify(trust), new Date().toISOString(), capabilityId);
}

/** Which row a source ref answers when two rows name it: the node's own (id = ref), then the oldest. */
const REF_ROW_ORDER = 'CASE WHEN id = sourceRef THEN 0 ELSE 1 END, createdAt, id';

/** The rows whose identity column names the account `ghii` or an identity under it (`<name>#<ghii>`). Binds: ghii, `#ghii`, `#ghii`. */
export const ofAccount = (column: string): string => `(${column} = ? OR substr(${column}, -length(?)) = ?)`;
export const accountBinds = (ghii: string): string[] => [ghii, `#${ghii}`, `#${ghii}`];

function toLogEntry(r: Record<string, unknown>): CapabilityLogEntry {
  return {
    id: r.id as string,
    capabilityId: r.capabilityId as string,
    callerGhii: r.callerGhii as string,
    input: JSON.parse((r.input as string) || '{}'),
    status: r.status as 'success' | 'error',
    durationMs: r.durationMs as number,
    error: (r.error as string) || null,
    timestamp: r.timestamp as string,
  };
}

/** The record fields updateCapability writes, other than `source` (three columns) and `updatedAt`. */
const UPDATED_CAPABILITY_FIELDS = [
  'name', 'summary', 'ownerGhii', 'visibility', 'status', 'rejectionReason', 'deprecationMessage', 'replacedBy',
  'authRequired', 'callable', 'inputSchema', 'outputSchema', 'exports', 'usage', 'whenToUse', 'whenNotToUse',
  'examples', 'dependencies', 'schemaHash', 'webhookUrl', 'cost', 'trustRequired', 'trust', 'redactedFields',
  'operatorOverride', 'stats', 'tags',
] as const satisfies ReadonlyArray<keyof CapabilityRecord>;

export const capabilityMethods = {
  // ── Capability Layer ──────────────────────────────────────────────

  deserializeCapability(this: SqliteStorage, row: Record<string, unknown>): CapabilityRecord {
    return {
      id: row.id as string,
      name: row.name as string,
      summary: (row.summary as string) || '',
      ownerGhii: row.ownerGhii as string,
      visibility: row.visibility as CapabilityRecord['visibility'],
      scope: 'local',
      status: row.status as CapabilityRecord['status'],
      rejectionReason: (row.rejectionReason as string) || null,
      deprecationMessage: (row.deprecationMessage as string) || null,
      replacedBy: (row.replacedBy as string) || null,
      source: { type: row.sourceType as string, ref: row.sourceRef as string, version: row.sourceVersion as string } as CapabilityRecord['source'],
      authRequired: row.authRequired as CapabilityRecord['authRequired'],
      callable: row.callable === 1 || row.callable === true,
      inputSchema: row.inputSchema ? JSON.parse(row.inputSchema as string) : null,
      outputSchema: row.outputSchema ? JSON.parse(row.outputSchema as string) : null,
      exports: row.exports ? JSON.parse(row.exports as string) : null,
      usage: (row.usage as string) || '',
      whenToUse: (row.whenToUse as string) || '',
      whenNotToUse: (row.whenNotToUse as string) || '',
      examples: JSON.parse((row.examples as string) || '[]'),
      dependencies: JSON.parse((row.dependencies as string) || '[]'),
      schemaHash: (row.schemaHash as string) || '',
      webhookUrl: (row.webhookUrl as string) || null,
      // A row stored before 4.0.0 names the pacing amount `morsels`; it reads as toll_morsels.
      cost: row.cost ? tollNameOnRead(JSON.parse(row.cost as string), 'morsels') : null,
      trustRequired: row.trustRequired as number | null,
      trust: JSON.parse((row.trust as string) || '{}'),
      redactedFields: JSON.parse((row.redactedFields as string) || '[]'),
      operatorOverride: row.operatorOverride ? JSON.parse(row.operatorOverride as string) : null,
      stats: JSON.parse((row.stats as string) || '{}'),
      tags: JSON.parse((row.tags as string) || '[]'),
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
    };
  },

  async createCapability(this: SqliteStorage, record: CapabilityRecord): Promise<CapabilityRecord> {
    this.db.prepare(`INSERT INTO capabilities (id, name, summary, ownerGhii, visibility, scope, status,
      rejectionReason, deprecationMessage, replacedBy, sourceType, sourceRef, sourceVersion,
      authRequired, callable, inputSchema, outputSchema, exports, usage, whenToUse, whenNotToUse,
      examples, dependencies, schemaHash, webhookUrl, cost, trustRequired, trust, redactedFields,
      operatorOverride, stats, tags, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.name, record.summary, record.ownerGhii, record.visibility, record.scope, record.status,
      record.rejectionReason, record.deprecationMessage, record.replacedBy,
      record.source.type, record.source.ref, record.source.version,
      record.authRequired, record.callable ? 1 : 0,
      record.inputSchema ? JSON.stringify(record.inputSchema) : null,
      record.outputSchema ? JSON.stringify(record.outputSchema) : null,
      record.exports ? JSON.stringify(record.exports) : null,
      record.usage, record.whenToUse, record.whenNotToUse,
      JSON.stringify(record.examples), JSON.stringify(record.dependencies), record.schemaHash,
      record.webhookUrl,
      record.cost ? JSON.stringify(record.cost) : null,
      record.trustRequired,
      JSON.stringify(record.trust), JSON.stringify(record.redactedFields),
      record.operatorOverride ? JSON.stringify(record.operatorOverride) : null,
      JSON.stringify(record.stats), JSON.stringify(record.tags),
      record.createdAt, record.updatedAt,
    );
    return record;
  },

  async getCapability(this: SqliteStorage, id: string): Promise<CapabilityRecord | null> {
    const row = this.db.prepare('SELECT * FROM capabilities WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializeCapability(row) : null;
  },

  async updateCapability(this: SqliteStorage, id: string, updates: Partial<CapabilityRecord>): Promise<CapabilityRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM capabilities WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const existing = this.deserializeCapability(row);
    // The fields the UPDATE below names, the set the PostgreSQL provider writes: a key that is no
    // such field is not merged, and a field that is undefined stays as stored. id, scope and
    // createdAt are never updated.
    const picked: Record<string, unknown> = {};
    for (const f of UPDATED_CAPABILITY_FIELDS) {
      if (updates[f] !== undefined) picked[f] = updates[f];
    }
    const merged: CapabilityRecord = { ...existing, ...(picked as Partial<CapabilityRecord>), updatedAt: updates.updatedAt || new Date().toISOString() };
    // The source object is the only way to the three source columns; a partial one keeps the rest.
    if (updates.source) {
      merged.source = {
        type: updates.source.type ?? existing.source.type,
        ref: updates.source.ref ?? existing.source.ref,
        version: updates.source.version ?? existing.source.version,
      };
    }
    this.db.prepare(`UPDATE capabilities SET name=?, summary=?, ownerGhii=?, visibility=?, status=?,
      rejectionReason=?, deprecationMessage=?, replacedBy=?, sourceType=?, sourceRef=?, sourceVersion=?,
      authRequired=?, callable=?, inputSchema=?, outputSchema=?, exports=?, usage=?, whenToUse=?, whenNotToUse=?,
      examples=?, dependencies=?, schemaHash=?, webhookUrl=?, cost=?, trustRequired=?, trust=?, redactedFields=?,
      operatorOverride=?, stats=?, tags=?, updatedAt=? WHERE id=?`
    ).run(
      merged.name, merged.summary, merged.ownerGhii, merged.visibility, merged.status,
      merged.rejectionReason, merged.deprecationMessage, merged.replacedBy,
      merged.source.type, merged.source.ref, merged.source.version,
      merged.authRequired, merged.callable ? 1 : 0,
      merged.inputSchema ? JSON.stringify(merged.inputSchema) : null,
      merged.outputSchema ? JSON.stringify(merged.outputSchema) : null,
      merged.exports ? JSON.stringify(merged.exports) : null,
      merged.usage, merged.whenToUse, merged.whenNotToUse,
      JSON.stringify(merged.examples), JSON.stringify(merged.dependencies), merged.schemaHash,
      merged.webhookUrl,
      merged.cost ? JSON.stringify(merged.cost) : null,
      merged.trustRequired,
      JSON.stringify(merged.trust), JSON.stringify(merged.redactedFields),
      merged.operatorOverride ? JSON.stringify(merged.operatorOverride) : null,
      JSON.stringify(merged.stats), JSON.stringify(merged.tags),
      merged.updatedAt, id,
    );
    // The stored row, as the PostgreSQL provider answers with RETURNING.
    return this.getCapability(id);
  },

  async deleteCapability(this: SqliteStorage, id: string): Promise<boolean> {
    const result = this.db.prepare('DELETE FROM capabilities WHERE id = ?').run(id);
    return result.changes > 0;
  },

  async listCapabilities(this: SqliteStorage, filters: import('../../../interface.js').CapabilityFilter): Promise<{ capabilities: CapabilityRecord[]; total: number }> {
    let query = 'SELECT * FROM capabilities WHERE 1=1';
    const params: unknown[] = [];

    if (filters.ownerGhii) { query += ' AND ownerGhii = ?'; params.push(filters.ownerGhii); }
    // Compared as an ending, not with LIKE: an account name may hold a LIKE wildcard ("_").
    if (filters.ownerSideOf) { query += ' AND (ownerGhii = ? OR substr(ownerGhii, -length(?)) = ?)'; params.push(filters.ownerSideOf, `#${filters.ownerSideOf}`, `#${filters.ownerSideOf}`); }
    // The network words a caller reaches (federation phase C.2) open active entries beside the filter.
    const also = (filters.alsoVisibilities ?? []).slice(0, 50);
    const alsoSql = also.length ? ` OR (visibility IN (${also.map(() => '?').join(', ')}) AND status = 'active')` : '';
    if (filters.visibility) { query += ` AND (visibility = ?${alsoSql})`; params.push(filters.visibility, ...also); }
    // Another owner's entry is listed only when it is public AND active, the same rule a single read and
    // the MCP search apply (services/capabilities-record/reach.ts); the caller's own entries in any state.
    if (filters.publicOrOwner) { query += ` AND ((visibility = ? AND status = ?) OR ownerGhii = ?${alsoSql})`; params.push('public', 'active', filters.publicOrOwner, ...also); }
    if (filters.networkVisible) query += " AND (visibility = 'network' OR visibility LIKE 'tag:%')";
    if (filters.leaveOutWithheld) {
      query += notWithheldSql(params, 'ownerGhii');
      const { ids } = withheldForSql('action');
      // An action's row is `action:<provider>:<action id>`, a decided one is `<provider>::<action id>`; its provider's account still lists it.
      if (ids.length) {
        const asker = filters.publicOrOwner ?? '';
        query += ` AND (sourceType <> 'action' OR ownerGhii || '::' || substr(sourceRef, length(ownerGhii) + 9) NOT IN (SELECT value FROM json_each(?))
          OR substr(ownerGhii, instr(ownerGhii, '#') + 1) = ?)`;
        params.push(JSON.stringify(ids), asker.slice(asker.indexOf('#') + 1));
      }
      // The same for the extension, the cortex or the app a row comes from: `<word>:<name>` and what follows.
      const sources = withheldCapabilitySources();
      if (sources.length) {
        const asker = filters.publicOrOwner ?? '';
        query += ` AND (NOT EXISTS (SELECT 1 FROM json_each(?) d WHERE sourceRef = d.value OR substr(sourceRef, 1, length(d.value) + 1) = d.value || ':')
          OR substr(ownerGhii, instr(ownerGhii, '#') + 1) = ?)`;
        params.push(JSON.stringify(sources), asker.slice(asker.indexOf('#') + 1));
      }
    }
    if (filters.status) { query += ' AND status = ?'; params.push(filters.status); }
    if (filters.sourceType) { query += ' AND sourceType = ?'; params.push(filters.sourceType); }
    if (filters.authRequired) { query += ' AND authRequired = ?'; params.push(filters.authRequired); }
    if (filters.callable !== undefined) { query += ' AND callable = ?'; params.push(filters.callable ? 1 : 0); }

    query += ' ORDER BY updatedAt DESC';
    const rows = this.db.prepare(query).all(...params) as Record<string, unknown>[];

    let results = rows.map(r => this.deserializeCapability(r));

    if (filters.search) {
      const q = filters.search.toLowerCase();
      results = results.filter(c =>
        c.name.toLowerCase().includes(q) ||
        c.summary.toLowerCase().includes(q) ||
        c.tags.some(t => t.toLowerCase().includes(q))
      );
    }

    if (filters.tags && filters.tags.length > 0) {
      results = results.filter(c => filters.tags!.some(t => c.tags.includes(t)));
    }

    const total = results.length;
    const page = filters.page || 1;
    const perPage = filters.perPage || 20;
    const start = (page - 1) * perPage;
    results = results.slice(start, start + perPage);

    return { capabilities: results, total };
  },

  async listCapabilitiesByOwner(this: SqliteStorage, ownerGhii: string): Promise<CapabilityRecord[]> {
    const rows = this.db.prepare('SELECT * FROM capabilities WHERE ownerGhii = ? ORDER BY updatedAt DESC').all(ownerGhii) as Record<string, unknown>[];
    return rows.map(r => this.deserializeCapability(r));
  },

  async listCapabilitiesOfAccount(this: SqliteStorage, ghii: string): Promise<CapabilityRecord[]> {
    const rows = this.db.prepare(`SELECT * FROM capabilities WHERE ${ofAccount('ownerGhii')} ORDER BY updatedAt DESC, id`).all(...accountBinds(ghii)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeCapability(r));
  },

  async getCapabilityBySourceRef(this: SqliteStorage, sourceRef: string): Promise<CapabilityRecord | null> {
    const row = this.db.prepare(`SELECT * FROM capabilities WHERE sourceRef = ? ORDER BY ${REF_ROW_ORDER} LIMIT 1`).get(sourceRef) as Record<string, unknown> | undefined;
    return row ? this.deserializeCapability(row) : null;
  },

  async getCapabilitiesBySourceRefs(this: SqliteStorage, sourceRefs: string[]): Promise<CapabilityRecord[]> {
    // Chunked well inside SQLite's bound-parameter limit.
    const out: CapabilityRecord[] = [];
    for (let i = 0; i < sourceRefs.length; i += 500) {
      const chunk = sourceRefs.slice(i, i + 500);
      const rows = this.db.prepare(`SELECT * FROM capabilities WHERE sourceRef IN (${chunk.map(() => '?').join(', ')}) ORDER BY ${REF_ROW_ORDER}`).all(...chunk) as Record<string, unknown>[];
      out.push(...rows.map(r => this.deserializeCapability(r)));
    }
    return out;
  },

  async listCapabilitiesBySourceType(this: SqliteStorage, sourceType: string): Promise<CapabilityRecord[]> {
    const rows = this.db.prepare('SELECT * FROM capabilities WHERE sourceType = ?').all(sourceType) as Record<string, unknown>[];
    return rows.map(r => this.deserializeCapability(r));
  },

  async incrementCapabilityStats(this: SqliteStorage, id: string, delta: { success: number; error: number; totalMs: number; lastError?: string; lastErrorReported?: boolean }): Promise<void> {
    // Counted on the row as it is, with no await before the write: two calls that end together both count.
    const row = this.db.prepare('SELECT * FROM capabilities WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return;
    const cap = this.deserializeCapability(row);
    const s = cap.stats;
    const reported = delta.lastError === undefined ? s.lastErrorReported : delta.lastErrorReported;
    const newTotal = s.totalInvocations + delta.success + delta.error;
    const newSuccess = s.successCount + delta.success;
    const newError = s.errorCount + delta.error;
    const totalMs = (s.avgResponseMs * s.totalInvocations) + delta.totalMs;
    const newAvg = newTotal > 0 ? Math.round(totalMs / newTotal) : 0;
    const updated: CapabilityStats = {
      totalInvocations: newTotal,
      successCount: newSuccess,
      errorCount: newError,
      lastInvokedAt: new Date().toISOString(),
      avgResponseMs: newAvg,
      lastError: delta.lastError ?? s.lastError,
      ...(reported ? { lastErrorReported: true as const } : {}),
    };
    this.db.prepare('UPDATE capabilities SET stats = ?, updatedAt = ? WHERE id = ?')
      .run(JSON.stringify(updated), new Date().toISOString(), id);
  },

  async addCapabilityLog(this: SqliteStorage, entry: CapabilityLogEntry): Promise<void> {
    this.db.prepare(`INSERT INTO capability_logs (id, capabilityId, callerGhii, input, status, durationMs, error, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(entry.id, entry.capabilityId, entry.callerGhii, JSON.stringify(entry.input), entry.status, entry.durationMs, entry.error, entry.timestamp);
  },

  async listCapabilityLogs(this: SqliteStorage, capabilityId: string, filters: { status?: 'success' | 'error'; page?: number; perPage?: number }): Promise<{ logs: CapabilityLogEntry[]; total: number }> {
    let countQ = 'SELECT COUNT(*) as c FROM capability_logs WHERE capabilityId = ?';
    let dataQ = 'SELECT * FROM capability_logs WHERE capabilityId = ?';
    const params: unknown[] = [capabilityId];

    if (filters.status) {
      countQ += ' AND status = ?';
      dataQ += ' AND status = ?';
      params.push(filters.status);
    }

    const total = (this.db.prepare(countQ).get(...params) as { c: number }).c;
    dataQ += ' ORDER BY timestamp DESC';
    const page = filters.page || 1;
    const perPage = filters.perPage || 50;
    dataQ += ` LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`;

    const rows = this.db.prepare(dataQ).all(...params) as Record<string, unknown>[];
    return { logs: rows.map(toLogEntry), total };
  },

  async listCapabilityLogsOfAccount(this: SqliteStorage, ghii: string, opts: { limit: number; offset: number }): Promise<CapabilityLogEntry[]> {
    const rows = this.db.prepare(`SELECT * FROM capability_logs WHERE ${ofAccount('callerGhii')} ORDER BY timestamp DESC, id LIMIT ? OFFSET ?`)
      .all(...accountBinds(ghii), opts.limit, opts.offset) as Record<string, unknown>[];
    return rows.map(toLogEntry);
  },

  async deleteCapabilityLogsBefore(this: SqliteStorage, before: string): Promise<number> {
    return this.db.prepare('DELETE FROM capability_logs WHERE timestamp < ?').run(before).changes;
  },

  async setCapabilityOverride(this: SqliteStorage, id: string, override: import('../../../interface.js').CapabilityOverride | null): Promise<void> {
    this.db.prepare('UPDATE capabilities SET operatorOverride = ?, updatedAt = ? WHERE id = ?')
      .run(override ? JSON.stringify(override) : null, new Date().toISOString(), id);
  },

  // ── Vouches are ROWS. The table's primary key (capabilityId, userGhii) is the dedup: one
  //    person, one vouch, and the count is derived — never a number anyone increments. The
  //    trust-blob copy of the count is refreshed after every change so listings that read the
  //    blob stay truthful without a join.

  async addCapabilityVouch(this: SqliteStorage, capabilityId: string, userGhii: string, comment?: string): Promise<boolean> {
    const cap = await this.getCapability(capabilityId);
    if (!cap) return false;
    const res = this.db.prepare(
      'INSERT INTO capability_vouches (capabilityId, userGhii, comment, createdAt) VALUES (?, ?, ?, ?) '
      + 'ON CONFLICT(capabilityId, userGhii) DO NOTHING',
    ).run(capabilityId, userGhii, comment ?? null, new Date().toISOString());
    await syncVouchCount(this, capabilityId);
    return res.changes > 0;
  },

  async removeCapabilityVouch(this: SqliteStorage, capabilityId: string, userGhii: string): Promise<boolean> {
    const res = this.db.prepare('DELETE FROM capability_vouches WHERE capabilityId = ? AND userGhii = ?')
      .run(capabilityId, userGhii);
    await syncVouchCount(this, capabilityId);
    return res.changes > 0;
  },

  async countCapabilityVouches(this: SqliteStorage, capabilityId: string): Promise<number> {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM capability_vouches WHERE capabilityId = ?')
      .get(capabilityId) as { n: number } | undefined;
    return row ? row.n : 0;
  },

  async listCapabilityVouchesOfAccount(this: SqliteStorage, ghii: string): Promise<CapabilityVouchEntry[]> {
    const rows = this.db.prepare(`SELECT capabilityId, userGhii, comment, createdAt FROM capability_vouches WHERE ${ofAccount('userGhii')} ORDER BY createdAt, capabilityId`)
      .all(...accountBinds(ghii)) as Array<Record<string, unknown>>;
    return rows.map(r => ({ capabilityId: r.capabilityId as string, userGhii: r.userGhii as string, comment: (r.comment as string) ?? null, createdAt: r.createdAt as string }));
  },

  async deleteCapabilityUseOfAccount(this: SqliteStorage, ghii: string): Promise<{ logs: number; vouches: number }> {
    const vouched = new Set((await this.listCapabilityVouchesOfAccount(ghii)).map(v => v.capabilityId));
    const logs = this.db.prepare(`DELETE FROM capability_logs WHERE ${ofAccount('callerGhii')}`).run(...accountBinds(ghii)).changes;
    const vouches = this.db.prepare(`DELETE FROM capability_vouches WHERE ${ofAccount('userGhii')}`).run(...accountBinds(ghii)).changes;
    for (const id of vouched) await syncVouchCount(this, id);
    return { logs, vouches };
  },
};
