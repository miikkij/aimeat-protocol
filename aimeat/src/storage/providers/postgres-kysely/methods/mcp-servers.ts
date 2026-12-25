/**
 * @file src/storage/providers/postgres-kysely/methods/mcp-servers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres+Kysely implementation of the remote MCP server store.
 *
 *   claimMcpRefresh() is the one method here that is a concurrency primitive rather than CRUD. It
 *   is a CONDITIONAL UPDATE, not read-then-write: Postgres serialises the row update, so exactly
 *   one concurrent caller sees a rowcount of 1 and the rest see 0. Doing it in application code
 *   would leave open the very window it exists to close, and several MCP servers invalidate the old
 *   refresh token as they issue a new one — so the loser of that race ends up holding a dead token
 *   and parks a perfectly healthy server in needs_reauth.
 * @structure mcpServerMethods — attach · read · patch · credential · tool cache · refresh claim
 * @usage merged onto PostgresKyselyStorage.prototype in ../index.ts
 * @version-history
 *   v1.3.0 — 2026-12-25 — updateMcpUserCredential, and `renewalOf` / `judgedOn` on the credential and
 *     status writers: a renewal or a verdict lands only on the credential it is about (security review
 *     portion 58, F-84ce316380).
 *   v1.2.0 — 2026-11-02 — A person's own sign-in on a shared server ("McpUserCredential",
 *     migrations/0123_mcp_user_credentials.sql); deleting a server deletes its personal sign-ins.
 *   v1.1.0 — 2026-11-01 — updateMcpServerCredential writes the auth mode when given.
 *   v1.0.0 — 2026-09-16 — Phase 1 of the MCP proxy. Schema: migrations/0076_mcp_servers.sql.
 */
import { sql } from 'kysely';
import type { Selectable, Kysely } from 'kysely';
import type { McpServerQuery, McpServerPatch } from '../../../repositories/mcp-server.repository.js';
import type {
  McpServerRecord, McpServerStatus, McpOwnership, McpTransport,
  McpAuthMode, McpCallerIdentity, McpExposure, RemoteToolSnapshot,
  McpAvailability, McpPrice, McpUserCredentialRecord,
} from '../../../../models/mcp-server-schemas.js';
import type { McpServer as McpServerRow, McpUserCredential as McpUserCredentialRow, Json, DB } from '../db-types.js';
import { jsonb } from '../helpers.js';

/**
 * What these methods need of the object they are merged onto, and nothing more.
 *
 * A structural type rather than `import type { PostgresKyselyStorage }`, which is what the older
 * method files do: that import makes index.ts -> methods/x.ts -> index.ts a cycle, and
 * dependency-cruiser is right to call it one. The older cycles are grandfathered in the known
 * list; a new one is not, and re-seeding that list to admit this file would forgive every other
 * entry in it at the same time. These methods only ever touch `this.db`, which on this provider is
 * a getter returning the open transaction when there is one, so the structural type keeps the
 * ambient-transaction behaviour exactly as it was.
 */
interface HasDb { db: Kysely<DB> }

function toMcpServer(r: Selectable<McpServerRow>): McpServerRecord {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    description: r.description ?? '',
    ownership: r.ownership as McpOwnership,
    ownerGhii: r.ownerGhii ?? null,
    organismId: r.organismId ?? null,
    ws: r.ws ?? null,
    createdBy: r.createdBy,
    transport: r.transport as unknown as McpTransport,
    auth: r.auth as McpAuthMode,
    credential: r.credential ?? null,
    credentialShape: (r.credentialShape as 'oauth2' | 'static' | null) ?? null,
    expiresAt: r.expiresAt ?? null,
    providerClientId: r.providerClientId ?? null,
    callerIdentity: r.callerIdentity as McpCallerIdentity,
    exposure: r.exposure as McpExposure,
    toolCache: (r.toolCache as unknown as RemoteToolSnapshot[] | null) ?? [],
    toolCacheHash: r.toolCacheHash ?? '',
    lastListedAt: r.lastListedAt ?? null,
    availability: (r.availability as McpAvailability | null) ?? null,
    allowlist: (r.allowlist as unknown as string[] | null) ?? [],
    price: (r.price as unknown as McpPrice | null) ?? null,
    directory: (r.directory as unknown as McpServerRecord['directory'] | null)
      ?? { listed: false, visibility: 'private', tags: [] },
    enabled: r.enabled,
    status: r.status as McpServerStatus,
    lastOkAt: r.lastOkAt ?? null,
    lastError: r.lastError ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export const mcpServerMethods = {
  async createMcpServer(this: HasDb, row: McpServerRecord): Promise<void> {
    await this.db.insertInto('McpServer').values({
      id: row.id,
      slug: row.slug,
      title: row.title,
      description: row.description,
      ownership: row.ownership,
      ownerGhii: row.ownerGhii,
      organismId: row.organismId,
      ws: row.ws,
      createdBy: row.createdBy,
      // jsonb() yields a `<json>::jsonb` fragment; kysely-codegen types the column as the VALUE it
      // reads back, so the fragment needs one narrowing cast on the way in.
      transport: jsonb(row.transport) as unknown as Json,
      auth: row.auth,
      credential: row.credential,
      credentialShape: row.credentialShape,
      expiresAt: row.expiresAt,
      providerClientId: row.providerClientId,
      callerIdentity: row.callerIdentity,
      exposure: row.exposure,
      toolCache: jsonb(row.toolCache) as unknown as Json,
      toolCacheHash: row.toolCacheHash,
      lastListedAt: row.lastListedAt,
      availability: row.availability,
      allowlist: jsonb(row.allowlist) as unknown as Json,
      price: row.price ? (jsonb(row.price) as unknown as Json) : null,
      directory: jsonb(row.directory) as unknown as Json,
      enabled: row.enabled,
      status: row.status,
      lastOkAt: row.lastOkAt,
      lastError: row.lastError,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }).execute();
  },

  async getMcpServer(
    this: HasDb, id: string,
  ): Promise<McpServerRecord | undefined> {
    const r = await this.db.selectFrom('McpServer').selectAll()
      .where('id', '=', id).executeTakeFirst();
    return r ? toMcpServer(r) : undefined;
  },

  async findMcpServerBySlug(
    this: HasDb,
    slug: string, ownership: McpOwnership, ownerGhii?: string, organismId?: string,
  ): Promise<McpServerRecord | undefined> {
    let q = this.db.selectFrom('McpServer').selectAll()
      .where('slug', '=', slug)
      .where('ownership', '=', ownership);
    // Matches the COALESCE in the unique index: NULL never equals NULL, so a bare `= null` would
    // never find a node-wide server and the operator's registry would be unreachable by name.
    q = ownerGhii === undefined ? q.where('ownerGhii', 'is', null) : q.where('ownerGhii', '=', ownerGhii);
    q = organismId === undefined ? q.where('organismId', 'is', null) : q.where('organismId', '=', organismId);
    const r = await q.executeTakeFirst();
    return r ? toMcpServer(r) : undefined;
  },

  async listMcpServers(
    this: HasDb, query: McpServerQuery = {},
  ): Promise<McpServerRecord[]> {
    let q = this.db.selectFrom('McpServer').selectAll();
    if (query.ownership) q = q.where('ownership', '=', query.ownership);
    if (query.ownerGhii) q = q.where('ownerGhii', '=', query.ownerGhii);
    if (query.organismId) q = q.where('organismId', '=', query.organismId);
    if (query.ws) q = q.where('ws', '=', query.ws);
    if (query.status) q = q.where('status', '=', query.status);
    if (query.enabled !== undefined) q = q.where('enabled', '=', query.enabled);
    // The jsonb path, not a text match: a server whose TAGS happened to contain the word "listed"
    // would match a text search, and the discovery source would then publish a private server.
    // COALESCE because a row written before `directory` gained the key reads NULL, and NULL is not
    // false in SQL — an unlisted server would answer neither `listed: true` nor `listed: false`.
    if (query.listed !== undefined) {
      q = q.where(
        sql<boolean>`COALESCE(("directory"->>'listed')::boolean, false) = ${query.listed}`,
      );
    }
    const rows = await q.orderBy('createdAt', 'desc').execute();
    return rows.map(toMcpServer);
  },

  async updateMcpServer(
    this: HasDb, id: string, patch: McpServerPatch,
  ): Promise<void> {
    const set: Record<string, unknown> = {};
    if (patch.title !== undefined) set.title = patch.title;
    if (patch.description !== undefined) set.description = patch.description;
    if (patch.transport !== undefined) set.transport = jsonb(patch.transport);
    if (patch.callerIdentity !== undefined) set.callerIdentity = patch.callerIdentity;
    if (patch.exposure !== undefined) set.exposure = patch.exposure;
    if (patch.directory !== undefined) set.directory = jsonb(patch.directory);
    if (patch.enabled !== undefined) set.enabled = patch.enabled;
    if (patch.availability !== undefined) set.availability = patch.availability;
    if (patch.allowlist !== undefined) set.allowlist = jsonb(patch.allowlist);
    if (patch.price !== undefined) set.price = patch.price ? jsonb(patch.price) : null;
    if (!Object.keys(set).length) return;
    set.updatedAt = new Date().toISOString();
    await this.db.updateTable('McpServer')
      .set(set as never).where('id', '=', id).execute();
  },

  async updateMcpServerCredential(
    this: HasDb, id: string, credential: string | null, expiresAt: string | null, auth?: McpAuthMode, renewalOf?: string,
  ): Promise<boolean> {
    // status back to active and lastError cleared: a token exchange that worked is exactly the
    // evidence that whatever was wrong no longer is.
    let q = this.db.updateTable('McpServer').set({
      credential, expiresAt, ...(auth ? { auth } : {}), status: 'active', lastError: null,
      updatedAt: new Date().toISOString(),
    }).where('id', '=', id);
    if (renewalOf !== undefined) q = q.where('credential', '=', renewalOf);
    return ((await q.executeTakeFirst()).numUpdatedRows ?? 0n) > 0n;
  },

  async setMcpServerStatus(
    this: HasDb, id: string, status: McpServerStatus, error?: string | null, judgedOn?: string | null,
  ): Promise<boolean> {
    let q = this.db.updateTable('McpServer')
      .set({ status, lastError: error ?? null, updatedAt: new Date().toISOString() })
      .where('id', '=', id);
    // null is a verdict about a server that held no credential, and NULL never equals NULL.
    if (judgedOn !== undefined) q = q.where('credential', 'is not distinct from', judgedOn);
    return ((await q.executeTakeFirst()).numUpdatedRows ?? 0n) > 0n;
  },

  async touchMcpServerOk(this: HasDb, id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.updateTable('McpServer')
      .set({ lastOkAt: now, lastError: null, status: 'active', updatedAt: now })
      .where('id', '=', id).execute();
  },

  async setMcpServerToolCache(
    this: HasDb, id: string, tools: RemoteToolSnapshot[], hash: string,
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db.updateTable('McpServer').set({
      toolCache: jsonb(tools) as unknown as Json,
      toolCacheHash: hash,
      lastListedAt: now,
      updatedAt: now,
    }).where('id', '=', id).execute();
  },

  async claimMcpRefresh(
    this: HasDb, id: string, staleAfterMs: number,
  ): Promise<boolean> {
    const now = Date.now();
    const staleBefore = new Date(now - staleAfterMs).toISOString();
    const res = await this.db.updateTable('McpServer')
      .set({ refreshClaimedAt: new Date(now).toISOString() })
      .where('id', '=', id)
      .where((eb) => eb.or([
        eb('refreshClaimedAt', 'is', null),
        // A crash mid-refresh must not wedge the server permanently.
        eb('refreshClaimedAt', '<', staleBefore),
      ]))
      .executeTakeFirst();
    return (res.numUpdatedRows ?? 0n) > 0n;
  },

  async releaseMcpRefresh(this: HasDb, id: string): Promise<void> {
    await this.db.updateTable('McpServer')
      .set({ refreshClaimedAt: null })
      .where('id', '=', id).execute();
  },

  async deleteMcpServer(this: HasDb, id: string): Promise<void> {
    // The personal sign-ins go with the server, in one transaction: a token for a server nobody can
    // reach any more is a token nobody can see or remove.
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('McpUserCredential').where('serverId', '=', id).execute();
      await trx.deleteFrom('McpServer').where('id', '=', id).execute();
    });
  },

  async deleteMcpServersByOwner(
    this: HasDb, ownerGhii: string,
  ): Promise<number> {
    const res = await this.db.deleteFrom('McpServer')
      .where('ownerGhii', '=', ownerGhii).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0n);
  },

  async getMcpUserCredential(
    this: HasDb, serverId: string, ownerGhii: string,
  ): Promise<McpUserCredentialRecord | undefined> {
    const r = await this.db.selectFrom('McpUserCredential').selectAll()
      .where('serverId', '=', serverId).where('ownerGhii', '=', ownerGhii).executeTakeFirst();
    return r ? toMcpUserCredential(r) : undefined;
  },

  async listMcpUserCredentials(this: HasDb, ownerGhii: string): Promise<McpUserCredentialRecord[]> {
    const rows = await this.db.selectFrom('McpUserCredential').selectAll()
      .where('ownerGhii', '=', ownerGhii).orderBy('createdAt').execute();
    return rows.map(toMcpUserCredential);
  },

  async putMcpUserCredential(
    this: HasDb, serverId: string, ownerGhii: string, credential: string, expiresAt: string | null,
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.db.insertInto('McpUserCredential').values({
      serverId, ownerGhii, credential, expiresAt, status: 'active', lastError: null, createdAt: now, updatedAt: now,
    }).onConflict((oc) => oc.columns(['serverId', 'ownerGhii']).doUpdateSet({
      credential, expiresAt, status: 'active', lastError: null, updatedAt: now,
    })).execute();
  },

  async updateMcpUserCredential(
    this: HasDb, serverId: string, ownerGhii: string, credential: string, expiresAt: string | null, renewalOf: string,
  ): Promise<boolean> {
    const r = await this.db.updateTable('McpUserCredential')
      .set({ credential, expiresAt, status: 'active', lastError: null, updatedAt: new Date().toISOString() })
      .where('serverId', '=', serverId).where('ownerGhii', '=', ownerGhii).where('credential', '=', renewalOf)
      .executeTakeFirst();
    return (r.numUpdatedRows ?? 0n) > 0n;
  },

  async setMcpUserCredentialStatus(
    this: HasDb, serverId: string, ownerGhii: string, status: 'active' | 'needs_reauth', error?: string | null, judgedOn?: string,
  ): Promise<boolean> {
    let q = this.db.updateTable('McpUserCredential')
      .set({ status, lastError: error ?? null, updatedAt: new Date().toISOString() })
      .where('serverId', '=', serverId).where('ownerGhii', '=', ownerGhii);
    if (judgedOn !== undefined) q = q.where('credential', '=', judgedOn);
    return ((await q.executeTakeFirst()).numUpdatedRows ?? 0n) > 0n;
  },

  async claimMcpUserRefresh(
    this: HasDb, serverId: string, ownerGhii: string, staleAfterMs: number,
  ): Promise<boolean> {
    const now = Date.now();
    const staleBefore = new Date(now - staleAfterMs).toISOString();
    // A conditional UPDATE, as claimMcpRefresh: exactly one concurrent caller sees a rowcount of 1.
    const res = await this.db.updateTable('McpUserCredential')
      .set({ refreshClaimedAt: new Date(now).toISOString() })
      .where('serverId', '=', serverId).where('ownerGhii', '=', ownerGhii)
      .where((eb) => eb.or([eb('refreshClaimedAt', 'is', null), eb('refreshClaimedAt', '<', staleBefore)]))
      .executeTakeFirst();
    return (res.numUpdatedRows ?? 0n) > 0n;
  },

  async releaseMcpUserRefresh(this: HasDb, serverId: string, ownerGhii: string): Promise<void> {
    await this.db.updateTable('McpUserCredential').set({ refreshClaimedAt: null })
      .where('serverId', '=', serverId).where('ownerGhii', '=', ownerGhii).execute();
  },

  async deleteMcpUserCredential(this: HasDb, serverId: string, ownerGhii: string): Promise<boolean> {
    const res = await this.db.deleteFrom('McpUserCredential')
      .where('serverId', '=', serverId).where('ownerGhii', '=', ownerGhii).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0n) > 0;
  },

  async deleteMcpUserCredentialsByOwner(this: HasDb, ownerGhii: string): Promise<number> {
    const res = await this.db.deleteFrom('McpUserCredential').where('ownerGhii', '=', ownerGhii).executeTakeFirst();
    return Number(res.numDeletedRows ?? 0n);
  },
};

function toMcpUserCredential(r: Selectable<McpUserCredentialRow>): McpUserCredentialRecord {
  return {
    serverId: r.serverId,
    ownerGhii: r.ownerGhii,
    credential: r.credential,
    expiresAt: r.expiresAt ?? null,
    status: r.status === 'needs_reauth' ? 'needs_reauth' : 'active',
    lastError: r.lastError ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}
