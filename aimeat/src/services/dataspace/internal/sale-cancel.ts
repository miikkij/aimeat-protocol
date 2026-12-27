/**
 * @file src/services/dataspace/internal/sale-cancel.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Take the sale of a priced data space agreement back out of the books: the operator's fee, the
 *   shares the provider owes, and the provider's income (Jouni, 2026-12-24).
 *
 *   WHEN. The consumer ended the agreement before it was final and read no row of it. The termination writes
 *   `saleCancel: due` on the record in its own write (./negotiation.ts), and finishSaleCancel does the rest after
 *   the commit: what was read is asked from the read log, which is where every read through the agreement's
 *   share is written (services/parties/activity.ts). An agreement that was read keeps its sale. The other caller
 *   is a payment that went back in full (./sale-refund.ts).
 *
 *   A BOOKING THAT RUNS NOW is the booker's to take back: ./steps.ts bookSaleOnce reads the mark after it has
 *   booked. A mark that a stopped process left is finished when the owner reads the negotiations
 *   (finishSaleCancels). Every step may run again: the books are changed once.
 * @structure agreementWasRead · cancelAgreementSale · markSaleCancel · finishSaleCancel · finishSaleCancels
 * @usage await finishSaleCancel(deps, ended);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { bookedOf } from '../../../commerce/went-back.js';
import { takeBackSaleBooks } from '../../../commerce/sale-refund-books.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { FinanceError } from '../../finance/errors.js';
import { reverseVoucher } from '../../finance/vouchers.js';
import { flushOwner, parseReadLog, readLogKey } from '../../parties/activity.js';
import { UNCHANGED } from '../../record-cas.js';
import { BOOKING_HOLD_MS, locatePid, withHistory, type NegotiationRecord } from '../../dataspace-record/contract.js';
import { PER_READ_BLOCK } from './policy.js';
import { changeNegotiation, listNegotiations } from './store.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The served reads that hold no rows: what describes a package (routes/datapackages.ts, routes/odata.ts). */
const DESCRIBES = new Set(['odata', 'odata/$metadata', 'descriptor', 'odps', 'versions']);

/** The months from `from` to now, as the read log names them. */
function monthsSince(from: string): string[] {
    const out: string[] = [];
    const at = new Date(from);
    at.setUTCDate(1);
    for (; at.getTime() <= Date.now(); at.setUTCMonth(at.getUTCMonth() + 1)) out.push(readLogKey(at));
    return out;
}

/**
 * Did the participant read a row through the share this agreement made? A month whose log had no place for some
 * of the party's reads counts as read, because nobody can say that it was not.
 */
export async function agreementWasRead(storage: Storage, n: NegotiationRecord): Promise<boolean> {
    const m = n.materialised;
    if (!m) return false;
    await flushOwner(n.ownerGhii);
    for (const key of monthsSince(n.createdAt)) {
        const log = parseReadLog((await storage.getMemory(n.ownerGhii, key))?.value, key);
        const last = log.notKept?.[m.partyUid]?.last;
        if (last && last >= n.createdAt) return true;
        if (log.entries.some(e => e.share === m.shareId && e.verdict === 'served' && e.rows !== 0 && !DESCRIBES.has(e.what.slice(e.what.indexOf('/') + 1)))) return true;
    }
    return false;
}

/** The tracking code of the agreement's sale: on the record, or, for an agreement from before `sale`, on the income it booked. */
async function saleCodeOf(storage: Storage, n: NegotiationRecord): Promise<string | null> {
    if (n.sale?.trackingCode) return n.sale.trackingCode;
    if (!n.agreementId) return null;
    const prefix = `inv_${n.agreementId}_`;
    return (await storage.listVouchers({ ownerGhii: n.ownerGhii })).find(v => v.trackingCode?.startsWith(prefix))?.trackingCode ?? null;
}

/**
 * Take the sale of an agreement out of the books. `keepIncome`: the income stays, because the refund of its
 * payment is booked as an expense against it. A locked fiscal year keeps its voucher: the provider corrects
 * it, and the fee and the shares are taken back all the same.
 */
export async function cancelAgreementSale(deps: Deps, n: NegotiationRecord, reason: string, opts: { keepIncome?: boolean } = {}): Promise<void> {
    const { storage, config } = deps;
    const code = await saleCodeOf(storage, n);
    if (!code) return;
    const gross = n.sale?.gross ?? (n.priced ? n.priced.amount * (n.priced.model === 'per_read' ? PER_READ_BLOCK : 1) : 0);
    await takeBackSaleBooks(storage, config, { sellerGhii: n.ownerGhii, payment: code, returned: gross, charged: gross, whole: true });
    const income = opts.keepIncome ? null : (await bookedOf(storage, n.ownerGhii, code)).income;
    if (!income) return;
    try {
        await reverseVoucher(storage, n.ownerGhii, income.id, reason);
        emitChange('finance', n.ownerGhii);
    } catch (err) {
        if (!(err instanceof FinanceError)) throw err;
        if (err.code === 'ALREADY_REVERSED') return;
        logger.error('dataspace: the income of a cancelled sale is not reversed; the provider corrects it by hand', { owner: n.ownerGhii, agreement: n.agreementId, voucher: income.id, code: err.code });
    }
}

/** Does this record hold a sale that is booked, or that a call books now? */
export const hasSale = (n: NegotiationRecord): boolean => !!(n.saleBookedAt || n.saleBooking || (n.priced && n.agreementId && !n.sale));

/** The mark a consumer's termination writes with the end, on an agreement whose sale may be in the books. */
export const markSaleCancel = (cur: NegotiationRecord): Partial<NegotiationRecord> =>
    (cur.materialised && hasSale(cur) ? { saleCancel: { state: 'due', at: new Date().toISOString() } } : {});

/**
 * Finish the mark: cancel the sale, or keep it when the agreement was read. Never throws: the termination
 * stands, and what is left is done when the owner reads the negotiations.
 */
export async function finishSaleCancel(deps: Deps, n: NegotiationRecord): Promise<void> {
    if (n.saleCancel?.state !== 'due') return;
    // The call that books the sale now takes it back itself when it is done (./steps.ts bookSaleOnce).
    if (!n.saleBookedAt && n.saleBooking && Date.now() - Date.parse(n.saleBooking.at) < BOOKING_HOLD_MS) return;
    try {
        const read = await agreementWasRead(deps.storage, n);
        if (!read) await cancelAgreementSale(deps, n, 'The buyer ended the data space agreement before it was final and had read nothing.');
        const state = read ? 'kept' as const : 'done' as const;
        await changeNegotiation(deps.storage, n.ownerGhii, locatePid(n.providerPid, 'cn')!.hex, cur => (cur.saleCancel?.state === 'due'
            ? withHistory({ ...cur, saleCancel: { state, at: new Date().toISOString() } }, { event: read ? 'sale-kept' : 'sale-cancelled', from: cur.state, to: cur.state, by: 'provider' })
            : UNCHANGED));
        emitChange('dataspace', n.ownerGhii);
    } catch (err) {
        logger.error('dataspace: the sale of an ended agreement is not cancelled yet; it is tried again when the owner reads the negotiations', { owner: n.ownerGhii, pid: n.providerPid, error: String(err) });
    }
}

/** Finish every mark a stopped process left on the owner's negotiations. */
export async function finishSaleCancels(deps: Deps, ownerGhii: string): Promise<void> {
    for (const n of await listNegotiations(deps.storage, ownerGhii)) if (n.saleCancel?.state === 'due') await finishSaleCancel(deps, n);
}
