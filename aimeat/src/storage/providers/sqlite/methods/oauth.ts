/**
 * @file src/storage/providers/sqlite/methods/oauth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/oauth.ts (oauthMethods), so a fix in
 *   one provider finds its twin by file name. Bodies moved verbatim from the files named in the version
 *   history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure oauthMethods
 * @usage Object.assign(SqliteStorage.prototype, oauthMethods) in ../index.ts
 * @version-history
 *   2026-12-15 — grantId on refresh-token create and read; deleteOAuthRefreshTokensByGrant (migration 0168).
 *   2026-12-13 — listOAuthApprovalsByOwner, paged, for the account's data export.
 *   2026-12-13 — approvedByPat on refresh-token create and read; deleteOAuthRefreshTokensApprovedByPats
 *     (migration 0163; security review M3).
 *   2026-10-25 — deleteUnusedOAuthClients: a client registered before a cutoff that no refresh token
 *     and no approval names is deleted (secaudit2026oct22, dcr-unbounded-client-records).
 *   v1.0.0 — 2026-10-05 — createOAuthClient, getOAuthClient, createOAuthRefreshToken, getOAuthRefreshToken,
 *     deleteOAuthRefreshToken, deleteOAuthRefreshTokensByGaii, createOAuthApproval, getOAuthApproval moved
 *     here from federation-oauth.ts so the file mirrors postgres-kysely/methods/oauth.ts (secaudit 2026-10,
 *     M8).
 */
import type { OAuthClientRecord, OAuthRefreshTokenRecord, OAuthApprovalRecord } from '../../../interface.js';
import type { SqliteStorage } from '../index.js';

export const oauthMethods = {

  // ══════════════════════════════════════════════════════════
  // ── OAuth 2.1 Persistent State ──
  // ══════════════════════════════════════════════════════════

  // ── Clients ──

  async createOAuthClient(this: SqliteStorage, client: OAuthClientRecord): Promise<void> {
    this.db.prepare(
      `INSERT INTO oauth_clients (clientId, clientSecret, clientName, redirectUris, createdAt)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      client.clientId, client.clientSecret, client.clientName,
      JSON.stringify(client.redirectUris), client.createdAt,
    );
  },

  async getOAuthClient(this: SqliteStorage, clientId: string): Promise<OAuthClientRecord | null> {
    const row = this.db.prepare('SELECT * FROM oauth_clients WHERE clientId = ?').get(clientId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      clientId: row.clientId as string,
      clientSecret: row.clientSecret as string,
      clientName: row.clientName as string,
      redirectUris: JSON.parse(row.redirectUris as string),
      createdAt: row.createdAt as string,
    };
  },

  async deleteUnusedOAuthClients(this: SqliteStorage, createdBefore: string): Promise<number> {
    // A client registered before the cutoff that no refresh token and no remembered approval names.
    const result = this.db.prepare(
      `DELETE FROM oauth_clients
        WHERE createdAt < ?
          AND NOT EXISTS (SELECT 1 FROM oauth_refresh_tokens t WHERE t.clientId = oauth_clients.clientId)
          AND NOT EXISTS (SELECT 1 FROM oauth_approvals a WHERE a.clientId = oauth_clients.clientId)`
    ).run(new Date(createdBefore).toISOString());
    return result.changes;
  },

  // ── Refresh Tokens ──

  async createOAuthRefreshToken(this: SqliteStorage, token: OAuthRefreshTokenRecord): Promise<void> {
    this.db.prepare(
      `INSERT INTO oauth_refresh_tokens (tokenHash, clientId, gaii, owner, roles, createdAt, approvedByPat, grantId)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      token.tokenHash, token.clientId, token.gaii, token.owner,
      JSON.stringify(token.roles), token.createdAt, token.approvedByPat ?? null, token.grantId ?? null,
    );
  },

  async getOAuthRefreshToken(this: SqliteStorage, tokenHash: string): Promise<OAuthRefreshTokenRecord | null> {
    const row = this.db.prepare('SELECT * FROM oauth_refresh_tokens WHERE tokenHash = ?').get(tokenHash) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      tokenHash: row.tokenHash as string,
      clientId: row.clientId as string,
      gaii: row.gaii as string,
      owner: row.owner as string,
      roles: JSON.parse(row.roles as string),
      createdAt: row.createdAt as string,
      ...(row.approvedByPat ? { approvedByPat: row.approvedByPat as string } : {}),
      ...(row.grantId ? { grantId: row.grantId as string } : {}),
    };
  },

  async deleteOAuthRefreshToken(this: SqliteStorage, tokenHash: string): Promise<boolean> {
    const result = this.db.prepare('DELETE FROM oauth_refresh_tokens WHERE tokenHash = ?').run(tokenHash);
    return result.changes > 0;
  },

  async deleteOAuthRefreshTokensByGaii(this: SqliteStorage, gaii: string): Promise<number> {
    const result = this.db.prepare('DELETE FROM oauth_refresh_tokens WHERE gaii = ?').run(gaii);
    return result.changes;
  },

  async deleteOAuthRefreshTokensApprovedByPats(this: SqliteStorage, owner: string, patIds: readonly string[]): Promise<number> {
    if (patIds.length === 0) return 0;
    const result = this.db.prepare(
      `DELETE FROM oauth_refresh_tokens WHERE owner = ? AND approvedByPat IN (${patIds.map(() => '?').join(', ')})`,
    ).run(owner, ...patIds);
    return result.changes;
  },

  async deleteOAuthRefreshTokensByGrant(this: SqliteStorage, grantId: string): Promise<number> {
    const result = this.db.prepare('DELETE FROM oauth_refresh_tokens WHERE grantId = ?').run(grantId);
    return result.changes;
  },

  // ── Approvals ──

  async createOAuthApproval(this: SqliteStorage, approval: OAuthApprovalRecord): Promise<void> {
    this.db.prepare(
      `INSERT OR REPLACE INTO oauth_approvals (clientId, gaii, owner, scope, approvedAt)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      approval.clientId, approval.gaii, approval.owner,
      approval.scope, approval.approvedAt,
    );
  },

  async getOAuthApproval(this: SqliteStorage, clientId: string, gaii: string): Promise<OAuthApprovalRecord | null> {
    const row = this.db.prepare('SELECT * FROM oauth_approvals WHERE clientId = ? AND gaii = ?').get(clientId, gaii) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      clientId: row.clientId as string,
      gaii: row.gaii as string,
      owner: row.owner as string,
      scope: row.scope as string,
      approvedAt: row.approvedAt as string,
    };
  },

  async listOAuthApprovalsByOwner(this: SqliteStorage, owner: string, page: { limit: number; offset?: number }): Promise<OAuthApprovalRecord[]> {
    const rows = this.db.prepare('SELECT * FROM oauth_approvals WHERE owner = ? ORDER BY approvedAt ASC, clientId ASC, gaii ASC LIMIT ? OFFSET ?')
      .all(owner, Math.min(Math.max(page.limit, 1), 1000), Math.max(page.offset ?? 0, 0)) as Record<string, unknown>[];
    return rows.map(row => ({
      clientId: row.clientId as string, gaii: row.gaii as string, owner: row.owner as string,
      scope: row.scope as string, approvedAt: row.approvedAt as string,
    }));
  },
};
