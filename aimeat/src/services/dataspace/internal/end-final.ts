/**
 * @file src/services/dataspace/internal/end-final.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description End a data space negotiation and what its agreement made: the owner's decline (./owner.ts), the
 *   end of the share it stood on (./source-share.ts), and the provider's and the consumer's termination
 *   (./negotiation.ts) all come here.
 *
 *   ONE ACT. The record that says the agreement ended, its share, its part of the contract, its transfer keys
 *   and its transfers are written in one storage transaction. A process that stops, or a write that fails,
 *   leaves the agreement as it was, and the next call ends it. So a record that says "ended" is always true, and
 *   the month or the block of reads is taken back once, with that record (./agreement.ts endGrants).
 *
 *   THE RECORD DECIDES. DSP 2025-1 allows no termination of a FINALIZED negotiation, so a finalised one keeps
 *   its state and says when the agreement ended, and any other live one moves to TERMINATED. Which of the two it
 *   is, is read in the write itself: a FINALIZED message that is answered at the same moment moves the record
 *   between the two, and the end applies to both.
 *
 *   AFTER THE COMMIT come the audit rows, the events and the messages to the consumer. Nothing that sends a
 *   message or starts a timer runs in the transaction.
 * @structure endInOneAct · endNegotiation · providerTerminate
 * @usage const ended = await endNegotiation(deps, n, { why, code: 'DECLINED', by: 'owner', finalShareReason: 'dsp-ended-by-owner' });
 * @version-history
 *   2026-12-24 — The provider's end of a sold agreement records the unused part and tells the buyer, as a
 *     withdrawn data package does (Jouni, 2026-12-24).
 *   2026-12-23 — Every end is here and is one transaction; an end claimed first and undone on a failure left an
 *     agreement that said "ended" and was read (security review portion 48, change-prover round 1).
 *   2026-12-23 — Initial: from ./source-share.ts endOne, for the owner's decline too (security review
 *     portion 48, F-237e5b0213).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { emitChange } from '../../event-bus.js';
import { UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import { trustedPackageOf } from '../../datapackage-record/audience-record.js';
import { paidLeftWords, tellPaidProductEnded, type PaidLeftRow } from '../../exchange/product-ended.js';
import type { MeteredEntitlement } from '../../metered/entitlements.js';
import { hasSale } from './sale-cancel.js';
import { endGrants, endUnfinished, noteGrantsEnded } from './agreement.js';
import { later } from './callbacks.js';
import { locatePid, withHistory, type NegotiationRecord } from '../../dataspace-record/contract.js';
import { sendTermination } from './steps.js';
import { changeNegotiation } from './store.js';
import { endTransferRecords, sendTransferEnds, type EndOptions } from '../transfer.js';

type Deps = { storage: Storage; config: AimeatConfig };

/**
 * Write the end of a negotiation with `write`, and end what its agreement made with it. `write` changes the
 * record and answers it as written, or null when it ended nothing; it only writes to the storage. `final` is
 * what a FINALIZED record's share and transfers say; any other says that the agreement was terminated. `owe`
 * is asked after the commit when a paid part was left, and its answer is added to what the transfers say.
 * Answers the record after.
 */
export async function endInOneAct(
    deps: Deps, write: () => Promise<NegotiationRecord | null>, final: { shareReason: string; why: string } | null, opts: EndOptions = {},
    owe?: (after: NegotiationRecord, unused: MeteredEntitlement) => Promise<string>,
): Promise<NegotiationRecord | null> {
    const saidOf = (n: NegotiationRecord) => (n.state === 'FINALIZED' && final ? final : { shareReason: 'dsp-terminated', why: 'The agreement was terminated.' });
    const done = await deps.storage.transaction(async () => {
        const after = await write();
        if (!after) return null;
        const reason = saidOf(after).shareReason;
        // `agreeing` with no agreement: a call is making one now, or one stopped while it did.
        const grants = after.materialised ? await endGrants(deps, after, reason, { keepKeys: opts.keepKey === true })
            : after.agreeing ? await endUnfinished(deps, after, reason) : null;
        return { after, grants, transfers: after.materialised ? await endTransferRecords(deps, after) : [] };
    });
    if (!done) return null;
    const { after, grants, transfers } = done;
    if (grants) await noteGrantsEnded(deps, after.ownerGhii, grants);
    emitChange('dataspace', after.ownerGhii);
    const owed = owe && grants?.unused ? await owe(after, grants.unused) : '';
    await sendTransferEnds(deps, transfers, saidOf(after).why + owed, opts);
    return after;
}

/**
 * Who ends a negotiation, and what the record and the consumer read. `paymentReturned`: the payment has gone
 * back in full, so nothing of it is owed. `onOwed` is handed the unused part the end left.
 */
interface End {
    why: string; code: string; by: 'owner' | 'provider'; decidedBy?: string;
    paymentReturned?: boolean; onOwed?: (rows: PaidLeftRow[]) => void;
}

/**
 * The provider ended an agreement that was sold, and the buyer had not used all of it: the same record and
 * notice as when a data package is withdrawn (services/exchange/product-ended.ts). A participant often has no
 * address here, so what is owed is also a sentence of the messages to its connector; that sentence is the
 * answer. A package that is withdrawn now has its record from the withdrawal.
 */
async function recordOwed(deps: Deps, n: NegotiationRecord, unused: MeteredEntitlement, onOwed?: (rows: PaidLeftRow[]) => void): Promise<string> {
    if (!hasSale(n) || !n.agreementId || !n.packageName) return '';
    try {
        if ((await trustedPackageOf(deps.storage, deps.config.nodeId, n.ownerGhii, n.packageName))?.trusted.withdrawnAt) return '';
        const rows = await tellPaidProductEnded(deps.storage, {
            sellerGhii: n.ownerGhii, why: 'agreement_ended', at: n.agreementEndedAt ?? n.updatedAt, contracts: [unused], agreement: n.agreementId,
        });
        onOwed?.(rows);
        return rows[0] ? ` The buyer had not used all of what was paid: ${paidLeftWords(rows[0])}. The provider has a record that this part is owed to the buyer.` : '';
    } catch (err) {
        // The end stands: the messages still go, and the log says that the record is missing.
        logger.error('dataspace: the unused part of an ended agreement could not be recorded', { owner: n.ownerGhii, agreement: n.agreementId, error: String(err) });
        return '';
    }
}

/** `finalShareReason` null: a FINALIZED negotiation is left as it is. */
async function end(deps: Deps, n: NegotiationRecord, e: End, finalShareReason: string | null, opts: EndOptions): Promise<NegotiationRecord | null> {
    const hex = locatePid(n.providerPid, 'cn')!.hex;
    let owed = '';
    const after = await endInOneAct(deps, async () => {
        let ended = false;
        const rec = await changeNegotiation(deps.storage, n.ownerGhii, hex, cur => {
            const final = cur.state === 'FINALIZED';
            ended = cur.state !== 'TERMINATED' && !cur.agreementEndedAt && (!final || finalShareReason !== null);
            if (!ended) return UNCHANGED;
            const at = new Date().toISOString();
            const said = { ...cur, endedReason: e.why, ...(e.decidedBy ? { decidedBy: e.decidedBy, decidedAt: at } : {}) };
            return final
                ? withHistory({ ...said, agreementEndedAt: at }, { event: 'agreement-ended', from: cur.state, to: cur.state, by: e.by })
                : withHistory<NegotiationRecord>({ ...said, waitingForOwner: false, state: 'TERMINATED' }, { event: 'termination', from: cur.state, to: 'TERMINATED', by: e.by });
        });
        return ended ? rec : null;
    }, finalShareReason !== null ? { shareReason: finalShareReason, why: e.why } : null, opts,
    e.paymentReturned ? undefined : async (rec, unused) => (owed = await recordOwed(deps, rec, unused, e.onOwed)));
    if (after?.state === 'TERMINATED') {
        if (opts.sendLater) later(() => sendTermination(deps, after, e.code, e.why + owed));
        else await sendTermination(deps, after, e.code, e.why + owed);
    }
    return after;
}

/**
 * End `n` in whatever state it is when the end is written: a finalised agreement ends, anything else is
 * terminated with a message to the consumer. Answers the record after, or null when it had ended already.
 */
export function endNegotiation(deps: Deps, n: NegotiationRecord, e: End & { finalShareReason: string }, opts: EndOptions = {}): Promise<NegotiationRecord | null> {
    return end(deps, n, e, e.finalShareReason, opts);
}

/**
 * Terminate as the provider: a negotiation that is not final yet, with what its agreement made. Answers
 * whether this call ended it.
 */
export async function providerTerminate(deps: Deps, n: NegotiationRecord, code: string, reason: string, by: 'provider' | 'owner'): Promise<boolean> {
    return !!await end(deps, n, { why: reason, code, by }, null, {});
}
