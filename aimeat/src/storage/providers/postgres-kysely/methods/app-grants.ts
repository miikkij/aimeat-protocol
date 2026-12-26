/**
 * @file src/storage/providers/postgres-kysely/methods/app-grants.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App-grant OAuth tokens for the Postgres+Kysely backend (AppGrant table): the revocable,
 *   scoped grant an owner issues to a hosted app so its app-origin token resolves to `role:'app'` fenced
 *   to approved scopes (H-2 app-origin isolation). Backs POST /token (authorization_code + refresh_token),
 *   the owner's grant list, and revoke. Translated 1:1 from the SQLite/Prisma implementations — `scopes`
 *   is a native Postgres text[] column; timestamps are ISO on the record, Date in the column.
 * @version-history
 *   v1.8.1 — 2026-12-26 — endedByOwnerAt on update and read (Jouni, 2026-12-26).
 *   v1.11.0 — 2026-12-24 — setAppGrantScopesIf writes a live grant only, with the fields that change
 *     together with its words (security review portion 53, F-008447ee23).
 *   v1.10.0 — 2026-12-22 — addAppGrantSpend and giveBackAppGrantSpend: an app's spend counted within its
 *     ceiling in one statement (security review portion 36, F-fba1bbb00d).
 *   v1.9.0 — 2026-12-17 — listAppGrantsForApp: the live grants of one app in one SELECT (security review
 *     portion 24, F-09ff51d90a).
 *   v1.8.0 — 2026-12-13 — approvedByPat on create, update and read: the access token whose session
 *     approved the grant (migration 0163).
 *   v1.7.0 — 2026-12-08 — moveAppGrantsForApp: one UPDATE re-keys every live grant of one app.
 *   v1.6.0 — 2026-11-19 — revokeAppGrantsForApp: one UPDATE for every live grant of one app.
 *   v1.5.1 — 2026-10-23 — The freshest-grant read takes LIMIT 1 (check:unbounded-lists).
 *   v1.5.0 — 2026-10-18 — setAppGrantScopesIf: one UPDATE conditional on the scope list that was read (check:atomic-writes, boot migrations).
 *   v1.4.0 — 2026-09-26 — ownerAddedScopes (migration 0084): the words the owner added by hand.
 *   v1.0.0 — 2026-07-16 — Phase 5: app-grant tokens on Postgres+Kysely.
 *   v1.3.0 — 2026-09-09 — deleteAppGrant deleted: no caller (a grant is revoked, never removed).
 *   v1.2.0 — 2026-09-05 — scopesFixedAt (migration 0069): the owner narrowed the grant by hand.
 *   v1.1.0 — 2026-07-25 — Add getAppGrantByOwnerAndApp for the one-live-grant-per-(owner, app)
 *     invariant (migration 0012 dedupes + enforces it with a partial unique index).
 */
import { sql, type Selectable } from 'kysely';
import type { AppGrantRecord } from '../../../interface.js';
import type { AppGrantScopeWrite } from '../../../repositories/app-grant.repository.js';
import type { AppGrant } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { appIdIs, dbError, scopeListIs } from '../helpers.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();
const isoN = (t: Date | string | null | undefined): string | null => (t == null ? null : iso(t));

function toGrant(r: Selectable<AppGrant>): AppGrantRecord {
  return {
    grantId: r.grantId, app: r.app, appName: r.appName, appOrigin: r.appOrigin, owner: r.owner, gaii: r.gaii,
    scopes: r.scopes ?? [], refreshTokenHash: r.refreshTokenHash ?? null,
    spendCapMorsels: r.spendCapMorsels ?? null, spentMorsels: r.spentMorsels ?? 0,
    scopesFixedAt: isoN(r.scopesFixedAt), ownerAddedScopes: r.ownerAddedScopes ?? [],
    createdAt: iso(r.createdAt), lastUsedAt: isoN(r.lastUsedAt), revoked: r.revoked,
    ...(r.approvedByPat ? { approvedByPat: r.approvedByPat } : {}),
    ...(r.endedByOwnerAt ? { endedByOwnerAt: iso(r.endedByOwnerAt) } : {}),
  };
}

export const appGrantMethods = {
  async createAppGrant(this: PostgresKyselyStorage, grant: AppGrantRecord): Promise<AppGrantRecord> {
    await this.db.insertInto('AppGrant').values({
      grantId: grant.grantId, app: grant.app, appName: grant.appName, appOrigin: grant.appOrigin,
      owner: grant.owner, gaii: grant.gaii, scopes: grant.scopes ?? [], refreshTokenHash: grant.refreshTokenHash ?? null,
      spendCapMorsels: grant.spendCapMorsels ?? null, spentMorsels: grant.spentMorsels ?? 0,
      ownerAddedScopes: grant.ownerAddedScopes ?? [],
      createdAt: new Date(grant.createdAt), lastUsedAt: grant.lastUsedAt ? new Date(grant.lastUsedAt) : null,
      revoked: grant.revoked ?? false, approvedByPat: grant.approvedByPat ?? null,
    }).execute();
    return grant;
  },
  async getAppGrant(this: PostgresKyselyStorage, grantId: string): Promise<AppGrantRecord | null> {
    const r = await this.db.selectFrom('AppGrant').selectAll().where('grantId', '=', grantId).executeTakeFirst();
    return r ? toGrant(r) : null;
  },
  async getAppGrantByRefreshHash(this: PostgresKyselyStorage, tokenHash: string): Promise<AppGrantRecord | null> {
    const r = await this.db.selectFrom('AppGrant').selectAll().where('refreshTokenHash', '=', tokenHash).executeTakeFirst();
    return r ? toGrant(r) : null;
  },
  async getAppGrantByOwnerAndApp(this: PostgresKyselyStorage, owner: string, app: string): Promise<AppGrantRecord | null> {
    // Ordered + first rather than a bare lookup: the partial unique index guarantees at most one live
    // row, but a DB that predates the index (pre-dedupe boot) must still resolve deterministically to
    // the freshest grant instead of an arbitrary leftover. NULLS LAST — an unused grant never wins.
    const r = await this.db.selectFrom('AppGrant').selectAll()
      .where('owner', '=', owner).where('app', '=', app).where('revoked', '=', false)
      .orderBy('lastUsedAt', (ob) => ob.desc().nullsLast()).orderBy('createdAt', 'desc')
      .limit(1)
      .executeTakeFirst();
    return r ? toGrant(r) : null;
  },
  async listAppGrantsByOwner(this: PostgresKyselyStorage, owner: string): Promise<AppGrantRecord[]> {
    return (await this.db.selectFrom('AppGrant').selectAll().where('owner', '=', owner).orderBy('createdAt', 'desc').execute()).map(toGrant);
  },
  async listAppGrants(this: PostgresKyselyStorage): Promise<AppGrantRecord[]> {
    return (await this.db.selectFrom('AppGrant').selectAll().where('revoked', '=', false).orderBy('createdAt', 'desc').execute()).map(toGrant);
  },
  async updateAppGrant(
    this: PostgresKyselyStorage,
    grantId: string,
    updates: Partial<Pick<AppGrantRecord, 'refreshTokenHash' | 'lastUsedAt' | 'revoked' | 'scopes' | 'spendCapMorsels' | 'spentMorsels' | 'scopesFixedAt' | 'ownerAddedScopes' | 'approvedByPat' | 'endedByOwnerAt'>>,
  ): Promise<AppGrantRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.approvedByPat !== undefined) data.approvedByPat = updates.approvedByPat;
    if (updates.endedByOwnerAt !== undefined) data.endedByOwnerAt = updates.endedByOwnerAt ? new Date(updates.endedByOwnerAt) : null;
    if (updates.ownerAddedScopes !== undefined) data.ownerAddedScopes = updates.ownerAddedScopes;
    if (updates.refreshTokenHash !== undefined) data.refreshTokenHash = updates.refreshTokenHash;
    if (updates.lastUsedAt !== undefined) data.lastUsedAt = updates.lastUsedAt ? new Date(updates.lastUsedAt) : null;
    if (updates.revoked !== undefined) data.revoked = updates.revoked;
    if (updates.scopes !== undefined) data.scopes = updates.scopes;
    if (updates.spendCapMorsels !== undefined) data.spendCapMorsels = updates.spendCapMorsels;
    if (updates.spentMorsels !== undefined) data.spentMorsels = updates.spentMorsels;
    if (updates.scopesFixedAt !== undefined) data.scopesFixedAt = updates.scopesFixedAt ? new Date(updates.scopesFixedAt) : null;
    if (Object.keys(data).length === 0) return this.getAppGrant(grantId);
    const rows = await this.db.updateTable('AppGrant').set(data as never).where('grantId', '=', grantId).returningAll().execute();
    return rows[0] ? toGrant(rows[0]) : null;
  },
  async addAppGrantSpend(this: PostgresKyselyStorage, grantId: string, morsels: number): Promise<boolean> {
    try {
      const r = await this.db.updateTable('AppGrant').set({ spentMorsels: sql`"spentMorsels" + ${morsels}` } as never)
        .where('grantId', '=', grantId)
        .where(sql<boolean>`("spendCapMorsels" IS NULL OR "spentMorsels" + ${morsels} <= "spendCapMorsels")`)
        .executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    } catch (err) { throw dbError('addAppGrantSpend', err); }
  },
  async giveBackAppGrantSpend(this: PostgresKyselyStorage, grantId: string, morsels: number): Promise<void> {
    try {
      await this.db.updateTable('AppGrant').set({ spentMorsels: sql`GREATEST(0, "spentMorsels" - ${morsels})` } as never)
        .where('grantId', '=', grantId).execute();
    } catch (err) { throw dbError('giveBackAppGrantSpend', err); }
  },
  async setAppGrantScopesIf(this: PostgresKyselyStorage, grantId: string, expected: readonly string[], next: string[], also: AppGrantScopeWrite = {}): Promise<boolean> {
    const data: Record<string, unknown> = { scopes: next };
    if (also.ownerAddedScopes !== undefined) data.ownerAddedScopes = also.ownerAddedScopes;
    if (also.refreshTokenHash !== undefined) data.refreshTokenHash = also.refreshTokenHash;
    if (also.lastUsedAt !== undefined) data.lastUsedAt = also.lastUsedAt ? new Date(also.lastUsedAt) : null;
    if (also.scopesFixedAt !== undefined) data.scopesFixedAt = also.scopesFixedAt ? new Date(also.scopesFixedAt) : null;
    if (also.approvedByPat !== undefined) data.approvedByPat = also.approvedByPat;
    try {
      const r = await this.db.updateTable('AppGrant').set(data as never)
        .where('grantId', '=', grantId).where('revoked', '=', false).where(scopeListIs('scopes', expected)).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    } catch (err) { throw dbError('setAppGrantScopesIf', err); }
  },
  async revokeAppGrantsForApp(this: PostgresKyselyStorage, appId: string): Promise<number> {
    try {
      const r = await this.db.updateTable('AppGrant').set({ revoked: true, refreshTokenHash: null } as never)
        .where('revoked', '=', false).where(appIdIs('app', appId))
        .executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0);
    } catch (err) { throw dbError('revokeAppGrantsForApp', err); }
  },
  async listAppGrantsForApp(this: PostgresKyselyStorage, appId: string): Promise<AppGrantRecord[]> {
    try {
      return (await this.db.selectFrom('AppGrant').selectAll()
        .where('revoked', '=', false).where(appIdIs('app', appId))
        .orderBy('createdAt', 'desc').execute()).map(toGrant);
    } catch (err) { throw dbError('listAppGrantsForApp', err); }
  },

  async moveAppGrantsForApp(this: PostgresKyselyStorage, fromApp: string, toApp: string): Promise<number> {
    try {
      const r = await this.db.updateTable('AppGrant').set({ app: toApp } as never)
        .where('revoked', '=', false).where(appIdIs('app', fromApp))
        .executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0);
    } catch (err) { throw dbError('moveAppGrantsForApp', err); }
  },
};
