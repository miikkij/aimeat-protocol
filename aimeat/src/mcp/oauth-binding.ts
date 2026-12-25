/**
 * @file src/mcp/oauth-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What MCP OAuth requires of a client, and how an access token is bound to this node's
 *   MCP endpoint. OAuth 2.1 and the MCP authorization specification require PKCE (S256) and a
 *   resource indicator (RFC 8707) on every authorization request, and the resource server refuses a
 *   token whose audience is not itself.
 *
 *   An authorization request without `code_challenge` (S256) is refused, a `resource` that does not
 *   name this node's MCP endpoint is refused, and an MCP OAuth access token without an audience, or
 *   with an audience that names another resource, is refused at the MCP endpoint. Every token this
 *   node issues over MCP OAuth names the MCP endpoint as its audience.
 *
 *   A request that names NO resource is accepted, and its token is bound to the MCP endpoint all the same (RFC 8707 §2 lets the authorization server use a default resource). This
 *   server issues tokens for one resource only, so a missing value cannot mean another one, and the
 *   binding does not depend on the client sending it. Some MCP clients run a plain OAuth 2.0 code
 *   flow and never send `resource`: refusing them kept them out without making any token safer
 *   (Jouni, 2026-12-08).
 *
 *   Only an MCP OAuth access token (it carries `mcp_client`) owes an audience. An agent token from the
 *   device flow or POST /v1/auth/token, an owner session and a personal access token are not tokens
 *   for this resource issued by this flow, and they keep working at the MCP endpoint as before.
 * @structure mcpResourceOf · namesMcpResource · resourceValues · OAuthRefusal · pkceRefusal ·
 *   resourceRefusal · mcpAudienceRefusal
 * @usage
 *   const refusal = pkceRefusal(codeChallenge, codeChallengeMethod) ?? resourceRefusal(config, resources);
 *   if (refusal) { res.status(400).json(refusal); return; }
 *   const aud = mcpAudienceRefusal(verified, config); // null when the MCP endpoint takes the token
 * @version-history
 *   v1.2.0 — 2026-12-25 — The three refusals no longer ask the version, and what accepted and counted
 *     such a request on a node before 4.0.0 is gone (mcpOAuthLaxLive, noteLaxUse, hasUnknownResource).
 *   v1.1.0 — 2026-12-08 — A missing `resource` is no longer refused from 4.0.0: it defaults to the MCP
 *     endpoint (RFC 8707 §2), in every release and on every grant, and is no longer counted as a
 *     legacy use (`no_resource` is gone from LaxUse). resourceRefusal loses its `required` argument.
 *     A client that runs a plain OAuth 2.0 code flow, without the parameter, could not sign in.
 *   v1.0.2 — 2026-10-31 — mcpResourceOf lives in utils/mcp-resource.ts and is re-exported here, so the
 *     chat's token mint (a service) reads it without importing src/mcp/.
 *   v1.0.1 — 2026-10-13 — namesMcpResource and apexOf take off trailing slashes in one pass
 *     (stripTrailingSlashes), not with a regex that runs in quadratic time on a client-supplied
 *     `resource` (code scanning alert 1733).
 *   v1.0.0 — 2026-10-12 — Initial (wish-mcp-oauth-vaatii-pkce-n-ja-sitoo-tokenin-mcp-osoitteeseen,
 *     Core 2026-11 evidence MCP-06 and MCP-07).
 */
import type { AimeatConfig } from '../config.js';
import type { VerifiedToken } from '../auth/jwt.js';
import { stripTrailingSlashes } from '../utils/url-validator.js';
import { mcpResourceOf } from '../utils/mcp-resource.js';

function apexOf(config: AimeatConfig): string {
    return stripTrailingSlashes(config.baseUrl);
}

/** The audience every MCP OAuth access token of this node carries: the canonical MCP endpoint. */
export { mcpResourceOf };

/**
 * Does this resource identifier name this node's MCP endpoint? The canonical `/v1/mcp`, its `/mcp`
 * alias, a `/v2/mcp/<role>` surface, and the origin itself, which is the `resource` the bare
 * `/.well-known/oauth-protected-resource` document names. A trailing slash is ignored.
 *
 * The value comes from the client, so the trailing slashes go in one pass (stripTrailingSlashes):
 * `replace(/\/+$/, '')` retries from every slash of a long run that has a character after it, and
 * that is quadratic time on a request anybody can send.
 */
export function namesMcpResource(config: AimeatConfig, value: string): boolean {
    const apex = apexOf(config);
    const v = stripTrailingSlashes(value.trim());
    if (v === apex || v === `${apex}/v1/mcp` || v === `${apex}/mcp`) return true;
    return v.startsWith(`${apex}/v2/mcp/`) && /^[a-z]+$/.test(v.slice(`${apex}/v2/mcp/`.length));
}

/** Every `resource` value of a query or a body: RFC 8707 lets a client repeat the parameter. */
export function resourceValues(raw: unknown): string[] {
    const list = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
    return list.filter((r): r is string => typeof r === 'string' && r.length > 0);
}

/** An OAuth error body (RFC 6749 §5.2), answered with 400. */
export interface OAuthRefusal {
    error: 'invalid_request' | 'invalid_target' | 'invalid_grant';
    error_description: string;
}

/**
 * The PKCE half of an authorization request. Refused: a method other than S256, a missing challenge,
 * and a challenge without `code_challenge_method=S256`.
 */
export function pkceRefusal(challenge: string | undefined, method: string | undefined): OAuthRefusal | null {
    if (method && method !== 'S256') {
        return { error: 'invalid_request', error_description: 'Only S256 code_challenge_method is supported' };
    }
    if (!challenge) {
        return { error: 'invalid_request', error_description: 'code_challenge is required (PKCE, code_challenge_method=S256).' };
    }
    if (method !== 'S256') {
        return { error: 'invalid_request', error_description: 'code_challenge_method=S256 is required with code_challenge.' };
    }
    return null;
}

/**
 * The resource half (RFC 8707). Every value given must name this node's MCP endpoint; a value that
 * does not is refused with invalid_target. No value at all is never refused: the request then asks
 * for the default resource, the MCP endpoint, which every token here names as its audience.
 */
export function resourceRefusal(config: AimeatConfig, resources: string[]): OAuthRefusal | null {
    if (!resources.every(r => namesMcpResource(config, r))) {
        return { error: 'invalid_target', error_description: `This authorization server issues tokens for ${mcpResourceOf(config)} only.` };
    }
    return null;
}

/**
 * Why the MCP endpoint refuses this token's audience, or null when it takes it. A token that names
 * an audience must name this node's MCP endpoint, and an MCP OAuth access token must name one. Any
 * other token is not judged here.
 */
export function mcpAudienceRefusal(verified: VerifiedToken, config: AimeatConfig): string | null {
    if (verified.aud !== undefined) {
        const list = Array.isArray(verified.aud) ? verified.aud : [verified.aud];
        return list.some(a => namesMcpResource(config, a))
            ? null
            : `This token was issued for another resource. Obtain a token for ${mcpResourceOf(config)} via /v1/mcp/token.`;
    }
    if (!verified.mcp_client) return null;
    return `This token names no audience. Obtain a new token for ${mcpResourceOf(config)} via /v1/mcp/token.`;
}
