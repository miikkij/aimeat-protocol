/**
 * @file src/services/mandate/book.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mandate book of one account: every mandate its agents hold (drafts, signed,
 *   withdrawn) and every mandate another party's agent showed to it. One memory record per account
 *   under the reserved namespace `sys:mandate`, which no principal-writable path reaches (as
 *   `sys:attest`, services/attestation.ts); only this service writes it, on the version it read.
 *
 *   HOW IT GOES STALE. A mandate always ends: withdrawn, or past its end date. An ended one stays
 *   ENDED_KEPT_DAYS for the owner to read and is dropped at the next write after that; the signed
 *   attestation stays, so its check address keeps answering "expired" or the signature's truth. A
 *   received mandate is dropped the same number of days after it was shown.
 * @structure readBook · updateBook · standingOf · endedAt
 * @usage const book = await updateBook(storage, ownerGhii, (b) => { b.mandates.push(entry); return b; });
 * @version-history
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
 */
export function standingOf(
    entry: Pick<MandateEntry, 'state' | 'validUntil' | 'permissions'>, agent: Pick<AgentRecord, 'defaultScopes'> | null, now: number,
): { state: MandateStanding; missing: string[] } {
    if (entry.state === 'prepared') return { state: 'prepared', missing: [] };
    if (entry.state === 'withdrawn') return { state: 'withdrawn', missing: [] };
    if (Date.parse(entry.validUntil) <= now) return { state: 'expired', missing: [] };
    if (!agent) return { state: 'agent_removed', missing: [] };
    const missing = uncoveredScopes(agent.defaultScopes ?? [], entry.permissions);
    return missing.length ? { state: 'narrowed', missing } : { state: 'in_force', missing: [] };
}
