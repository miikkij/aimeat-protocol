/**
 * @file rate-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Per-instance, in-memory request rate limiter. Keys by GAII when
 *   authenticated, else by client IP (IPv6 aggregated to /64 so host-bit rotation
 *   can't mint fresh buckets). Role-based multipliers widen limits for owners/operators.
 *   The signed-in requests of one address also count against a shared limit of
 *   ADDRESS_LIMIT_MULTIPLIER times one caller's limit.
 * @usage app.use(rateLimit({ windowMs, max }, roleMultipliers))
 *        const loginLimit = rateLimit(() => ({ max: config.loginRateLimitMax, windowMs: config.loginRateLimitWindowMs }))
 * @version-history
 *   2026-12-29 — RouteLimit names the limit of POST and DELETE /v1/workspace-follows ('workspace.follow'),
 *     which aimeat_workspace_follow counts in.
 *   2026-12-24 — limitCallerOf and limitCallerKey: a request the node sends to itself for a caller counts
 *     to that caller's account in a limit kept per address, not to the node's own address, which every
 *     such caller shares (security review portion 53, F-b5e77c3180).
 *   2026-12-22 — RouteLimit names the limits of an app's own domains: an add ('apps.domain-add'), a check and
 *     a removal ('apps.domain-change'), which their MCP twins count in (security review portion 30, F-0bbf46a4b5).
 *   2026-12-20 — RouteLimit names the limit of /v1/apps/:appId/msc-roles ('apps.msc-roles'), which
 *     aimeat_app_msc_roles counts in.
 *   2026-12-17 — RouteLimit names the limit of POST /v1/apps/:appId/transfer ('apps.transfer-offer'),
 *     so aimeat_app_transfer's offer counts in it (security review portion 25, F-fec0967db1).
 *   2026-12-17 — RouteLimit names the limit of POST /v1/apps/:appId/organism ('apps.organism-request'),
 *     so aimeat_app_organism's bind counts in it (security review portion 24, F-0b2946162c).
 *   2026-12-16 — RouteLimit names the limit POST /v1/provenance and /v1/provenance/embed share, the limits of
 *     POST /v1/companies, /signatories/proposal and /statement, and of POST /v1/docsign/validate and
 *     GET /v1/docsign/lookup/:sha256, so their MCP twins count in them (security review portion 17).
 *   2026-12-16 — RouteLimit names the limits of POST /v1/appdev/templates and POST /v1/appdev/proofs,
 *     so their MCP twins count in them (security review portion 16, coherence C1).
 *   2026-12-15 — A limit mounted on one route can be named (RouteLimit), and countAreaCall answers it,
 *     so the route's MCP twin counts in the route's own store; the workspace-writes routes name theirs
 *     (coherence C4, security review M16). An unnamed limiter is counted as before.
 *   2026-12-15 — Every signed-in request also counts against its address (IPv6 by its /64), with a
 *     limit ten times the caller's own. Each identity had only its own count, so one address that
 *     made many accounts multiplied its limit by their number. Ten times, so an office whose people
 *     share one address is not refused. The 429 is the same envelope with Retry-After (security
 *     review 2026-12, the open item on rate-limit.ts). A caller without a credential and a limiter
 *     keyed by address are counted as before. A request the node sends to itself in process is not
 *     counted by address: it carries the node's loopback address, which every forwarded caller shares.
 *   2026-12-14 — The 429 is the node's error envelope, with `node` and `request_id` (coherence C-1).
 *     A limiter built for an area (memory, work, boards, flags, appeals, catalogue) answers
 *     countAreaCall too, so an MCP tool call of that area counts against the same limit as its REST
 *     path (coherence C-7, mcp/area-rate-limit.ts).
 *   v1.6.0 — 2026-12-01 — ipRateKey() keys an IPv4-mapped address (::ffff:a.b.c.d) by its IPv4
 *     address; the /64 rule had put every IPv4 client of a dual-stack socket in one bucket.
 *   v1.5.0 — 2026-10-25 — secaudit2026oct22: the shared anonymous identity is keyed by address with
 *     the visitor multiplier, as a request without a credential is, so each visitor has a count of
 *     its own in anonymous mode.
 *   v1.4.0 — 2026-10-11 — The numbers are read on every request, from the object passed or from a
 *     function that answers them, so a rate limit saved while the node runs takes effect at once. A
 *     changed window starts a new bucket store.
 *   v1.3.0 — 2026-09-24 — The bucket counting moved to services/rate-buckets.ts, unchanged, so the
 *     per-account message limit (services/message-send-limit.ts) counts the same way. What a
 *     request is answered, its headers included, is the same.
 *   v1.2.0 — 2026-07-10 — keyBy:'ip' option: always key by client IP, never by GAII.
 *     Needed for no-auth brute-forceable endpoints (share-password unlock) where anonymous
 *     mode would otherwise collapse every visitor into one shared anonymous-GAII bucket.
 *   v1.1.0 — 2026-06-20 — Security (H-6): aggregate IPv6 keys to /64. NOTE: the
 *     bucket store is still per-process — needs a shared store before multi-replica deploy.
 */
import type { Request, Response, NextFunction } from 'express';
import type { RateLimitTier, RoleMultipliers } from '../config.js';
import { getStats } from '../services/stats.js';
import { rateBuckets, type RateTake } from '../services/rate-buckets.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { isInjectedRequest } from '../auth/injected-request.js';
import { error } from './envelope.js';
import { currentNodeId, ownerGhiiOf, resolveIdentity } from '../utils/gaii.js';

/**
 * Normalise an IP into a rate-limit key. IPv6 addresses are aggregated to their
 * /64 network — providers hand out whole /64 (or larger) blocks to a single
 * customer, so without this an attacker rotates the 64 host bits to get an
 * unlimited supply of fresh buckets. IPv4 is keyed by the full address.
 *
 * An IPv4-mapped address (`::ffff:a.b.c.d`, what a dual-stack socket reports for an IPv4 client
 * when no proxy names the client) is its IPv4 address. Its first 64 bits are all zero, so the /64
 * rule put every IPv4 client of such a node in one bucket: five sign-in links per ten minutes
 * for all of them together.
 */
export function ipRateKey(ip: string | undefined): string {
    if (!ip) return 'unknown';
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
    if (mapped) return mapped[1];
    if (!ip.includes(':')) return ip; // IPv4
    // Expand any `::` compression, then keep the first 4 hextets (the /64 network).
    const [head, tail = ''] = ip.split('::');
    const headGroups = head ? head.split(':') : [];
    const tailGroups = tail ? tail.split(':') : [];
    const missing = Math.max(0, 8 - headGroups.length - tailGroups.length);
    const full = [...headGroups, ...Array(missing).fill('0'), ...tailGroups];
    return full.slice(0, 4).map(g => g || '0').join(':') + '::/64';
}

/** Whom a limit counts a request to: its address, or the account of a request that has no address of its own. */
export interface LimitCaller { address?: string | undefined; account?: string | null | undefined }

/**
 * Whom `req` counts to in a limit kept per address: its network address. A request the node sends to
 * itself for a caller (services/request/injector.ts: `aimeat_invoke`, a capability, a connector's
 * forwarded frame) carries the node's own address, the same one for every caller, so it counts to the
 * account of the credential it carries, whichever of its agents holds it. optionalAuth sets req.auth
 * for every route, before any route's own limiter runs.
 */
export function limitCallerOf(req: Pick<Request, 'ip' | 'socket' | 'auth'>): LimitCaller {
    if (req.auth && isInjectedRequest(req)) return { account: ownerGhiiOf(resolveIdentity(req.auth, currentNodeId() ?? '')) };
    return { address: req.ip ?? req.socket?.remoteAddress };
}

/** limitCallerOf as one key: the address as ipRateKey gives it, or `acct:<owner>`. */
export function limitCallerKey(req: Pick<Request, 'ip' | 'socket' | 'auth'>): string {
    const caller = limitCallerOf(req);
    return caller.account ? `acct:${caller.account}` : ipRateKey(caller.address);
}

/**
 * How many times one caller's limit the signed-in requests of one address may make together. One
 * address can create several accounts, and each account had a count of its own; ten, because the
 * people of an office often share one address. The tier settings (AIMEAT_RL_*) move it with them.
 */
export const ADDRESS_LIMIT_MULTIPLIER = 10;

/** What a limiter is built from: the window, the most requests in it, and what a request is keyed by. */
export type RateLimitOptions = Partial<RateLimitTier> & { keyBy?: 'auto' | 'ip' };

/**
 * The areas whose REST paths have a limit of their own (server.ts mounts each on its path prefix).
 * An MCP tool call of the same area counts against the same limit (countAreaCall): the tier limits
 * were mounted by path, so the same act through /v1/mcp met the global limit only (coherence C-7).
 */
export type RateArea = 'memory' | 'work' | 'boards' | 'flags' | 'appeals' | 'catalogue';

/**
 * The limits mounted on ONE route rather than on a path prefix, each named so that the route's MCP
 * twin counts in the same store (mcp/area-rate-limit.ts ROUTE_LIMIT_OF_TOOL). Each route keeps its own
 * store, as it had: the name only lets the twin reach it (coherence C4, security review M16).
 */
export type RouteLimit =
    | 'workspace.drafts' | 'workspace.doc-append' | 'workspace.doc-section'
    | 'workspace.spaces-add' | 'workspace.sections-set' | 'workspace.suggestion-decide'
    | 'workspace.rows-append' | 'workspace.row-restore' | 'workspace.access-request' | 'workspace.follow'
    | 'appdev.templates' | 'appdev.proofs'
    | 'provenance.declare'
    | 'companies.create' | 'companies.signatories-proposal' | 'companies.statement'
    | 'docsign.validate' | 'docsign.lookup'
    | 'apps.organism-request'
    | 'apps.transfer-offer'
    | 'apps.msc-roles'
    | 'apps.domain-add' | 'apps.domain-change';

/** One count against an area's limit, with the window the limit counts in. */
export type AreaTake = RateTake & { windowMs: number };

// process-local: one counter per area and per named route limit for REST and MCP in this process; with a second process each counts its own requests, as the REST limiters already do.
const areaCounters = new Map<RateArea | RouteLimit, (principal: { sub: string; roles: readonly string[] }) => AreaTake>();

/**
 * Count one call of `area` (or of a named route limit) for an identified principal against its limit,
 * the store its REST path counts in. Null when no limiter of that name is mounted in this process (a
 * unit harness).
 */
export function countAreaCall(area: RateArea | RouteLimit, principal: { sub: string; roles: readonly string[] }): AreaTake | null {
    return areaCounters.get(area)?.(principal) ?? null;
}

/**
 * @param opts The limiter's numbers, or a function that answers them. They are read on EVERY
 *   request: a tier of `config.rateLimits` is passed as the object it is, and a limiter whose numbers
 *   are settings of their own is passed a function (`() => ({ max: config.loginRateLimitMax, … })`),
 *   so a setting saved on the Config endpoint takes effect on the next request. The numbers were
 *   copied when the limiter was built, so a saved limit waited for a restart (2026-10-11).
 */
export function rateLimit(opts: RateLimitOptions | (() => RateLimitOptions) = {}, roleMultipliers?: RoleMultipliers, area?: RateArea | RouteLimit) {
    const read = typeof opts === 'function' ? opts : () => opts;
    const keyBy = read().keyBy ?? 'auto';

    // Each rate limiter instance has its own bucket store. A store counts in one window length, so a
    // changed window starts a new store; the old one is dropped with its counts.
    let windowMs = read().windowMs ?? 60_000;
    let take = rateBuckets(windowMs);
    // The signed-in requests of each address, counted together (ADDRESS_LIMIT_MULTIPLIER).
    let takeAddress = rateBuckets(windowMs);

    /** The live numbers: a changed window starts a new store. */
    const live = (): { baseMax: number } => {
        const now = read();
        const liveWindowMs = now.windowMs ?? 60_000;
        if (liveWindowMs !== windowMs) {
            windowMs = liveWindowMs;
            take = rateBuckets(windowMs);
            takeAddress = rateBuckets(windowMs);
        }
        return { baseMax: now.max ?? 100 };
    };

    /** The role multiplier for an identified principal's roles, or for no identity. */
    const multiplierFor = (roles: readonly string[] | undefined, identified: boolean): number => {
        if (!roleMultipliers) return 1;
        if (roles?.includes('operator')) return roleMultipliers.operator;
        if (roles?.includes('owner')) return roleMultipliers.owner;
        if (identified) return roleMultipliers.agent;
        return roleMultipliers.anonymous;
    };

    // The same bucket store answers an MCP tool call of this area (countAreaCall), keyed by the same
    // principal, so an act counts once against one limit whichever surface it comes through.
    if (area) {
        areaCounters.set(area, (principal) => {
            const { baseMax } = live();
            const max = Math.ceil(baseMax * multiplierFor(principal.roles, true));
            return { ...take(principal.sub, max), windowMs };
        });
    }

    return (req: Request, res: Response, next: NextFunction) => {
        const { baseMax } = live();
        // Key by GAII if authenticated, otherwise by IP (IPv6 aggregated to /64).
        // keyBy:'ip' skips the GAII path entirely — anonymous mode injects one shared
        // identity for every visitor, which would collapse a brute-force limiter into
        // a single global bucket.
        const rawIp = req.ip ?? req.socket.remoteAddress;
        // The shared anonymous identity is one sub for every visitor without a credential (injected by
        // optionalAuth in anonymous mode, or minted by POST /v1/auth/anonymous), so it is counted as
        // no identity: by address, with the visitor multiplier. Keyed by its sub, one visitor used up
        // the limit of all of them, password sign-in included (secaudit2026oct22).
        const identified = req.auth?.sub && !isAnonymousPrincipal(req.auth) ? req.auth : undefined;
        const resolvedKey = (keyBy === 'ip' ? undefined : identified?.sub) ?? limitCallerKey(req);
        const key = resolvedKey || 'unknown';
        if ((keyBy === 'ip' || !identified) && !rawIp) getStats()?.increment('rate_limit.unknown_key');

        // Determine role-based multiplier
        const max = Math.ceil(baseMax * multiplierFor(identified?.roles, !!identified));

        // Counts this request, and counts a refusal in the hit metrics (services/rate-buckets.ts).
        const own = take(key, max);
        // A signed-in request also counts against its address, with ten times this caller's limit:
        // one address that made many accounts had a count per account and so multiplied its limit.
        // A caller without a credential is already counted by its address above. A request the node
        // sends to itself in process (a connector tunnel forward, an app tool call) carries the node's
        // own loopback address, not the caller's, so it is counted by the caller's identity alone.
        const shared = keyBy === 'auto' && identified && !isInjectedRequest(req)
            ? takeAddress(ipRateKey(rawIp), max * ADDRESS_LIMIT_MULTIPLIER) : null;
        // The answer the caller gets: its own count, or the address count when that one refuses.
        const counted = shared && !shared.ok && own.ok ? shared : own;

        res.setHeader('X-RateLimit-Limit', counted.limit);
        res.setHeader('X-RateLimit-Remaining', counted.remaining);
        res.setHeader('X-RateLimit-Reset', Math.ceil(counted.resetAt / 1000));

        if (!counted.ok) {
            res.setHeader('Retry-After', counted.retryAfterSec);
            // The node's error envelope, with `node` and `request_id` as Core HTTP-01 and the contract's
            // RateLimited response require (coherence C-1); code, message and next step as before.
            res.status(429).json(error(currentNodeId() ?? '', 'RATE_LIMITED',
                `Too many requests. Limit: ${counted.limit} per ${windowMs / 1000}s. Try again at ${new Date(counted.resetAt).toISOString()}`,
                429, undefined, [{ description: 'Wait and retry', method: 'GET', url: '/' }]));
            return;
        }

        next();
    };
}
