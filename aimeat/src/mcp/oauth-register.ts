/**
 * @file src/mcp/oauth-register.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/mcp/register, the MCP OAuth Dynamic Client Registration (RFC 7591). Moved out
 *   of src/mcp/oauth.ts unchanged, to keep that file under the 800-line limit, with the field ceilings
 *   it checks. A redirect URI with a script scheme (javascript:, data:, vbscript:) is refused before
 *   anything is stored (mcp/oauth-redirect.ts redirectSchemeRefused; security audit lead u003).
 * @structure registerOAuthRegisterRoute(router, config, storage)
 * @usage registerOAuthRegisterRoute(router, config, storage) inside registerOAuthRoutes
 * @version-history
 *   v1.0.2 — 2026-12-30 — A client_name with a character that cannot be seen is refused
 *     invalid_client_metadata (isShownName; security review portion 98).
 *   v1.0.1 — 2026-12-18 — The answer carries Cache-Control: no-store and Pragma: no-cache: it can hold
 *     a client secret.
 *   v1.0.0 — 2026-12-15 — Moved from src/mcp/oauth.ts (max-file-lines). New in the move: a redirect URI
 *     with the javascript:, data: or vbscript: scheme is refused invalid_redirect_uri (lead u003). The
 *     token hash is the shared one of services/owner/session.ts (coherence R5).
 */
import type { Router, Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { hiddenCharRefusal, isShownName } from '../models/input-limits.js';
import { hashToken } from '../services/owner/session.js';
import { statedClient, refuseUnapprovedClient, noteClient } from './oauth-approved-clients.js';
import { PUBLIC_CLIENT_SECRET_HASH, registeredAuthMethod } from './oauth-client-auth.js';
import { redirectSchemeRefused } from './oauth-redirect.js';

/** The longest client_name a registration may carry. */
const DCR_MAX_NAME = 200;
/** The most redirect_uris one registration may carry. */
const DCR_MAX_REDIRECTS = 20;
/** The longest one redirect URI may be. */
const DCR_MAX_REDIRECT_LENGTH = 2048;

export function registerOAuthRegisterRoute(router: Router, config: AimeatConfig, storage: Storage): void {
    // POST /v1/mcp/register — Dynamic Client Registration (RFC 7591)
    router.post('/v1/mcp/register', async (req: Request, res: Response) => {
        // The answer can carry a client secret: no cache keeps it (RFC 7591 3.2.1 answers as RFC 6749 5.1 does).
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        const { client_name, redirect_uris } = req.body ?? {};

        if (!client_name) {
            res.status(400).json({ error: 'invalid_request', error_description: 'client_name is required' });
            return;
        }
        // Registration needs no credential and its rows stay, so each field has a ceiling no MCP
        // client reaches (secaudit2026oct22, dcr-unbounded-client-records). Checked before the write.
        if (typeof client_name !== 'string' || client_name.length > DCR_MAX_NAME) {
            res.status(400).json({ error: 'invalid_client_metadata', error_description: `client_name must be text of at most ${DCR_MAX_NAME} characters.` });
            return;
        }
        // The person reads this name on the approval page.
        if (!isShownName(client_name)) {
            res.status(400).json({ error: 'invalid_client_metadata', error_description: hiddenCharRefusal('client_name') });
            return;
        }

        const redirectUris = Array.isArray(redirect_uris) ? redirect_uris : [];
        if (redirectUris.length > DCR_MAX_REDIRECTS
            || redirectUris.some(u => typeof u !== 'string' || u.length > DCR_MAX_REDIRECT_LENGTH)) {
            res.status(400).json({
                error: 'invalid_redirect_uri',
                error_description: `redirect_uris may hold at most ${DCR_MAX_REDIRECTS} addresses, each text of at most ${DCR_MAX_REDIRECT_LENGTH} characters.`,
            });
            return;
        }
        // A javascript:, data: or vbscript: address is no redirect: the consent page would send the
        // browser to it on the node's own page (mcp/oauth-redirect.ts; lead u003).
        if (redirectUris.some(redirectSchemeRefused)) {
            res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'A redirect URI may not use the javascript:, data: or vbscript: scheme.' });
            return;
        }
        // The operator's list of approved programs, asked before anything is stored (mcp/oauth-approved-clients.ts).
        if (await refuseUnapprovedClient({ storage, config }, res, statedClient(client_name), 'registration')) return;
        const clientId = `mcp-client-${randomBytes(16).toString('hex')}`;
        // A client that registers as public gets no secret (mcp/oauth-client-auth.ts).
        const authMethod = registeredAuthMethod(req.body?.token_endpoint_auth_method);
        const clientSecret = authMethod === 'none' ? null : randomBytes(32).toString('hex');

        await storage.createOAuthClient({
            clientId,
            clientSecret: clientSecret === null ? PUBLIC_CLIENT_SECRET_HASH : hashToken(clientSecret),
            clientName: client_name,
            redirectUris,
            createdAt: new Date().toISOString(),
        });
        // The inventory of AI tools keeps the program this registration named, also after the unused
        // registration itself is deleted (services/mcp-client/cleanup.ts).
        await noteClient({ storage, config }, statedClient(client_name), 'registered');

        res.status(201).json({
            client_id: clientId,
            ...(clientSecret === null ? {} : { client_secret: clientSecret }),
            client_name,
            redirect_uris: redirectUris,
            token_endpoint_auth_method: authMethod,
            grant_types: ['authorization_code', 'refresh_token'],
        });
    });
}
