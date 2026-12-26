/**
 * @file src/commerce/sale-income.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seller's bookkeeping of a payment: one income voucher per payment, and one expense
 *   for each part of it that went back.
 *
 *   ONE PAYMENT IS BOOKED ONCE. A sale on this node books its income when it is delivered, and the
 *   seller's Stripe webhook reports the same payment. The two come in either order, and a seller may
 *   have no webhook at all. So both ask here, and both look for the vouchers that name the payment
 *   (`trackingCode`, the payment provider's id) before they write: whichever comes first books the
 *   income, and the other finds it. The reads and the write of one payment run with the seller's books held
 *   (services/finance/vouchers.ts withBooksHeld), in one transaction.
 *
 *   A SALE BOOKS ITS INCOME IN THE SALE'S OWN TRANSACTION (writeSaleIncome), under the same hold of the
 *   seller's account. Written after it, the row could be stored when an erasure of that account had
 *   finished, and it kept the name the erasure had freed.
 *
 *   A REFUND IS BOOKED BY WHAT IS NEW IN IT. Stripe reports the total returned so far, so what the
 *   books hold already is subtracted. What a sale never booked as income (a part that was not delivered
 *   and went back at once) is not an expense either.
 *
 *   A REFUND OF A SALE WHOSE INCOME IS NOT IN THE BOOKS. When the payment was taken by this node, the
 *   income is booked with the refund, so the two cancel out and a report of the payment that arrives
 *   later finds it. A payment this node knows nothing of is booked as an expense, as before.
 *
 *   A TEST PAYMENT IS NOT BOOKED. No money moved, so it is no income: a sale paid with one (`test`,
 *   commerce/seller-money-mode.ts) is left out here, and the webhook leaves out what Stripe reports from
 *   its test mode.
 *
 * @structure writeSaleIncome · bookSaleIncome · bookProviderIncome · bookProviderRefund · bookLostDispute · takenByThisNode
 * @usage
 *   const booked = await writeSaleIncome(storage, { sellerGhii, payment: trackingCode, amount: 9_000_000, currency: 'EUR', what: 'Report', test });
 *   // … and after the commit: if (booked) emitChange('finance', sellerGhii);
 * @version-history
 *   v1.4.0 — 2026-12-26 — writeSaleIncome, for the sale's own transaction; the seller's books are held in place
 *     of a lock per payment, which could not be held until the commit (security review portion U3).
 *   v1.3.1 — 2026-12-24 — A sale is booked on the seller's day (services/finance/business-day.ts), as an invoice
 *     is. It was the UTC day (Jouni, 2026-12-24).
 *   v1.3.0 — 2026-12-24 — bookLostDispute: the money of a lost chargeback is booked once and counted with the
 *     refunds (went-back.ts; wish-a-lost-chargeback-ends-the-right-the-payment-bought).
 *   v1.2.0 — 2026-12-23 — bookProviderRefund books a refund the seller made on this node too (security review
 *     portion 43, coherence C5).
 *   v1.1.0 — 2026-12-23 — A sale paid with a test payment books no income (security review portion 43,
 *     F-11da83ce7d).
 *   v1.0.0 — 2026-12-22 — Initial: bookCheckoutIncome and the webhook's own bookings, on one function
 *     (security review portion 34, F-6169e0f1d7, F-656d7eb6b7, coherence C5).
 */
import type { Storage } from '../storage/interface.js';
import type { VoucherRecord, VoucherSource } from '../models/finance-schemas.js';
import { businessDay } from '../services/finance/business-day.js';
import { bookVoucher, withBooksHeld } from '../services/finance/vouchers.js';
import { emitChange } from '../services/event-bus.js';
import { isMoneyCurrency } from './money.js';
import { bookedOf, DISPUTE_LOST, notBooked, wentBackOf } from './went-back.js';
import { logger } from '../utils/logger.js';

/** The micros of one cent: the vouchers count in cents, went-back.ts in micros. */
const MICROS = 10_000;

export interface SaleIncome {
  sellerGhii: string;
  /** The payment provider's id of the payment: what every voucher of it carries. */
  payment: string;
  /** What the buyer paid, in 6-decimal micro-units. */
  amount: number;
  currency: string;
  /** What was sold, as the voucher's text. */
  what: string;
  counterparty?: string | null;
  /** The voucher's external reference; the payment's id when it is left out. */
  ref?: string;
  /** Whether it was a test payment (seller-money-mode.ts isTestPayment, isTestSale): nothing is booked then. */
  test: boolean;
}

/**
 * Write the income of a sale this node made, inside the transaction that stores the sale. Best effort: the
 * money has moved and the buyer has what they paid for, so a failure is logged, leaves nothing, and never
 * fails the sale (Storage.savepoint). No VAT breakdown is known here: the voucher lands on the accountant's
 * unclassified list. Answers whether it was written; the caller announces it after its commit.
 */
export async function writeSaleIncome(storage: Storage, s: SaleIncome): Promise<boolean> {
  const amountMinor = Math.round(s.amount / 10_000);
  if (s.test || !isMoneyCurrency(s.currency) || amountMinor <= 0 || !s.payment) return false;
  try {
    return await storage.savepoint(() => withBooksHeld(storage, s.sellerGhii, async () => {
      if ((await bookedOf(storage, s.sellerGhii, s.payment)).income) return false;
      await bookVoucher(storage, s.sellerGhii, {
        date: await businessDay(storage, s.sellerGhii), description: s.what.trim().slice(0, 300) || 'Sale', direction: 'income', source: 'checkout',
        amountMinor, currency: s.currency, counterparty: s.counterparty ?? null, trackingCode: s.payment,
        externalRef: s.ref ?? `payment:${s.payment}`,
      });
      return true;
    }));
  } catch (e) {
    logger.error('[commerce] the income of a sale was not booked; the seller books it by hand', {
      seller: s.sellerGhii, payment: s.payment, amount: s.amount, currency: s.currency, error: String(e),
    });
    return false;
  }
}

/** writeSaleIncome on its own, for a sale that is stored already: written, then announced. */
export async function bookSaleIncome(storage: Storage, s: SaleIncome): Promise<void> {
  if (await writeSaleIncome(storage, s)) emitChange('finance', s.sellerGhii);
}

/** One report of the payment provider, as its webhook sent it. Amounts are in cents. */
interface ProviderReport { eventId: string; date: string; payment: string | null; currency: string; source: VoucherSource }

/**
 * Book the income of a payment the provider reports. Answers the payment's income voucher and whether
 * this report wrote it. Throws what bookVoucher throws (a locked fiscal year).
 */
export async function bookProviderIncome(
  storage: Storage, sellerGhii: string,
  r: ProviderReport & { amountMinor: number; description: string; counterparty: string | null },
): Promise<{ voucher: VoucherRecord; fresh: boolean }> {
  return withBooksHeld(storage, sellerGhii, async () => {
    const had = await storage.findVoucherByExternalRef(sellerGhii, r.eventId)
      ?? (r.payment ? (await bookedOf(storage, sellerGhii, r.payment)).income : null);
    if (had) return { voucher: had, fresh: false };
    const voucher = await bookVoucher(storage, sellerGhii, {
      date: r.date, description: r.description, direction: 'income', source: r.source, amountMinor: r.amountMinor, currency: r.currency,
      counterparty: r.counterparty, trackingCode: r.payment, externalRef: r.eventId,
    });
    return { voucher, fresh: true };
  });
}

/**
 * Book what a refund report adds to what the books say went back. `returnedMinor` is the total refunded so
 * far, without what lost chargebacks took; `chargedMinor` what the payment took, when the report says it;
 * `ours` whether this node took the payment; `what` the text of the voucher. The part of the charge that was
 * never booked as income is taken off refunds and chargebacks together (went-back.ts), and a report books at
 * most its own money. Also for a refund the seller made on this node
 * (sale-refund-books.ts recordAuthorRefund), so it is in the books of a seller without a webhook, and the
 * webhook that reports it afterwards adds nothing. Answers the voucher of this report, or null when it adds nothing.
 */
export async function bookProviderRefund(
  storage: Storage, sellerGhii: string,
  r: ProviderReport & { returnedMinor: number; chargedMinor: number | null; ours: boolean; what?: string },
): Promise<VoucherRecord | null> {
  return withBooksHeld(storage, sellerGhii, async () => {
    const seen = await storage.findVoucherByExternalRef(sellerGhii, r.eventId);
    if (seen) return seen;
    let due = r.returnedMinor;
    if (r.payment) {
      if (r.ours && r.chargedMinor && !(await bookedOf(storage, sellerGhii, r.payment)).income) {
        await bookVoucher(storage, sellerGhii, {
          date: r.date, description: 'Payment that was refunded', direction: 'income', source: r.source, amountMinor: r.chargedMinor, currency: r.currency,
          trackingCode: r.payment, externalRef: `payment:${r.payment}`,
        });
      }
      const back = await wentBackOf(storage, sellerGhii, r.payment, {
        refunds: r.returnedMinor * MICROS, charged: r.chargedMinor === null ? null : r.chargedMinor * MICROS,
      });
      due = Math.min(notBooked(back), r.returnedMinor - back.books.refunds);
    }
    if (due <= 0) return null;
    return bookVoucher(storage, sellerGhii, {
      date: r.date, description: r.what?.trim().slice(0, 300) || 'Stripe refund', direction: 'expense', source: r.source, amountMinor: due, currency: r.currency,
      trackingCode: r.payment, externalRef: r.eventId,
    });
  });
}

/**
 * Book the money a lost chargeback took. Its amount is its own, not a total; the part of it that was never
 * booked as income is no expense, as on a refund. One voucher per event, or null when there is nothing to
 * book. Throws what bookVoucher throws (a locked fiscal year).
 */
export async function bookLostDispute(
  storage: Storage, sellerGhii: string, r: ProviderReport & { lostMinor: number },
): Promise<VoucherRecord | null> {
  return withBooksHeld(storage, sellerGhii, async () => {
    const seen = await storage.findVoucherByExternalRef(sellerGhii, r.eventId);
    if (seen) return seen;
    const due = r.payment
      ? Math.min(r.lostMinor, notBooked(await wentBackOf(storage, sellerGhii, r.payment, { lost: { event: r.eventId, amount: r.lostMinor * MICROS } })))
      : r.lostMinor;
    if (due <= 0) return null;
    return bookVoucher(storage, sellerGhii, {
      date: r.date, description: DISPUTE_LOST, direction: 'expense', source: r.source, amountMinor: due, currency: r.currency,
      trackingCode: r.payment, externalRef: r.eventId,
    });
  });
}

/** Whether this node took the payment a Stripe charge describes (stripe-handler.ts and stripe-checkout.ts write both marks). */
export function takenByThisNode(charge: Record<string, unknown>): boolean {
  const meta = (charge.metadata ?? {}) as Record<string, unknown>;
  return typeof meta.aimeat_session === 'string' || typeof meta.aimeat_renewal === 'string'
    || (typeof charge.description === 'string' && /^AIMEAT (checkout|renewal|hold) \S/.test(charge.description));
}
