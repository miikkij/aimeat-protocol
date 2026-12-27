/**
 * @file src/mcp/oauth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP OAuth 2.1 endpoints (Dynamic Client Registration, authorize, browser consent,
 *   approval check, token exchange/refresh, revocation, RFC 8414/9728 metadata). Extracted from
 *   src/mcp/index.ts to satisfy max-file-lines. Authorization codes are one-time values every process
 *   of the node sees (services/ephemeral-claims.ts); clients, refresh tokens and approvals are rows.
 * @structure
 *   - registerOAuthRoutes() — registers all OAuth 2.1 routes on the MCP router
 * @usage
 *   import { registerOAuthRoutes } from './oauth.js';
 *   registerOAuthRoutes(router, config, storage);
 * @version-history
 *   2026-12-27 — The refresh grant asks whether an operator service holds the agent's key by the agent's
 *     own record, not by the token row's copy of its id (code scanning 1986).
 *   2026-12-26 — With visibility.hide_unlisted_agents on, a wrong signature and a consent for an agent
 *     hidden from the caller answer "Agent not found".
 *   2026-12-25 — The record of an approval is stored only while the account stands (security review
 *     portion 58, C1).
 *   2026-12-25 — PKCE and the resource are checked without asking the version; the counting of requests
 *     a node before 4.0.0 accepted without them is gone (mcp/oauth-binding.ts v1.2.0).
 *   2026-12-25 — The agent signature path of authorize refuses an agent whose ML-DSA-65 key is pinned
 *     and one that moved with its person, through agentKeySignIn (services/identity/key-sign-in.ts), the
 *     rule all three agent key sign-ins share (security review portion 53, F-b486fc7b04).
 *   2026-12-18 — Every answer of POST /v1/mcp/token and POST /v1/mcp/authorize-consent carries
 *     Cache-Control: no-store and Pragma: no-cache (RFC 6749 5.1). Only the jwt-bearer grant did;
 *     the authorization code and refresh token grants answered with no cache header, and a node
 *     behind a proxy got the header only when the proxy added it.
 *   2026-12-15 — One grant from the code exchange to its last refresh (services/mcp/oauth-grant-lineage.ts):
 *     the exchange gives it an id, every rotated refresh row keeps it and every access token names it
 *     (`mcp_grant`). A refresh token the grant already rotated away, presented again past the race
 *     window (config.refreshGraceMs), ends the whole grant (F-49be3b3e70). The code exchange writes its
 *     refresh row through keepRefreshRow, which takes the row back when the agent's credentials were cut
 *     while it was written, as the refresh grant did (coherence C1). A refreshed access token names its
 *     client (`mcp_client`) as the code exchange's does (coherence C2). A redirect_uri with the
 *     javascript:, data: or vbscript: scheme is refused at the authorize step and the consent (lead u003).
 *     POST /v1/mcp/register moved to mcp/oauth-register.ts (max-file-lines); the token hash is the shared
 *     one of services/owner/session.ts (coherence R5).
 *   2026-12-13 — A consent given by a session on a personal access token is part of that token: the code
 *     carries it, the access tokens minted from it carry its id (`pat`, refused per request once it is
 *     revoked), and the refresh token keeps it, renews only while it stands and is deleted when it is
 *     revoked. A token revoked while the code or the refresh row is written answers 401 or
 *     invalid_grant (services/owner/pat-approvals.ts; security review M3). POST /v1/mcp/token/revoke moved
 *     unchanged to mcp/oauth-token-revoke.ts (max-file-lines).
 *   2026-12-08 — The token endpoint reads the client's credentials from an HTTP Basic header too
 *     (client_secret_basic, mcp/oauth-client-auth.ts v1.1.0), on both grants; a refused Basic client
 *     gets the `WWW-Authenticate: Basic` challenge.
 *   2026-12-08 — An authorization request without `resource` is no longer refused from 4.0.0: it asks for
 *     the default resource, the MCP endpoint, which the token names as its audience as before
 *     (mcp/oauth-binding.ts). A client running a plain OAuth 2.0 code flow could not sign in.
 *   2026-12-05 — The inventory of AI tools and the operator's list of approved programs
 *     (mcp/oauth-approved-clients.ts): a registration, a sign-in of a client that is a URL and a first token
 *     are recorded by the program's stated name; while agents.approved_clients is on, a program not on the
 *     list is refused CLIENT_NOT_APPROVED at the registration, the sign-in and both token grants, before
 *     anything is stored or rotated.
 *   2026-11-26 — An agent an operator service made: the owner's consent (POST /v1/mcp/authorize-consent) is
 *     refused OPERATOR_SERVICE_KEY, a code without the key's signature (`keyProof`) redeems nothing, and a
 *     refresh token mints nothing; the signature path stays (operator services review, S2).
 *   2026-11-25 — POST /v1/mcp/register honours token_endpoint_auth_method "none": a public client gets
 *     no secret and owes none on either grant (mcp/oauth-client-auth.ts). A native client that keeps
 *     only its client_id (Codex) was refused `invalid_client` on its first refresh after a restart.
 *   2026-11-04 — Authorization codes are kept in the node's storage (oneTimeStore 'mcp-oauth-code'), so a
 *     code issued on one process is redeemed on another (codebase analysis 2026-11-03, HA stage 2).
 *   2026-11-01 — The browser path passes OAuth's ui_locales to the consent page as `lang`, so a
 *     Finnish buyer's sign-in from their place opens in Finnish.
 *   2026-10-27 — An authorization code carries its issue time, and the exchange refuses a code from
 *     before the agent's credential cut, for an agent gone or made later, or for a deactivated account.
 *     The refresh grant goes on only when its delete removed the row, refuses a missing agent or a
 *     deactivated account, and reads the agent again after writing the rotated row, taking the row
 *     back if a cut ran in between (services/mcp-oauth-grant-cut.ts). The discovery documents moved to
 *     mcp/oauth-metadata.ts unchanged (secaudit2026oct26: authorization-code-outlives-agent-credential-cut,
 *     refresh-rotation-loses-grant-lineage).
 *   v1.8.5 — 2026-10-25 — GET /v1/mcp/consent-info (mcp/oauth-consent-info.ts): the consent page's
 *     client name, whether it is self-declared, the client_id host and the checked redirect
 *     (secaudit2026oct22, mcp-oauth:consent-identity-from-request-not-verified-client).
 *   v1.8.4 — 2026-10-25 — The refresh_token grant refuses a refresh token made before the agent's key
 *     rotation (agent.credentialsValidAfter; secaudit2026oct22, mcp-oauth:rekey-leaves-oauth-grant-live).
 *   v1.8.3 — 2026-10-25 — secaudit2026oct22: POST /v1/mcp/register refuses a client_name that is not
 *     text or is over 200 characters, and more than 20 redirect_uris or one that is not text or is
 *     over 2048 characters, before anything is stored; server.ts parses its body at 64 kB.
 *   v1.8.2 — 2026-10-25 — authorize-consent names the client by the name the server registered or
 *     read from the client's document, never by a posted client_name, so the token's mcp_client and
 *     the session label cannot be chosen by a link (secaudit2026oct22,
 *     consent-identity-from-request-not-verified-client).
 *   v1.8.1 — 2026-10-22 — authorize and authorize-consent accept a registered loopback redirect on
 *     any port (RFC 8252 §7.3, mcp/oauth-redirect.ts). Claude Code's metadata document lists
 *     `http://localhost/callback` and sends an ephemeral port, so every Claude Code sign-in was
 *     refused with `redirect_uri not registered`. The token step still compares exactly.
 *   v1.8.0 — 2026-10-15 — GET /v1/mcp/approval-check is removed: unauthenticated, called by no page,
 *     and it told anybody whether a client was approved for an agent. The stored approval records the
 *     agent's own scopes instead of 'aimeat:full' (feature-list audit 2).
 *   v1.7.0 — 2026-10-12 — PKCE (S256) and the resource indicator (RFC 8707) are read on authorize,
 *     authorize-consent and token, and refused when missing from 4.0.0 (MCP_OAUTH_LAX_REMOVED_IN);
 *     before 4.0.0 a request without them is accepted and counted (mcp_oauth_legacy). Every access
 *     token names this node's MCP endpoint as its audience, and the authorization server metadata
 *     says resource_indicators_supported (mcp/oauth-binding.ts, Core 2026-11 MCP-06, MCP-07).
 *   v1.6.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.6.0 — 2026-09-06 — Review items 2.3 and 2.4. The signed GET is bounded in time and spent on
 *     first use, and it refuses on a deactivated account. Three omissions stop disabling their own
 *     checks: no registered redirect_uris means no redirect_uri may be used (it used to mean any
 *     address at all), a registered client owes its client_secret on both grants, and an unknown
 *     client_id is refused at the consent door as it already was at authorize.
 *   v1.1.0 — 2026-08-10 — Both mints stamp the agent's own scopes. Omitting them meant a wildcard,
 *     so every MCP OAuth session ignored the per-tool scope filter written for exactly that surface.
 *   v1.4.0 — 2026-07-28 — /.well-known/oauth-protected-resource answers per ORIGIN
 *     (services/subdomain/protected-resource.ts): an app origin names itself, its app and its declared
 *     scopes instead of the apex MCP endpoint. Apex response unchanged.
 *   v1.3.0 — 2026-07-14 — agent_auth object construction moved to services/node-docs/auth-md.ts
 *     (buildAgentAuthMetadata) — /auth.md embeds the same block inline, one source of truth
 *   v1.2.0 — 2026-07-14 — agent_auth carries its own `skill` field (isitagentready expects it
 *     inside the block, not only at the metadata top level)
 *   v1.1.0 — 2026-07-14 — RFC 8414 metadata extended with the auth.md convention: `skill`
 *     pointer to /auth.md + `agent_auth` block (device-flow URIs, identity types GHII/GAII/GEAI,
 *     credential types, approval + default scopes) (agent readiness)
 *   v1.0.0 — 2026-07-13 — Extracted from src/mcp/index.ts (max-file-lines)
 */

import { type Request, type Response, type Router } from 'express';
import { randomBytes, createHash } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { issueJWT } from '../auth/jwt.js';
import { credentialRevoked, isOwnerPrincipal } from '../auth/middleware.js';
import { withCurrentScopes } from '../auth/effective-scopes.js';
import { recordIssuedAt } from '../auth/credential-age.js';
import { grantCutRefusal, agentCutMark } from '../services/mcp/oauth-grant-cut.js';
import { keepRefreshRow, newGrantId, noteRotated, rotatedTokenPresented } from '../services/mcp/oauth-grant-lineage.js';
import { hashToken } from '../services/owner/session.js';
import { signatureTimestampFresh, spendSignature } from '../auth/signed-request.js';
import { verify } from '../auth/keypair.js';
import { accountsNow } from '../services/account/late-write.js';
import { agentKeySignIn } from '../services/identity/key-sign-in.js';
import { agentAskerOf, agentHiddenFrom } from '../services/known/agent.js';
import { parseGAII, localAccountName } from '../utils/gaii.js';
import { registerOAuthMetadataRoutes } from './oauth-metadata.js';
import { resolveClientIdMetadata, isClientIdUrl } from '../services/oauth/client-metadata.js';
import { redirectUriRegistered, redirectSchemeRefused } from './oauth-redirect.js';
import { registerOAuthConsentInfo } from './oauth-consent-info.js';
import { statedClient, refuseUnapprovedClient, noteClient } from './oauth-approved-clients.js';
import { clientAuthFails, tokenClientCredentials, refuseClientCredentials, refuseInvalidClient } from './oauth-client-auth.js';
import { LOCALES } from '../i18n.js';
import { oneTimeStore } from '../services/ephemeral-claims.js';
import { serviceKeyRefusal } from '../services/operator-services-record/service-key.js';
import { mcpResourceOf, pkceRefusal, resourceRefusal, resourceValues } from './oauth-binding.js';
import { approvingPat, patStillLive } from '../services/owner/pat-approvals.js';
import { PAT_GONE } from '../services/credentials/pat-gone.js';
import { registerOAuthTokenRevokeRoute } from './oauth-token-revoke.js';
import { registerOAuthRegisterRoute } from './oauth-register.js';

// OAuth 2.1: an authorization code lives 10 minutes and is used once. Its row is kept a day past
// that, so a late exchange still answers "expired" rather than "invalid", as the in-memory map did.
const CODE_ROW_KEPT_MS = 24 * 60 * 60_000;
interface AuthorizationCode {
    code: string;
    clientId: string;
    clientName?: string;
    gaii: string;
    owner: string;
    roles: string[];
    redirectUri: string;
    codeChallenge?: string;
    codeChallengeMethod?: string;
    /** The `resource` values the authorization request named (RFC 8707), already checked. */
    resources: string[];
    expiresAt: number;
    /** When it was issued: the exchange refuses a code from before the agent's credential cut. */
    issuedAt: string;
    /**
     * Issued on a signature by the agent's own key (the authorize step's path A). Only such a code is
     * redeemed for an agent an operator service made, whose key is the service's (S2).
     */
    keyProof?: boolean;
    /** The personal access token whose session gave the consent, if one did (services/owner/pat-approvals.ts). */
    viaPat?: string | null;
}

/** Register the OAuth 2.1 endpoints on the MCP router. */
export function registerOAuthRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
    // Authorization codes: one-time values in the node's storage, seen by every process.
    const authCodes = oneTimeStore<AuthorizationCode>('mcp-oauth-code');

    // ── OAuth 2.1 Endpoints ──

    // POST /v1/mcp/register — Dynamic Client Registration (RFC 7591): mcp/oauth-register.ts.
    registerOAuthRegisterRoute(router, config, storage);

    // GET /v1/mcp/consent-info — what the consent page shows, checked here (mcp/oauth-consent-info.ts).
    registerOAuthConsentInfo(router, storage);

    // GET /v1/mcp/authorize — Authorization endpoint (dual-path: signature or browser consent)
    router.get('/v1/mcp/authorize', async (req: Request, res: Response) => {
        const q = (key: string) => { const v = req.query[key]; return Array.isArray(v) ? v[0] as string : v as string | undefined; };
        const clientId = q('client_id')!;
        const redirectUri = q('redirect_uri')!;
        const responseType = q('response_type')!;
        const state = q('state');
        const scope = q('scope');
        const codeChallenge = q('code_challenge');
        const codeChallengeMethod = q('code_challenge_method');
        const gaii = q('gaii');
        const signature = q('signature');
        const timestamp = q('timestamp');
        const resources = resourceValues(req.query.resource);

        if (responseType !== 'code') {
            res.status(400).json({ error: 'unsupported_response_type', error_description: 'Only "code" is supported' });
            return;
        }

        // PKCE (OAuth 2.1 requires S256) and the resource indicator (RFC 8707): a method other than
        // S256, a missing challenge and a resource that is not this node's MCP endpoint are refused
        // (mcp/oauth-binding.ts). A missing resource defaults to the MCP endpoint. Before any lookup, so
        // a refused request learns nothing about which clients exist.
        const refusal = pkceRefusal(codeChallenge, codeChallengeMethod) ?? resourceRefusal(config, resources);
        if (refusal) {
            res.status(400).json(refusal);
            return;
        }

        if (!clientId) {
            res.status(400).json({ error: 'invalid_request', error_description: 'client_id is required' });
            return;
        }

        // A CLIENT MAY BE A URL. MCP recommended Client ID Metadata Documents in 2025-11-25 and
        // deprecated Dynamic Client Registration in 2026-07-28: instead of POSTing itself here to be
        // given an id, a client's `client_id` IS an https URL, and the document there says who it is
        // and where it may be sent back. Nothing is stored, so nothing goes stale, and the
        // registration endpoint below stops being the only way in.
        //
        // A REGISTERED CLIENT STILL WINS. Looked up first, so an id this node minted is never
        // resolved over the network, and the DCR road keeps working for every client already on it.
        const client = await storage.getOAuthClient(clientId);
        const viaUrl = client ? null : await resolveClientIdMetadata(clientId);
        if (!client && !viaUrl) {
            res.status(400).json({
                error: 'invalid_client',
                error_description: isClientIdUrl(clientId)
                    // Named, because the three ways this fails are all fixable by the client and
                    // indistinguishable from "unknown client" without being told.
                    ? 'That client_id is a URL, but the document there could not be read, is not JSON, does not name itself as that same client_id, or lists no redirect_uris.'
                    : 'Unknown client_id. Register first, or use a Client ID Metadata Document URL as your client_id.',
            });
            return;
        }
        // The operator's list of approved programs. A client that is a URL registers nowhere, so its
        // sign-in is where the inventory first sees it.
        const stated = statedClient(client?.clientName ?? viaUrl!.clientName);
        if (await refuseUnapprovedClient({ storage, config }, res, stated, 'sign-in')) return;
        if (viaUrl) await noteClient({ storage, config }, stated, 'sign-in-started');

        // AN EMPTY ALLOWLIST IS NOT A PERMISSIVE ONE. This read `allowedRedirects.length > 0 &&`,
        // so a client that registered without `redirect_uris` — which POST /v1/mcp/register accepts,
        // defaulting to `[]` — had the allowlist switched off permanently and could have an
        // authorization code delivered to any address at all. Registering none now means none may be
        // used, which is the same sentence the registration made. A client with no redirect_uri at
        // all still works: that is the signature path below, which answers with the code as JSON.
        // A loopback redirect matches on any port (RFC 8252 §7.3, mcp/oauth-redirect.ts).
        const allowedRedirects = client ? client.redirectUris : viaUrl!.redirectUris;
        if (redirectUri && redirectSchemeRefused(redirectUri)) {
            res.status(400).json({ error: 'invalid_request', error_description: 'redirect_uri may not use the javascript:, data: or vbscript: scheme' });
            return;
        }
        if (redirectUri && !redirectUriRegistered(allowedRedirects, redirectUri)) {
            res.status(400).json({
                error: 'invalid_request',
                error_description: allowedRedirects.length
                    ? 'redirect_uri not registered'
                    : 'This client registered no redirect_uris, so no redirect_uri may be used with it. Register the addresses you will redirect to.',
            });
            return;
        }

        // === PATH A: Direct agent auth (CLI/Code agents with private key) ===
        if (gaii && signature && timestamp) {
            const parsed = parseGAII(gaii);
            if (!parsed) {
                res.status(400).json({ error: 'invalid_request', error_description: 'Invalid GAII format' });
                return;
            }

            const agent = await storage.getAgent(gaii);
            if (!agent) {
                res.status(400).json({ error: 'invalid_request', error_description: 'Agent not found' });
                return;
            }

            const message = gaii + config.nodeId + timestamp;
            const isValid = await verify(agent.publicKey, message, signature);
            if (!isValid) {
                // As on POST /v1/auth/token: an agent hidden from the caller answers as none.
                if (await agentHiddenFrom(storage, config, agent, agentAskerOf(req.auth, config.nodeId))) {
                    res.status(400).json({ error: 'invalid_request', error_description: 'Agent not found' });
                    return;
                }
                res.status(401).json({ error: 'access_denied', error_description: 'Invalid signature' });
                return;
            }

            // A VALID SIGNATURE IS NOT A RECENT ONE, AND IT IS NOT A FRESH ONE. This is a GET, so the
            // whole signed request travels in a query string: it lands in this node's access log,
            // every proxy in front of it, the browser's history and the Referer header of wherever
            // the redirect below goes. Nothing here compared the timestamp to now and nothing spent
            // the signature, so a single captured URL minted authorization codes for that agent
            // forever. The comparable door (routes/auth.ts) has enforced the window since it was
            // written; the spend is what a query-string credential additionally needs.
            if (!signatureTimestampFresh(timestamp)) {
                res.status(401).json({ error: 'access_denied', error_description: 'Timestamp too old or too far in the future' });
                return;
            }
            const agentOwner = await storage.getOwner(localAccountName(gaii));
            // A pinned post-quantum key, and an agent that moved with its person: the rules every route
            // where an agent signs in with its key asks (services/identity/key-sign-in.ts).
            const keyed = await agentKeySignIn(storage, config.nodeId, agent, agentOwner, 'ed25519-only');
            if (!keyed.ok) {
                res.status(keyed.status).json({ error: 'access_denied', error_description: keyed.message });
                return;
            }
            if (!await spendSignature(signature)) {
                res.status(401).json({ error: 'access_denied', error_description: 'That signature has already been used. Sign a new timestamp.' });
                return;
            }

            // BR-04, and for the reason the twin door states: the agent acts in a person's name and
            // that person is gone from this node's point of view. After the signature check, so a
            // stranger learns nothing about which accounts exist, and before a credential is minted.
            if (agentOwner?.disabledAt) {
                res.status(403).json({ error: 'access_denied', error_description: 'The account this agent acts for has been deactivated' });
                return;
            }

            // Issue authorization code directly
            const code = randomBytes(32).toString('hex');
            const authCode: AuthorizationCode = {
                code,
                clientId,
                clientName: client?.clientName ?? viaUrl!.clientName,
                gaii,
                owner: localAccountName(gaii),
                roles: ['agent'],
                redirectUri: redirectUri ?? allowedRedirects[0] ?? '',
                codeChallenge,
                codeChallengeMethod: codeChallenge ? 'S256' : undefined,
                resources,
                expiresAt: Date.now() + 600_000,
                issuedAt: new Date().toISOString(),
                keyProof: true,
            };
            await authCodes.put(code, authCode, authCode.expiresAt + CODE_ROW_KEPT_MS);

            if (redirectUri) {
                const url = new URL(redirectUri);
                url.searchParams.set('code', code);
                if (state) url.searchParams.set('state', state);
                res.redirect(302, url.toString());
            } else {
                res.json({ code, state });
            }
            return;
        }

        // === PATH B: Browser consent flow (Claude.ai Connectors, ChatGPT, etc.) ===
        // Redirect to consent page where user logs in and selects which agent to authorize
        const consentUrl = new URL('/v1/oauth/consent', `${req.protocol}://${req.get('host')}`);
        consentUrl.searchParams.set('client_id', clientId);
        // The document's name for a URL client, so the approval screen says who is asking
        // rather than where their metadata lives.
        consentUrl.searchParams.set('client_name', client?.clientName ?? viaUrl!.clientName);
        if (redirectUri) consentUrl.searchParams.set('redirect_uri', redirectUri);
        if (state) consentUrl.searchParams.set('state', state);
        if (scope) consentUrl.searchParams.set('scope', scope);
        if (codeChallenge) consentUrl.searchParams.set('code_challenge', codeChallenge);
        if (codeChallengeMethod) consentUrl.searchParams.set('code_challenge_method', codeChallengeMethod);
        // The consent page posts these back to /v1/mcp/authorize-consent, which issues the code.
        for (const r of resources) consentUrl.searchParams.append('resource', r);
        // OAuth's ui_locales (a space-separated preference list): the first language this node ships
        // becomes the page's `lang`, which the page's locale detection reads before anything else.
        const uiLocale = (q('ui_locales') ?? '').slice(0, 200).split(/\s+/)
            .map(tag => tag.split('-')[0].toLowerCase()).find(tag => (LOCALES as readonly string[]).includes(tag));
        if (uiLocale) consentUrl.searchParams.set('lang', uiLocale);
        res.redirect(302, consentUrl.toString());
    });

    // POST /v1/mcp/authorize-consent — Browser consent form submission
    // Called by the consent page after user logs in, selects an agent, and clicks "Approve"
    router.post('/v1/mcp/authorize-consent', async (req: Request, res: Response) => {
        // The answer carries an authorization code: no cache keeps it.
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        const { client_id, redirect_uri, state, gaii, owner_token, code_challenge, code_challenge_method } = req.body ?? {};
        const consentResources = resourceValues(req.body?.resource);

        if (!client_id || !gaii || !owner_token) {
            res.status(400).json({ error: 'invalid_request', error_description: 'Missing required fields (client_id, gaii, owner_token)' });
            return;
        }

        // The same PKCE and resource rules as the authorize step, because this route issues the code
        // and can be called without passing through that step. The consent page relays both from the
        // authorize redirect; a page from before 2026-10-12 sends no method, read as S256 as before.
        const consentRefusal = pkceRefusal(code_challenge, code_challenge_method ?? (code_challenge ? 'S256' : undefined))
            ?? resourceRefusal(config, consentResources);
        if (consentRefusal) {
            res.status(400).json(consentRefusal);
            return;
        }

        const client = await storage.getOAuthClient(client_id);
        // The document again, for the same reason the authorize step reads it: a URL client has no
        // row here, and the owner is about to be shown a name and asked to trust it. Without this
        // the approval screen would say `https://…/client.json` where the client's own name belongs.
        const viaUrl = client ? null : await resolveClientIdMetadata(client_id);

        // AN UNKNOWN CLIENT IS REFUSED, as it is at the authorize step. The comment that stood here
        // said to let consent proceed "e.g. server restarted since registration", which stopped
        // being a case when clients moved into storage. What it left behind was a door where an
        // unregistered client_id carried no allowlist at all, so the code went wherever the request
        // asked — under a client_name the request also chose.
        if (!client && !viaUrl) {
            res.status(400).json({
                error: 'invalid_client',
                error_description: 'Unknown client_id. Register first, or use a Client ID Metadata Document URL as your client_id.',
            });
            return;
        }
        // The operator's list of approved programs: this endpoint issues the code and can be called without the authorize step.
        if (await refuseUnapprovedClient({ storage, config }, res, statedClient(client?.clientName ?? viaUrl!.clientName), 'sign-in')) return;
        // Validate redirect_uri against the registered URIs. Registering none means none may be
        // used — see the authorize step for why the `length > 0` escape that stood here was the
        // whole allowlist's off switch.
        const finalRedirect = redirect_uri ?? client?.redirectUris[0] ?? viaUrl?.redirectUris[0];
        // The page sends the browser to the address this answers with, so a script scheme never gets here.
        if (typeof finalRedirect === 'string' && redirectSchemeRefused(finalRedirect)) {
            res.status(400).json({ error: 'invalid_request', error_description: 'redirect_uri may not use the javascript:, data: or vbscript: scheme' });
            return;
        }
        if (viaUrl && finalRedirect && !redirectUriRegistered(viaUrl.redirectUris, finalRedirect)) {
            res.status(400).json({ error: 'invalid_request', error_description: 'redirect_uri is not one this client\'s metadata document lists' });
            return;
        }
        if (client && finalRedirect && !redirectUriRegistered(client.redirectUris, finalRedirect)) {
            res.status(400).json({
                error: 'invalid_request',
                error_description: client.redirectUris.length
                    ? 'redirect_uri not registered'
                    : 'This client registered no redirect_uris, so no redirect_uri may be used with it.',
            });
            return;
        }
        // Fail fast (clear 400, not a 500) if a redirect_uri was supplied but is not a
        // parseable absolute URL — otherwise `new URL(finalRedirect)` below throws an
        // unhandled TypeError, surfacing as INTERNAL_ERROR / "[object Object]" to the client.
        if (finalRedirect) {
            try { new URL(finalRedirect); }
            catch {
                res.status(400).json({ error: 'invalid_request', error_description: `Invalid redirect_uri: ${String(finalRedirect)}` });
                return;
            }
        }

        // Verify owner's JWT (the browser session token)
        let ownerPayload;
        try {
            const { verifyJWT } = await import('../auth/jwt.js');
            ownerPayload = await verifyJWT(owner_token);
        } catch {
            res.status(401).json({ error: 'access_denied', error_description: 'Invalid or expired session' });
            return;
        }
        if (!ownerPayload || !ownerPayload.owner) {
            res.status(401).json({ error: 'access_denied', error_description: 'Invalid session token' });
            return;
        }

        // FOUR QUESTIONS, NOT ONE. `verifyJWT` asks about the signature and the expiry and nothing
        // else, so a signed-out session, a deleted agent's unexpired JWT and an owner deactivated
        // through SCIM all still minted here. This door hands out a credential; it takes the same
        // revocation test every authenticated route takes.
        if (await credentialRevoked(owner_token, ownerPayload)) {
            res.status(401).json({ error: 'access_denied', error_description: 'That session is no longer valid' });
            return;
        }

        // INVARIANT 11, AND THIS IS THE DOOR THAT MADE THE RULE WORTH WRITING. `owner` reads the same
        // on an owner session, an agent JWT, an ecosystem token, a PAT and an app grant, so the name
        // comparison below refuses a different PERSON and admits everything acting in this person's
        // name. Approving an OAuth consent is an account action: it mints a credential carrying the
        // target agent's full scope list, so a `memory:read` principal that registered a client at the
        // open registration door could post its own bearer here as `owner_token` and be handed one.
        // isOwnerPrincipal is requireOwnerPrincipal's own test as a value — the middleware cannot be
        // used because this token arrives in the body rather than the header, and a near-copy of the
        // test is exactly how three of them came to disagree in auth/middleware.ts.
        //
        // THE SCOPES IT IS GIVEN ARE THE CURRENT ONES, not the token's. isOwnerPrincipal admits a
        // principal carrying ACCOUNT_SECURITY_SCOPE, and a JWT carries what the agent held when it
        // was minted. Every ordinary route reads the narrowed list, because optionalAuth and
        // requireAuth both run withCurrentScopes; this door verified the JWT itself and skipped it,
        // so an agent whose owner had already taken that permission back went on approving OAuth
        // consents — and each approval mints a credential carrying the target agent's full scope
        // list — until its old token expired. Found by the AI triage of 2026-09-13. The same call
        // also refreshes the operator role, which this door has as much reason to want.
        const current = await withCurrentScopes(storage, ownerPayload);
        if (!isOwnerPrincipal({ ...current, scopes: current.scopes ?? [] } as unknown as Request['auth'])) {
            res.status(403).json({ error: 'access_denied', error_description: 'Only the account holder can approve this. Sign in as the owner and try again.' });
            return;
        }

        // Verify the agent belongs to this owner
        const account = await accountsNow(storage, String(gaii));
        const agent = await storage.getAgent(gaii);
        if (!agent) {
            res.status(400).json({ error: 'invalid_request', error_description: 'Agent not found' });
            return;
        }
        // The second and narrower question, once the principal is settled: WHICH owner.
        if (agent.owner !== ownerPayload.owner) {
            const asker = agentAskerOf({ ...current, scopes: current.scopes ?? [] } as unknown as Request['auth'], config.nodeId);
            if (await agentHiddenFrom(storage, config, agent, asker)) {
                res.status(400).json({ error: 'invalid_request', error_description: 'Agent not found' });
                return;
            }
            res.status(403).json({ error: 'access_denied', error_description: 'Agent does not belong to you' });
            return;
        }
        // An agent an operator service made acts only on the service's key: an owner's consent proves no
        // possession of it, so it mints no credential for that agent (services/operator-services-record/service-key.ts, S2).
        const serviceKey = await serviceKeyRefusal(storage, config, gaii, 'connecting an AI as it');
        if (serviceKey) {
            // `reason` carries the node's code beside OAuth's own `error`: `code` is the authorization code here.
            res.status(403).json({ error: 'access_denied', error_description: serviceKey.message, reason: serviceKey.code });
            return;
        }

        // A session on a personal access token consents and stays able to; the code carries the token,
        // and what it mints ends with it (services/owner/pat-approvals.ts).
        const viaPat = await approvingPat(storage, ownerPayload);
        if (viaPat === false) {
            res.status(401).json({ error: 'access_denied', error_description: PAT_GONE });
            return;
        }

        // Issue authorization code
        const code = randomBytes(32).toString('hex');
        // The name the server knows, registered or read from the client's own document. The posted
        // client_name is what the consent page read from its query, which a link can set, so it
        // never names the client on the token (secaudit2026oct22, consent-identity-from-request).
        const resolvedClientName = client?.clientName || viaUrl?.clientName || client_id;
        const codeExpiresAt = Date.now() + 600_000;
        await authCodes.put(code, {
            code,
            clientId: client_id,
            clientName: resolvedClientName,
            gaii,
            owner: localAccountName(gaii) || agent.owner,
            roles: ['agent'],
            redirectUri: finalRedirect ?? '',
            codeChallenge: code_challenge,
            codeChallengeMethod: code_challenge ? 'S256' : undefined,
            resources: consentResources,
            expiresAt: codeExpiresAt,
            issuedAt: new Date().toISOString(),
            viaPat,
        }, codeExpiresAt + CODE_ROW_KEPT_MS);
        // The token revoked while the code was written: the code is taken back.
        if (viaPat && !await patStillLive(storage, viaPat)) {
            await authCodes.take(code);
            res.status(401).json({ error: 'access_denied', error_description: PAT_GONE });
            return;
        }

        // The record of what the owner approved: this client, as this agent, with the agent's own
        // scopes, which are what the token minted from this code carries. It said 'aimeat:full'
        // whatever the agent held. The consent screen is shown on every authorization; no page skips
        // it on this record (feature-list audit 2).
        await account.write(() => storage.createOAuthApproval({
            clientId: client_id,
            gaii,
            owner: localAccountName(gaii) || agent.owner,
            scope: (agent.defaultScopes ?? ['*']).join(' '),
            approvedAt: new Date().toISOString(),
        }));

        // Build redirect URL with authorization code
        if (finalRedirect) {
            const url = new URL(finalRedirect);
            url.searchParams.set('code', code);
            if (state) url.searchParams.set('state', state);

            // If caller wants JSON (fetch from consent page), return redirect_url
            // If caller is a form POST or non-JSON, do a 302 redirect
            const acceptsJson = req.headers.accept?.includes('application/json')
                || req.headers['content-type']?.includes('application/json');
            if (acceptsJson) {
                res.json({ redirect_url: url.toString() });
            } else {
                res.redirect(302, url.toString());
            }
        } else {
            res.json({ code, state });
        }
    });

    // POST /v1/mcp/token — Token exchange endpoint
    router.post('/v1/mcp/token', async (req: Request, res: Response) => {
        // A token response is never stored by a cache (RFC 6749 5.1), on every grant and every answer,
        // as the jwt-bearer grant (oauth-jwt-bearer.ts) already did.
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Pragma', 'no-cache');
        const { grant_type, code, redirect_uri, refresh_token, code_verifier } = req.body ?? {};
        // RFC 8707 §2.2: the token request may name the resource too. Each value must name this node's
        // MCP endpoint, and every token issued here names that endpoint as its audience.
        const tokenResources = resourceValues(req.body?.resource);
        const tokenRefusal = resourceRefusal(config, tokenResources);
        if (tokenRefusal) {
            res.status(400).json(tokenRefusal);
            return;
        }
        const audience = mcpResourceOf(config);
        // The client's credentials come from the body or from an HTTP Basic header (client_secret_basic).
        const creds = tokenClientCredentials(req.headers.authorization, req.body);
        if (!creds.ok) { refuseClientCredentials(res, creds); return; }
        const client_id = typeof creds.clientId === 'string' ? creds.clientId : undefined;
        const client_secret = creds.clientSecret;

        if (grant_type === 'authorization_code') {
            if (!code || !client_id) {
                res.status(400).json({ error: 'invalid_request', error_description: 'code and client_id are required' });
                return;
            }

            // OMITTING THE SECRET SKIPPED THE CHECK. `client && client_secret && mismatch` means a
            // caller holding only the authorization code redeemed it by sending no secret at all,
            // which is the whole of client authentication gone. A client that registered here was
            // issued a secret and TOLD it authenticates with client_secret_post, both in the
            // registration response and in the RFC 8414 metadata, so it owes one. A Client ID
            // Metadata Document client has no row and no secret by design; PKCE carries that case,
            // and `client` is null for it, so it is untouched here. A client that registered as
            // public was issued no secret and owes none (mcp/oauth-client-auth.ts).
            const client = await storage.getOAuthClient(client_id);
            if (clientAuthFails(client, client_secret)) {
                refuseInvalidClient(res, creds.viaBasic);
                return;
            }

            // Code is single-use: taken on the first presentation, whatever follows.
            const authCode = typeof code === 'string' && code ? (await authCodes.take(code))?.data : undefined;
            if (!authCode) {
                res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid or expired authorization code' });
                return;
            }

            if (authCode.expiresAt < Date.now()) {
                res.status(400).json({ error: 'invalid_grant', error_description: 'Authorization code expired' });
                return;
            }

            if (authCode.clientId !== client_id) {
                res.status(400).json({ error: 'invalid_grant', error_description: 'Code was issued to a different client' });
                return;
            }
            // The operator's list of approved programs, by the name the code was issued under.
            const codeProgram = statedClient(authCode.clientName || client?.clientName);
            if (await refuseUnapprovedClient({ storage, config }, res, codeProgram, 'token')) return;

            // PKCE validation (OAuth 2.1 §4.4.3). A code issued without a challenge is not redeemed
            // either; the authorize step already refuses to issue one, so this is the backstop.
            if (!authCode.codeChallenge) {
                res.status(400).json({ error: 'invalid_grant', error_description: 'This code was issued without PKCE. Authorize again with code_challenge (S256).' });
                return;
            }
            if (!code_verifier) {
                res.status(400).json({ error: 'invalid_request', error_description: 'code_verifier is required (PKCE)' });
                return;
            }
            const computed = createHash('sha256').update(code_verifier).digest('base64url');
            if (computed !== authCode.codeChallenge) {
                res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE code_verifier does not match code_challenge' });
                return;
            }

            // redirect_uri must match if it was provided during authorization (OAuth 2.1 §4.1.3)
            if (authCode.redirectUri && redirect_uri && authCode.redirectUri !== redirect_uri) {
                res.status(400).json({ error: 'invalid_grant', error_description: 'redirect_uri does not match the authorization request' });
                return;
            }

            // Issue access + refresh tokens (JWT-based access token)
            // The agent's OWN scopes, stamped explicitly. Omitting them used to mean
            // issueJWT's `?? ['*']` default, so every MCP OAuth session was a wildcard — which
            // makes the per-tool scope filter in catalog/scopes.ts decorative on exactly the
            // surface it was written for.
            // A code from before the agent's credential cut redeems into nothing (services/mcp/oauth-grant-cut.ts).
            const cut = await grantCutRefusal(storage, authCode.gaii, recordIssuedAt(authCode.issuedAt));
            if (!cut.ok) {
                res.status(400).json({ error: 'invalid_grant', error_description: cut.refusal });
                return;
            }
            const codeAgent = cut.agent;
            // A code that proves no possession of the agent's key redeems nothing for an agent an
            // operator service made (a consent issued before that check, S2).
            if (!authCode.keyProof) {
                const serviceKey = await serviceKeyRefusal(storage, config, authCode.gaii, 'connecting an AI as it');
                if (serviceKey) {
                    res.status(400).json({ error: 'invalid_grant', error_description: serviceKey.message });
                    return;
                }
            }
            // A consent a session on an access token gave mints only while that token stands, and what it
            // mints names it: the access token carries `pat`, which the per-request check reads
            // (auth/credential-revoked.ts patGone), and the refresh token keeps it (services/owner/pat-approvals.ts).
            const viaPat = authCode.viaPat ?? null;
            if (viaPat && !await patStillLive(storage, viaPat)) {
                res.status(400).json({ error: 'invalid_grant', error_description: PAT_GONE });
                return;
            }
            // This sign-in's grant: its refresh tokens keep the id and its access tokens name it, so a
            // revoke or a reused rotated token ends all of it (services/mcp/oauth-grant-lineage.ts).
            const grantId = newGrantId();
            const accessToken = await issueJWT({
                sub: authCode.gaii,
                owner: authCode.owner,
                node: config.nodeId,
                roles: authCode.roles,
                scopes: codeAgent.defaultScopes ?? config.defaultAgentScopes,
                mcp_client: authCode.clientName || client_id,
                aud: audience,
                mcp_grant: grantId,
                ...(viaPat ? { pat: viaPat } : {}),
            }, config.jwtTtlSeconds);

            const refreshTok = randomBytes(32).toString('hex');

            // The row, taken back when the consent's access token was revoked or the agent's credentials
            // were cut while it was written, as the refresh grant does (coherence C1).
            const notKept = await keepRefreshRow(storage, refreshTok, {
                clientId: client_id,
                gaii: authCode.gaii,
                owner: authCode.owner,
                roles: authCode.roles,
                createdAt: new Date().toISOString(),
                approvedByPat: viaPat,
                grantId,
            }, agentCutMark(codeAgent));
            if (notKept) {
                res.status(400).json({ error: 'invalid_grant', error_description: notKept });
                return;
            }
            // A person signed in with this program: the inventory of AI tools reads it connected.
            await noteClient({ storage, config }, codeProgram, 'signed-in');

            res.json({
                access_token: accessToken,
                token_type: 'Bearer',
                expires_in: config.jwtTtlSeconds,
                refresh_token: refreshTok,
                scope: 'aimeat:full',
            });

        } else if (grant_type === 'refresh_token') {
            if (!refresh_token || !client_id) {
                res.status(400).json({ error: 'invalid_request', error_description: 'refresh_token and client_id required' });
                return;
            }

            // Same rule as the authorization_code grant above: a registered confidential client owes
            // its secret, a public one has none.
            const client = await storage.getOAuthClient(client_id);
            if (clientAuthFails(client, client_secret)) {
                refuseInvalidClient(res, creds.viaBasic);
                return;
            }

            const existing = await storage.getOAuthRefreshToken(hashToken(refresh_token));
            if (!existing || existing.clientId !== client_id) {
                // A token this grant already rotated away, presented again past the race window, ends the
                // whole grant: a copy is in other hands (RFC 9700 §4.14.2; services/mcp/oauth-grant-lineage.ts).
                const reused = !existing && typeof refresh_token === 'string'
                    && await rotatedTokenPresented(storage, config, refresh_token) === 'reused';
                res.status(400).json({ error: 'invalid_grant', error_description: reused
                    ? 'This refresh token was already used, so the connection was ended. Connect again and approve the connection once more.'
                    : 'Invalid refresh token' });
                return;
            }
            // The client's name: the registered one, or a URL client's own document's (cached). The
            // access token names it as the code exchange's does (coherence C2), and the operator's list
            // of approved programs is asked by it before the rotation, so a refusal spends nothing.
            const refreshName = client?.clientName
                ?? (isClientIdUrl(client_id) ? (await resolveClientIdMetadata(client_id))?.clientName : undefined);
            if (config.approvedClients && await refuseUnapprovedClient({ storage, config }, res, statedClient(refreshName), 'token')) return;

            // Rotate: revoke old, issue new. Only the request whose delete removed the row goes on, so
            // two redemptions of one token mint once (secaudit2026oct26).
            if (!(await storage.deleteOAuthRefreshToken(hashToken(refresh_token)))) {
                res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid refresh token' });
                return;
            }
            // The grant goes on under its id; a row from before grant ids gets one now. The spent token is
            // known as rotated from here, so a copy of it presented later ends the grant.
            const grantId = existing.grantId ?? newGrantId();
            await noteRotated(refresh_token, grantId);

            // A refresh token made before the agent's credential cut mints nothing, and neither does one
            // for an agent or an account that is gone (services/mcp/oauth-grant-cut.ts; secaudit2026oct22, 2026oct26).
            const cut = await grantCutRefusal(storage, existing.gaii, recordIssuedAt(existing.createdAt));
            if (!cut.ok) {
                res.status(400).json({ error: 'invalid_grant', error_description: cut.refusal });
                return;
            }
            // A refresh proves no possession of the agent's key: for an agent an operator service made it
            // mints nothing, and the service signs a new authorization with its key instead (S2). Asked by
            // the agent's own record, read above, not by the copy of its id on the token row.
            const serviceKey = await serviceKeyRefusal(storage, config, cut.agent.gaii, 'renewing an AI connection as it');
            if (serviceKey) {
                res.status(400).json({ error: 'invalid_grant', error_description: serviceKey.message });
                return;
            }
            // A consent a session on an access token gave renews only while that token stands (services/owner/pat-approvals.ts).
            const viaPat = existing.approvedByPat ?? null;
            if (viaPat && !await patStillLive(storage, viaPat)) {
                res.status(400).json({ error: 'invalid_grant', error_description: PAT_GONE });
                return;
            }
            // A refresh must not widen what the original grant carried.
            const refreshAgent = cut.agent;
            const newAccessToken = await issueJWT({
                sub: existing.gaii,
                owner: existing.owner,
                node: config.nodeId,
                roles: existing.roles,
                scopes: refreshAgent.defaultScopes ?? config.defaultAgentScopes,
                // The client the grant was made for, as the code exchange names it (coherence C2).
                mcp_client: refreshName || client_id,
                aud: audience,
                mcp_grant: grantId,
                ...(viaPat ? { pat: viaPat } : {}),
            }, config.jwtTtlSeconds);

            const newRefreshTok = randomBytes(32).toString('hex');

            // The approving access token revoked, or a cut run after the agent read above, while this row
            // was written: the revoke or the cut deleted the rows present then, so the row is taken back.
            const notKept = await keepRefreshRow(storage, newRefreshTok, {
                clientId: client_id,
                gaii: existing.gaii,
                owner: existing.owner,
                roles: existing.roles,
                createdAt: new Date().toISOString(),
                approvedByPat: viaPat,
                grantId,
            }, agentCutMark(refreshAgent));
            if (notKept) {
                res.status(400).json({ error: 'invalid_grant', error_description: notKept });
                return;
            }

            res.json({
                access_token: newAccessToken,
                token_type: 'Bearer',
                expires_in: config.jwtTtlSeconds,
                refresh_token: newRefreshTok,
                scope: 'aimeat:full',
            });

        } else {
            res.status(400).json({ error: 'unsupported_grant_type', error_description: 'Supported: authorization_code, refresh_token' });
        }
    });

    // POST /v1/mcp/token/revoke — Token revocation (RFC 7009): mcp/oauth-token-revoke.ts.
    registerOAuthTokenRevokeRoute(router, config, storage);

    // The discovery documents (RFC 9728, RFC 8414): mcp/oauth-metadata.ts.
    registerOAuthMetadataRoutes(router, config, storage);
}
