/**
 * @file src/mcp/oauth-token-revoke.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/mcp/token/revoke, the MCP OAuth token revocation (RFC 7009). Moved out of
 *   src/mcp/oauth.ts unchanged, to keep that file under the 800-line limit.
 * @structure registerOAuthTokenRevokeRoute(router, storage)
 * @usage registerOAuthTokenRevokeRoute(router, storage) inside registerOAuthRoutes
 * @version-history
 *   v1.0.0 — 2026-12-13 — Moved unchanged from src/mcp/oauth.ts (max-file-lines), with the one-line
 *     hash of a raw token it reads.
 */
import type { Router, Request, Response } from 'express';
import { createHash } from 'node:crypto';
import type { Storage } from '../storage/interface.js';

/** SHA-256 hash a raw token for storage lookup */
function hashToken(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
}

export function registerOAuthTokenRevokeRoute(router: Router, storage: Storage): void {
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

        // Try as refresh token (hash and look up in storage)
        const deleted = await storage.deleteOAuthRefreshToken(hashToken(token));
        if (deleted) {
            res.status(200).json({ revoked: true });
            return;
        }

        // RFC 7009: always return 200, even if token not found
        res.status(200).json({ revoked: true });
    });
}
