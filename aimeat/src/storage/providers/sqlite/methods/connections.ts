/**
 * @file src/storage/providers/sqlite/methods/connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite implementation of the outbound connection store (TARGET-057). Mirrors the
 *   Postgres provider; the two concurrency primitives are the parts worth reading.
 *
 *   claimConnectionRefresh() is a conditional UPDATE and reports `changes`, so exactly one caller
 *   wins even though better-sqlite3 runs synchronously — the guarantee comes from the statement,
 *   not from the runtime happening to be single-threaded, and that is what keeps it equivalent to
 *   the Postgres path.
 *
 *   openPublishAttempt() is INSERT ... ON CONFLICT DO NOTHING followed by a read of whatever is now
 *   there. The unique index arbitrates; a check-then-insert would leave the double-post window open.
 * @structure connectionMethods — connections · delegations · publish attempts
 * @usage merged onto SqliteStorage.prototype in ../index.ts
 * @version-history
 *   2027-01-02 — deleteDelegation.
 *   v1.7.0 — 2026-12-25 — An attempt keeps the caption of an own publish.
 *   v1.6.0 — 2026-12-25 — The post of a waiting attempt, endWaitingAttempt, channelOwner (security review,
 *     decisions of portions 53 and 54).
 *   v1.5.0 — 2026-12-25 — unconfirmStaleAttempts (security review, decisions of portions 53 and 54).
 *   v1.4.0 — 2026-12-25 — Conditional renewal and status change, deleteConnection with its
 *     delegations, publisherOwner, setAsideUnconfirmedAttempt (security review portion 54).
 *   v1.3.0 — 2026-12-11 — deletePublishAttemptsBefore: the retention sweep of finished attempts.
 *   v1.2.1 — 2026-12-06 — updateConnectionCredential sets providerClientId when it is given.
 *   v1.2.0 — 2026-08-08 — reopenPublishAttempt: a conditional UPDATE, so two callers racing the same
 *     retry of a dead attempt still produce exactly one publish.
 *   v1.1.0 — 2026-08-02 — attemptWhere accepts several connection ids for the per-app ceiling.
 *   v1.0.0 — 2026-08-02 — TARGET-057 Phase 1.
 */
import type { ConnectionQuery, PublishAttemptQuery } from '../../../repositories/connection.repository.js';
import type {
  ConnectionRecord, ConnectionStatus, CredentialShape, ConnectionMode,
  DelegationRecord, ModerationMode, PublishAttempt, NewPublishAttempt, PublishStatus,
  ProviderClientRecord, PublishMetricSample, WaitingPost,
} from '../../../../models/connection-schemas.js';
import type { SqliteStorage } from '../index.js';

type Row = Record<string, unknown>;

function toConnection(r: Row): ConnectionRecord {
  return {
    id: r.id as string,
    principal: r.principal as string,
    mode: r.mode as ConnectionMode,
    provider: r.provider as string,
    instance: (r.instance as string | null) ?? null,
    accountLabel: r.accountLabel as string,
    externalId: r.externalId as string,
    credential: r.credential as string,
    credentialShape: r.credentialShape as CredentialShape,
    scopes: JSON.parse((r.scopes as string) || '[]') as string[],
    expiresAt: (r.expiresAt as string | null) ?? null,
    status: r.status as ConnectionStatus,
    lastOkAt: (r.lastOkAt as string | null) ?? null,
    lastError: (r.lastError as string | null) ?? null,
    providerClientId: (r.providerClientId as string | null) ?? null,
    createdAt: r.createdAt as string,
    updatedAt: r.updatedAt as string,
  };
}

function toDelegation(r: Row): DelegationRecord {
  const limit = r.perUserLimit as string | null;
  return {
    id: r.id as string,
    connectionId: r.connectionId as string,
    appId: r.appId as string,
    action: r.action as string,
    fixed: JSON.parse((r.fixed as string) || '{}') as Record<string, unknown>,
    perUserLimit: limit ? (JSON.parse(limit) as { count: number; windowHours: number }) : null,
    moderation: r.moderation as ModerationMode,
    enabled: Number(r.enabled) === 1,
    createdAt: r.createdAt as string,
    updatedAt: r.updatedAt as string,
  };
}

function toAttempt(r: Row): PublishAttempt {
  return {
    id: r.id as string,
    idempotencyKey: r.idempotencyKey as string,
    publisher: r.publisher as string,
    connectionId: r.connectionId as string,
    delegationId: (r.delegationId as string | null) ?? null,
    storageKey: r.storageKey as string,
    status: r.status as PublishStatus,
    externalRef: (r.externalRef as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    ...(r.post ? { post: JSON.parse(r.post as string) as WaitingPost } : {}),
    caption: (r.caption as string | null) ?? null,
    createdAt: r.createdAt as string,
    updatedAt: r.updatedAt as string,
  };
}

function toMetric(r: Row): PublishMetricSample {
  const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
  return {
    id: r.id as string,
    attemptId: r.attemptId as string,
    fetchedAt: r.fetchedAt as string,
    // null stays null. A provider that does not report a number reported nothing, and turning that
    // into 0 invents a measurement.
    impressions: num(r.impressions),
    likes: num(r.likes),
    comments: num(r.comments),
    shares: num(r.shares),
    raw: JSON.parse((r.raw as string) || '{}') as Record<string, unknown>,
  };
}

function toProviderClient(r: Row): ProviderClientRecord {
  return {
    id: r.id as string,
    provider: r.provider as string,
    instance: (r.instance as string | null) ?? null,
    principal: (r.principal as string | null) ?? null,
    clientId: r.clientId as string,
    clientSecret: r.clientSecret as string,
    tenant: (r.tenant as string | null) ?? null,
    registeredAt: r.registeredAt as string,
  };
}

/** Shared WHERE builder for the listing and the two counters, so a gate and a display cannot drift. */
function attemptWhere(query: PublishAttemptQuery): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (query.publisher) { clauses.push('publisher = ?'); params.push(query.publisher); }
  if (query.publisherOwner) {
    // substr rather than LIKE: a name may hold `_` or `%`, which LIKE reads as a wildcard.
    const ofOwner = `#${query.publisherOwner}`;
    clauses.push('(publisher = ? OR substr(publisher, -length(?)) = ?)');
    params.push(query.publisherOwner, ofOwner, ofOwner);
  }
  if (query.connectionId) {
    const list = Array.isArray(query.connectionId) ? query.connectionId : [query.connectionId];
    // An empty array must match NOTHING rather than degenerate into no clause at all: a quota check
    // over "no connections" that quietly counted every attempt in the table would refuse everyone.
    clauses.push(list.length ? `connectionId IN (${list.map(() => '?').join(',')})` : '1 = 0');
    params.push(...list);
  }
  if (query.delegationId) { clauses.push('delegationId = ?'); params.push(query.delegationId); }
  if (query.channelOwner) {
    const ofOwner = `#${query.channelOwner}`;
    clauses.push('connectionId IN (SELECT id FROM connections WHERE principal = ? OR substr(principal, -length(?)) = ?)');
    params.push(query.channelOwner, ofOwner, ofOwner);
  }
  if (query.status) {
    const list = Array.isArray(query.status) ? query.status : [query.status];
    clauses.push(`status IN (${list.map(() => '?').join(',')})`);
    params.push(...list);
  }
  if (query.since) { clauses.push('createdAt >= ?'); params.push(query.since); }
  return { sql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params };
}

export const connectionMethods = {
  async createConnection(this: SqliteStorage, row: ConnectionRecord): Promise<void> {
    this.db.prepare(`
      INSERT INTO connections (id, principal, mode, provider, instance, accountLabel, externalId,
        credential, credentialShape, scopes, expiresAt, status, lastOkAt, lastError,
        providerClientId, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      row.id, row.principal, row.mode, row.provider, row.instance, row.accountLabel, row.externalId,
      row.credential, row.credentialShape, JSON.stringify(row.scopes), row.expiresAt, row.status,
      row.lastOkAt, row.lastError, row.providerClientId, row.createdAt, row.updatedAt,
    );
  },

  async getConnection(this: SqliteStorage, id: string): Promise<ConnectionRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as Row | undefined;
    return r ? toConnection(r) : undefined;
  },

  async findConnection(
    this: SqliteStorage,
    principal: string, provider: string, externalId: string, instance: string | null,
  ): Promise<ConnectionRecord | undefined> {
    // COALESCE mirrors the unique index. `instance = NULL` is never true, so a bare comparison would
    // miss every fixed-endpoint provider's row and each reconnect would insert a duplicate.
    const r = this.db.prepare(`
      SELECT * FROM connections
      WHERE principal = ? AND provider = ? AND externalId = ? AND COALESCE(instance, '') = ?
    `).get(principal, provider, externalId, instance ?? '') as Row | undefined;
    return r ? toConnection(r) : undefined;
  },

  async listConnections(this: SqliteStorage, query: ConnectionQuery = {}): Promise<ConnectionRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (query.principal) { clauses.push('principal = ?'); params.push(query.principal); }
    if (query.provider) { clauses.push('provider = ?'); params.push(query.provider); }
    if (query.mode) { clauses.push('mode = ?'); params.push(query.mode); }
    if (query.status) { clauses.push('status = ?'); params.push(query.status); }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(
      `SELECT * FROM connections${where} ORDER BY createdAt DESC`,
    ).all(...params) as Row[];
    return rows.map(toConnection);
  },

  async updateConnectionCredential(
    this: SqliteStorage,
    id: string, credential: string, expiresAt: string | null, scopes?: string[], providerClientId?: string | null,
    renewalOf?: string,
  ): Promise<boolean> {
    // A successful token exchange IS the evidence that whatever was wrong no longer is, so status
    // and lastError clear here rather than needing a second call somebody could forget to make.
    const sets = ['credential = ?', 'expiresAt = ?', "status = 'active'", 'lastError = NULL', 'updatedAt = ?'];
    const params: unknown[] = [credential, expiresAt, new Date().toISOString()];
    if (scopes) { sets.push('scopes = ?'); params.push(JSON.stringify(scopes)); }
    // The client that minted the credential: a reconnect through the owner's own app records it.
    if (providerClientId !== undefined) { sets.push('providerClientId = ?'); params.push(providerClientId); }
    params.push(id);
    let sql = `UPDATE connections SET ${sets.join(', ')} WHERE id = ?`;
    if (renewalOf !== undefined) { sql += ' AND credential = ?'; params.push(renewalOf); }
    return this.db.prepare(sql).run(...params).changes > 0;
  },

  async setConnectionStatus(
    this: SqliteStorage, id: string, status: ConnectionStatus, error?: string | null, judgedOn?: string,
  ): Promise<boolean> {
    const sets = ['status = ?', 'updatedAt = ?'];
    const params: unknown[] = [status, new Date().toISOString()];
    if (error !== undefined) { sets.push('lastError = ?'); params.push(error); }
    params.push(id);
    let sql = `UPDATE connections SET ${sets.join(', ')} WHERE id = ?`;
    if (judgedOn !== undefined) { sql += ' AND credential = ?'; params.push(judgedOn); }
    return this.db.prepare(sql).run(...params).changes > 0;
  },

  async touchConnectionOk(this: SqliteStorage, id: string): Promise<void> {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE connections SET lastOkAt = ?, updatedAt = ? WHERE id = ?').run(now, now, id);
  },

  async deleteConnection(this: SqliteStorage, id: string): Promise<void> {
    // Delegations first, as in deleteConnectionsByPrincipal below: they have no foreign key.
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM connection_delegations WHERE connectionId = ?').run(id);
      this.db.prepare('DELETE FROM connections WHERE id = ?').run(id);
    })();
  },

  async deleteConnectionsByPrincipal(this: SqliteStorage, principal: string): Promise<number> {
    // Delegations first: they key on connectionId with no foreign key, so deleting the connections
    // first would leave rows pointing at nothing.
    this.db.prepare(
      'DELETE FROM connection_delegations WHERE connectionId IN (SELECT id FROM connections WHERE principal = ?)',
    ).run(principal);
    return this.db.prepare('DELETE FROM connections WHERE principal = ?').run(principal).changes;
  },

  /**
   * The claim is granted by the WHERE clause and reported by `changes`. Expressing it as one
   * statement rather than a read followed by a write is what keeps this equivalent to the Postgres
   * path instead of relying on better-sqlite3 being synchronous.
   */
  async claimConnectionRefresh(this: SqliteStorage, id: string, staleAfterMs: number): Promise<boolean> {
    const now = Date.now();
    const res = this.db.prepare(`
      UPDATE connections SET refreshClaimedAt = ?
      WHERE id = ? AND (refreshClaimedAt IS NULL OR refreshClaimedAt < ?)
    `).run(
      new Date(now).toISOString(), id,
      // A crash mid-refresh must not wedge the connection permanently.
      new Date(now - staleAfterMs).toISOString(),
    );
    return res.changes > 0;
  },

  async releaseConnectionRefresh(this: SqliteStorage, id: string): Promise<void> {
    this.db.prepare('UPDATE connections SET refreshClaimedAt = NULL WHERE id = ?').run(id);
  },

  async upsertDelegation(this: SqliteStorage, row: DelegationRecord): Promise<void> {
    this.db.prepare(`
      INSERT INTO connection_delegations
        (id, connectionId, appId, action, fixed, perUserLimit, moderation, enabled, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(connectionId, appId, action) DO UPDATE SET
        fixed = excluded.fixed, perUserLimit = excluded.perUserLimit,
        moderation = excluded.moderation, enabled = excluded.enabled, updatedAt = excluded.updatedAt
    `).run(
      row.id, row.connectionId, row.appId, row.action, JSON.stringify(row.fixed),
      row.perUserLimit ? JSON.stringify(row.perUserLimit) : null,
      row.moderation, row.enabled ? 1 : 0, row.createdAt, row.updatedAt,
    );
  },

  async getDelegation(this: SqliteStorage, id: string): Promise<DelegationRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM connection_delegations WHERE id = ?').get(id) as Row | undefined;
    return r ? toDelegation(r) : undefined;
  },

  async findDelegation(
    this: SqliteStorage, appId: string, action: string,
  ): Promise<DelegationRecord | undefined> {
    const r = this.db.prepare(
      'SELECT * FROM connection_delegations WHERE appId = ? AND action = ?',
    ).get(appId, action) as Row | undefined;
    return r ? toDelegation(r) : undefined;
  },

  async listDelegations(this: SqliteStorage, connectionId?: string): Promise<DelegationRecord[]> {
    const rows = connectionId
      ? this.db.prepare(
        'SELECT * FROM connection_delegations WHERE connectionId = ? ORDER BY createdAt DESC',
      ).all(connectionId) as Row[]
      : this.db.prepare('SELECT * FROM connection_delegations ORDER BY createdAt DESC').all() as Row[];
    return rows.map(toDelegation);
  },

  async deleteDelegation(this: SqliteStorage, id: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM connection_delegations WHERE id = ?').run(id).changes > 0;
  },

  async setDelegationEnabled(this: SqliteStorage, id: string, enabled: boolean): Promise<void> {
    this.db.prepare('UPDATE connection_delegations SET enabled = ?, updatedAt = ? WHERE id = ?')
      .run(enabled ? 1 : 0, new Date().toISOString(), id);
  },

  /**
   * Insert-if-new, then read back whatever is there. The unique index arbitrates, so a retry racing
   * a slow success gets the FIRST attempt's row and its outcome. The caller tells the two cases
   * apart by comparing the returned id with the one it passed in.
   */
  async openPublishAttempt(this: SqliteStorage, row: NewPublishAttempt): Promise<PublishAttempt> {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO publish_attempts
        (id, idempotencyKey, publisher, connectionId, delegationId, storageKey, status,
         externalRef, error, post, createdAt, updatedAt, caption)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)
      ON CONFLICT(idempotencyKey) DO NOTHING
    `).run(
      row.id, row.idempotencyKey, row.publisher, row.connectionId, row.delegationId,
      row.storageKey, row.status, row.post ? JSON.stringify(row.post) : null, now, now, row.caption ?? null,
    );
    const r = this.db.prepare('SELECT * FROM publish_attempts WHERE idempotencyKey = ?')
      .get(row.idempotencyKey) as Row;
    // Guaranteed present: either this insert placed it or the conflicting one did.
    return toAttempt(r);
  },

  /**
   * Claim a dead attempt so the same message can be tried again. The WHERE clause is the whole
   * safety property: only a row still in a claimable state matches, so of two callers racing the
   * same retry exactly one wins and the loser is answered `replay` as before.
   */
  async reopenPublishAttempt(
    this: SqliteStorage,
    id: string, status: PublishStatus, claimable: PublishStatus[], post?: WaitingPost,
  ): Promise<PublishAttempt | undefined> {
    if (!claimable.length) return undefined;
    const holes = claimable.map(() => '?').join(', ');
    const now = new Date().toISOString();
    const info = this.db.prepare(`UPDATE publish_attempts SET status = ?, error = NULL, externalRef = NULL, post = ?, createdAt = ?, updatedAt = ?
               WHERE id = ? AND status IN (${holes})`).run(status, post ? JSON.stringify(post) : null, now, now, id, ...claimable);
    if (!info.changes) return undefined;
    const r = this.db.prepare('SELECT * FROM publish_attempts WHERE id = ?').get(id) as Row;
    return toAttempt(r);
  },

  async endWaitingAttempt(
    this: SqliteStorage, id: string, status: 'refused' | 'failed', error: string,
  ): Promise<PublishAttempt | undefined> {
    const r = this.db.prepare(`UPDATE publish_attempts SET status = ?, error = ?, post = NULL, updatedAt = ?
      WHERE id = ? AND status IN ('held', 'queued') RETURNING *`).get(status, error, new Date().toISOString(), id) as Row | undefined;
    return r ? toAttempt(r) : undefined;
  },

  async unconfirmStaleAttempts(this: SqliteStorage, before: string, error: string, id?: string): Promise<PublishAttempt[]> {
    const params: unknown[] = [error, new Date().toISOString(), before];
    let sql = "UPDATE publish_attempts SET status = 'unconfirmed', error = ?, updatedAt = ? WHERE status = 'in_flight' AND updatedAt < ?";
    if (id !== undefined) { sql += ' AND id = ?'; params.push(id); }
    return (this.db.prepare(`${sql} RETURNING *`).all(...params) as Row[]).map(toAttempt);
  },

  /** The row's own id makes the freed key unique, so any number of them can stand beside each other. */
  async setAsideUnconfirmedAttempt(this: SqliteStorage, id: string): Promise<boolean> {
    return this.db.prepare(
      "UPDATE publish_attempts SET idempotencyKey = idempotencyKey || ':' || id WHERE id = ? AND status = 'unconfirmed' AND idempotencyKey NOT LIKE '%:' || id",
    ).run(id).changes > 0;
  },

  async getPublishAttempt(this: SqliteStorage, id: string): Promise<PublishAttempt | undefined> {
    const r = this.db.prepare('SELECT * FROM publish_attempts WHERE id = ?').get(id) as Row | undefined;
    return r ? toAttempt(r) : undefined;
  },

  async updatePublishAttempt(
    this: SqliteStorage,
    id: string, patch: Partial<Pick<PublishAttempt, 'status' | 'externalRef' | 'error'>>,
  ): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.status !== undefined) { sets.push('status = ?'); params.push(patch.status); }
    if (patch.externalRef !== undefined) { sets.push('externalRef = ?'); params.push(patch.externalRef); }
    if (patch.error !== undefined) { sets.push('error = ?'); params.push(patch.error); }
    sets.push('updatedAt = ?'); params.push(new Date().toISOString());
    params.push(id);
    this.db.prepare(`UPDATE publish_attempts SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  },

  async listPublishAttempts(
    this: SqliteStorage, query: PublishAttemptQuery = {},
  ): Promise<PublishAttempt[]> {
    const w = attemptWhere(query);
    const rows = this.db.prepare(
      `SELECT * FROM publish_attempts${w.sql} ORDER BY createdAt DESC`,
    ).all(...w.params) as Row[];
    return rows.map(toAttempt);
  },

  async countPublishAttempts(this: SqliteStorage, query: PublishAttemptQuery): Promise<number> {
    const w = attemptWhere(query);
    const r = this.db.prepare(
      `SELECT COUNT(*) AS n FROM publish_attempts${w.sql}`,
    ).get(...w.params) as { n: number };
    return Number(r?.n ?? 0);
  },

  /** The samples first: they key on attemptId with no foreign key. One transaction, so none orphan. */
  async deletePublishAttemptsBefore(this: SqliteStorage, before: string): Promise<number> {
    const finished = `status IN ('done', 'failed', 'rejected', 'unconfirmed', 'refused') AND updatedAt < ?`;
    return this.db.transaction(() => {
      this.db.prepare(`DELETE FROM publish_metrics WHERE attemptId IN (SELECT id FROM publish_attempts WHERE ${finished})`).run(before);
      return this.db.prepare(`DELETE FROM publish_attempts WHERE ${finished}`).run(before).changes;
    })();
  },

  /**
   * Insert-if-new, then read back. Two users arriving from the same Mastodon instance at the same
   * moment must converge on ONE registration; a check-then-insert would let both register and orphan
   * the loser's credentials at the instance with nothing pointing at them.
   */
  async upsertProviderClient(
    this: SqliteStorage, row: ProviderClientRecord,
  ): Promise<ProviderClientRecord> {
    this.db.prepare(`
      INSERT INTO provider_clients (id, provider, instance, principal, clientId, clientSecret, registeredAt)
      VALUES (?, ?, ?, NULL, ?, ?, ?)
      -- The conflict target has to repeat the partial index's own WHERE clause; without it SQLite
      -- cannot match the index and raises instead of doing nothing.
      ON CONFLICT(provider, instance) WHERE instance IS NOT NULL AND principal IS NULL DO NOTHING
    `).run(row.id, row.provider, row.instance, row.clientId, row.clientSecret, row.registeredAt);
    const r = this.db.prepare(
      'SELECT * FROM provider_clients WHERE provider = ? AND instance = ? AND principal IS NULL',
    ).get(row.provider, row.instance) as Row;
    return toProviderClient(r);
  },

  async getProviderClient(
    this: SqliteStorage, provider: string, instance: string,
  ): Promise<ProviderClientRecord | undefined> {
    const r = this.db.prepare(
      'SELECT * FROM provider_clients WHERE provider = ? AND instance = ? AND principal IS NULL',
    ).get(provider, instance) as Row | undefined;
    return r ? toProviderClient(r) : undefined;
  },

  /**
   * A principal's own client. The principal is IN the query rather than checked after: a lookup
   * that can return someone else's row and is then filtered is a lookup that leaks the day somebody
   * forgets the filter.
   */
  async addPublishMetric(this: SqliteStorage, row: PublishMetricSample): Promise<void> {
    this.db.prepare(`
      INSERT INTO publish_metrics (id, attemptId, fetchedAt, impressions, likes, comments, shares, raw)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(row.id, row.attemptId, row.fetchedAt, row.impressions, row.likes, row.comments,
      row.shares, JSON.stringify(row.raw ?? {}));
  },

  /** One query for every attempt on the page. N+1 here is a history view that takes a second. */
  async latestPublishMetrics(
    this: SqliteStorage, attemptIds: string[],
  ): Promise<Map<string, PublishMetricSample>> {
    const out = new Map<string, PublishMetricSample>();
    if (attemptIds.length === 0) return out;
    const holes = attemptIds.map(() => '?').join(',');
    const rows = this.db.prepare(`
      SELECT m.* FROM publish_metrics m
      JOIN (SELECT attemptId, MAX(fetchedAt) AS t FROM publish_metrics
            WHERE attemptId IN (${holes}) GROUP BY attemptId) latest
        ON latest.attemptId = m.attemptId AND latest.t = m.fetchedAt
    `).all(...attemptIds) as Row[];
    for (const r of rows) out.set(r.attemptId as string, toMetric(r));
    return out;
  },

  async listPublishMetrics(this: SqliteStorage, attemptId: string): Promise<PublishMetricSample[]> {
    const rows = this.db.prepare(
      'SELECT * FROM publish_metrics WHERE attemptId = ? ORDER BY fetchedAt ASC',
    ).all(attemptId) as Row[];
    return rows.map(toMetric);
  },

  async getPrincipalProviderClient(
    this: SqliteStorage, provider: string, principal: string,
  ): Promise<ProviderClientRecord | undefined> {
    const r = this.db.prepare(
      'SELECT * FROM provider_clients WHERE provider = ? AND principal = ?',
    ).get(provider, principal) as Row | undefined;
    return r ? toProviderClient(r) : undefined;
  },

  async getProviderClientById(
    this: SqliteStorage, id: string,
  ): Promise<ProviderClientRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM provider_clients WHERE id = ?')
      .get(id) as Row | undefined;
    return r ? toProviderClient(r) : undefined;
  },

  async listPrincipalProviderClients(
    this: SqliteStorage, principal: string,
  ): Promise<ProviderClientRecord[]> {
    const rows = this.db.prepare(
      'SELECT * FROM provider_clients WHERE principal = ? ORDER BY provider',
    ).all(principal) as Row[];
    return rows.map(toProviderClient);
  },

  /** Replaces rather than accumulates: one brought-along client per principal per provider. */
  async upsertPrincipalProviderClient(
    this: SqliteStorage, row: ProviderClientRecord,
  ): Promise<ProviderClientRecord> {
    this.db.prepare(`
      INSERT INTO provider_clients (id, provider, instance, principal, clientId, clientSecret, tenant, registeredAt)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
      ON CONFLICT(provider, principal) WHERE principal IS NOT NULL
        DO UPDATE SET clientId = excluded.clientId, clientSecret = excluded.clientSecret,
                      tenant = excluded.tenant, registeredAt = excluded.registeredAt
    `).run(row.id, row.provider, row.principal, row.clientId, row.clientSecret, row.tenant, row.registeredAt);
    const r = this.db.prepare(
      'SELECT * FROM provider_clients WHERE provider = ? AND principal = ?',
    ).get(row.provider, row.principal) as Row;
    return toProviderClient(r);
  },

  async deletePrincipalProviderClient(
    this: SqliteStorage, provider: string, principal: string,
  ): Promise<boolean> {
    const r = this.db.prepare(
      'DELETE FROM provider_clients WHERE provider = ? AND principal = ?',
    ).run(provider, principal);
    return r.changes > 0;
  },

  async countConnectionsByProviderClient(this: SqliteStorage, providerClientId: string): Promise<number> {
    const r = this.db.prepare(
      'SELECT COUNT(*) AS n FROM connections WHERE providerClientId = ?',
    ).get(providerClientId) as { n: number };
    return r.n;
  }
};
