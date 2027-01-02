/**
 * @file src/storage/providers/postgres-kysely/methods/connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres+Kysely implementation of the outbound connection store (TARGET-057).
 *
 *   Two methods here are concurrency primitives rather than CRUD, and both exist because of failures
 *   this codebase has actually produced:
 *
 *   claimConnectionRefresh() is a CONDITIONAL UPDATE, not read-then-write. Postgres serialises the
 *   row update, so exactly one concurrent caller sees a rowcount of 1 and the rest see 0. Doing this
 *   in application code would leave the window it is meant to close.
 *
 *   openPublishAttempt() is an INSERT ... ON CONFLICT DO NOTHING followed by a read of whatever is
 *   now there. The unique index does the arbitration; a check-then-insert would let two racing
 *   retries both publish, which is the double-post this table exists to prevent.
 * @structure connectionMethods — connections · delegations · publish attempts
 * @usage merged onto PostgresKyselyStorage.prototype in ../index.ts
 * @version-history
 *   2027-01-02 — deleteDelegation.
 *   v1.7.1 — 2026-12-25 — deleteConnection joins an open transaction (security review portion 58).
 *   v1.7.0 — 2026-12-25 — An attempt keeps the caption of an own publish (migration 0187).
 *   v1.6.0 — 2026-12-25 — The post of a waiting attempt (0186), endWaitingAttempt, channelOwner (security
 *     review, decisions of portions 53 and 54).
 *   v1.5.0 — 2026-12-25 — unconfirmStaleAttempts (security review, decisions of portions 53 and 54).
 *   v1.4.0 — 2026-12-25 — Conditional renewal and status change, deleteConnection with its
 *     delegations, one attemptWhere for the list and the count (with publisherOwner, and an empty id
 *     list that matches nothing), setAsideUnconfirmedAttempt (security review portion 54).
 *   v1.3.0 — 2026-12-11 — deletePublishAttemptsBefore: the retention sweep of finished attempts.
 *   v1.2.1 — 2026-12-06 — updateConnectionCredential sets providerClientId when it is given.
 *   v1.2.0 — 2026-08-08 — reopenPublishAttempt: a conditional UPDATE ... RETURNING, so two callers
 *     racing the same retry of a dead attempt still produce exactly one publish.
 *   v1.1.0 — 2026-08-02 — The attempt counters accept several connection ids: a provider's daily
 *     allowance belongs to the app registration rather than to one account.
 *   v1.0.0 — 2026-08-02 — TARGET-057 Phase 1. Schema: migrations/0021_connections.sql.
 */
import { sql, type Expression, type ExpressionBuilder, type Selectable, type SqlBool } from 'kysely';
import type { ConnectionQuery, PublishAttemptQuery } from '../../../repositories/connection.repository.js';
import type {
  ConnectionRecord, ConnectionStatus, CredentialShape, ConnectionMode,
  DelegationRecord, ModerationMode, PublishAttempt, NewPublishAttempt, PublishStatus,
  ProviderClientRecord, PublishMetricSample, WaitingPost,
} from '../../../../models/connection-schemas.js';
import type {
  Connection as ConnectionRow,
  ConnectionDelegation as DelegationRow,
  PublishAttempt as PublishAttemptRow,
  ProviderClient as ProviderClientRow,
  PublishMetric as PublishMetricRow,
  DB,
  Json,
} from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';

function toConnection(r: Selectable<ConnectionRow>): ConnectionRecord {
  return {
    id: r.id,
    principal: r.principal,
    mode: r.mode as ConnectionMode,
    provider: r.provider,
    instance: r.instance ?? null,
    accountLabel: r.accountLabel,
    externalId: r.externalId,
    credential: r.credential,
    credentialShape: r.credentialShape as CredentialShape,
    scopes: (r.scopes as string[] | null) ?? [],
    expiresAt: r.expiresAt ?? null,
    status: r.status as ConnectionStatus,
    lastOkAt: r.lastOkAt ?? null,
    lastError: r.lastError ?? null,
    providerClientId: r.providerClientId ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toDelegation(r: Selectable<DelegationRow>): DelegationRecord {
  return {
    id: r.id,
    connectionId: r.connectionId,
    appId: r.appId,
    action: r.action,
    fixed: (r.fixed as Record<string, unknown> | null) ?? {},
    perUserLimit: (r.perUserLimit as { count: number; windowHours: number } | null) ?? null,
    moderation: r.moderation as ModerationMode,
    enabled: r.enabled,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toAttempt(r: Selectable<PublishAttemptRow>): PublishAttempt {
  return {
    id: r.id,
    idempotencyKey: r.idempotencyKey,
    publisher: r.publisher,
    connectionId: r.connectionId,
    delegationId: r.delegationId ?? null,
    storageKey: r.storageKey,
    status: r.status as PublishStatus,
    externalRef: r.externalRef ?? null,
    error: r.error ?? null,
    ...(r.post ? { post: r.post as unknown as WaitingPost } : {}),
    caption: r.caption ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toMetric(r: Selectable<PublishMetricRow>): PublishMetricSample {
  return {
    id: r.id,
    attemptId: r.attemptId,
    fetchedAt: r.fetchedAt,
    // null stays null. A provider that does not report a number reported nothing, and turning that
    // into 0 invents a measurement.
    impressions: r.impressions ?? null,
    likes: r.likes ?? null,
    comments: r.comments ?? null,
    shares: r.shares ?? null,
    raw: (r.raw as Record<string, unknown> | null) ?? {},
  };
}

function toProviderClient(r: Selectable<ProviderClientRow>): ProviderClientRecord {
  return {
    id: r.id,
    provider: r.provider,
    instance: r.instance ?? null,
    principal: r.principal ?? null,
    clientId: r.clientId,
    clientSecret: r.clientSecret,
    tenant: r.tenant ?? null,
    registeredAt: r.registeredAt,
  };
}

/** The one narrowing of the attempts, for the list and for the count. */
function attemptWhere(query: PublishAttemptQuery) {
  return (eb: ExpressionBuilder<DB, 'PublishAttempt'>) => {
    const all: Expression<SqlBool>[] = [];
    if (query.publisher) all.push(eb('publisher', '=', query.publisher));
    if (query.publisherOwner) {
      // right() rather than LIKE: a name may hold `_` or `%`, which LIKE reads as a wildcard.
      const ofOwner = `#${query.publisherOwner}`;
      all.push(eb.or([
        eb('publisher', '=', query.publisherOwner),
        sql<boolean>`right("publisher", char_length(${ofOwner}::text)) = ${ofOwner}::text`,
      ]));
    }
    // One id or several: a provider's daily allowance usually belongs to the APP rather than to
    // one account, so counting a single connection answers a question nobody asked.
    if (Array.isArray(query.connectionId)) {
      // `in ()` is invalid SQL, and an empty list matches nothing.
      all.push(query.connectionId.length ? eb('connectionId', 'in', query.connectionId) : sql<boolean>`false`);
    } else if (query.connectionId) {
      all.push(eb('connectionId', '=', query.connectionId));
    }
    if (query.delegationId) all.push(eb('delegationId', '=', query.delegationId));
    if (query.channelOwner) {
      const ofOwner = `#${query.channelOwner}`;
      all.push(eb('connectionId', 'in', eb.selectFrom('Connection').select('id').where(c => c.or([
        c('principal', '=', query.channelOwner!),
        sql<boolean>`right("principal", char_length(${ofOwner}::text)) = ${ofOwner}::text`,
      ]))));
    }
    if (query.status) {
      all.push(Array.isArray(query.status) ? eb('status', 'in', query.status) : eb('status', '=', query.status));
    }
    if (query.since) all.push(eb('createdAt', '>=', query.since));
    return eb.and(all);
  };
}

export const connectionMethods = {
  async createConnection(this: PostgresKyselyStorage, row: ConnectionRecord): Promise<void> {
    await this.db.insertInto('Connection').values({
      id: row.id,
      principal: row.principal,
      mode: row.mode,
      provider: row.provider,
      instance: row.instance,
      accountLabel: row.accountLabel,
      externalId: row.externalId,
      credential: row.credential,
      credentialShape: row.credentialShape,
      // jsonb() yields a `<json>::jsonb` fragment; kysely-codegen types the column as the VALUE it
      // reads back, so the fragment needs one narrowing cast on the way in.
      scopes: jsonb(row.scopes) as unknown as Json,
      expiresAt: row.expiresAt,
      status: row.status,
      lastOkAt: row.lastOkAt,
      lastError: row.lastError,
      providerClientId: row.providerClientId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }).execute();
  },

  async getConnection(this: PostgresKyselyStorage, id: string): Promise<ConnectionRecord | undefined> {
    const r = await this.db.selectFrom('Connection').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toConnection(r) : undefined;
  },

  async findConnection(
    this: PostgresKyselyStorage,
    principal: string, provider: string, externalId: string, instance: string | null,
  ): Promise<ConnectionRecord | undefined> {
    let q = this.db.selectFrom('Connection').selectAll()
      .where('principal', '=', principal)
      .where('provider', '=', provider)
      .where('externalId', '=', externalId);
    // Matches the COALESCE in the unique index: NULL never equals NULL, so a bare `= null` would
    // never find a fixed-endpoint provider's row and every reconnect would insert a duplicate.
    q = instance === null ? q.where('instance', 'is', null) : q.where('instance', '=', instance);
    const r = await q.executeTakeFirst();
    return r ? toConnection(r) : undefined;
  },

  async listConnections(this: PostgresKyselyStorage, query: ConnectionQuery = {}): Promise<ConnectionRecord[]> {
    let q = this.db.selectFrom('Connection').selectAll();
    if (query.principal) q = q.where('principal', '=', query.principal);
    if (query.provider) q = q.where('provider', '=', query.provider);
    if (query.mode) q = q.where('mode', '=', query.mode);
    if (query.status) q = q.where('status', '=', query.status);
    const rows = await q.orderBy('createdAt', 'desc').execute();
    return rows.map(toConnection);
  },

  async updateConnectionCredential(
    this: PostgresKyselyStorage,
    id: string, credential: string, expiresAt: string | null, scopes?: string[], providerClientId?: string | null,
    renewalOf?: string,
  ): Promise<boolean> {
    // A successful token exchange IS the evidence that whatever was wrong no longer is, so status
    // and lastError are cleared here rather than needing a second call somebody could forget.
    let q = this.db.updateTable('Connection').set({
      credential,
      expiresAt,
      ...(scopes ? { scopes: jsonb(scopes) as unknown as Json } : {}),
      ...(providerClientId !== undefined ? { providerClientId } : {}),
      status: 'active',
      lastError: null,
      updatedAt: new Date().toISOString(),
    }).where('id', '=', id);
    if (renewalOf !== undefined) q = q.where('credential', '=', renewalOf);
    return ((await q.executeTakeFirst()).numUpdatedRows ?? 0n) > 0n;
  },

  async setConnectionStatus(
    this: PostgresKyselyStorage, id: string, status: ConnectionStatus, error?: string | null, judgedOn?: string,
  ): Promise<boolean> {
    let q = this.db.updateTable('Connection').set({
      status,
      ...(error !== undefined ? { lastError: error } : {}),
      updatedAt: new Date().toISOString(),
    }).where('id', '=', id);
    if (judgedOn !== undefined) q = q.where('credential', '=', judgedOn);
    return ((await q.executeTakeFirst()).numUpdatedRows ?? 0n) > 0n;
  },

  async touchConnectionOk(this: PostgresKyselyStorage, id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.updateTable('Connection')
      .set({ lastOkAt: now, updatedAt: now })
      .where('id', '=', id).execute();
  },

  async deleteConnection(this: PostgresKyselyStorage, id: string): Promise<void> {
    // Delegations first, as in deleteConnectionsByPrincipal below: they have no foreign key.
    // this.transaction joins one that is open; this.db.transaction() is refused inside one.
    await this.transaction(async () => {
      await this.db.deleteFrom('ConnectionDelegation').where('connectionId', '=', id).execute();
      await this.db.deleteFrom('Connection').where('id', '=', id).execute();
    });
  },

  async deleteConnectionsByPrincipal(this: PostgresKyselyStorage, principal: string): Promise<number> {
    // Delegations first: they key on connectionId with no foreign key, so deleting the connections
    // first would leave rows pointing at nothing.
    const ids = (await this.db.selectFrom('Connection').select('id').where('principal', '=', principal).execute())
      .map(r => r.id);
    if (!ids.length) return 0;
    await this.db.deleteFrom('ConnectionDelegation').where('connectionId', 'in', ids).execute();
    const r = await this.db.deleteFrom('Connection').where('principal', '=', principal).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },

  /**
   * One conditional UPDATE. The `where` accepts the claim only when nobody holds it or the holder's
   * claim has gone stale, and Postgres serialises the row, so exactly one concurrent caller comes
   * back with a rowcount of 1.
   */
  async claimConnectionRefresh(
    this: PostgresKyselyStorage, id: string, staleAfterMs: number,
  ): Promise<boolean> {
    const now = Date.now();
    const staleBefore = new Date(now - staleAfterMs).toISOString();
    const res = await this.db.updateTable('Connection')
      .set({ refreshClaimedAt: new Date(now).toISOString() })
      .where('id', '=', id)
      .where((eb) => eb.or([
        eb('refreshClaimedAt', 'is', null),
        // A crash mid-refresh must not wedge the connection permanently.
        eb('refreshClaimedAt', '<', staleBefore),
      ]))
      .executeTakeFirst();
    return (res.numUpdatedRows ?? 0n) > 0n;
  },

  async releaseConnectionRefresh(this: PostgresKyselyStorage, id: string): Promise<void> {
    await this.db.updateTable('Connection')
      .set({ refreshClaimedAt: null })
      .where('id', '=', id).execute();
  },

  async upsertDelegation(this: PostgresKyselyStorage, row: DelegationRecord): Promise<void> {
    await this.db.insertInto('ConnectionDelegation').values({
      id: row.id,
      connectionId: row.connectionId,
      appId: row.appId,
      action: row.action,
      fixed: jsonb(row.fixed) as unknown as Json,
      perUserLimit: (row.perUserLimit ? jsonb(row.perUserLimit) : null) as unknown as Json,
      moderation: row.moderation,
      enabled: row.enabled,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }).onConflict((oc) => oc.columns(['connectionId', 'appId', 'action']).doUpdateSet({
      fixed: jsonb(row.fixed) as unknown as Json,
      perUserLimit: (row.perUserLimit ? jsonb(row.perUserLimit) : null) as unknown as Json,
      moderation: row.moderation,
      enabled: row.enabled,
      updatedAt: row.updatedAt,
    })).execute();
  },

  async getDelegation(this: PostgresKyselyStorage, id: string): Promise<DelegationRecord | undefined> {
    const r = await this.db.selectFrom('ConnectionDelegation').selectAll()
      .where('id', '=', id).executeTakeFirst();
    return r ? toDelegation(r) : undefined;
  },

  async findDelegation(
    this: PostgresKyselyStorage, appId: string, action: string,
  ): Promise<DelegationRecord | undefined> {
    const r = await this.db.selectFrom('ConnectionDelegation').selectAll()
      .where('appId', '=', appId).where('action', '=', action)
      .executeTakeFirst();
    return r ? toDelegation(r) : undefined;
  },

  async listDelegations(this: PostgresKyselyStorage, connectionId?: string): Promise<DelegationRecord[]> {
    let q = this.db.selectFrom('ConnectionDelegation').selectAll();
    if (connectionId) q = q.where('connectionId', '=', connectionId);
    const rows = await q.orderBy('createdAt', 'desc').execute();
    return rows.map(toDelegation);
  },

  async deleteDelegation(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('ConnectionDelegation').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async setDelegationEnabled(this: PostgresKyselyStorage, id: string, enabled: boolean): Promise<void> {
    await this.db.updateTable('ConnectionDelegation')
      .set({ enabled, updatedAt: new Date().toISOString() })
      .where('id', '=', id).execute();
  },

  /**
   * Insert-if-new, then read back whatever is there. The unique index on `idempotencyKey` arbitrates,
   * so a retry racing a slow success gets the FIRST attempt's row and its outcome instead of starting
   * a second publish. The caller tells the two cases apart by comparing the returned id with the one
   * it passed in.
   */
  async openPublishAttempt(this: PostgresKyselyStorage, row: NewPublishAttempt): Promise<PublishAttempt> {
    const now = new Date().toISOString();
    await this.db.insertInto('PublishAttempt').values({
      id: row.id,
      idempotencyKey: row.idempotencyKey,
      publisher: row.publisher,
      connectionId: row.connectionId,
      delegationId: row.delegationId,
      storageKey: row.storageKey,
      status: row.status,
      externalRef: null,
      error: null,
      post: (row.post ? jsonb(row.post) : null) as unknown as Json,
      caption: row.caption ?? null,
      createdAt: now,
      updatedAt: now,
    }).onConflict((oc) => oc.column('idempotencyKey').doNothing()).execute();

    const r = await this.db.selectFrom('PublishAttempt').selectAll()
      .where('idempotencyKey', '=', row.idempotencyKey).executeTakeFirst();
    // The row is guaranteed present: either this insert placed it or the conflicting one did.
    return toAttempt(r as Selectable<PublishAttemptRow>);
  },

  /**
   * Claim a dead attempt so the same message can be tried again. The WHERE clause is the whole
   * safety property: only a row still in a claimable state matches, so of two callers racing the
   * same retry exactly one wins and the loser is answered `replay` as before.
   */
  async reopenPublishAttempt(
    this: PostgresKyselyStorage,
    id: string, status: PublishStatus, claimable: PublishStatus[], post?: WaitingPost,
  ): Promise<PublishAttempt | undefined> {
    if (!claimable.length) return undefined;
    const now = new Date().toISOString();
    const rows = await this.db.updateTable('PublishAttempt')
      .set({ status, error: null, externalRef: null, post: (post ? jsonb(post) : null) as unknown as Json, createdAt: now, updatedAt: now })
      .where('id', '=', id)
      .where('status', 'in', claimable).returningAll().execute();
    return rows.length ? toAttempt(rows[0] as Selectable<PublishAttemptRow>) : undefined;
  },

  async endWaitingAttempt(
    this: PostgresKyselyStorage, id: string, status: 'refused' | 'failed', error: string,
  ): Promise<PublishAttempt | undefined> {
    const rows = await this.db.updateTable('PublishAttempt')
      .set({ status, error, post: null, updatedAt: new Date().toISOString() })
      .where('id', '=', id).where('status', 'in', ['held', 'queued']).returningAll().execute();
    return rows.length ? toAttempt(rows[0] as Selectable<PublishAttemptRow>) : undefined;
  },

  async unconfirmStaleAttempts(
    this: PostgresKyselyStorage, before: string, error: string, id?: string,
  ): Promise<PublishAttempt[]> {
    let q = this.db.updateTable('PublishAttempt')
      .set({ status: 'unconfirmed', error, updatedAt: new Date().toISOString() })
      .where('status', '=', 'in_flight').where('updatedAt', '<', before);
    if (id !== undefined) q = q.where('id', '=', id);
    return (await q.returningAll().execute()).map(r => toAttempt(r as Selectable<PublishAttemptRow>));
  },

  /** The row's own id makes the freed key unique, so any number of them can stand beside each other. */
  async setAsideUnconfirmedAttempt(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.updateTable('PublishAttempt')
      .set({ idempotencyKey: sql<string>`"idempotencyKey" || ':' || "id"` })
      .where('id', '=', id).where('status', '=', 'unconfirmed')
      .where(sql<boolean>`"idempotencyKey" NOT LIKE '%:' || "id"`)
      .executeTakeFirst();
    return (r.numUpdatedRows ?? 0n) > 0n;
  },

  async getPublishAttempt(this: PostgresKyselyStorage, id: string): Promise<PublishAttempt | undefined> {
    const r = await this.db.selectFrom('PublishAttempt').selectAll()
      .where('id', '=', id).executeTakeFirst();
    return r ? toAttempt(r) : undefined;
  },

  async updatePublishAttempt(
    this: PostgresKyselyStorage,
    id: string, patch: Partial<Pick<PublishAttempt, 'status' | 'externalRef' | 'error'>>,
  ): Promise<void> {
    await this.db.updateTable('PublishAttempt').set({
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.externalRef !== undefined ? { externalRef: patch.externalRef } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      updatedAt: new Date().toISOString(),
    }).where('id', '=', id).execute();
  },

  async listPublishAttempts(
    this: PostgresKyselyStorage, query: PublishAttemptQuery = {},
  ): Promise<PublishAttempt[]> {
    const rows = await this.db.selectFrom('PublishAttempt').selectAll()
      .where(attemptWhere(query)).orderBy('createdAt', 'desc').execute();
    return rows.map(toAttempt);
  },

  async countPublishAttempts(this: PostgresKyselyStorage, query: PublishAttemptQuery): Promise<number> {
    const r = await this.db.selectFrom('PublishAttempt')
      .select(({ fn }) => [fn.countAll<string>().as('n')])
      .where(attemptWhere(query)).executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  /** The samples first: they key on attemptId with no foreign key. One transaction, so none orphan. */
  async deletePublishAttemptsBefore(this: PostgresKyselyStorage, before: string): Promise<number> {
    const finished = ['done', 'failed', 'rejected', 'unconfirmed', 'refused'];
    return this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('PublishMetric')
        .where('attemptId', 'in', trx.selectFrom('PublishAttempt').select('id')
          .where('status', 'in', finished).where('updatedAt', '<', before))
        .execute();
      const r = await trx.deleteFrom('PublishAttempt')
        .where('status', 'in', finished).where('updatedAt', '<', before)
        .executeTakeFirst();
      return Number(r.numDeletedRows ?? 0);
    });
  },

  /**
   * Insert-if-new, then read back. Two users arriving from the same Mastodon instance at the same
   * moment must converge on ONE registration; a check-then-insert would let both register and orphan
   * the loser's credentials at the instance with nothing pointing at them.
   */
  async upsertProviderClient(
    this: PostgresKyselyStorage, row: ProviderClientRecord,
  ): Promise<ProviderClientRecord> {
    await this.db.insertInto('ProviderClient').values({
      id: row.id,
      provider: row.provider,
      instance: row.instance,
      principal: null,
      clientId: row.clientId,
      clientSecret: row.clientSecret,
      registeredAt: row.registeredAt,
    }).onConflict((oc) => oc
      .columns(['provider', 'instance'])
      // The index is partial, so the conflict target has to repeat its predicate; without this
      // Postgres cannot match the index and raises a unique violation instead of doing nothing.
      .where('instance', 'is not', null).where('principal', 'is', null)
      .doNothing()).execute();

    const r = await this.db.selectFrom('ProviderClient').selectAll()
      .where('provider', '=', row.provider).where('instance', '=', row.instance)
      .where('principal', 'is', null)
      .executeTakeFirst();
    return toProviderClient(r as Selectable<ProviderClientRow>);
  },

  /**
   * A principal's own client. The principal is IN the query rather than checked afterwards: a
   * lookup that can return someone else's row and is then filtered is a lookup that leaks the day
   * somebody forgets the filter.
   */
  async addPublishMetric(this: PostgresKyselyStorage, row: PublishMetricSample): Promise<void> {
    await this.db.insertInto('PublishMetric').values({
      id: row.id,
      attemptId: row.attemptId,
      fetchedAt: row.fetchedAt,
      impressions: row.impressions,
      likes: row.likes,
      comments: row.comments,
      shares: row.shares,
      raw: jsonb(row.raw ?? {}) as unknown as Json,
    }).execute();
  },

  /** One query for every attempt on the page. N+1 here is a history view that takes a second. */
  async latestPublishMetrics(
    this: PostgresKyselyStorage, attemptIds: string[],
  ): Promise<Map<string, PublishMetricSample>> {
    const out = new Map<string, PublishMetricSample>();
    if (attemptIds.length === 0) return out;
    const rows = await this.db.selectFrom('PublishMetric').selectAll()
      .where('attemptId', 'in', attemptIds)
      .orderBy('attemptId').orderBy('fetchedAt', 'desc')
      .execute();
    // Ordered newest-first per attempt, so the first row seen for an id IS the latest.
    for (const r of rows) {
      if (!out.has(r.attemptId)) out.set(r.attemptId, toMetric(r));
    }
    return out;
  },

  async listPublishMetrics(
    this: PostgresKyselyStorage, attemptId: string,
  ): Promise<PublishMetricSample[]> {
    const rows = await this.db.selectFrom('PublishMetric').selectAll()
      .where('attemptId', '=', attemptId).orderBy('fetchedAt', 'asc').execute();
    return rows.map(toMetric);
  },

  async getPrincipalProviderClient(
    this: PostgresKyselyStorage, provider: string, principal: string,
  ): Promise<ProviderClientRecord | undefined> {
    const r = await this.db.selectFrom('ProviderClient').selectAll()
      .where('provider', '=', provider).where('principal', '=', principal)
      .executeTakeFirst();
    return r ? toProviderClient(r) : undefined;
  },

  async getProviderClientById(
    this: PostgresKyselyStorage, id: string,
  ): Promise<ProviderClientRecord | undefined> {
    const r = await this.db.selectFrom('ProviderClient').selectAll()
      .where('id', '=', id).executeTakeFirst();
    return r ? toProviderClient(r) : undefined;
  },

  async listPrincipalProviderClients(
    this: PostgresKyselyStorage, principal: string,
  ): Promise<ProviderClientRecord[]> {
    const rows = await this.db.selectFrom('ProviderClient').selectAll()
      .where('principal', '=', principal).orderBy('provider').execute();
    return rows.map(toProviderClient);
  },

  /** Replaces rather than accumulates: one brought-along client per principal per provider. */
  async upsertPrincipalProviderClient(
    this: PostgresKyselyStorage, row: ProviderClientRecord,
  ): Promise<ProviderClientRecord> {
    await this.db.insertInto('ProviderClient').values({
      id: row.id,
      provider: row.provider,
      instance: null,
      principal: row.principal,
      clientId: row.clientId,
      clientSecret: row.clientSecret,
      tenant: row.tenant,
      registeredAt: row.registeredAt,
    }).onConflict((oc) => oc
      .columns(['provider', 'principal'])
      .where('principal', 'is not', null)
      .doUpdateSet({
        clientId: row.clientId,
        clientSecret: row.clientSecret,
        // Replaced with the rest: a re-entered app that moved to another directory would otherwise
        // keep pointing at the old one, and the sign-in would fail somewhere else entirely.
        tenant: row.tenant,
        registeredAt: row.registeredAt,
      })).execute();

    const r = await this.db.selectFrom('ProviderClient').selectAll()
      .where('provider', '=', row.provider).where('principal', '=', row.principal)
      .executeTakeFirst();
    return toProviderClient(r as Selectable<ProviderClientRow>);
  },

  async deletePrincipalProviderClient(
    this: PostgresKyselyStorage, provider: string, principal: string,
  ): Promise<boolean> {
    const r = await this.db.deleteFrom('ProviderClient')
      .where('provider', '=', provider).where('principal', '=', principal)
      .executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async countConnectionsByProviderClient(
    this: PostgresKyselyStorage, providerClientId: string,
  ): Promise<number> {
    const r = await this.db.selectFrom('Connection')
      .select(({ fn }) => fn.countAll<string>().as('n'))
      .where('providerClientId', '=', providerClientId)
      .executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  async getProviderClient(
    this: PostgresKyselyStorage, provider: string, instance: string,
  ): Promise<ProviderClientRecord | undefined> {
    const r = await this.db.selectFrom('ProviderClient').selectAll()
      .where('provider', '=', provider).where('instance', '=', instance)
      .executeTakeFirst();
    return r ? toProviderClient(r) : undefined;
  }
};
