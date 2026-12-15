/**
 * @file src/storage/providers/postgres-kysely/methods/oauth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description OAuth domain for the Postgres+Kysely backend (OAuthClient / OAuthRefreshToken /
 *   OAuthApproval): registered OAuth 2.1 clients, rotating refresh tokens, and remembered consent
 *   approvals, plus the bulk delete of refresh tokens by GAII. Approvals are keyed by the unique
 *   (clientId, gaii) pair. Translated 1:1 from the Prisma implementation.
 * @version-history
 *   2026-12-15 — grantId on refresh-token create and read; deleteOAuthRefreshTokensByGrant (migration 0168).
 *   2026-12-13 — listOAuthApprovalsByOwner, paged, for the account's data export.
 *   2026-12-13 — approvedByPat on refresh-token create and read; deleteOAuthRefreshTokensApprovedByPats
 *     (migration 0163; security review M3).
 *   2026-10-25 — deleteUnusedOAuthClients: a client registered before a cutoff that no refresh token
 *     and no approval names is deleted (secaudit2026oct22, dcr-unbounded-client-records).
 *   v1.1.0 — 2026-09-09 — deleteOAuthClient, listOAuthClients, deleteOAuthRefreshTokensByClient,
 *     deleteOAuthApproval, deleteOAuthApprovalsByClient, deleteOAuthApprovalsByGaii and
 *     listOAuthApprovalsByOwner deleted: no caller.
 *   v1.0.0 — 2026-07-15 — Phase 5: OAuth domain on Postgres+Kysely.
 */
import type { Selectable } from 'kysely';
import type { OAuthClientRecord, OAuthRefreshTokenRecord, OAuthApprovalRecord } from '../../../interface.js';
import type { OAuthClient, OAuthRefreshToken, OAuthApproval } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

function mapClient(r: Selectable<OAuthClient>): OAuthClientRecord {
  return {
    clientId: r.clientId, clientSecret: r.clientSecret, clientName: r.clientName,
    redirectUris: r.redirectUris ?? [], createdAt: iso(r.createdAt),
  };
}

function mapRefreshToken(r: Selectable<OAuthRefreshToken>): OAuthRefreshTokenRecord {
  return {
    tokenHash: r.tokenHash, clientId: r.clientId, gaii: r.gaii, owner: r.owner,
    roles: r.roles ?? [], createdAt: iso(r.createdAt),
    ...(r.approvedByPat ? { approvedByPat: r.approvedByPat } : {}),
    ...(r.grantId ? { grantId: r.grantId } : {}),
  };
}

function mapApproval(r: Selectable<OAuthApproval>): OAuthApprovalRecord {
  return {
    clientId: r.clientId, gaii: r.gaii, owner: r.owner, scope: r.scope, approvedAt: iso(r.approvedAt),
  };
}

export const oauthMethods = {
  // ── Clients ──
  async createOAuthClient(this: PostgresKyselyStorage, client: OAuthClientRecord): Promise<void> {
    await this.db.insertInto('OAuthClient').values({
      clientId: client.clientId, clientSecret: client.clientSecret, clientName: client.clientName,
      redirectUris: client.redirectUris, createdAt: new Date(client.createdAt),
    }).execute();
  },

  async getOAuthClient(this: PostgresKyselyStorage, clientId: string): Promise<OAuthClientRecord | null> {
    const r = await this.db.selectFrom('OAuthClient').selectAll().where('clientId', '=', clientId).executeTakeFirst();
    return r ? mapClient(r) : null;
  },

  async deleteUnusedOAuthClients(this: PostgresKyselyStorage, createdBefore: string): Promise<number> {
    // A client registered before the cutoff that no refresh token and no remembered approval names.
    const r = await this.db.deleteFrom('OAuthClient')
      .where('createdAt', '<', new Date(createdBefore))
      .where(eb => eb.not(eb.exists(eb.selectFrom('OAuthRefreshToken').select('OAuthRefreshToken.id')
        .whereRef('OAuthRefreshToken.clientId', '=', 'OAuthClient.clientId'))))
      .where(eb => eb.not(eb.exists(eb.selectFrom('OAuthApproval').select('OAuthApproval.id')
        .whereRef('OAuthApproval.clientId', '=', 'OAuthClient.clientId'))))
      .executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },

  // ── Refresh tokens ──
  async createOAuthRefreshToken(this: PostgresKyselyStorage, token: OAuthRefreshTokenRecord): Promise<void> {
    await this.db.insertInto('OAuthRefreshToken').values({
      tokenHash: token.tokenHash, clientId: token.clientId, gaii: token.gaii, owner: token.owner,
      roles: token.roles, createdAt: new Date(token.createdAt), approvedByPat: token.approvedByPat ?? null,
      grantId: token.grantId ?? null,
    }).execute();
  },

  async getOAuthRefreshToken(this: PostgresKyselyStorage, tokenHash: string): Promise<OAuthRefreshTokenRecord | null> {
    const r = await this.db.selectFrom('OAuthRefreshToken').selectAll().where('tokenHash', '=', tokenHash).executeTakeFirst();
    return r ? mapRefreshToken(r) : null;
  },

  async deleteOAuthRefreshToken(this: PostgresKyselyStorage, tokenHash: string): Promise<boolean> {
    const r = await this.db.deleteFrom('OAuthRefreshToken').where('tokenHash', '=', tokenHash).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async deleteOAuthRefreshTokensByGaii(this: PostgresKyselyStorage, gaii: string): Promise<number> {
    const r = await this.db.deleteFrom('OAuthRefreshToken').where('gaii', '=', gaii).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },

  async deleteOAuthRefreshTokensApprovedByPats(this: PostgresKyselyStorage, owner: string, patIds: readonly string[]): Promise<number> {
    if (patIds.length === 0) return 0;
    const r = await this.db.deleteFrom('OAuthRefreshToken')
      .where('owner', '=', owner).where('approvedByPat', 'in', [...patIds]).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },

  async deleteOAuthRefreshTokensByGrant(this: PostgresKyselyStorage, grantId: string): Promise<number> {
    const r = await this.db.deleteFrom('OAuthRefreshToken').where('grantId', '=', grantId).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },

  // ── Approvals (remembered consent grants) ──
  async createOAuthApproval(this: PostgresKyselyStorage, approval: OAuthApprovalRecord): Promise<void> {
    await this.db.insertInto('OAuthApproval').values({
      clientId: approval.clientId, gaii: approval.gaii, owner: approval.owner,
      scope: approval.scope, approvedAt: new Date(approval.approvedAt),
    }).onConflict(oc => oc.columns(['clientId', 'gaii']).doUpdateSet({
      scope: approval.scope, approvedAt: new Date(approval.approvedAt),
    })).execute();
  },

  async getOAuthApproval(this: PostgresKyselyStorage, clientId: string, gaii: string): Promise<OAuthApprovalRecord | null> {
    const r = await this.db.selectFrom('OAuthApproval').selectAll().where('clientId', '=', clientId).where('gaii', '=', gaii).executeTakeFirst();
    return r ? mapApproval(r) : null;
  },
  async listOAuthApprovalsByOwner(this: PostgresKyselyStorage, owner: string, page: { limit: number; offset?: number }): Promise<OAuthApprovalRecord[]> {
    const rows = await this.db.selectFrom('OAuthApproval').selectAll().where('owner', '=', owner)
      .orderBy('approvedAt', 'asc').orderBy('clientId', 'asc').orderBy('gaii', 'asc')
      .limit(Math.min(Math.max(page.limit, 1), 1000)).offset(Math.max(page.offset ?? 0, 0)).execute();
    return rows.map(mapApproval);
  },
};
