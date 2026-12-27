/**
 * @file src/services/disputes-record/audit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A work dispute's audit trail and its once-only resolution: the SHA-256 hash chain over
 *   a canonical serialisation, the one writer of its entries, the check that says from which entry a
 *   chain is whole, the dispute and work statuses still open to a move, and resolveDisputeOnce, which
 *   claims a dispute, moves the morsels and writes the ruling, the trust score and the log entry in one
 *   transaction.
 *
 *   ONE WRITER. Every entry is written by appendAuditEntry, which locks the dispute's row, so two calls
 *   at the same moment write two entries that follow each other. Until 2026-12-23 the timeout job wrote
 *   its entries with a hash rule of its own, and two calls at once could write one number twice. Entries
 *   written then stay as they are: checkAuditChain names them and says from where the chain is whole.
 * @structure canonicalJson · computeAuditHash · appendAuditEntry · checkAuditChain · ACTIVE_DISPUTE ·
 *   DISPUTED_WORK · PROVIDER_EVENTS · REQUESTER_EVENTS · resolveDisputeOnce
 * @usage await appendAuditEntry(storage, dispute.id, 'escalated', me, {});
 * @version-history
 *   v1.1.2 — 2026-12-26 — appendAuditEntry runs again after a lost deadlock (security review portion U3).
 *   v1.1.1 — 2026-12-25 — resolveDisputeOnce runs again after a lost deadlock (security review portion 58).
 *   v1.1.0 — 2026-12-23 — appendAuditEntry locks the dispute and numbers from the last entry; resolveDisputeOnce
 *     writes the ruling, the trust score and the log entry with the move, and answers `no-receiver` when the
 *     refund has no account to go to; checkAuditChain (security review portion 43).
 *   2026-12-17 — An opened dispute is signalled to the usage watch (kind 9; services/usage-watch/watch.ts).
 *   v1.0.0 — 2026-11-15 — Moved from routes/disputes.ts without change (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 */
import { createHash } from 'node:crypto';
import type { Storage, DisputeAuditEntry, DisputeRecord } from '../../storage/interface.js';
import { RefundHasNoReceiver } from '../morsel/morsel.js';
import { refreshTrustScore } from '../trust/trust.js';
import { askedRefund, dropAsked } from './across-records.js';

/**
 * JSON with object keys in a fixed order, at every depth.
 *
 * The hash below has to be computable from the entry as it is READ BACK, or the log is tamper-evident
 * in name only. Plain JSON.stringify is not, because it serialises keys in insertion order and the
 * production backend does not preserve that: `DisputeAudit.data` is JSONB (migration 0001), and
 * Postgres jsonb stores a decomposed form and returns keys in its own normalised order. So an entry
 * whose `data` has two or more keys hashed one string on the way in and serialises to a different
 * one on the way out, and anybody recomputing the hash from the API response concludes the record was
 * edited. Measured 2026-08-15 on the `operator_ruled` entry, which carries three: the recomputation
 * matched on sqlite (JSON text, exact round trip) and failed on postgres-kysely.
 *
 * Sorting the keys makes the two agree, and costs nothing else: nothing consumed these hashes before
 * — no route verified one, and the only test walked the LINKS without recomputing anything — so there
 * is no stored value whose meaning this changes for a reader that exists.
 */
export function canonicalJson(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function computeAuditHash(entry: Omit<DisputeAuditEntry, 'hash'>, previousHash: string): string {
    const payload = canonicalJson({ ...entry, previousHash });
    return createHash('sha256').update(payload).digest('hex');
}

/** The previousHash of a chain's first entry. */
const GENESIS = '0'.repeat(64);

/**
 * Add one entry to a dispute's log, after the last one. The dispute's row is locked first, so calls at
 * the same moment write one after the other on both databases, and the entry's number and link come from
 * the entry before it. Inside an open transaction the entry is committed with the caller's writes.
 */
export async function appendAuditEntry(
    storage: Storage,
    disputeId: string,
    event: string,
    actor: string,
    data: Record<string, unknown>,
): Promise<DisputeAuditEntry> {
    return storage.transaction(async () => {
        await storage.lockDispute(disputeId);
        const last = (await storage.getDisputeAuditLog(disputeId, { withoutData: true })).at(-1);
        const previousHash = last?.hash ?? GENESIS;
        const entry: Omit<DisputeAuditEntry, 'hash'> = {
            sequence: (last?.sequence ?? 0) + 1,
            event,
            actor,
            timestamp: new Date().toISOString(),
            // As it is stored and read back: an undefined value is no key at all.
            data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>,
            previousHash,
        };
        return storage.addDisputeAuditEntry(disputeId, { ...entry, hash: computeAuditHash(entry, previousHash) });
        // An entry added alone runs again after a lost deadlock; inside the caller's transaction the caller's own option counts.
    }, { againOnDeadlock: true });
}

/** Why an entry does not fit the chain: its content, its link to the entry before, or its number. */
export type ChainFault = 'content' | 'link' | 'number';

export interface AuditChainCheck {
    /** Every entry's hash, link and number hold. */
    whole: boolean;
    /** The number of the entry from which the chain holds to its end; null when the last entry does not. */
    whole_from: number | null;
    /** The entries that do not hold, with each reason. */
    broken: { sequence: number; event: string; reasons: ChainFault[] }[];
}

/**
 * Check a log as it is read back: each entry's hash over its content, its link to the entry before it,
 * and its number. A fault says that the entry was changed, or was written before 2026-12-23 by the
 * timeout job's own hash rule or by two calls at once, or that an erasure put a pseudonym in place of a
 * person's identity. Nothing is repaired: the answer names the entries and says from where the chain holds.
 */
export function checkAuditChain(entries: readonly DisputeAuditEntry[]): AuditChainCheck {
    const broken: AuditChainCheck['broken'] = [];
    let wholeFrom: number | null = entries[0]?.sequence ?? null;
    let previous: DisputeAuditEntry | undefined;
    for (const e of entries) {
        const reasons: ChainFault[] = [];
        const { hash, ...content } = e;
        if (computeAuditHash(content, e.previousHash) !== hash) reasons.push('content');
        if (e.previousHash !== (previous?.hash ?? GENESIS)) reasons.push('link');
        if (e.sequence !== (previous?.sequence ?? 0) + 1) reasons.push('number');
        if (reasons.length) {
            broken.push({ sequence: e.sequence, event: e.event, reasons });
            wholeFrom = null;
        } else if (wholeFrom === null) wholeFrom = e.sequence;
        previous = e;
    }
    return { whole: broken.length === 0, whole_from: wholeFrom, broken };
}

/** The statuses of a dispute that is still open to a resolution or a move. */
export const ACTIVE_DISPUTE: readonly DisputeRecord['status'][] = ['open', 'contested', 'escalated'];
/** The statuses of a work item whose dispute is still active. */
export const DISPUTED_WORK: readonly string[] = ['disputed', 'contested', 'escalated'];

/** The statements each party writes to the log, for the limit on them (moves.ts DISPUTE_ENTRY_LIMIT). */
export const PROVIDER_EVENTS: readonly string[] = ['counter_dispute', 're_delivery', 'partial_offer'];
export const REQUESTER_EVENTS: readonly string[] = ['partial_rejected'];

/** Thrown inside the resolution transaction so the claim on the dispute rolls back with it. */
class ProviderBalanceShort extends Error {}
/** Thrown there too, when the other server's answer to a refund is not known yet. */
class RefundAsked extends Error {}

/** What a resolution writes beside the move, in the same transaction. */
export interface DisputeClosing {
    /** The log entry of the resolution. */
    event: string;
    actor: string;
    data: Record<string, unknown>;
    /** The verdict to store on the dispute, when the resolution has one. */
    ruling?: DisputeRecord['ruling'];
    /** Whose trust score is computed again: the provider, whose lost disputes it counts. */
    providerGaii: string;
    /** The statuses the dispute may be claimed from; every active one when omitted. */
    from?: readonly string[];
    /** This resolution finishes the refund the other server was asked for (across-records.ts). */
    finishesAsked?: boolean;
}

/**
 * `short`: the provider's balance holds less than the move takes. `no-receiver`: the account the refund
 * goes to is not on this node. `asked`: the other server of the work was asked for a refund and has not
 * answered, so nothing else ends the dispute until it does.
 */
export type ResolveOutcome = 'resolved' | 'closed' | 'short' | 'no-receiver' | 'asked';

/**
 * Resolve a dispute once: claim it (active → resolved, one conditional UPDATE), then move the
 * morsels, settle the work, and write the ruling, the provider's trust score and the log entry, in ONE
 * transaction. The status was read and then written apart, with the refund between the two, so
 * concurrent accept-partial, accept-fault or ruling calls each took the refund back from the provider
 * (secaudit2026oct22, dispute-resolution-without-cas). The claim is the compare-and-swap: a call that
 * did not move the status moves no morsel and answers 'closed'. When `moveMorsels` answers false (the
 * provider's balance is short), or the refund has no account to go to, the claim rolls back, so the
 * dispute stays open for the next try. `moveMorsels` works in the storage only: after a lost deadlock
 * the whole transaction runs again. The ruling and the log entry were written after the transaction
 * until 2026-12-23, so a stop between the two left a refund that no record explained.
 */
export async function resolveDisputeOnce(
    storage: Storage,
    disputeId: string,
    trackingCode: string,
    moveMorsels: () => Promise<boolean>,
    closing?: DisputeClosing,
): Promise<ResolveOutcome> {
    try {
        // The balance is taken before the work here, and the deletion of an agent or an account takes
        // the work first. When PostgreSQL ends this one of the two, nothing of it stayed and it runs again.
        return await storage.transaction(async () => {
            const now = new Date().toISOString();
            if (!await storage.transitionDisputeStatus(disputeId, closing?.from ?? ACTIVE_DISPUTE, 'resolved', now)) return 'closed' as const;
            if (!closing?.finishesAsked && await askedRefund(storage, disputeId)) throw new RefundAsked();
            if (!await moveMorsels()) throw new ProviderBalanceShort();
            await storage.updateWork(trackingCode, { status: 'settled', updatedAt: now });
            if (closing) {
                if (closing.ruling) await storage.updateDispute(disputeId, { ruling: closing.ruling, updatedAt: now });
                await refreshTrustScore(storage, closing.providerGaii);
                await appendAuditEntry(storage, disputeId, closing.event, closing.actor, closing.data);
                if (closing.finishesAsked) await dropAsked(storage, disputeId);
            }
            return 'resolved' as const;
        }, { againOnDeadlock: true });
    } catch (err) {
        if (err instanceof ProviderBalanceShort) return 'short';
        if (err instanceof RefundHasNoReceiver) return 'no-receiver';
        if (err instanceof RefundAsked) return 'asked';
        throw err;
    }
}
