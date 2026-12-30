/**
 * @file src/middleware/cors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description CORS middleware with per-entity origin resolution: picks the most specific
 *   allowedOrigins (memory key → agent → GHII → node default), sets/omits CORS headers accordingly,
 *   and short-circuits preflight OPTIONS with 204/403. Anonymous mode allows all origins.
 *
 * @structure
 *   - COOKIE_AUTHED_PATHS / isCookieAuthedPath(): the routes the wildcard must not reach
 *   - corsMiddleware(config, getStorage): the Express RequestHandler
 *   - resolveAllowedOrigins(): walks memory/agent/GHII/node scopes for the effective allowlist
 *   - extractMemoryKey(): parses /v1/memory[/cors]/:key paths for key-level origin overrides
 *   - setCorsHeaders(): writes Allow-Origin/Methods/Headers/Expose headers
 *
 * @version-history
 *   2026-12-30 — A memory key in the path that is no percent-encoding is taken as it is, where it answered 500.
 *   2026-12-14 — The cookie routes are recognised whatever the letter case of the path, as Express
 *     routes them (middleware/route-path-key.ts; coherence R10): /V1/AUTH/REFRESH no longer gets the
 *     wildcard origin. A route check already refused such a call (the refresh header, the silent
 *     bridge's Sec-Fetch-Site), so only the CORS headers of that spelling change.
 *   2026-12-01 — A preflight allows X-AIMEAT-Purchases, which an app page sends to its own extension.
 *   2026-11-04 — No getMemory fallback for a storage without getMemoryMeta: it is required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   2026-11-04 — A memory key's origin list is read from the record's metadata (getMemoryMeta), not
 *     the whole record with its value; the agent and the account through the request memo
 *     (services/request-memo.ts). Same origins, same answers (codebase analysis 2026-11-03, item C2).
 *   v1.1.0 — 2026-10-20 — The MCP 2026-07-28 request headers (MCP-Protocol-Version, Mcp-Method,
 *     Mcp-Name) are allowed (MCP SDK v2 migration step 5).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-08-10 — Security audit C-1: the wildcard no longer reaches the three routes that
 *     authenticate with the `aimeat_rt` cookie and return a credential. App origins are same-site
 *     with the apex, so the cookie is sent; reflecting their origin with credentials let a published
 *     app read a token minted for a visiting owner. An explicitly listed origin still passes.
 *   v1.2.0 — 2026-08-23 — SECURITY (audit AI-triage, invariant 1): the memory-level origin lookup
 *     reads by the resolved identity, not the raw `sub`, so an owner session finds its own
 *     allowedOrigins instead of falling back to the node default.
 *   v1.3.0 — 2026-09-08 — COOKIE_AUTHED_PATHS is exported, so the operator's CORS page reads the
 *     three doors from here instead of naming them a second time.
 */

import type { RequestHandler, Request } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { logger } from '../utils/logger.js';
import { routePathKey } from './route-path-key.js';
import { resolveIdentity } from '../utils/gaii.js';
import { decodeUriSegment } from '../utils/uri-decode.js';
import { memoGetAgent, memoGetGHIIByOwner } from '../services/request/memo.js';

/**
 * Routes that authenticate with the host-only `aimeat_rt` cookie and return a usable credential.
 * They are same-origin calls from the apex SPA or from the apex silent-SSO bridge page, so no
 * legitimate caller needs a cross-origin CORS grant here. Kept as exact paths (not a `/v1/auth/`
 * prefix) so signature-authenticated doors like POST /v1/auth/token keep working from a browser.
 */
export const COOKIE_AUTHED_PATHS = new Set([
    '/v1/auth/app-grant-silent',
    '/v1/auth/refresh',
    '/v1/auth/revoke',
]);

function isCookieAuthedPath(path: string): boolean {
    // As Express routes it: /V1/AUTH/REFRESH reaches the refresh route (coherence R10).
    return COOKIE_AUTHED_PATHS.has(routePathKey(path));
}

export function corsMiddleware(config: AimeatConfig, getStorage?: () => Storage | null): RequestHandler {
    return async (req, res, next) => {
        const origin = req.headers.origin;

        // No Origin header = same-origin or non-browser client → allow
        if (!origin) {
            next();
            return;
        }

        // Anonymous mode: when enabled and no JWT present, skip origin checks.
        // All anonymous users share one identity and memory space — CORS adds no value.
        if (config.anonymousMode && !req.headers.authorization) {
            setCorsHeaders(res, '*');
            if (req.method === 'OPTIONS') {
                res.status(204).end();
                return;
            }
            next();
            return;
        }

        // Resolve the most specific allowedOrigins for this request
        const storage = getStorage?.() ?? null;
        const allowed = await resolveAllowedOrigins(req, config, storage);

        // SECURITY (C-1): the wildcard is a protocol decision — AIMEAT accepts requests from any
        // origin because apps attach from arbitrary browser origins, and the API is Bearer-token
        // based. That reasoning does not extend to the handful of routes that authenticate with the
        // `aimeat_rt` COOKIE and hand back a token, because the app origin family is same-site with
        // the apex: `SameSite=Strict` sends the cookie, and reflecting the caller's origin with
        // credentials would then let any published app READ the response. Those routes require an
        // origin the operator listed explicitly; the wildcard does not reach them.
        const explicitlyAllowed = allowed.includes(origin);
        const permitted = explicitlyAllowed || (allowed.includes('*') && !isCookieAuthedPath(req.path));

        if (permitted) {
            setCorsHeaders(res, origin);
            res.setHeader('Access-Control-Allow-Credentials', 'true');
            res.setHeader('Vary', 'Origin');
        }
        // If origin not allowed, we omit CORS headers — browser will block the response

        if (req.method === 'OPTIONS') {
            if (permitted) {
                res.setHeader('Access-Control-Max-Age', '3600');
                res.status(204).end();
            } else {
                res.status(403).end();
            }
            return;
        }

        next();
    };
}

function setCorsHeaders(res: { setHeader(name: string, value: string): void }, origin: string): void {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    // MCP 2026-07-28 requires MCP-Protocol-Version, Mcp-Method and Mcp-Name on every request POST
    // (SEP-2243). Mcp-Param-* headers have tool-defined names a static list cannot name; the SDK's
    // browser clients skip that mirroring for exactly this reason.
    // X-AIMEAT-Purchases: the purchase ids an app page presents to its own extension (routes/extensions/actions.ts).
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Idempotency-Key, mcp-session-id, MCP-Protocol-Version, Mcp-Method, Mcp-Name, X-AIMEAT-Purchases');
    res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id');
}

/**
 * Resolve the effective allowedOrigins for a request.
 * Phase 2: GHII → node default.
 *
 * Full resolution chain (most specific wins):
 *   memory key → agent → GHII → node default
 */
async function resolveAllowedOrigins(
    req: Request,
    config: AimeatConfig,
    storage: Storage | null,
): Promise<string[]> {
    if (!req.auth?.owner || !storage) {
        return config.corsAllowedOrigins;
    }

    try {
        const sub = req.auth.sub;     // GAII (agent) or owner name
        const owner = req.auth.owner;
        // Memory lives under the RESOLVED identity: an owner session's `sub` is the bare name `alice`,
        // but the record is keyed `alice@node`, so reading by `sub` misses the owner's own
        // allowedOrigins and the CORS rule silently falls back to the node default (audit AI-triage
        // 2026-08-23, invariant 1). resolveIdentity lifts an owner session to its GHII and leaves an
        // agent's GAII as-is, matching how the memory routes store it.
        const memoryIdentity = resolveIdentity(req.auth, config.nodeId);

        // Phase 4: Memory-level — check if this is a memory request with a key
        const memoryKey = extractMemoryKey(req);
        if (memoryKey) {
            // The record's metadata only: its value can be large and the route reads it itself.
            const record = await storage.getMemoryMeta(memoryIdentity, memoryKey);
            if (record?.allowedOrigins?.length) {
                return record.allowedOrigins;
            }
        }

        // Phase 3: Agent-level — check agent's allowedOrigins. Through the request memo: the
        // revocation check of this request read the same agent (services/request/memo.ts).
        if (sub !== owner) {
            const agent = await memoGetAgent(storage, sub);
            if (agent?.allowedOrigins?.length) {
                return agent.allowedOrigins;
            }
        }

        // Phase 2: GHII-level — check owner's GHII allowedOrigins
        const ghii = await memoGetGHIIByOwner(storage, owner);
        if (ghii?.allowedOrigins?.length) {
            return ghii.allowedOrigins;
        }
    } catch (err) {
        // Storage error — fall through to node default
      logger.warn('resolveAllowedOrigins: continuing after a suppressed failure', { error: String(err) });
    }

    // Node-level default
    return config.corsAllowedOrigins;
}

/**
 * Extract a memory key from the request path, if this is a memory endpoint.
 * Matches: /v1/memory/:key, /v1/memory/cors/:key
 */
function extractMemoryKey(req: Request): string | null {
    const path = req.path;
    // /v1/memory/cors/:key
    const corsMatch = path.match(/^\/v1\/memory\/cors\/(.+)$/);
    if (corsMatch) return decodeUriSegment(corsMatch[1]) ?? corsMatch[1];
    // /v1/memory/:key (but not /v1/memory/search, /v1/memory/:gaii/:key)
    const keyMatch = path.match(/^\/v1\/memory\/([^/]+)$/);
    if (keyMatch && keyMatch[1] !== 'search') return decodeUriSegment(keyMatch[1]) ?? keyMatch[1];
    return null;
}
