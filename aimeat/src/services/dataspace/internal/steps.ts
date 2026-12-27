/**
 * @file src/services/dataspace/internal/steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The provider's steps on one negotiation record that both the negotiation (./negotiation.ts)
 *   and the transfer (./transfer.ts) take: move the record, put it back after a message that failed, book
 *   the sale of a priced agreement once, and finalise a verified agreement. Moved out of ./negotiation.ts,
 *   which imports ./transfer.ts, so a transfer request can finalise too.
 *
 *   THE SALE. A priced agreement books its sale once, on the first proof that the consumer took it: the
 *   consumer accepted the agreement message, or it verified the agreement. The record is claimed before
 *   the booking and marked after it. A claim older than BOOKING_HOLD_MS is of a process that stopped; the
 *   next call repeats the booking under the same tracking code, which writes the same rows.
 *
 *   FINAL MEANS BOOKED. A record moves to FINALIZED only when nothing is left to book, and a transfer
 *   starts only on a FINALIZED agreement (./transfer.ts), so no priced package is read before its sale is
 *   in the seller's books. DSP 2025-1, Contract Negotiation Protocol, States: FINALIZED is the state in
 *   which "Data is now available to the Consumer".
 * @structure cbUrl · to · move · moveBack · agreeingNow · sendTermination · bookSaleOnce · providerFinalize
 * @usage later(() => providerFinalize(deps, n));
 * @version-history
 *   2026-12-26 — A sale is booked only while the provider's account stands (security review portion U3).
 *   2026-12-24 — A sale booked while the consumer ended the agreement is taken back here (Jouni, 2026-12-24).
 *   2026-12-23 — Initial: move, moveBack and providerFinalize from ./negotiation.ts, and bookSaleOnce
 *     (security review portion 48, F-79a37e81c9).
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { emitChange } from '../../event-bus.js';
import { UNCHANGED } from '../../record-cas.js';
import { BOOKING_HOLD_MS, agreementStands, callbackUrl, dspBody, locatePid, withHistory, type AgreementSale, type NegotiationRecord, type NegotiationState } from '../../dataspace-record/contract.js';
import { bookAgreementSale } from './agreement.js';
import { paymentAccounts } from '../../../commerce/payment-accounts.js';
import { sendCallback } from './callbacks.js';
import { finishSaleCancel } from './sale-cancel.js';
import { changeNegotiation, readNegotiation } from './store.js';

type Deps = { storage: Storage; config: AimeatConfig };

const hexOf = (n: NegotiationRecord): string => locatePid(n.providerPid, 'cn')!.hex;

/** The callback a negotiation message goes to. */
export const cbUrl = (n: NegotiationRecord, action: string) => callbackUrl(n.callbackAddress, 'negotiations', n.consumerPid, action);
export const to = (n: NegotiationRecord) => ({ participantId: n.participantId, authMethod: n.authMethod });

/**
 * Move a record to `to` before a send; answers the record or null when it was no longer in `from` (or
 * `guard` refused the record as it stands).
 */
export async function move(deps: Deps, n: NegotiationRecord, from: readonly NegotiationState[], next: NegotiationState, event: string, by: 'provider' | 'owner', extra: Partial<NegotiationRecord> = {}, guard: (cur: NegotiationRecord) => boolean = () => true): Promise<NegotiationRecord | null> {
    let moved = false;
    const after = await changeNegotiation(deps.storage, n.ownerGhii, hexOf(n), cur => {
        if (!from.includes(cur.state) || !guard(cur)) { moved = false; return UNCHANGED; }
        moved = true;
        return withHistory({ ...cur, ...extra, state: next }, { event, from: cur.state, to: next, by });
    });
    emitChange('dataspace', n.ownerGhii);
    return moved ? after : null;
}

/** Put a record back after a send that failed, if nothing moved it meanwhile. Answers whether it was put back. */
export async function moveBack(deps: Deps, n: NegotiationRecord, was: NegotiationState, now: NegotiationState, error: string, extra: Partial<NegotiationRecord> = {}): Promise<boolean> {
    let back = false;
    await changeNegotiation(deps.storage, n.ownerGhii, hexOf(n), cur => {
        // An agreement the owner ended while the message was open stays ended where it is.
        back = cur.state === now && !cur.agreementEndedAt;
        return back
            ? withHistory({ ...cur, ...extra, state: was, callbackError: error }, { event: 'callback-failed', from: now, to: was, by: 'provider' })
            : { ...cur, callbackError: error };
    });
    return back;
}

/** How long one call's claim to make an agreement holds: longer than the agreement callback's three tries. */
const AGREEING_HOLD_MS = 2 * 60_000;
/** Is a call making the agreement of this record now (./negotiation.ts claimAgreeing)? */
export const agreeingNow = (n: NegotiationRecord): boolean => !!n.agreeing && Date.now() - Date.parse(n.agreeing.at) < AGREEING_HOLD_MS;

/** Tell the consumer that the negotiation is terminated. A message that does not arrive is on the record. */
export async function sendTermination(deps: Deps, n: NegotiationRecord, code: string, reason: string): Promise<void> {
    const out = await sendCallback(deps.config, to(n), cbUrl(n, 'termination'), dspBody('ContractNegotiationTerminationMessage', {
        providerPid: n.providerPid, consumerPid: n.consumerPid, code, reason: [reason],
    }));
    if (!out.ok) await changeNegotiation(deps.storage, n.ownerGhii, hexOf(n), cur => ({ ...cur, callbackError: out.error }));
}

/**
 * Book the sale of a priced agreement when nobody has. Answers true when nothing is left to book: the
 * agreement has no sale, or its sale is in the books. False: the agreement does not stand, or another
 * call books it now.
 */
export async function bookSaleOnce(deps: Deps, n: NegotiationRecord): Promise<boolean> {
    const claim = randomUUID();
    // Before the claim, which an erased provider's negotiation does not pass.
    const accounts = await paymentAccounts(deps.storage, [n.ownerGhii]);
    let settled = false;
    let sale: AgreementSale | undefined;
    const cur = await changeNegotiation(deps.storage, n.ownerGhii, hexOf(n), r => {
        sale = undefined;
        settled = !r.sale || !!r.saleBookedAt;
        if (settled || !agreementStands(r)) return UNCHANGED;
        if (r.saleBooking && Date.now() - Date.parse(r.saleBooking.at) < BOOKING_HOLD_MS) return UNCHANGED;
        sale = r.sale;
        return { ...r, saleBooking: { claim, at: new Date().toISOString() } };
    });
    if (!cur || !sale) return settled;
    await bookAgreementSale(deps, cur, sale, accounts);
    const booked = await changeNegotiation(deps.storage, n.ownerGhii, hexOf(n), r => ({ ...r, saleBooking: undefined, saleBookedAt: new Date().toISOString() }));
    // The consumer ended the agreement while this call booked it, and left the sale to it (./sale-cancel.ts).
    if (booked?.saleCancel?.state === 'due') await finishSaleCancel(deps, booked);
    return true;
}

/** How many times, and how far apart, providerFinalize looks again while another call books the sale. */
const BOOKING_LOOKS = 20;
const BOOKING_LOOK_MS = 100;

/** Send the FINALIZED event of a verified negotiation, after the sale of a priced one is booked. */
export async function providerFinalize(deps: Deps, n: NegotiationRecord): Promise<void> {
    let ready = await bookSaleOnce(deps, n);
    for (let i = 0; !ready && i < BOOKING_LOOKS; i++) {
        const cur = await readNegotiation(deps.storage, n.ownerGhii, hexOf(n));
        if (!cur || !agreementStands(cur)) return;
        await new Promise(r => setTimeout(r, BOOKING_LOOK_MS));
        ready = await bookSaleOnce(deps, n);
    }
    if (!ready) return;
    const moved = await move(deps, n, ['VERIFIED'], 'FINALIZED', 'finalized', 'provider');
    if (!moved) return;
    const out = await sendCallback(deps.config, to(n), cbUrl(n, 'events'), dspBody('ContractNegotiationEventMessage', {
        providerPid: n.providerPid, consumerPid: n.consumerPid, eventType: 'FINALIZED',
    }));
    if (!out.ok) await moveBack(deps, n, 'VERIFIED', 'FINALIZED', out.error);
}
