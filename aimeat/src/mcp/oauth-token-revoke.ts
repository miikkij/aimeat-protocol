/**
 * @file src/mcp/oauth-token-revoke.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/mcp/token/revoke, the MCP OAuth token revocation (RFC 7009). Moved out of
 *   src/mcp/oauth.ts unchanged, to keep that file under the 800-line limit.
 *
 *   A REFRESH TOKEN ENDS ITS GRANT. RFC 7009 §2.1: when a refresh token is revoked, the access tokens of
 *   the same grant should be revoked too. They were not: an AI client that disconnected by revoking its
 *   refresh token left its access token working for up to an hour (F-fedea8f2e4). The revoke now ends
 *   the grant the row belongs to (services/mcp/oauth-grant-lineage.ts endMcpGrant), so every access
 *   token minted under it is refused from the next request. A row from before grant ids names none: it
 *   is deleted, and its access tokens run out on their own as before.
 * @structure registerOAuthTokenRevokeRoute(router, config, storage)
 * @usage registerOAuthTokenRevokeRoute(router, config, storage) inside registerOAuthRoutes
 * @version-history
 *   v1.1.0 — 2026-12-15 — Revoking a refresh token ends the access tokens of its grant (F-fedea8f2e4).
 *     The token hash is the shared one of services/owner/session.ts (coherence R5).
 *   v1.0.0 — 2026-12-13 — Moved unchanged from src/mcp/oauth.ts (max-file-lines), with the one-line
 *     hash of a raw token it reads.
 */
import type { Router, Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { hashToken } from '../services/owner/session.js';
import { endMcpGrant } from '../services/mcp/oauth-grant-lineage.js';

export function registerOAuthTokenRevokeRoute(router: Router, config: AimeatConfig, storage: Storage): void {
    // POST /v1/mcp/token/revoke — Token revocation (RFC 7009)
    router.post('/v1/mcp/token/revoke', async (req: Request, res: Response) => {
        const { token, token_type_hint } = req.body ?? {};

        if (!token) {
            res.status(400).json({ error: 'invalid_request', error_description: 'token is required' });
            return;
        }

        // Try as access token (JWT) — add to JWT revocation list
        if (token_type_hint !== 'refresh_token') {
            try {
                const { verifyJWT, revokeToken } = await import('../auth/jwt.js');
                const payload = await verifyJWT(token);
                if (payload && payload.exp) {
                    await revokeToken(token, payload.exp);
                    res.status(200).json({ revoked: true });
                    return;
                }
            // eslint-disable-next-line aimeat/no-silent-catch -- not a valid JWT, try as refresh token
            } catch { /* not a valid JWT, try as refresh token */ }
        }

        // Try as refresh token (hash and look up in storage). The row's grant goes with it: its access
        // tokens are refused from now on (RFC 7009 §2.1). Ended also when a refresh rotated the row away
        // between the read and the delete, so the rotated row of the same grant goes too.
        const tokenHash = hashToken(String(token));
        const row = await storage.getOAuthRefreshToken(tokenHash);
        const deleted = await storage.deleteOAuthRefreshToken(tokenHash);
        if (row?.grantId) await endMcpGrant(storage, config, row.grantId);
        if (deleted) {
            res.status(200).json({ revoked: true });
            return;
        }

        // RFC 7009: always return 200, even if token not found
        res.status(200).json({ revoked: true });
    });
}
