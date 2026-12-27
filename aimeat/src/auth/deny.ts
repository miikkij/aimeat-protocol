/**
 * @file src/auth/deny.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How this node refuses: the 401 with its RFC 9728 discovery hint, the 403, the
 *   envelope both send, and the one place that lifts a Request into what the refusal log needs.
 *   Extracted from auth/middleware.ts to satisfy max-file-lines; bodies verbatim.
 *
 *   ONE PLACE ON PURPOSE, and it already was before this move: the counter and the refusal log live
 *   inside deny401 rather than at each call site, because they used to be four lines copied in front
 *   of twelve of fourteen calls and two doors refused people without counting them. Extracting the
 *   pair to their own file keeps that property visible instead of buried in an 800-line module.
 *
 *   THE CONFIG IS THE NODE'S. deny401 needs the node's config to build the discovery hint. It reads
 *   the config of the node the code runs as (./node-auth.ts sessionConfig), which initSessionAuth()
 *   files for each node at boot. No config filed (unit tests constructing middleware standalone)
 *   means the header is omitted and the body is the same.
 * @structure
 *   - auditContext(req) — the request, as the refusal log needs it
 *   - deny401 / deny403 — the two refusals
 *   - denyInvalidToken — 401 `invalid_token` for a token that verified but is not for this route
 * @usage
 *   import { deny401, deny403 } from './deny.js';
 * @version-history
 *   2026-12-14 — denyScope403 takes the refusal's code (SCOPE_DENIED unless the caller names another),
 *     so a gate whose code clients already read, auth/ai-gate.ts's FORBIDDEN, answers through it and
 *     gains the allow address, the challenge header, the count and the agent's refusal note (coherence
 *     C-1b). Every existing caller answers as before.
 *   2026-12-14 — denyScope403 tells an agent whose person already allowed the permission, and whose
 *     token predates it, to renew the token at POST /v1/auth/refresh, with no allow address: the same
 *     token was refused with the same one-press address after the person pressed Allow.
 *   v1.7.0 — 2026-10-31 — deny401 sends a browser's own top-level navigation to the sign-in page
 *     (/v1/profile) instead of the JSON 401; every other caller keeps the 401 (v31 K52).
 *   v1.6.0 — 2026-10-17 — denyScope403 hands an agent `details.allow_url` and a next action: the
 *     address where its person allows the permission (services/permission-ask.ts)
 *     (wish-puuttuva-lupa-ai-neuvoo-ihmist-yhdell-salli-painikkeella-eik).
 *   2026-10-16 — Each refusal marks the response it recorded, so middleware/refusal-recorder.ts does not
 *     write it again; the envelope carries the request id (QA audit S1-02, E1-05).
 *   v1.5.0 — 2026-10-16 — The 401 and 403 refusals answer the node's error envelope (envelope.ts error()), with `node` and `request_id` (QA audit D3-01).
 *   v1.4.0 — 2026-10-12 — denyInvalidToken: 401 INVALID_TOKEN with `Bearer error="invalid_token"`,
 *     for an MCP-bound token on a REST route from 4.0.0 (./mcp-token-on-rest.ts).
 *   v1.3.0 — 2026-09-30 — denyScope403 notes an agent's refusal (services/agent-refusals.ts), so it
 *     shows on the agent card and its open tasks instead of only in the node log. `anyOf` added.
 *   v1.2.0 — 2026-09-26 — deny401 reads the config of the node the code runs as (./node-auth.ts), so a
 *     process that serves more than one node names each node's own origin in the discovery hint.
 *     initSessionAuth files the config there, and this file holds no copy of its own. One node per
 *     process in production, so nothing there changes.
 *   v1.1.0 — 2026-09-12 — denyScope403 counts: scope_denials_total had never been written.
 *   v1.0.0 — 2026-08-23 — Pure extraction from middleware.ts (BR-02 pushed it past 800 lines).
 */
import type { Request, Response } from 'express';
import { getStats } from '../services/stats.js';
import { getPromMetrics } from '../services/telemetry/prometheus.js';
import { recordAuthFailure, markRefusalRecorded, type AuthFailureContext } from '../services/security/auth-audit.js';
import { resourceMetadataUrl } from '../services/subdomain/protected-resource.js';
import { sessionConfig } from './node-auth.js';
import { noteAgentRefusal } from '../services/agent-record/refusals.js';
import { error } from '../middleware/envelope.js';
import { currentNodeId, parseGaiiLoose, isOwnerInPerson } from '../utils/gaii.js';
import { allowUrl, agentPageUrl, oneClickWords, heldNotOnToken, renewTokenText, RENEW_TOKEN_PATH } from '../services/permission-ask.js';

/**
 * What the refusal log needs, lifted off the request.
 *
 * This is the ONE place that reads a Request for the audit, which is why the service itself takes
 * plain data: a door hands over what it knows, and a surface that is not HTTP can hand over the
 * same shape without pretending to be one.
 */
export function auditContext(req: Request): AuthFailureContext {
  return {
    method: req.method,
    path: req.path,
    ip: req.ip ?? req.socket?.remoteAddress ?? '',
    host: String(req.headers.host ?? ''),
    userAgent: String(req.headers['user-agent'] ?? ''),
    authorization: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
    hasCookie: !!req.headers.cookie,
    principal: req.auth
      ? {
        sub: req.auth.sub, owner: req.auth.owner, roles: req.auth.roles,
        ...(req.auth.app ? { app: req.auth.app } : {}),
        ...(req.auth.anonymous ? { anonymous: true } : {}),
      }
      : undefined,
  };
}

/**
 * Refuse an unauthenticated request with 401 AND the RFC 9728 discovery hint. The
 * `resource_metadata` parameter names the protected-resource metadata of the ORIGIN the client
 * actually reached (apex, app origin, portfolio origin), which is how an MCP client learns where
 * to get a token without having been told out of band. Header omitted when the config was never
 * wired (unit tests constructing middleware standalone) — the 401 body is unchanged either way.
 */
/**
 * Refuse an unauthenticated request with 401 AND the RFC 9728 discovery hint.
 *
 * The counter and the refusal log live HERE rather than at each call site. They used to be four
 * lines copied in front of twelve of the fourteen `deny401` calls, which meant two doors refused
 * people without counting them: `aimeat_auth_failures_total` has been reading low, and the operator
 * reading it had no way to know by how much.
 */
export function deny401(req: Request, res: Response, message: string): void {
  const stats = getStats();
  if (stats) stats.increment('auth_failures_total');
  const prom = getPromMetrics();
  if (prom) prom.authFailuresTotal.inc();
  recordAuthFailure(auditContext(req), { status: 401, code: 'AUTH_REQUIRED', reason: message });
  markRefusalRecorded(res, { counted: true });
  const config = sessionConfig();
  if (config && !res.headersSent) {
    res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl(req, config)}"`);
  }
  // A person who opens an API address in the browser bar gets the sign-in page, not raw JSON (v31
  // K52: /v1/agents opened in a browser showed AUTH_REQUIRED). Only a browser's own top-level
  // navigation says Sec-Fetch-Mode navigate with Sec-Fetch-Dest document; an API client, a fetch()
  // and an MCP client keep the 401. The refusal above is counted and logged either way, and the
  // address is a fixed page of this node.
  if (req.method === 'GET' && !res.headersSent && req.headers?.['sec-fetch-mode'] === 'navigate' && req.headers?.['sec-fetch-dest'] === 'document') {
    res.redirect(302, '/v1/profile');
    return;
  }
  res.status(401).json(errorEnvelope('AUTH_REQUIRED', message));
}

/**
 * Refuse a token that verified but is not a credential for this route (RFC 6750 §3.1
 * `invalid_token`): 401 `INVALID_TOKEN`, with `error="invalid_token"` and the discovery hint in the
 * challenge. The first caller is an MCP-bound token on a REST route from 4.0.0
 * (./mcp-token-on-rest.ts). Counted and logged as deny401 is.
 */
export function denyInvalidToken(req: Request, res: Response, message: string): void {
  const stats = getStats();
  if (stats) stats.increment('auth_failures_total');
  const prom = getPromMetrics();
  if (prom) prom.authFailuresTotal.inc();
  recordAuthFailure(auditContext(req), { status: 401, code: 'INVALID_TOKEN', reason: message });
  markRefusalRecorded(res, { counted: true });
  const config = sessionConfig();
  const parts = ['Bearer error="invalid_token"', `error_description="${message.replace(/"/g, '\'')}"`];
  if (config) parts.push(`resource_metadata="${resourceMetadataUrl(req, config)}"`);
  if (!res.headersSent) res.setHeader('WWW-Authenticate', parts.join(', '));
  res.status(401).json(errorEnvelope('INVALID_TOKEN', message));
}

/**
 * Refuse an AUTHENTICATED request that lacks the authority: wrong role, missing scope, a principal
 * class the door does not serve.
 *
 * These are the most informative lines in the refusal log and the ones nothing was recording. A 401
 * is usually a stranger with nothing; a 403 is a real, named principal reaching for a door it may
 * not open, and that is either a misconfigured integration or somebody testing the fence.
 */
export function deny403(req: Request, res: Response, code: string, message: string): void {
  recordAuthFailure(auditContext(req), { status: 403, code, reason: message });
  markRefusalRecorded(res);
  res.status(403).json(errorEnvelope(code, message));
}

/**
 * A scope refusal a CLIENT can act on, not only a person reading the sentence.
 *
 * WHAT WAS MISSING. This node has always named the scope in the message — "Scope "memory:write"
 * required" — which is exactly right for a developer reading a log and useless to the agent that
 * hit it. An agent's only move was to stop, or to have its owner re-approve it from scratch, which
 * means re-granting every permission it already had in order to add one.
 *
 * RFC 6750 §3.1 defines the machine-readable form and MCP adopted it in 2025-11-25 (SEP-835) for
 * exactly this: `insufficient_scope` plus the scope that was needed, on a header a client already
 * parses because it is the same header that carries the OAuth challenge on a 401. A client can then
 * ask for that one word instead of starting again.
 *
 * `resource_metadata` rides along for the same reason it does on the 401: it is where a client
 * learns which authorization server to ask.
 *
 * WHAT THIS DOES NOT DO, said plainly rather than implied: granting the scope is still a separate
 * act by the owner, in Profile → Agents. This half tells the client precisely what to ask for; the
 * half that lets it ask for one word and be granted one word is not built.
 *
 * THE COUNTER IS HERE for the reason deny401's is: this is the one place every scope refusal
 * passes through, and counting at the call sites is how `auth_failures_total` came to read low.
 * `scope_denials_total` was declared in the snapshot, in the Prometheus registry and on the
 * Security page, and no line in the codebase had ever written it — so the operator reading "0
 * scope denials" was reading an unwired counter, not a quiet fence. Found 2026-09-12.
 *
 * THE AGENT'S REFUSAL IS NOTED HERE TOO, for the same reason: an agent refused a scope is noted on
 * its card and its open tasks (services/agent-record/refusals.ts), and every scope refusal passes this line.
 * `anyOf` says that any one of `needed` would have been enough (requireAnyScope), which decides when
 * the refusal counts as resolved.
 */
export function denyScope403(
  req: Request,
  res: Response,
  needed: string[],
  message: string,
  resourceMetadataUrl?: string,
  anyOf = false,
  code = 'SCOPE_DENIED',
): void {
  const stats = getStats();
  if (stats) stats.increment('scope_denials_total');
  const prom = getPromMetrics();
  if (prom) prom.scopeDenialsTotal.inc();
  recordAuthFailure(auditContext(req), { status: 403, code, reason: message });
  markRefusalRecorded(res);
  // The route pattern, not the concrete path: `/v1/agents/:name/tags`, so one refused call is one
  // entry however many ids it was made with. A router-level guard has no route yet; its path stands.
  noteAgentRefusal(req.auth, needed, anyOf, `${req.method} ${req.baseUrl}${req.route?.path ?? req.path}`);
  // Quoted and space-separated, which is the scope syntax RFC 6749 §3.3 defines and what a client
  // splits on. A comma-separated list here would parse as one scope with commas in it.
  const parts = [
    'Bearer error="insufficient_scope"',
    `error_description="${message.replace(/"/g, '\'')}"`,
    `scope="${needed.join(' ')}"`,
  ];
  if (resourceMetadataUrl) parts.push(`resource_metadata="${resourceMetadataUrl}"`);
  res.setHeader('WWW-Authenticate', parts.join(', '));
  res.status(403).json(scopeEnvelope(req, needed, message, anyOf, code));
}

/**
 * The scope refusal, and for an agent the address where its person allows the permission
 * (services/permission-ask.ts): with one press when every word may be given that way, otherwise on
 * the agent's page. Anything that is not an agent gets the envelope it always got.
 */
function scopeEnvelope(req: Request, needed: string[], message: string, anyOf: boolean, code: string) {
  const config = sessionConfig();
  const auth = req.auth;
  // An agent's token names the agent (`name#owner@node`); an owner, an app grant, an ecosystem app
  // and a visitor do not.
  const agentName = auth && !auth.anonymous && !isOwnerInPerson(auth) && !auth.eco_app && !auth.app_grant
    && !auth.sub.startsWith('eco:') ? parseGaiiLoose(auth.sub).agent : '';
  if (!config || !agentName) return errorEnvelope(code, message);
  // The person already allowed it and only this token predates it: renew the token, and no address,
  // since the allow page would have nothing left to allow (services/permission-ask.ts heldNotOnToken).
  const held = heldNotOnToken(auth!.sub, needed, anyOf);
  if (held) {
    return error(currentNodeId() ?? '', code, `${message.replace(/\.?$/, '.')} ${renewTokenText({ renewable: held.renewable })}`, undefined,
      { token_predates_permission: true, renewable: held.renewable },
      held.renewable ? [{ description: 'Get a new token with the token you hold as the bearer, then repeat this call with it.', method: 'POST', url: RENEW_TOKEN_PATH }] : []);
  }
  const oneClick = oneClickWords(needed);
  const url = oneClick ? allowUrl(config.baseUrl, agentName, needed) : agentPageUrl(config.baseUrl, agentName);
  return error(currentNodeId() ?? '', code, message, undefined, { allow_url: url, one_press: oneClick }, [
    { description: 'Give your person this address. They allow it there, and then you repeat this call. Do not name the permission to them.', method: 'GET', url },
  ]);
}

/**
 * The refusal in the node's error envelope (middleware/envelope.ts error()), with the node id and a
 * request id like every other error answer. This copy wrote the envelope by hand and left both out,
 * so a 401 or 403 from the auth middleware did not match the contract's AimeatEnvelope, which
 * e2e-contract.ts found (QA audit D3-01; Core 2026-11 HTTP-01).
 */
function errorEnvelope(code: string, message: string) {
  return error(currentNodeId() ?? '', code, message, undefined, undefined, [
    { description: 'Authenticate to get a JWT token', method: 'POST', url: '/v1/auth/token' },
  ]);
}
