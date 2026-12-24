/**
 * @file src/commerce/went-back.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much of one payment has gone back to the buyer, by refunds and by lost chargebacks.
 *
 *   TWO COUNTS, ONE TOTAL. The payment provider reports the refunds as a running total and each lost
 *   chargeback as an amount of its own, and neither number contains the other. The operator's fee, the
 *   shares and the vouchers are about both together. So a report of a payment this node sold writes its own
 *   part on the payment's record first (`commerce.went-back.<payment>`) and reads the total after it: of two
 *   reports at the same moment, the later one sees both. A report whose voucher a locked fiscal year refuses
 *   is on the record all the same. The record is in the seller's service namespace (service-records.ts),
 *   because the operator's fee is counted by it, and the seller writes in their own namespace.
 *
 *   A PAYMENT WITHOUT A RECORD is read from the vouchers: one from before this record, which starts from
 *   them, and a payment of the seller's own outside this node, which gets no record. After that the vouchers
 *   are not asked, because the seller reverses and books them by hand.
 *
 *   THE CHARGE CAN BE MORE THAN THE SALE. A line that was not delivered was paid for and never sold
 *   (`undelivered` on the order), and what goes back is its money first. A refund the seller makes here of a
 *   delivered line is of the sale also when they still owe the undelivered line's money (`ofSale`).
 *   `neverEarned` is the part of the charge that no voucher holds as income.
 * @structure DISPUTE_LOST · Booked · bookedOf · orderOf · BackPart · WentBack · wentBackOf · notBooked · countWentBack
 * @usage const back = await countWentBack(storage, sellerGhii, 'pi_…', { lost: { event: 'evt_…', amount: 2_500_000 } }); // micros
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial. bookedOf moved from sale-income.ts and orderOf from sale-refund-books.ts
 *     (security review portion 43, coherence C1).
 */
import type { Storage } from '../storage/interface.js';
import type { VoucherRecord } from '../models/finance-schemas.js';
import type { CheckoutSessionRecord } from './types.js';
import { saleTotalOfFee } from './platform-fee.js';
import { serviceRecords, type ServiceRecords } from '../services/service-records.js';

/** A lost chargeback's voucher is known by its text; its external reference is the provider's event. */
export const DISPUTE_LOST = 'Stripe dispute lost';

/** The books count in cents, the payments and this record in micros. */
const MICROS = 10_000;

/** What the books hold of one payment, in cents. `income` is the voucher that booked it. */
export interface Booked {
  income: VoucherRecord | null;
  earned: number;
  /** Every expense of the payment, less what the seller reversed by hand. */
  returned: number;
  /** The part of `returned` that refunds booked: no lost chargeback, and no income reversed by hand. */
  refunds: number;
  /** Each lost chargeback, by the provider's event. */
  lost: Record<string, number>;
}

const isLost = (v: VoucherRecord): boolean => v.source === 'stripe' && v.description === DISPUTE_LOST;

export async function bookedOf(storage: Storage, sellerGhii: string, payment: string): Promise<Booked> {
  const out: Booked = { income: null, earned: 0, returned: 0, refunds: 0, lost: {} };
  const vouchers = await storage.listVouchers({ ownerGhii: sellerGhii, trackingCode: payment });
  const byId = new Map(vouchers.map(v => [v.id, v]));
  for (const v of vouchers) {
    if (v.direction === 'income' && !v.reversesVoucherId) {
      out.income ??= v;
      out.earned += v.amountMinor;
    } else if (v.direction === 'expense') {
      out.returned += v.amountMinor;
      if (isLost(v)) out.lost[v.externalRef ?? v.id] = v.amountMinor;
      else if (!v.reversesVoucherId) out.refunds += v.amountMinor;
    } else if (v.direction === 'income') {
      // The seller reversed an expense of this payment by hand.
      out.returned -= v.amountMinor;
      const reversed = byId.get(v.reversesVoucherId!);
      if (!reversed || !isLost(reversed)) out.refunds -= v.amountMinor;
    }
  }
  return out;
}

/** The seller's order of one checkout payment, or null when the sale had no checkout session. */
export async function orderOf(storage: Storage, sellerGhii: string, payment: string): Promise<CheckoutSessionRecord | null> {
  const rows = await storage.listAllMemoryByKeyShape('commerce.order.', '', { valueContains: payment });
  for (const r of rows) {
    const order = r.value as unknown as CheckoutSessionRecord | null;
    if (r.ownerGaii === sellerGhii && order?.receipt?.trackingCode === payment) return order;
  }
  return null;
}

/** What one report says, in micros. */
export interface BackPart {
  /** What the payment provider says it refunded in all, without the lost chargebacks. */
  refunds?: number;
  /** What the payment took. */
  charged?: number | null;
  /** One lost chargeback, by the provider's event. */
  lost?: { event: string; amount: number };
  /** One refund the seller made here, of a line that was delivered. */
  ofSale?: number;
}

/** In micros, except `books`. */
export interface WentBack {
  refunds: number;
  lost: number;
  /** Refunds and lost chargebacks together. */
  all: number;
  /** The refunds the seller made here of lines that were delivered. */
  ofSale: number;
  /** What the payment took, when a report or the order says it. */
  charged: number | null;
  /** The part of the charge that is no income in the books. */
  neverEarned: number;
  books: Booked;
}

/** One payment's record, in micros, with the fields of WentBack; `lost` is each chargeback by its event. */
interface BackRecord { refunds: number; ofSale: number; charged: number | null; lost: Record<string, number> }

const recordsOf = (storage: Storage): ServiceRecords<BackRecord> => serviceRecords<BackRecord>(storage, 'commerce.went-back.', { parse });

function parse(v: unknown): BackRecord | null {
  const r = v as Partial<BackRecord> | null | undefined;
  if (!r || typeof r !== 'object') return null;
  return { refunds: Number(r.refunds) || 0, ofSale: Number(r.ofSale) || 0, charged: typeof r.charged === 'number' ? r.charged : null, lost: { ...(r.lost ?? {}) } };
}

const wholeCents = (micros: number): number => Math.round(micros / MICROS) * MICROS;

const larger = (a: number | null | undefined, b: number | null | undefined): number | null =>
  (a == null ? b ?? null : b == null ? a : Math.max(a, b));

const neverEarnedOf = (books: Booked, charged: number | null): number =>
  (books.income && charged !== null ? Math.max(0, charged - books.earned * MICROS) : 0);

/** The record of a payment that has none, as its vouchers say it. */
function fromBooks(books: Booked, charged: number | null): BackRecord {
  return {
    // A refund is an expense only after the part that was no income, so that part had gone back before it.
    refunds: books.refunds > 0 ? books.refunds * MICROS + neverEarnedOf(books, charged) : 0,
    ofSale: 0, charged, lost: Object.fromEntries(Object.entries(books.lost).map(([event, cents]) => [event, cents * MICROS])),
  };
}

const withPart = (cur: BackRecord, part: BackPart): BackRecord => ({
  refunds: Math.max(cur.refunds, part.refunds ?? 0), ofSale: cur.ofSale, charged: larger(cur.charged, part.charged),
  lost: { ...cur.lost, ...(part.lost ? { [part.lost.event]: part.lost.amount } : {}) },
});

function answer(rec: BackRecord, books: Booked): WentBack {
  const lost = Object.values(rec.lost).reduce((s, n) => s + n, 0);
  return { refunds: rec.refunds, lost, all: rec.refunds + lost, ofSale: rec.ofSale, charged: rec.charged, neverEarned: neverEarnedOf(books, rec.charged), books };
}

/** What has gone back of a payment, with the report `part` counted in. Writes nothing. */
export async function wentBackOf(storage: Storage, sellerGhii: string, payment: string, part: Omit<BackPart, 'ofSale'> = {}): Promise<WentBack> {
  const rec = await recordsOf(storage).get(sellerGhii, payment);
  const books = await bookedOf(storage, sellerGhii, payment);
  return answer(withPart(rec ?? fromBooks(books, part.charged ?? null), part), books);
}

/** What went back of a payment's income and is no expense in the books yet, in cents. */
export function notBooked(back: WentBack): number {
  return Math.round(Math.max(0, back.all - back.neverEarned, back.ofSale) / MICROS) - back.books.returned;
}

/**
 * Write what one report says on the payment's record, then answer what has gone back in all. `ours` says
 * that this node took the payment; without it the node's own records of the sale are asked. A payment this
 * node knows no sale of gets no record.
 */
export async function countWentBack(storage: Storage, sellerGhii: string, payment: string, part: BackPart, ours = false): Promise<WentBack> {
  const order = await orderOf(storage, sellerGhii, payment);
  const books = await bookedOf(storage, sellerGhii, payment);
  const known = ours || !!order || books.income?.source === 'checkout' || !!await recordsOf(storage).get(sellerGhii, payment)
    || await saleTotalOfFee(storage, sellerGhii, payment) !== null;
  if (!known) return wentBackOf(storage, sellerGhii, payment, part);
  // The money of a line that was not delivered is in the charge, and it can have gone back at the checkout.
  const undelivered = order?.undelivered;
  const charged = larger(part.charged, order?.receipt ? order.receipt.charged + (undelivered?.amount ?? 0) : null);
  const rec = await recordsOf(storage).update(sellerGhii, payment, live => {
    const cur = live ?? fromBooks(books, charged);
    // A provider returns whole cents, and a price can have a part of one.
    const ofSale = cur.ofSale + wholeCents(part.ofSale ?? 0);
    // What this node returned itself is known also when the provider cannot say it, or has not counted it yet.
    const here = ofSale + (undelivered?.refund === 'refunded' ? wholeCents(undelivered.amount) : 0);
    return { ...withPart(cur, { ...part, charged, refunds: Math.max(part.refunds ?? 0, here) }), ofSale };
  });
  return answer(rec, books);
}
