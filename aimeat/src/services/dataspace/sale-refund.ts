/**
 * @file src/services/dataspace/sale-refund.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A priced data space agreement whose payment went back to the buyer in full (Jouni, 2026-12-24).
 *
 *   WHICH PAYMENT. The agreement is sold on an invoice and paid outside this server, so no payment names it by
 *   itself. The provider writes the agreement id into the payment's metadata as `aimeat_reference`, the same
 *   field that names an invoice, and the report of the payment links the two (linkAgreementPayment). The sale
 *   was booked as income when the agreement was made, so a linked payment books no second income. A payment
 *   with another sum or currency is not this sale's, and is booked as any other.
 *
 *   WHAT A FULL REFUND DOES. endAgreementsByCharge ends the agreement if it still stands, takes the operator's fee
 *   and the shares back, and settles the record of an unused part an earlier end left. The data the buyer read
 *   stays with them. The income stays too, because the refund is booked as an expense against it; when the
 *   payment itself has an income voucher of its own, the income of the agreement is reversed instead.
 *
 *   IT MAY RUN AGAIN. `refundedAt` is written last, so a run that stopped is finished by the next report of the
 *   same refund, and no step changes the books twice.
 * @structure linkAgreementPayment · endAgreementsByCharge
 * @usage const linked = await linkAgreementPayment(storage, sellerGhii, { reference, payment, amountMinor, currency });
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { bookedOf } from '../../commerce/went-back.js';
import { emitChange } from '../event-bus.js';
import { settleOwedPart } from '../exchange/product-ended.js';
import { UNCHANGED } from '../record-cas.js';
import { locatePid, withHistory, type NegotiationRecord } from '../dataspace-record/contract.js';
import { endNegotiation } from './internal/end-final.js';
import { cancelAgreementSale, hasSale } from './internal/sale-cancel.js';
import { changeNegotiation, listNegotiations } from './internal/store.js';

type Deps = { storage: Storage; config: AimeatConfig };

const hexOf = (n: NegotiationRecord): string => locatePid(n.providerPid, 'cn')!.hex;

export interface ReportedAgreementPayment { reference: string; payment: string; amountMinor: number; currency: string }

/**
 * Record that `payment` paid the agreement its reference names. Answers the agreement id, or null when the
 * payment is not that of one of this provider's sales: another sum, a cancelled or refunded sale, or a sale
 * another payment has paid.
 */
export async function linkAgreementPayment(storage: Storage, sellerGhii: string, p: ReportedAgreementPayment): Promise<string | null> {
    const n = (await listNegotiations(storage, sellerGhii)).find(o => o.agreementId === p.reference);
    if (!n?.sale || n.sale.gross !== p.amountMinor * 10_000 || n.sale.currency.toUpperCase() !== p.currency.toUpperCase()) return null;
    let linked = false;
    await changeNegotiation(storage, sellerGhii, hexOf(n), cur => {
        linked = hasSale(cur) && cur.saleCancel?.state !== 'done' && (cur.salePayment === p.payment || (!cur.salePayment && !cur.refundedAt));
        if (!linked || cur.salePayment) return UNCHANGED;
        return withHistory({ ...cur, salePayment: p.payment }, { event: 'payment-reported', from: cur.state, to: cur.state, by: 'provider' });
    });
    if (linked) emitChange('dataspace', sellerGhii);
    return linked ? p.reference : null;
}

/** End the agreements of this provider that one of these payments paid for. Answers how many sales went back. */
export async function endAgreementsByCharge(deps: Deps, sellerGhii: string, refs: readonly string[]): Promise<number> {
    let done = 0;
    for (const n of await listNegotiations(deps.storage, sellerGhii)) {
        if (!n.salePayment || !refs.includes(n.salePayment) || n.refundedAt) continue;
        // Null: it had ended already, and only its sale is left.
        await endNegotiation(deps, n, {
            why: 'The payment of this agreement went back to the buyer.', code: 'PAYMENT_RETURNED', by: 'provider', finalShareReason: 'dsp-payment-returned', paymentReturned: true,
        }, { sendLater: true });
        const ownIncome = !!(await bookedOf(deps.storage, sellerGhii, n.salePayment)).income;
        await cancelAgreementSale(deps, n, 'The payment of the data space agreement went back to the buyer.', { keepIncome: !ownIncome });
        if (n.materialised?.entitlementId && n.agreementId) await settleOwedPart(deps.storage, sellerGhii, n.materialised.entitlementId, n.agreementId);
        await changeNegotiation(deps.storage, sellerGhii, hexOf(n), cur => (cur.refundedAt ? UNCHANGED
            : withHistory({ ...cur, refundedAt: new Date().toISOString() }, { event: 'payment-returned', from: cur.state, to: cur.state, by: 'provider' })));
        done++;
    }
    if (done) emitChange('dataspace', sellerGhii);
    return done;
}
