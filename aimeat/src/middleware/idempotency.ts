/**
 * @file src/middleware/idempotency.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Express middleware implementing idempotent POST/PUT requests via an Idempotency-Key
 *   header: reserves a key before work starts, refuses concurrent duplicates, then replays the JSON
 *   response. Two places hold it for 24 hours: this process's memory (bounded; active reservations are
 *   never evicted for space) and, for a caller with an account, the node's storage, which every process
 *   of the node reads and a restart keeps (middleware/idempotency-shared.ts).
 *
 * @structure
 *   - idempotency(nodeId): middleware factory; skips non-POST/PUT and keyless requests, validates + caches
 *   - cache / TTL_MS / MAX_CACHE_SIZE: in-memory store with periodic expiry sweep
 *
 * @version-history
 *   2027-01-02 — A key of a caller with an account is also reserved in the node's storage, so a repeat
 *     that reaches another process, or the same one after a restart, does not run the work again.
 *   2026-12-23 — The endpoints of an approved backup computer are left out, for the reason of
 *     /v1/receive/: their caller holds no session, so this store answered before the key was checked.
 *   2026-12-14 — A full store frees the oldest finished entry of the caller that holds the most
 *     entries, counted per principal and, for a caller without an account, per address (/64 for
 *     IPv6). It freed the oldest finished entry of anyone, so a caller with no account could push out
 *     another's entries and make that caller's retry run its write twice (F-8b7d07471a). The cache key
 *     and every answer are as before.
 *   2026-11-07 — The receiver addresses (/v1/receive/) are left to their own idempotency: cached here
 *     before the key check, a keyless request got the program's answer back and a refusal was replayed
 *     to the program's correct retry (found by test/e2e-receivers.ts).
 *   2026-10-25 — secaudit2026oct22: a full store evicts the oldest finished entry, 'unavailable' as
 *     well as 'complete', so finished requests whose body was not kept no longer hold every slot.
 *   2026-10-15 — The 400, 409 and 503 refusals are built with the shared error() envelope, so they
 *     carry the node, the request id and the next steps; the malformed-key sentence is plain and
 *     names the header in `details` (feature-list audit #186).
 *   v1.4.0 -- 2026-10-09 -- A response marked Cache-Control: no-store, or one carrying a credential
 *     field, is not kept: a replay is answered IDEMPOTENCY_RESULT_UNAVAILABLE and never hands a
 *     one-time secret out again (secrets audit 2026-10-09, finding 1.8).
 *   v1.3.0 -- 2026-10-08 -- The /ucp/2026-08-25/ paths are left to their own idempotency, which is
 *     durable, per platform and seller, and refuses a reused key with another body (UCP 2026-08-25).
 *   v1.2.0 -- 2026-09-16 -- Reserve before next(), retain interrupted/non-JSON work, expire on
 *     lookup, and let a refused credential be refreshed without caching its 401.
 *   v1.1.0 — 2026-08-15 — The cache key is principal + method + path + UUID, not the UUID alone.
 *     This middleware is mounted app-wide, so the key was a global address: a second principal
 *     replaying another's key was served that principal's response body while its own write was
 *     silently dropped, and one client reusing a request-id across two routes got the wrong route's
 *     answer with the second call never executed. Tightening a key can only turn a HIT into a MISS,
 *     which is the request actually running. E2E test-quality audit finding A2.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { Request, Response, NextFunction } from 'express';
import { carriesCredentialField } from '../utils/redact-credentials.js';
import { error } from './envelope.js';
import { ipRateKey } from './rate-limit.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { takesBackupKey } from '../services/backup-computers/contract.js';
import { keepAnswer, keepUnavailable, release, reserve, sharedStoreReady, takeSharedRoom, type Seen } from './idempotency-shared.js';
import { logger } from '../utils/logger.js';

interface CachedResponse {
    state: 'pending' | 'complete' | 'unavailable';
    status?: number;
    body?: unknown;
    storedAt: number;
    /** Whose share of the store the entry is in (shareOf). */
    share: string;
}

const cache = new Map<string, CachedResponse>();

/** How many entries each share holds, so a full store takes a slot from the largest holder. */
// process-local: the share counts of this process's own replay store; with a second process each store evicts on its own counts, and the reservation in the node's storage (idempotency-shared.ts) holds in both.
const shareCounts = new Map<string, number>();

/**
 * Whose share of the store a request's entry is in: the principal, or for a caller without an account
 * (no credential, or the shared anonymous identity) its address, the /64 for IPv6 as the rate limiter
 * keys it. Every caller without an account was one share, 'anon', so such a caller could fill the
 * store and push out an account's finished entries; that account's retry then ran its write a second
 * time instead of getting its answer back (F-8b7d07471a).
 */
function shareOf(req: Request): string {
    const auth = req.auth;
    if (auth?.sub && !isAnonymousPrincipal(auth)) return `p:${auth.sub}`;
    return `ip:${ipRateKey(req.ip ?? req.socket?.remoteAddress)}`;
}

function remember(cacheKey: string, entry: CachedResponse): void {
    cache.set(cacheKey, entry);
    shareCounts.set(entry.share, (shareCounts.get(entry.share) ?? 0) + 1);
}

function forget(cacheKey: string): void {
    const entry = cache.get(cacheKey);
    if (!entry) return;
    cache.delete(cacheKey);
    const left = (shareCounts.get(entry.share) ?? 1) - 1;
    if (left > 0) shareCounts.set(entry.share, left);
    else shareCounts.delete(entry.share);
}

/**
 * The finished entry to give its slot when the store is full: the oldest finished entry of the share
 * that holds the most entries among the shares that have a finished one. A caller that fills the
 * store pushes out its own entries first, and another caller's entries go only when that caller
 * holds more than anyone else. Null when every entry is still running.
 */
function slotToFree(): string | null {
    const oldestFinished = new Map<string, { key: string; at: number }>();
    for (const [key, entry] of cache) {
        if (entry.state === 'pending') continue;
        const seen = oldestFinished.get(entry.share);
        if (!seen || entry.storedAt < seen.at) oldestFinished.set(entry.share, { key, at: entry.storedAt });
    }
    let chosen: string | null = null;
    let most = -1;
    for (const [share, oldest] of oldestFinished) {
        const held = shareCounts.get(share) ?? 0;
        if (held > most) { most = held; chosen = oldest.key; }
    }
    return chosen;
}
const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CACHE_SIZE = 10_000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Cleanup expired entries every 5 minutes
setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of cache) {
        if (now - entry.storedAt > TTL_MS) forget(key);
    }
}, 300_000).unref();

/**
 * What a replay has to match before it is answered from the cache. A client's key says "this is the
 * same request I already sent"; it does not say whose request it was, or which one.
 *
 * The key alone was the whole cache key, and this middleware is mounted app-wide (src/server.ts), so
 * a UUID is a global address. Two consequences, and the first is the serious one. A second principal
 * presenting a key another principal has used was SERVED THAT PRINCIPAL'S RESPONSE BODY — the
 * record id, the version, the whole envelope — while its own POST never reached the handler. And
 * because method and path were ignored too, one client reusing a single request-id across
 * POST /v1/memory and POST /v1/tasks got the memory response back for the task call, and the task
 * was silently never created.
 *
 * `req.auth` is populated by the globally mounted optionalAuth(), so it is available here. An
 * unauthenticated caller keys on 'anon', which is correct: the routes that accept one are the ones
 * where a replay carries no cross-principal meaning.
 */
function cacheKeyFor(req: Request, idempotencyKey: string): string {
    const principal = req.auth?.sub ?? 'anon';
    return `${principal}|${req.method}|${req.originalUrl}|${idempotencyKey}`;
}

/**
 * A response that must not be kept for a replay: one the route marked `Cache-Control: no-store`
 * (every key and token mint already does), or one that carries a credential field (scim_token,
 * private_key, access_token, secret, backup_codes) whether or not its route remembered the header.
 *
 * Until 2026-10-09 the whole body was kept for 24 hours, so a replay with the same key handed the
 * one-time secret out again: the SCIM token, a PAT, an agent's key, the TOTP secret and backup codes
 * (secrets audit 2026-10-09, finding 1.8). The SPA sends an Idempotency-Key on every POST.
 */
function mustNotKeep(res: Response, body: unknown): boolean {
    const header = typeof res.getHeader === 'function' ? res.getHeader('Cache-Control') : undefined;
    if (typeof header === 'string' && /\bno-store\b/i.test(header)) return true;
    return carriesCredentialField(body);
}

/** Answer a repeat: the kept answer, or why there is none. */
function answerRepeat(res: Response, nodeId: string, seen: Seen): void {
    if (seen.state === 'complete') {
        res.status(seen.status).json(seen.body);
        return;
    }
    const running = seen.state === 'pending';
    res.status(409).json(error(nodeId,
        running ? 'IDEMPOTENCY_IN_PROGRESS' : 'IDEMPOTENCY_RESULT_UNAVAILABLE',
        running ? 'This request is still running. Check its result before sending it again.'
            : 'This request was already accepted, but its response is unavailable. Check its result before sending it again.',
        409));
}

/** `nodeId` names this node in the refusal envelopes (middleware/envelope.ts error()). */
export function idempotency(nodeId: string) {
    return (req: Request, res: Response, next: NextFunction) => {
        // Only applies to POST/PUT methods
        if (req.method !== 'POST' && req.method !== 'PUT') {
            next();
            return;
        }

        const idempotencyKey = req.headers['idempotency-key'] as string | undefined;
        if (!idempotencyKey) {
            next();
            return;
        }

        // The UCP 2026-08-25 checkout keeps its own keys (routes/ucp-checkout.ts): per platform and
        // seller, in storage for 48 hours, and a key reused with another body is 409, as UCP asks.
        // Its callers have no account, so here every one of them would be 'anon' in one cache.
        if (req.path.startsWith('/ucp/2026-08-25/')) {
            next();
            return;
        }

        // A RECEIVER ADDRESS (/v1/receive/...) is idempotent by itself and must not be cached here
        // (services/receivers/receive.ts): its caller holds no session, so this cache ran before the
        // receiver's key was checked and keyed every program as 'anon'. A request with no key and the
        // same Idempotency-Key was then answered the program's cached 201, and a refusal (paused, rate
        // limited, switched off) was replayed to the program's correct retry for 24 hours. There a
        // memory write replaces the record with the same value, and the key names the row a retry
        // replaces, so a retry never writes twice and every answer comes from the key check.
        if (req.path.startsWith('/v1/receive/')) {
            next();
            return;
        }

        // A BACKUP COMPUTER's endpoints (/v1/backup-computers/:owner/:id/...) take the computer's key and
        // no session, so here every computer would be 'anon' and a kept answer would go to a caller whose
        // key was never checked, or was removed. A repeated start is refused while one is under way.
        if (takesBackupKey(req.path)) {
            next();
            return;
        }

        // SECURITY: Validate key format to prevent cache key abuse
        if (!UUID_REGEX.test(idempotencyKey)) {
            res.status(400).json(error(nodeId, 'INVALID_IDEMPOTENCY_KEY',
                'The repeat-protection key on this request is not in the expected form. Send a new random key '
                + 'in the form 550e8400-e29b-41d4-a716-446655440000, or leave the header out.',
                400, { header: 'Idempotency-Key', expected: 'UUID' }));
            return;
        }

        // Check cache
        const cacheKey = cacheKeyFor(req, idempotencyKey);
        let cached = cache.get(cacheKey);
        if (cached && Date.now() - cached.storedAt >= TTL_MS) {
            forget(cacheKey);
            cached = undefined;
        }
        if (cached) {
            answerRepeat(res, nodeId, cached.state === 'complete'
                ? { state: 'complete', status: cached.status!, body: cached.body } : { state: cached.state });
            return;
        }

        // SECURITY: Evict oldest entry if cache is full (prevent unbounded memory growth). Only a
        // finished request gives its slot: 'complete', or 'unavailable' (finished, body not kept). A
        // 'pending' one is work in progress and keeps it. 'unavailable' was kept like 'pending' until
        // 2026-10-25, so 10,000 credential answers, which a caller with no account can collect from
        // POST /v1/mcp/register, made every keyed POST and PUT answer 503 for a day (secaudit2026oct22).
        // The slot comes from the largest holder's oldest finished entry (slotToFree), so one caller
        // filling the store pushes out its own entries and not another caller's (F-8b7d07471a).
        if (cache.size >= MAX_CACHE_SIZE) {
            const freed = slotToFree();
            if (freed) forget(freed);
            else {
                res.status(503).json(error(nodeId, 'IDEMPOTENCY_CAPACITY',
                    'The server cannot accept another protected request yet. Try again later.', 503));
                return;
            }
        }

        // This must happen synchronously before next(): a browser timeout does not stop the work.
        const entry: CachedResponse = { state: 'pending', storedAt: Date.now(), share: shareOf(req) };
        remember(cacheKey, entry);
        // A caller with an account also reserves the key in the node's storage. Past the account's daily
        // room, and without an account, the key stays in this process's memory.
        const account = entry.share.startsWith('p:') ? req.auth!.owner || req.auth!.sub : null;
        if (!account || !sharedStoreReady() || !takeSharedRoom(account)) {
            keepWhenDone(res, cacheKey, entry, null);
            next();
            return;
        }
        reserve(cacheKey).then(seen => {
            if (!seen) {
                keepWhenDone(res, cacheKey, entry, account);
                return next();
            }
            // Another process ran it, or this one did before it restarted. The storage keeps its time, so
            // the next repeat asks there again.
            forget(cacheKey);
            answerRepeat(res, nodeId, seen);
        }, (err: unknown) => {
            logger.warn('[idempotency] the key could not be reserved in storage; this process alone protects it', { error: String(err) });
            keepWhenDone(res, cacheKey, entry, null);
            next();
        }).catch(next);
    };
}

/** Keep the request's answer for a repeat when it is sent, in memory and, for an account in `shared`, in the node's storage. */
function keepWhenDone(res: Response, cacheKey: string, entry: CachedResponse, shared: string | null): void {
    const unavailable = () => {
        if (entry.state !== 'pending') return;
        entry.state = 'unavailable';
        if (shared) keepUnavailable(cacheKey);
    };
    res.once('finish', unavailable);
    res.once('close', unavailable);
    // The reservation is awaited, and a caller that left during it sends neither event again. Without this
    // its entry stayed 'pending', which a full store never frees.
    if (res.destroyed || res.closed) unavailable();

    // Intercept response to cache it
    const originalJson = res.json.bind(res);
    res.json = function (body: unknown) {
        if (cache.get(cacheKey) === entry) {
            // A 401 means the credential was refused, so a refresh may try the same key.
            if (res.statusCode === 401) { forget(cacheKey); if (shared) release(cacheKey); }
            // A one-time secret is never kept: the reservation stays, without the body, and a
            // replay is answered IDEMPOTENCY_RESULT_UNAVAILABLE like a lost response.
            else if (mustNotKeep(res, body)) { entry.state = 'unavailable'; if (shared) keepUnavailable(cacheKey); }
            else {
                Object.assign(entry, { state: 'complete', status: res.statusCode, body, storedAt: Date.now() });
                if (shared) keepAnswer(cacheKey, res.statusCode, body, shared);
            }
        }
        return originalJson(body);
    };
}
