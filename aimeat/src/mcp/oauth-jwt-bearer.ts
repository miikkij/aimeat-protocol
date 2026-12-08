/**
 * @file src/mcp/oauth-jwt-bearer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The jwt-bearer grant of POST /v1/mcp/token (RFC 7523): an Identity Assertion JWT
 *   Authorization Grant from an organisation's identity provider is exchanged for an MCP access
 *   token (MCP Enterprise-Managed Authorization). This file is the HTTP shape only: it reads the
 *   request, checks the `resource` parameter as the other grants do, and answers the OAuth error
 *   shape; services/sso/ema/grant.ts decides everything.
 *
 *   ITS OWN HANDLER ON THE SAME PATH. It is registered before the token endpoint of mcp/oauth.ts and
 *   answers only `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`; every other request goes
 *   on to that endpoint unchanged. The two grants there (authorization_code, refresh_token) share
 *   nothing with this one but the path, and mcp/oauth.ts is near its line ceiling.
 * @structure registerJwtBearerGrant(router, config, storage)
 * @usage registerJwtBearerGrant(router, config, storage); // before registerOAuthRoutes, mcp/index.ts
 * @version-history
 *   v1.1.1 — 2026-12-08 — resourceRefusal lost its `required` argument (mcp/oauth-binding.ts v1.1.0);
 *     this grant never required the parameter, so nothing changes here.
 *   v1.1.0 — 2026-12-06 — The operator's list of approved programs (agents.approved_clients) holds on
 *     this grant too: the program is named and a refusal recorded as on the other grants, and the
 *     answer carries `reason: CLIENT_NOT_APPROVED`.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import { type NextFunction, type Request, type Response, type Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { ipRateKey } from '../middleware/rate-limit.js';
import { exchangeIdJag, JWT_BEARER_GRANT } from '../services/sso/ema/grant.js';
import { clientAuthFails, PUBLIC_CLIENT_SECRET_HASH } from './oauth-client-auth.js';
import { namesMcpResource, resourceRefusal, resourceValues } from './oauth-binding.js';
import { statedClient, noteClient } from './oauth-approved-clients.js';
import { approvedClientRefusal } from '../services/ai-tools-inventory/approved-clients.js';

/** Register the jwt-bearer grant on the MCP token endpoint's path. */
export function registerJwtBearerGrant(router: Router, config: AimeatConfig, storage: Storage): void {
    router.post('/v1/mcp/token', async (req: Request, res: Response, next: NextFunction) => {
        if (req.body?.grant_type !== JWT_BEARER_GRANT) { next(); return; }
        // A token response is never stored by a cache (RFC 6749 5.1).
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        // RFC 8707: a `resource` the request names must be this node's MCP endpoint, as on the other grants.
        const refusal = resourceRefusal(config, resourceValues(req.body?.resource));
        if (refusal) { res.status(400).json(refusal); return; }
        if (!resourceValues(req.body?.resource).every((r) => namesMcpResource(config, r))) {
            res.status(400).json({ error: 'invalid_target', error_description: 'This authorization server issues tokens for its own MCP endpoint only.' });
            return;
        }
        const result = await exchangeIdJag(
            { config, storage, namesResource: (value) => namesMcpResource(config, value) },
            {
                assertion: req.body?.assertion,
                clientId: req.body?.client_id,
                clientSecret: req.body?.client_secret,
                addressKey: ipRateKey(req.ip ?? req.socket.remoteAddress),
                clientAuthFails,
                isPublicClient: (client) => client.clientSecret === PUBLIC_CLIENT_SECRET_HASH,
                // The approved-programs gate of the other grants, by the name the client registered under.
                programRefusal: async (client) => {
                    const program = statedClient(client.clientName);
                    const refusal = approvedClientRefusal(config, program);
                    if (!refusal) return null;
                    await noteClient({ storage, config }, program, 'refused-sign-in');
                    return refusal;
                },
            },
        );
        if (result.ok) { res.json(result.body); return; }
        if (result.retryAfterSec) res.setHeader('Retry-After', result.retryAfterSec);
        res.status(result.status).json({ error: result.error, error_description: result.description, ...(result.reason ? { reason: result.reason } : {}) });
    });
}
