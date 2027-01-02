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
 *   WHO GETS A ROW. A caller with an account, up to SHARED_PER_CALLER keys a day per process. A caller
 *   without an account stays in the process's memory, so nobody fills the database without signing in.
 *
 *   A RESERVATION WITHOUT AN ANSWER is a request that runs, or one whose process stopped. Younger than
 *   RUNNING_MS it is answered as running, older as one whose answer is gone. Neither runs it again.
 * @structure RESERVATION_MS · SHARED_PER_CALLER · ANSWER_MAX_CHARS · sharedStoreReady · reserve · keepAnswer ·
 *   keepUnavailable · release
 * @usage
 *   const seen = await reserve(cacheKey);   // null: this request runs; else what to answer
 *   keepAnswer(cacheKey, 201, body);        // after the work, not awaited
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: repeat protection holds across the processes of a node and a restart.
 */
import { sessionStorage } from '../auth/node-auth.js';
import { oneTimeStore, spendOnce, unspend, windowCounter } from '../services/ephemeral-claims.js';
import type { Storage } from '../storage/interface.js';
import { logger } from '../utils/logger.js';

/** How long a key stays reserved and its answer stays readable. */
export const RESERVATION_MS = 24 * 60 * 60 * 1000;
/** How many keys of one caller this process puts in the database a day; the ones after it stay in memory. */
export const SHARED_PER_CALLER = 2_000;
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

/** Reserve the key for this request (null), or say what an earlier request with it left. */
export async function reserve(cacheKey: string): Promise<Seen | null> {
    await writing.get(cacheKey);
    const now = Date.now();
    if (await spendOnce(KIND, cacheKey, now + RESERVATION_MS, now)) return null;
    const kept = await answers.get(cacheKey);
    if (kept && kept.expiresAt > now) {
        return typeof kept.data.status === 'number'
            ? { state: 'complete', status: kept.data.status, body: kept.data.body }
            : { state: 'unavailable' };
    }
    const reservation = await windowCounter(KIND).read(cacheKey);
    const age = reservation ? now - (reservation.expiresAt - RESERVATION_MS) : 0;
    return { state: age < RUNNING_MS ? 'pending' : 'unavailable' };
}

/** Keep the answer for a repeat, or only the fact that there was one when it is too long to keep. */
export function keepAnswer(cacheKey: string, status: number, body: unknown): void {
    later(cacheKey, 'keeping an answer', async () => {
        const fits = (JSON.stringify(body) ?? '').length <= ANSWER_MAX_CHARS;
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
