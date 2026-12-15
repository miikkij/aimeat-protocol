/**
 * @file src/storage/repositories/oauth.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Backend-agnostic storage interface for OAuth state — the persistence contract each
 *   provider implements for registered OAuth clients, refresh tokens, and remembered consent approvals,
 *   including the bulk delete of refresh tokens by GAII.
 *
 * @structure
 *   - OAuthRepository: interface for OAuth client create/get, refresh-token create/get/delete, and
 *     approval (remembered-consent) create/get
 *
 * @version-history
 *   2026-12-15 — A refresh token keeps grantId, and deleteOAuthRefreshTokensByGrant ends one MCP OAuth
 *     grant (migration 0168).
 *   2026-12-13 — listOAuthApprovalsByOwner returns, paged: the account's data export is its caller.
 *   2026-12-13 — A refresh token keeps approvedByPat, and deleteOAuthRefreshTokensApprovedByPats ends
 *     the ones a revoked access token's session approved (migration 0163; security review M3).
 *   2026-10-25 — deleteUnusedOAuthClients(createdBefore): the daily core job's sweep of dynamically
 *     registered clients nobody uses (secaudit2026oct22, dcr-unbounded-client-records).
 *   v1.1.0 — 2026-09-09 — deleteOAuthClient, listOAuthClients, deleteOAuthRefreshTokensByClient,
 *     deleteOAuthApproval, deleteOAuthApprovalsByClient, deleteOAuthApprovalsByGaii and
 *     listOAuthApprovalsByOwner deleted: no caller outside the storage layer.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { OAuthClientRecord, OAuthRefreshTokenRecord, OAuthApprovalRecord } from '../interface.js';

export interface OAuthRepository {
  // Clients
  createOAuthClient(client: OAuthClientRecord): Promise<void>;
  getOAuthClient(clientId: string): Promise<OAuthClientRecord | null>;
  /**
   * Delete every client registered before `createdBefore` (an ISO time) that no refresh token and no
   * remembered approval names: a registration nobody finished or kept. Returns how many went.
   */
  deleteUnusedOAuthClients(createdBefore: string): Promise<number>;

  // Refresh tokens
  createOAuthRefreshToken(token: OAuthRefreshTokenRecord): Promise<void>;
  getOAuthRefreshToken(tokenHash: string): Promise<OAuthRefreshTokenRecord | null>;
  deleteOAuthRefreshToken(tokenHash: string): Promise<boolean>;
  deleteOAuthRefreshTokensByGaii(gaii: string): Promise<number>;
  /**
   * Delete `owner`'s refresh tokens whose consent a session on one of the personal access tokens
   * `patIds` gave (services/owner/pat-approvals.ts). Returns how many went.
   */
  deleteOAuthRefreshTokensApprovedByPats(owner: string, patIds: readonly string[]): Promise<number>;
  /**
   * Delete every refresh token of the MCP OAuth grant `grantId` (services/mcp/oauth-grant-lineage.ts).
   * Returns how many went.
   */
  deleteOAuthRefreshTokensByGrant(grantId: string): Promise<number>;

  // Approvals (remembered consent grants)
  createOAuthApproval(approval: OAuthApprovalRecord): Promise<void>;
  getOAuthApproval(clientId: string, gaii: string): Promise<OAuthApprovalRecord | null>;
  /** The remembered consent grants of one account's identities, oldest first, a page at a time (its data export). */
  listOAuthApprovalsByOwner(owner: string, page: { limit: number; offset?: number }): Promise<OAuthApprovalRecord[]>;
}
