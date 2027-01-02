/**
 * @file src/middleware/idempotency-shared.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Idempotency-Key reservations and answers every process of a node sees, and that a
 *   restart keeps. middleware/idempotency.ts holds the same in its process's memory; this is the second
 *   place it asks, in the node's storage, before a request runs.
 *
 *   ONE RESERVATION. `reserve` spends the key in one statement (services/ephemeral-claims.ts), so of two
 *   processes that get the same request at the same moment one runs it and the other is told so.
 *
 *   WHAT IS KEPT. The status and the JSON body, sealed under a key derived from the caller, the address
 *   and the caller's own random Idempotency-Key, for 24 hours. A row names nobody and opens only for the
 *   request it answers. An answer larger than ANSWER_MAX_CHARS is not kept: its reservation stays and a
 *   repeat is answered IDEMPOTENCY_RESULT_UNAVAILABLE, which never runs the work again.
 *
 *   WHO GETS A ROW. A caller with an account, up to SHARED_KEYS_PER_ACCOUNT keys and
 *   SHARED_CHARS_PER_ACCOUNT characters of answers a day, counted for the account with all its agents and
 *   apps, in each process. Past either number, and without an account, a key stays in the process's
 *   memory, so nobody fills the database.
 *
 *   A RESERVATION WITHOUT AN ANSWER is a request that runs, or one whose process stopped. Younger than
 *   RUNNING_MS it is answered as running, older as one whose answer is gone. Neither runs it again.
 * @structure RESERVATION_MS · SHARED_KEYS_PER_ACCOUNT · SHARED_CHARS_PER_ACCOUNT · ANSWER_MAX_CHARS ·
 *   sharedStoreReady · takeSharedRoom · reserve · keepAnswer · keepUnavailable · release
 * @usage
 *   const seen = await reserve(cacheKey);   // null: this request runs; else what to answer
 *   keepAnswer(cacheKey, 201, body, 'alice');   // after the work, not awaited
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: repeat protection holds across the processes of a node and a restart.
 */
import { sessionStorage } from '../auth/node-auth.js';
import { oneTimeStore, spendOnce, unspend, windowCounter } from '../services/ephemeral-claims.js';
import type { Storage } from '../storage/interface.js';
import { logger } from '../utils/logger.js';

/** How long a key stays reserved and its answer stays readable. */
export const RESERVATION_MS = 24 * 60 * 60 * 1000;
/** How many keys of one account this process puts in the database a day; the ones after it stay in memory. */
export const SHARED_KEYS_PER_ACCOUNT = 5_000;
/** How much answer text of one account this process puts there a day, in characters. */
export const SHARED_CHARS_PER_ACCOUNT = 20_000_000;
/** The longest answer, as JSON text, that is kept in the database. */
export const ANSWER_MAX_CHARS = 32_768;
/** How long a reservation without an answer reads as a request that still runs: the longest call a handler makes. */
const RUNNING_MS = 30 * 60 * 1000;

const KIND = 'idempotency';
const answers = oneTimeStore<KeptAnswer>('idempotency-answer');

interface KeptAnswer { status?: number; body?: unknown }
/** What a repeat is answered: the kept answer, or why there is none. */
export type Seen = { state: 'complete'; status: number; body: unknown } | { state: 'pending' | 'unavailable' };

/**
 * The write in progress per key: a repeat that comes at once waits for it instead of reading the row
 * before it is there. process-local: it orders this process's own writes; another process reads a
 * reservation without its answer yet as running, which is a refusal and never a second run.
 */
const writing = new Map<string, Promise<void>>();

function later(cacheKey: string, what: string, work: () => Promise<void>): void {
    const before = writing.get(cacheKey) ?? Promise.resolve();
    const run = before.then(work).catch((err: unknown) => {
        logger.warn(`[idempotency] ${what} failed; this process still answers a repeat from its memory`, { error: String(err) });
    }).finally(() => { if (writing.get(cacheKey) === run) writing.delete(cacheKey); });
    writing.set(cacheKey, run);
}

/** Whether this process has a node's storage to share through (none in a unit test or a CLI command). */
export function sharedStoreReady(): boolean {
    const storage = sessionStorage() as Partial<Storage> | null;
    return typeof storage?.spendEphemeralClaim === 'function' && typeof storage.putEphemeralClaim === 'function';
}

interface AccountUse { keys: number; chars: number; until: number }
/** What each account put in the database in the last day. process-local: each process limits its own writes. */
const used = new Map<string, AccountUse>();

function useOf(account: string, now: number): AccountUse {
    const seen = used.get(account);
    if (seen && seen.until > now) return seen;
    if (used.size >= 10_000) for (const [name, use] of used) if (use.until <= now) used.delete(name);
    const fresh = { keys: 0, chars: 0, until: now + RESERVATION_MS };
    used.set(account, fresh);
    return fresh;
}

/** Take a place for one more key of this account in the database; false when its day is full. */
export function takeSharedRoom(account: string, now = Date.now()): boolean {
    const use = useOf(account, now);
    if (use.keys >= SHARED_KEYS_PER_ACCOUNT || use.chars >= SHARED_CHARS_PER_ACCOUNT) return false;
    use.keys += 1;
    return true;
}

/** Reserve the key for this request (null), or say what an earlier request with it left. */
export async function reserve(cacheKey: string): Promise<Seen | null> {
    await writing.get(cacheKey);
    const now = Date.now();
    if (await spendOnce(KIND, cacheKey, now + RESERVATION_MS, now)) return null;
    // From here the key is known to be used, so a read that fails is an answer that is gone. It is not a
    // key that could not be reserved, which the caller of this function runs.
    try {
        const kept = await answers.get(cacheKey);
        if (kept && kept.expiresAt > now) {
            return typeof kept.data.status === 'number'
                ? { state: 'complete', status: kept.data.status, body: kept.data.body }
                : { state: 'unavailable' };
        }
        const reservation = await windowCounter(KIND).read(cacheKey);
        const age = reservation ? now - (reservation.expiresAt - RESERVATION_MS) : 0;
        return { state: age < RUNNING_MS ? 'pending' : 'unavailable' };
    } catch (err) {
        logger.warn('[idempotency] the kept answer of a used key could not be read; the repeat is refused', { error: String(err) });
        return { state: 'unavailable' };
    }
}

/** Keep the answer for a repeat, or only the fact that there was one when it is too long to keep. */
export function keepAnswer(cacheKey: string, status: number, body: unknown, account: string): void {
    later(cacheKey, 'keeping an answer', async () => {
        const length = (JSON.stringify(body) ?? '').length;
        const fits = length <= ANSWER_MAX_CHARS;
        if (fits) useOf(account, Date.now()).chars += length;
        await answers.put(cacheKey, fits ? { status, body } : {}, Date.now() + RESERVATION_MS);
    });
}

/** Keep that the request ran and that its answer is not available (a one-time secret, a file, a lost answer). */
export function keepUnavailable(cacheKey: string): void {
    later(cacheKey, 'keeping a reservation', () => answers.put(cacheKey, {}, Date.now() + RESERVATION_MS));
}

/** Give the key back: the request was refused before any work, and the caller may send it again. */
export function release(cacheKey: string): void {
    later(cacheKey, 'giving a key back', () => unspend(KIND, cacheKey));
}
