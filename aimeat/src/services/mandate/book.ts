/**
 * @file src/services/mandate/book.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mandate book of one account: every mandate its agents hold (drafts, signed,
 *   withdrawn) and every mandate another party's agent showed to it. One memory record per account
 *   under the reserved namespace `sys:mandate`, which no principal-writable path reaches (as
 *   `sys:attest`, services/attestation/attestation.ts); only this service writes it, on the version it read.
 *
 *   HOW IT GOES STALE. A mandate always ends: withdrawn, or past its end date. An ended one stays
 *   ENDED_KEPT_DAYS for the owner to read and is dropped at the next write after that; the signed
 *   attestation stays, so its check address keeps answering "expired" or the signature's truth. A
 *   received mandate is dropped the same number of days after it was shown.
 * @structure eraseBook · readBook · updateBook · standingOf · madeAfter · endedAt
 * @usage const book = await updateBook(storage, ownerGhii, (b) => { b.mandates.push(entry); return b; });
 * @version-history
 *   v1.1.2 — 2026-12-21 — eraseBook takes writtenUpTo: only a book last written at or before that time goes.
 *   v1.1.1 — 2026-12-15 — eraseBook: the account erasure removes the book, which it had left under the
 *     reserved namespace with the names and texts of the mandates shown to the account.
 *   v1.1.0 — 2026-12-15 — standingOf answers agent_removed for an agent made after the signature under
 *     the same name: a removed agent's mandates came back in force for a new agent of that name.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import type { Storage } from '../../storage/interface.js';
import type { AgentRecord } from '../../storage/types/identity.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { uncoveredScopes } from '../../utils/scope-coverage.js';
import {
    ENDED_KEPT_DAYS, MAX_RECEIVED,
    type MandateBook, type MandateEntry, type MandateStanding,
} from './types.js';

const NAMESPACE = 'sys:mandate';
const bookKey = (ownerGhii: string): string => `book.${ownerGhii}`;
const DAY_MS = 86_400_000;

function parseBook(v: unknown): MandateBook {
    const raw = (v && typeof v === 'object' ? v : {}) as Partial<MandateBook>;
    return {
        v: 1,
        mandates: Array.isArray(raw.mandates) ? raw.mandates.map(m => ({ ...m })) : [],
        received: Array.isArray(raw.received) ? raw.received.map(r => ({ ...r })) : [],
    };
}

/**
 * Remove one account's book for good: the account erasure's step (services/owner/erasure.ts). The book
 * holds the account's mandates and the mandates other people's agents showed it, with their names and
 * texts. The signed statements stay (services/attestation/attestation.ts: a statement the node signed is never
 * removed), and with no book entry their check answers withdrawn or expired, never in force (check.ts
 * standingNow). Answers how many records went (0 or 1). With `writtenUpTo` (an ISO time), only a book
 * last written at or before it: the erasure's sweep after the commit spares the book of the name's next holder.
 */
export async function eraseBook(
    storage: Pick<Storage, 'bulkDeleteMemory' | 'deleteMemorySubtree'>, ownerGhii: string, writtenUpTo?: string,
): Promise<number> {
    if (writtenUpTo) return storage.deleteMemorySubtree(NAMESPACE, bookKey(ownerGhii), writtenUpTo);
    return storage.bulkDeleteMemory([{ ownerGaii: NAMESPACE, key: bookKey(ownerGhii) }]);
}

export async function readBook(storage: Storage, ownerGhii: string): Promise<MandateBook> {
    const rec = await storage.getMemory(NAMESPACE, bookKey(ownerGhii));
    return parseBook(rec?.value);
}

/** When a mandate ended: its withdrawal, or its end date once that has passed. Null while it can still be in force. */
export function endedAt(entry: MandateEntry, now: number): number | null {
    if (entry.state === 'prepared') return null;
    if (entry.state === 'withdrawn') return Date.parse(entry.withdrawnAt ?? entry.validUntil);
    const until = Date.parse(entry.validUntil);
    return until <= now ? until : null;
}

function prune(book: MandateBook, now: number): MandateBook {
    const keepFrom = now - ENDED_KEPT_DAYS * DAY_MS;
    return {
        v: 1,
        // A withdrawn mandate stays until its own end date has passed as well: the check address reads
        // the withdrawal from this entry, and without it the signed record alone would read as in force.
        mandates: book.mandates.filter((m) => {
            const ended = endedAt(m, now);
            return ended === null || ended >= keepFrom || Date.parse(m.validUntil) > now;
        }),
        received: book.received.filter(r => Date.parse(r.at) >= keepFrom).slice(0, MAX_RECEIVED),
    };
}

/**
 * Change one account's book on the version that was read. `mutate` gets a copy and answers the
 * book to write, or null to write nothing; it may run more than once.
 */
export async function updateBook(
    storage: Storage, ownerGhii: string, mutate: (book: MandateBook) => MandateBook | null,
): Promise<MandateBook> {
    let wrote = false;
    const book = await updateRecord<MandateBook>(storage, NAMESPACE, bookKey(ownerGhii), parseBook, (cur) => {
        const next = mutate(cur);
        wrote = next !== null;
        return next === null ? UNCHANGED : prune(next, Date.now());
    }, { tag: 'mandate-book', visibility: 'private' });
    // The owner's open Agents page reads the book again: a mandate was made, withdrawn, shown or checked.
    if (wrote) emitChange('agents', ownerGhii);
    return book;
}

/**
 * Where a mandate stands now. A withdrawal and the end date come first; then the agent itself: a
 * mandate whose agent is gone, or whose agent no longer holds a permission word the mandate names,
 * is not in force, and `missing` names the words.
 *
 * THE AGENT THAT WAS SIGNED, NOT ITS NAME. An agent the owner removed and a new agent made later
 * under the same name have one identity string. The new one was made after the signature
 * (`createdAt` after `validFrom`), so for this mandate the signed agent is gone: agent_removed. The
 * key is not compared: the agent's key changes when the owner rotates it or approves the agent's
 * sign-in again, and the mandate stays in force through both.
 */
export function standingOf(
    entry: Pick<MandateEntry, 'state' | 'validUntil' | 'permissions' | 'validFrom'>,
    agent: Pick<AgentRecord, 'defaultScopes' | 'createdAt'> | null, now: number,
): { state: MandateStanding; missing: string[] } {
    if (entry.state === 'prepared') return { state: 'prepared', missing: [] };
    if (entry.state === 'withdrawn') return { state: 'withdrawn', missing: [] };
    if (Date.parse(entry.validUntil) <= now) return { state: 'expired', missing: [] };
    if (!agent || madeAfter(agent.createdAt, entry.validFrom)) return { state: 'agent_removed', missing: [] };
    const missing = uncoveredScopes(agent.defaultScopes ?? [], entry.permissions);
    return missing.length ? { state: 'narrowed', missing } : { state: 'in_force', missing: [] };
}

/**
 * Whether a record made at `createdAt` was made after the signature at `signedAt`: a later holder of
 * the same name. A time that does not parse answers false, as a record written before either field.
 */
export function madeAfter(createdAt: string | null | undefined, signedAt: string | null | undefined): boolean {
    const made = Date.parse(createdAt ?? '');
    const signed = Date.parse(signedAt ?? '');
    return Number.isFinite(made) && Number.isFinite(signed) && made > signed;
}
