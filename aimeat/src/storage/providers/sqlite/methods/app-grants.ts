/**
 * @file src/storage/providers/sqlite/methods/app-grants.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/app-grants.ts (appGrantMethods), so a
 *   fix in one provider finds its twin by file name. Bodies moved verbatim from the files named in the
 *   version history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure appGrantMethods
 * @usage Object.assign(SqliteStorage.prototype, appGrantMethods) in ../index.ts
 * @version-history
 *   v1.4.1 — 2026-12-26 — endedByOwnerAt on update and read (Jouni, 2026-12-26).
 *   v1.7.0 — 2026-12-24 — setAppGrantScopesIf writes a live grant only, with the fields that change
 *     together with its words (security review portion 53, F-008447ee23).
 *   v1.6.0 — 2026-12-22 — addAppGrantSpend and giveBackAppGrantSpend: an app's spend counted within its
 *     ceiling in one statement (security review portion 36, F-fba1bbb00d).
 *   v1.5.0 — 2026-12-17 — listAppGrantsForApp: the live grants of one app in one SELECT (security review
 *     portion 24, F-09ff51d90a).
 *   v1.4.0 — 2026-12-13 — approvedByPat on create, update and read: the access token whose session
 *     approved the grant (migration 0163).
 *   v1.3.0 — 2026-12-08 — moveAppGrantsForApp: one UPDATE re-keys every live grant of one app.
 *   v1.2.0 — 2026-11-19 — revokeAppGrantsForApp: one UPDATE for every live grant of one app.
 *   v1.1.0 — 2026-10-18 — setAppGrantScopesIf: the scope list written only if it still equals the list read (check:atomic-writes, boot migrations).
 *   v1.0.0 — 2026-10-05 — createAppGrant, getAppGrant, getAppGrantByRefreshHash, getAppGrantByOwnerAndApp,
 *     listAppGrantsByOwner, listAppGrants, updateAppGrant, deserializeAppGrant moved here from apps.ts so the
 *     file mirrors postgres-kysely/methods/app-grants.ts (secaudit 2026-10, M8).
 */
import type { AppGrantRecord } from '../../../interface.js';
import type { AppGrantScopeWrite } from '../../../repositories/app-grant.repository.js';
import type { SqliteStorage } from '../index.js';
import { sameScopeList } from '../../../scope-list.js';

/**
 * The condition "the app id in `column` is the named parameter @appId": the owner part (before the
 * first slash) compares without case, the rest with case, as equalAppId (services/app-record/record-keys.ts)
 * does. The Postgres twin is appIdIs in postgres-kysely/helpers.ts.
 */
export function appIdIsSql(column: string): string {
  const canon = (x: string) => `lower(substr(${x}, 1, instr(${x}, '/') - 1)) || substr(${x}, instr(${x}, '/'))`;
  return `${canon(column)} = ${canon('@appId')}`;
}

export const appGrantMethods = {

  // ── App grants (owner-issued app authorizations → agent tokens) ──

  async createAppGrant(this: SqliteStorage, grant: AppGrantRecord): Promise<AppGrantRecord> {
    this.db.prepare(
      `INSERT INTO app_grants (grantId, app, appName, appOrigin, owner, gaii, scopes, spendCapMorsels, spentMorsels, ownerAddedScopes, refreshTokenHash, createdAt, lastUsedAt, revoked, approvedByPat)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      grant.grantId, grant.app, grant.appName, grant.appOrigin, grant.owner, grant.gaii,
      JSON.stringify(grant.scopes), grant.spendCapMorsels ?? null, grant.spentMorsels ?? 0,
      JSON.stringify(grant.ownerAddedScopes ?? []),
      grant.refreshTokenHash, grant.createdAt, grant.lastUsedAt,
      grant.revoked ? 1 : 0,
      grant.approvedByPat ?? null,
    );
    return grant;
  },

  async getAppGrant(this: SqliteStorage, grantId: string): Promise<AppGrantRecord | null> {
    const row = this.db.prepare('SELECT * FROM app_grants WHERE grantId = ?')
      .get(grantId) as Record<string, unknown> | undefined;
    return row ? this.deserializeAppGrant(row) : null;
  },

  async getAppGrantByRefreshHash(this: SqliteStorage, tokenHash: string): Promise<AppGrantRecord | null> {
    const row = this.db.prepare('SELECT * FROM app_grants WHERE refreshTokenHash = ?')
      .get(tokenHash) as Record<string, unknown> | undefined;
    return row ? this.deserializeAppGrant(row) : null;
  },

  async getAppGrantByOwnerAndApp(this: SqliteStorage, owner: string, app: string): Promise<AppGrantRecord | null> {
    // Ordered + LIMIT 1 rather than a bare get: the partial unique index guarantees at most one live
    // row, but a DB that predates the index (pre-dedupe boot) must still resolve deterministically to
    // the freshest grant instead of an arbitrary leftover.
    const row = this.db.prepare(
      'SELECT * FROM app_grants WHERE owner = ? AND app = ? AND revoked = 0 ORDER BY lastUsedAt DESC, createdAt DESC LIMIT 1'
    ).get(owner, app) as Record<string, unknown> | undefined;
    return row ? this.deserializeAppGrant(row) : null;
  },

  async listAppGrantsByOwner(this: SqliteStorage, owner: string): Promise<AppGrantRecord[]> {
    const rows = this.db.prepare('SELECT * FROM app_grants WHERE owner = ? ORDER BY createdAt DESC')
      .all(owner) as Record<string, unknown>[];
    return rows.map(r => this.deserializeAppGrant(r));
  },

  async listAppGrants(this: SqliteStorage): Promise<AppGrantRecord[]> {
    const rows = this.db.prepare('SELECT * FROM app_grants WHERE revoked = 0 ORDER BY createdAt DESC')
      .all() as Record<string, unknown>[];
    return rows.map(r => this.deserializeAppGrant(r));
  },

  async updateAppGrant(this: SqliteStorage, 
    grantId: string,
    updates: Partial<Pick<AppGrantRecord, 'refreshTokenHash' | 'lastUsedAt' | 'revoked' | 'scopes' | 'spendCapMorsels' | 'spentMorsels' | 'scopesFixedAt' | 'ownerAddedScopes' | 'approvedByPat' | 'endedByOwnerAt'>>,
  ): Promise<AppGrantRecord | null> {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (updates.ownerAddedScopes !== undefined) { sets.push('ownerAddedScopes = ?'); params.push(JSON.stringify(updates.ownerAddedScopes)); }
    if (updates.refreshTokenHash !== undefined) { sets.push('refreshTokenHash = ?'); params.push(updates.refreshTokenHash); }
    if (updates.lastUsedAt !== undefined) { sets.push('lastUsedAt = ?'); params.push(updates.lastUsedAt); }
    if (updates.revoked !== undefined) { sets.push('revoked = ?'); params.push(updates.revoked ? 1 : 0); }
    if (updates.scopes !== undefined) { sets.push('scopes = ?'); params.push(JSON.stringify(updates.scopes)); }
    if (updates.spendCapMorsels !== undefined) { sets.push('spendCapMorsels = ?'); params.push(updates.spendCapMorsels); }
    if (updates.spentMorsels !== undefined) { sets.push('spentMorsels = ?'); params.push(updates.spentMorsels); }
    if (updates.scopesFixedAt !== undefined) { sets.push('scopesFixedAt = ?'); params.push(updates.scopesFixedAt); }
    if (updates.approvedByPat !== undefined) { sets.push('approvedByPat = ?'); params.push(updates.approvedByPat); }
    if (updates.endedByOwnerAt !== undefined) { sets.push('endedByOwnerAt = ?'); params.push(updates.endedByOwnerAt); }
    if (sets.length === 0) return this.getAppGrant(grantId);
    params.push(grantId);
    const result = this.db.prepare(`UPDATE app_grants SET ${sets.join(', ')} WHERE grantId = ?`)
      .run(...params);
    if (result.changes === 0) return null;
    return this.getAppGrant(grantId);
  },

  async addAppGrantSpend(this: SqliteStorage, grantId: string, morsels: number): Promise<boolean> {
    return this.db.prepare(
      `UPDATE app_grants SET spentMorsels = spentMorsels + @morsels
       WHERE grantId = @grantId AND (spendCapMorsels IS NULL OR spentMorsels + @morsels <= spendCapMorsels)`,
    ).run({ grantId, morsels }).changes > 0;
  },

  async giveBackAppGrantSpend(this: SqliteStorage, grantId: string, morsels: number): Promise<void> {
    this.db.prepare('UPDATE app_grants SET spentMorsels = MAX(0, spentMorsels - @morsels) WHERE grantId = @grantId')
      .run({ grantId, morsels });
  },

  async setAppGrantScopesIf(this: SqliteStorage, grantId: string, expected: readonly string[], next: string[], also: AppGrantScopeWrite = {}): Promise<boolean> {
    const sets: Array<[string, unknown]> = [['scopes', JSON.stringify(next)]];
    if (also.ownerAddedScopes !== undefined) sets.push(['ownerAddedScopes', JSON.stringify(also.ownerAddedScopes)]);
    if (also.refreshTokenHash !== undefined) sets.push(['refreshTokenHash', also.refreshTokenHash]);
    if (also.lastUsedAt !== undefined) sets.push(['lastUsedAt', also.lastUsedAt]);
    if (also.scopesFixedAt !== undefined) sets.push(['scopesFixedAt', also.scopesFixedAt]);
    if (also.approvedByPat !== undefined) sets.push(['approvedByPat', also.approvedByPat]);
    // Read, test and write in one immediate transaction with no await between them.
    return this.db.transaction(() => {
      const row = this.db.prepare('SELECT scopes FROM app_grants WHERE grantId = ? AND revoked = 0').get(grantId) as { scopes: string | null } | undefined;
      if (!row || !sameScopeList(row.scopes ? JSON.parse(row.scopes) as string[] : null, expected)) return false;
      this.db.prepare(`UPDATE app_grants SET ${sets.map(([column]) => `${column} = ?`).join(', ')} WHERE grantId = ?`).run(...sets.map(([, value]) => value), grantId);
      return true;
    }).immediate();
  },

  async revokeAppGrantsForApp(this: SqliteStorage, appId: string): Promise<number> {
    const result = this.db.prepare(
      `UPDATE app_grants SET revoked = 1, refreshTokenHash = NULL WHERE revoked = 0 AND ${appIdIsSql('app')}`,
    ).run({ appId });
    return result.changes;
  },

  async listAppGrantsForApp(this: SqliteStorage, appId: string): Promise<AppGrantRecord[]> {
    const rows = this.db.prepare(`SELECT * FROM app_grants WHERE revoked = 0 AND ${appIdIsSql('app')} ORDER BY createdAt DESC`)
      .all({ appId }) as Record<string, unknown>[];
    return rows.map(r => this.deserializeAppGrant(r));
  },

  async moveAppGrantsForApp(this: SqliteStorage, fromApp: string, toApp: string): Promise<number> {
    return this.db.prepare(`UPDATE app_grants SET app = @toApp WHERE revoked = 0 AND ${appIdIsSql('app')}`)
      .run({ appId: fromApp, toApp }).changes;
  },

  deserializeAppGrant(this: SqliteStorage, row: Record<string, unknown>): AppGrantRecord {
    return {
      grantId: row.grantId as string,
      spendCapMorsels: (row.spendCapMorsels as number | null) ?? null,
      spentMorsels: (row.spentMorsels as number | null) ?? 0,
      scopesFixedAt: (row.scopesFixedAt as string | null) ?? null,
      ownerAddedScopes: row.ownerAddedScopes ? JSON.parse(row.ownerAddedScopes as string) as string[] : [],
      app: row.app as string,
      appName: row.appName as string,
      appOrigin: row.appOrigin as string,
      owner: row.owner as string,
      gaii: row.gaii as string,
      scopes: JSON.parse(row.scopes as string) as string[],
      refreshTokenHash: (row.refreshTokenHash as string | null) ?? null,
      createdAt: row.createdAt as string,
      lastUsedAt: (row.lastUsedAt as string | null) ?? null,
      revoked: (row.revoked as number) === 1,
      ...(row.approvedByPat ? { approvedByPat: row.approvedByPat as string } : {}),
      ...(row.endedByOwnerAt ? { endedByOwnerAt: row.endedByOwnerAt as string } : {}),
    };
  },
};
