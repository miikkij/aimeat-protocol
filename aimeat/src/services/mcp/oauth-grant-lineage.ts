/**
 * @file src/services/mcp/oauth-grant-lineage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One MCP OAuth grant, from the code exchange to its last refresh, as one thing the node can
 *   end. A grant is a sign-in of one AI client as one agent: the code exchange gives it an id, every
 *   rotated refresh token keeps that id on its row (`grantId`), and every access token minted under it
 *   names it (`mcp_grant`), which credentialRevoked asks per request (auth/credential-revoked.ts).
 *
 *   ENDING A GRANT. endMcpGrant deletes the grant's refresh row and revokes its access tokens under one
 *   row of the revoked-token table (auth/jwt.ts revokeTokenFamily), kept as long as an access token of
 *   it can live. Two events end it:
 *   - The client revokes its refresh token (POST /v1/mcp/token/revoke): RFC 7009 §2.1 says the access
 *     tokens of the same grant should end too, and they did not, for up to an hour (F-fedea8f2e4).
 *   - A refresh token the grant already rotated away is presented again (RFC 9700 §4.14.2): either the
 *     client or someone holding a copy used it first, and the node cannot tell which, so the whole grant
 *     ends and the client signs in again. Before, the old token only got invalid_grant and the copy's
 *     chain kept renewing itself (F-49be3b3e70). A presentation within the grace window after the
 *     rotation (config.refreshGraceMs, the owner sessions' window, services/owner/session.ts) is a
 *     client that sent one refresh twice in a race: it is refused as before and ends nothing.
 *
 *   WHAT IS KEPT OF A ROTATED TOKEN. Nothing readable: the one-time store (services/ephemeral-claims.ts)
 *   keeps a row under a hash of the token, with the grant id sealed under a key only the token opens,
 *   for ROTATED_TOKEN_KEPT_MS. A token presented after that is refused as an unknown one.
 *
 *   ONE ROW WRITE FOR BOTH GRANTS (coherence C1). keepRefreshRow writes a grant's refresh row and takes
 *   it back when the personal access token the consent stands on was revoked, or the agent's credentials
 *   were cut, while it was written. The refresh grant read the cut again after its write and the code
 *   exchange did not, so a key rotation that landed inside a code exchange left a row that kept minting.
 * @structure newGrantId · ROTATED_TOKEN_KEPT_MS · keepRefreshRow · noteRotated · rotatedTokenPresented · endMcpGrant
 * @usage
 *   const refusal = await keepRefreshRow(storage, row, agentCutMark(agent));
 *   if (refusal) return invalid_grant(refusal);
 * @version-history
 *   v1.0.2 — 2026-12-24 — endMcpGrant marks the grant ended before it deletes the rows, so a refresh
 *     between the two leaves none (security review portion 53, F-f3a933f959).
 *   v1.0.1 — 2026-12-15 — keepRefreshRow also takes the row back when the grant was ended while it was
 *     written: a revoke racing a refresh left the refresh's new row standing (change-prover, m15).
 *   v1.0.0 — 2026-12-15 — Initial (F-fedea8f2e4, F-49be3b3e70, coherence C1).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, OAuthRefreshTokenRecord } from '../../storage/interface.js';
import { revokeTokenFamily, tokenFamilyRevoked } from '../../auth/jwt.js';
import { oneTimeStore } from '../ephemeral-claims.js';
import { hashToken } from '../owner/session.js';
import { patStillLive } from '../owner/pat-approvals.js';
import { PAT_GONE } from '../credentials/pat-gone.js';
import { cutHappenedSince } from './oauth-grant-cut.js';
import { logger } from '../../utils/logger.js';

/** A new grant id, made at the code exchange and for a row from before grant ids at its first rotation. */
export function newGrantId(): string {
  return `mcpg-${randomBytes(16).toString('hex')}`;
}

/** How long a rotated refresh token is known as one: a copy presented later is refused as unknown. */
export const ROTATED_TOKEN_KEPT_MS = 30 * 24 * 60 * 60_000;

/** The refusal when the agent's credentials were cut while the grant's refresh row was written. */
const CUT_WHILE_WRITTEN = 'The connection was ended while its tokens were issued. Connect again and approve the connection once more.';

/** The refusal when the grant was ended (revoked, or a rotated token used again) while its row was written. */
const GRANT_ENDED = 'This connection was ended while its tokens were renewed. Connect again to continue.';

interface RotatedToken { grantId: string; rotatedAt: number }
const rotated = oneTimeStore<RotatedToken>('mcp-oauth-rotated');

/**
 * Write the refresh row `row` with the raw token `raw`, then take it back when the personal access
 * token its consent stands on was revoked, or the agent's credentials were cut since the agent was read
 * as `agentMark` (services/mcp/oauth-grant-cut.ts agentCutMark): a revoke or a cut that ran before the
 * write deleted the rows present then, not this one. Answers the refusal, or null when the row stands.
 */
export async function keepRefreshRow(
  storage: Storage, raw: string, row: Omit<OAuthRefreshTokenRecord, 'tokenHash'>, agentMark: string,
): Promise<string | null> {
  const tokenHash = hashToken(raw);
  await storage.createOAuthRefreshToken({ ...row, tokenHash });
  const viaPat = row.approvedByPat ?? null;
  if (viaPat && !await patStillLive(storage, viaPat)) {
    await storage.deleteOAuthRefreshToken(tokenHash);
    return PAT_GONE;
  }
  if (await cutHappenedSince(storage, row.gaii, agentMark)) {
    await storage.deleteOAuthRefreshToken(tokenHash);
    return CUT_WHILE_WRITTEN;
  }
  // The grant was ended (a revoke, a reused rotated token) while this row was written: endMcpGrant deleted
  // the rows present then, not this one, so it goes now and the disconnect holds (change-prover, m15).
  if (row.grantId && await tokenFamilyRevoked(row.grantId)) {
    await storage.deleteOAuthRefreshToken(tokenHash);
    return GRANT_ENDED;
  }
  return null;
}

/** The rotation spent the raw refresh token `raw` of grant `grantId`: known as rotated from now on. */
export async function noteRotated(raw: string, grantId: string, now = Date.now()): Promise<void> {
  await rotated.put(raw, { grantId, rotatedAt: now }, now + ROTATED_TOKEN_KEPT_MS);
}

/**
 * A refresh token with no row was presented. Answers 'race' when it was rotated away inside the grace
 * window (refused, nothing ends), 'reused' when it was rotated away earlier (the grant has just been
 * ended), and null when it is not a rotated token this node knows.
 */
export async function rotatedTokenPresented(
  storage: Storage, config: Pick<AimeatConfig, 'refreshGraceMs' | 'jwtTtlSeconds'>, raw: string, now = Date.now(),
): Promise<'race' | 'reused' | null> {
  const entry = await rotated.get(raw);
  if (!entry || entry.expiresAt <= now) return null;
  if (now - entry.data.rotatedAt < config.refreshGraceMs) return 'race';
  const rows = await endMcpGrant(storage, config, entry.data.grantId, now);
  logger.warn('mcp-oauth: a refresh token was presented again after its rotation; the grant was ended', {
    grant: entry.data.grantId.slice(0, 13), refreshRowsEnded: rows,
  });
  return 'reused';
}

/**
 * End the MCP OAuth grant `grantId`: every access token minted under it is refused from now on, until
 * the longest such token would have expired anyway, and its refresh rows are deleted. Answers how many
 * refresh rows went.
 *
 * The mark is written before the rows go. A refresh that writes its row before the delete loses it
 * here; one that writes it after the delete reads the mark in keepRefreshRow and takes its row back.
 */
export async function endMcpGrant(
  storage: Storage, config: Pick<AimeatConfig, 'jwtTtlSeconds'>, grantId: string, now = Date.now(),
): Promise<number> {
  // A minute past the access token lifetime, so a token minted the moment before is covered.
  await revokeTokenFamily(grantId, Math.ceil(now / 1000) + config.jwtTtlSeconds + 60);
  return storage.deleteOAuthRefreshTokensByGrant(grantId);
}
