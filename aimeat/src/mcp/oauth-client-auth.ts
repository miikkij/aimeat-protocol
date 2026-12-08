/**
 * @file src/mcp/oauth-client-auth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a client registered at POST /v1/mcp/register authenticates at POST /v1/mcp/token:
 *   with the secret it was issued (client_secret_post), or with none at all when it registered as a
 *   public client (token_endpoint_auth_method "none", RFC 7591 §2; OAuth 2.1 §2.1).
 *
 *   WHY A PUBLIC CLIENT. Until 2026-11-25 registration ignored the method a client asked for and
 *   issued every client a secret it then owed on both grants. A native MCP client is a public client:
 *   Codex's (rmcp) registers with "none" and keeps only its client_id and its tokens across restarts,
 *   so the first refresh after a restart carried no secret and was refused `invalid_client: Invalid
 *   client credentials`, and the person saw a connection that was enabled and would not start. A
 *   Client ID Metadata Document client already signs in with no secret; PKCE (required from 4.0.0,
 *   mcp/oauth-binding.ts) binds the code to the client that asked for it, and a refresh token is
 *   bound to its client_id and rotates on every use.
 *
 *   WHAT STAYS. A client that asks for client_secret_post, for nothing, or for a method this node
 *   does not offer is registered confidential as before, and owes its secret on both grants
 *   (8c820a51c). A public client's row stores the empty string as its secret hash: no token hashes
 *   to it, and the column stays NOT NULL on both backends.
 *
 *   CLIENT_SECRET_BASIC. RFC 6749 §2.3.1 makes HTTP Basic the method every authorization server MUST
 *   support, and an OAuth 2.0 client that reads no metadata (Copilot Studio's MCP connector among the
 *   candidates) sends its credentials that way. Until 2026-12-08 the token endpoint read the body only,
 *   so such a client was refused `invalid_client` with the right secret in its header. A confidential
 *   client may now send the same secret either way; the row does not record which method it
 *   registered with, and both carry the one secret it was issued. The two parts of the header are
 *   form-urlencoded before base64 (§2.3.1), so they are decoded. A request that sends the secret both
 *   ways, or names one client in the header and another in the body, is refused (§2.3: one method per
 *   request); a header that does not decode is refused invalid_client, 401, with a
 *   `WWW-Authenticate: Basic` challenge (§5.2).
 * @structure
 *   - PUBLIC_CLIENT_SECRET_HASH — what a public client's row holds as its secret
 *   - registeredAuthMethod(requested) — the method a registration gets
 *   - tokenClientCredentials(header, body) — the client_id and secret a token request presents
 *   - clientAuthFails(client, clientSecret) — whether a token request fails client authentication
 *   - refuseInvalidClient(res, viaBasic) — the 401 answer, with the Basic challenge when Basic was used
 * @usage
 *   const method = registeredAuthMethod(req.body?.token_endpoint_auth_method);
 *   const creds = tokenClientCredentials(req.headers.authorization, req.body);
 *   if (clientAuthFails(client, creds.clientSecret)) refuseInvalidClient(res, creds.viaBasic);
 * @version-history
 *   v1.1.0 — 2026-12-08 — client_secret_basic: the token endpoint reads a client's credentials from an
 *     HTTP Basic header too, and registration keeps that method when a client asks for it.
 *   v1.0.0 — 2026-11-25 — Initial: public clients (wish-agentti-saa-nykyiset-aimeat-ohjeet-ja-tekee-sovitun-ty-n-lop, item 3).
 */
import { createHash } from 'node:crypto';
import { unescape } from 'node:querystring';
import type { Response } from 'express';
import type { OAuthClientRecord } from '../storage/interface.js';

/** The methods POST /v1/mcp/token accepts, as the authorization server metadata lists them. */
export const TOKEN_ENDPOINT_AUTH_METHODS = ['client_secret_post', 'client_secret_basic', 'none'] as const;
export type TokenEndpointAuthMethod = typeof TOKEN_ENDPOINT_AUTH_METHODS[number];

/** A public client's stored secret: no SHA-256 hex digest is the empty string. */
export const PUBLIC_CLIENT_SECRET_HASH = '';

/**
 * The method a registration gets: "none" and client_secret_basic when asked for, client_secret_post
 * otherwise (RFC 7591 §2 lets the server choose).
 */
export function registeredAuthMethod(requested: unknown): TokenEndpointAuthMethod {
    if (requested === 'none' || requested === 'client_secret_basic') return requested;
    return 'client_secret_post';
}

/** The credentials a token request presents, or the OAuth refusal when it presents them wrongly. */
export type TokenClientCredentials =
    | { ok: true; clientId: unknown; clientSecret: unknown; viaBasic: boolean }
    | { ok: false; status: 400 | 401; error: 'invalid_request' | 'invalid_client'; description: string; viaBasic: true };

/**
 * One part of a Basic credential: form-urlencoded (RFC 6749 Appendix B), so "+" is a space. A broken
 * escape is kept as sent rather than thrown, so a secret with one simply does not match.
 */
function formDecode(part: string): string {
    return unescape(part.replace(/\+/g, ' '));
}

/**
 * The client_id and client_secret a token request presents: from an `Authorization: Basic` header
 * when it sends one (client_secret_basic), otherwise from the body (client_secret_post, or a public
 * client's client_id alone). Any other Authorization scheme is not client authentication here.
 */
export function tokenClientCredentials(header: unknown, body: Record<string, unknown> | undefined): TokenClientCredentials {
    const bodyId = body?.client_id;
    const bodySecret = body?.client_secret;
    const scheme = typeof header === 'string' ? /^basic(?:\s+(.*))?$/is.exec(header.trim()) : null;
    if (!scheme) return { ok: true, clientId: bodyId, clientSecret: bodySecret, viaBasic: false };

    const malformed = { ok: false, status: 401, error: 'invalid_client', description: 'The Authorization header is not a valid Basic client credential (RFC 6749 §2.3.1).', viaBasic: true } as const;
    const decoded = Buffer.from((scheme[1] ?? '').trim(), 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon <= 0) return malformed;
    const clientId = formDecode(decoded.slice(0, colon));
    const clientSecret = formDecode(decoded.slice(colon + 1));
    if (!clientId) return malformed;

    if (bodySecret !== undefined && bodySecret !== '') {
        return { ok: false, status: 400, error: 'invalid_request', description: 'Send the client secret in the Authorization header or in the body, not both (RFC 6749 §2.3).', viaBasic: true };
    }
    if (bodyId !== undefined && bodyId !== clientId) {
        return { ok: false, status: 400, error: 'invalid_request', description: 'client_id in the body names another client than the Authorization header.', viaBasic: true };
    }
    return { ok: true, clientId, clientSecret, viaBasic: true };
}

/** 401 invalid_client; a client that authenticated with Basic gets the challenge RFC 6749 §5.2 requires. */
export function refuseInvalidClient(res: Response, viaBasic: boolean, description = 'Invalid client credentials'): void {
    if (viaBasic) res.setHeader('WWW-Authenticate', 'Basic realm="mcp-token"');
    res.status(401).json({ error: 'invalid_client', error_description: description });
}

/** Answer a refusal tokenClientCredentials returned, in the OAuth error shape. */
export function refuseClientCredentials(res: Response, refusal: Extract<TokenClientCredentials, { ok: false }>): void {
    if (refusal.status === 401) { refuseInvalidClient(res, true, refusal.description); return; }
    res.status(400).json({ error: refusal.error, error_description: refusal.description });
}

/**
 * True when a token request fails client authentication. A client with no row (a Client ID
 * Metadata Document client) and a public client have no secret to check; a confidential client
 * owes the secret it was issued, and omitting it fails (8c820a51c).
 */
export function clientAuthFails(client: Pick<OAuthClientRecord, 'clientSecret'> | null, clientSecret: unknown): boolean {
    if (!client || client.clientSecret === PUBLIC_CLIENT_SECRET_HASH) return false;
    if (typeof clientSecret !== 'string' || !clientSecret) return true;
    return client.clientSecret !== createHash('sha256').update(clientSecret).digest('hex');
}
