/**
 * @file agent-me-alias.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `/v1/agents/me` and `/v1/agents/me/...` become the caller's OWN agent URL.
 *
 *   WHY IT EXISTS. The tier-1 handbook tells every agent "all agent URLs use /v1/agents/me/, which
 *   resolves to you". Without this, only the handbook routes honour that promise — they read
 *   `req.auth.sub` themselves — and every other agent endpoint 404s, because the routes are
 *   registered against an identifier and `me` is not one.
 *
 *   WHAT IT USED TO DO WRONG, AND WHAT IT COST. It sliced the agent's BARE NAME out of the
 *   credential (`sub.slice(0, sub.indexOf('#'))`) and rewrote to that. Most sub-routes survived by
 *   accident: they do `identifier.includes('#') ? identifier : buildGAII(identifier, owner, node)`,
 *   so they rebuilt what had just been taken apart. `GET /v1/agents/:gaii` does not — it is PUBLIC,
 *   it looks the identifier up verbatim, and a bare name is not a key anything is stored under. So
 *   `GET /v1/agents/me` answered 404 for every agent that ever asked, and had always done so.
 *
 *   That 404 is why `aimeat connect acp` had never started for anyone: ACP reads the node's answer
 *   to "who am I" before it can announce itself to the editor. The ACP work was verified against
 *   the SDK's own client, which never asks the node that question, so the gap survived being
 *   tested.
 *
 *   THE FIX IS TO STOP ASSEMBLING A NAME. An agent credential's `sub` IS the GAII — the identity is
 *   already there, whole, and taking it apart to put it back together is the failure. This is the
 *   same rule as `resolveIdentity()`, which every route that stores or retrieves by identity
 *   already follows: an owner session resolves to `owner@node`, and everything else is `sub` as it
 *   stands.
 *
 *   IT READS `req.auth`, which optionalAuth set before it (server.ts mounts optionalAuth first). It
 *   decoded the bearer itself, unverified, until 2026-12-14, on a comment that said req.auth was not
 *   set yet; the answer was the same for every token optionalAuth lets through. It decides a PATH and
 *   nothing else: the route it lands on runs `requireAuth()` and its own ownership check.
 *
 *   An OWNER session is deliberately not rewritten: `me` is ambiguous for someone with forty
 *   agents, and 404 is the honest answer to an ambiguous question.
 *
 * @structure agentMeAliasMiddleware() — one rewrite, mounted once in server.ts
 * @usage app.use(agentMeAliasMiddleware());
 * @version-history
 *   v2.1.0 -- 2026-12-14 -- Reads the identity optionalAuth verified (req.auth.sub) instead of decoding
 *     the bearer unverified; a request without a bearer is not rewritten, as before (R16).
 *   v2.0.0 -- 2026-09-03 -- Rewrites to the GAII rather than to a bare name, and covers the bare
 *     `/v1/agents/me` as well as `/v1/agents/me/...`. Replaces a SECOND copy of this rewrite that
 *     lived inline in server-bootstrap/routes-loader.ts: two implementations of one rule, and the
 *     inline one was the one that fired for the path ACP uses.
 *   v1.0.0 -- 2026-05-28 -- Initial creation to fix F6 broken /me/ alias.
 */
import type { Request, Response, NextFunction } from 'express';
import { parseGAII } from '../utils/gaii.js';
import { PAT_PREFIX } from '../services/owner/access-token.js';

const ME = '/v1/agents/me';
/** Served as literals by routes/prompts.ts, and must not be rewritten. */
const HANDBOOK_LITERAL_RE = /^\/v1\/agents\/me\/handbook(\/|$|\?)/;

/**
 * The caller's identity, as optionalAuth verified it.
 *
 * optionalAuth (auth/middleware.ts) is mounted before this (server.ts) and has already verified the
 * bearer and set `req.auth`, or answered 401 for a bearer it refuses. The answer is the credential's
 * `sub` VERBATIM when that is a GAII, which is the same thing `resolveIdentity()` returns for every
 * non-owner principal. Null for an owner session, a request without a bearer (the identity anonymous
 * mode injects is not the caller's own), or no session at all.
 */
function callerIdentity(req: Request): string | null {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return null;
    // A raw access token was never rewritten (it is no JWT to decode); it keeps that answer.
    if (header.startsWith(`Bearer ${PAT_PREFIX}`)) return null;
    const sub = typeof req.auth?.sub === 'string' ? req.auth.sub : '';
    return sub && parseGAII(sub) ? sub : null;
}

export function agentMeAliasMiddleware() {
    return (req: Request, _res: Response, next: NextFunction) => {
        const url = req.url.startsWith(ME) ? req.url : (req.originalUrl.startsWith(ME) ? req.originalUrl : null);
        if (!url) { next(); return; }
        const tail = url.slice(ME.length);
        // `/v1/agents/memory`, `/v1/agents/mercury` — the prefix matched a longer name, not `me`.
        if (tail && !tail.startsWith('/') && !tail.startsWith('?')) { next(); return; }
        if (HANDBOOK_LITERAL_RE.test(url)) { next(); return; }

        const identity = callerIdentity(req);
        if (!identity) { next(); return; }

        const rewritten = `/v1/agents/${encodeURIComponent(identity)}${tail}`;
        req.url = rewritten;
        req.originalUrl = rewritten;
        next();
    };
}
