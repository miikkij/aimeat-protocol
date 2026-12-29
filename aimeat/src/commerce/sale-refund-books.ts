/**
 * @file src/commerce/sale-refund-books.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a refund takes out of the books of a sale: the operator's fee, the seller's payable
 *   entry and the shares the seller owes. One function for every kind of sale, for a full refund and for
 *   a partial one.
 *
 *   WHY. A refund at the payment provider ended what the payment bought (refund-ends.ts), and the
 *   operator's fee and the beneficiaries' shares of the sale stayed booked: the seller had given the
 *   money back and still owed both (security review portion 43, coherence C1).
 *
 *   IN PROPORTION, AND ONCE. The caller says what has gone back in all (went-back.ts). Each record keeps how much
 *   of the sale it has taken back already, so the same report twice, or the seller's own refund and the
 *   webhook that reports it, change the books once. The part is counted against what the sale was, and not
 *   against the charge: money that went back at the checkout for a line that was not delivered was never
 *   in the sale (sale-income.ts reads a refund the same way).
 *
 *   A SHARE THAT IS RELEASED OR PAID STAYS (Jouni, 2026-12-23). It is the beneficiary's. The seller gets one
 *   notification per refund that names each such beneficiary and the sum the refund stands for, and they
 *   settle it between them. Nothing is taken from the beneficiary's later shares.
 *   A REFUND BEFORE THE BOOKINGS waits on the running checkout and is taken back with its last writes.
 * @structure SaleBooksTakenBack · SaleRefund · takeBackSaleBooks · takeBackBooked · takeBackFromLateShare ·
 *   takeBackEarlierRefund · recordAuthorRefund
 * @usage await takeBackSaleBooks(storage, config, { sellerGhii, payment: 'pi_…', returned, charged, whole });
 * @version-history
 *   2026-12-29 — A refund made here takes the fee and the shares back by the provider's answer, when it gives
 *     one, and not by the seller's vouchers (security review portion 90, C-4).
 *   2026-12-24 — A refund the seller makes is booked on the seller's day (services/finance/business-day.ts).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, coherence C1 and C5).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CheckoutSessionRecord, PaymentHandler } from './types.js';
import type { UcpGuestSession } from './ucp-guest-session.js';
import { takeBackShare, type BeneficiaryEntry, type SaleReturn, type ShareTakenBack } from './beneficiary-book.js';
import { reverseMoneyPlatformFee, saleTotalOfFee } from './platform-fee.js';
import { payableHolders, reversePayable } from './payable-book.js';
import { bookProviderRefund } from './sale-income.js';
import { countWentBack, orderOf } from './went-back.js';
import { formatMoneyMajor } from './money.js';
import { businessDay } from '../services/finance/business-day.js';
import { updateMemoryRecord, UNCHANGED } from '../services/record-cas.js';
import { notify } from '../services/notify.js';
import { emitChange } from '../services/event-bus.js';
import { takeLock } from '../services/ephemeral-claims.js';
import { logger } from '../utils/logger.js';

/** The lock of one payment's refunds stands past the longest answer of a payment provider, and the next refund waits for it. */
const REFUND_LOCK = { standMs: 60_000, waitMs: 65_000 };

/** What one refund changed. All zero when the books held it already. */
export interface SaleBooksTakenBack {
  /** What came off the operator's fee, in micros. */
  fee: number;
  /** The accrued shares the refund made smaller or ended. */
  taken: ShareTakenBack[];
  /** The shares that stay with their beneficiary because the seller had released or paid them. */
  kept: ShareTakenBack[];
}

type OwnedShare = BeneficiaryEntry & { trackingCode: string; beneficiaryGhii: string };

/** Whether a share's code is one the bookings of `payment` give (checkout-shares.ts, session-service.ts, subscriptions.ts, hold-book.ts). */
function codeOf(payment: string, code: string): boolean {
  return code === payment || code === `sub_${payment}` || code === `hold_${payment}`
    || code.startsWith(`chk_${payment}_`) || code.startsWith(`chk_${payment}.`) || code.startsWith(`a2a_${payment}_`);
}

/**
 * Every share this seller owes out of one payment. A share booked from 2026-12-23 names its payment; an
 * earlier one is known by its code, and one split at the paid call (ext-pay-token.ts) by its order.
 */
async function sharesOf(storage: Storage, sellerGhii: string, payment: string, orderId: string | null): Promise<OwnedShare[]> {
  const rows = [
    ...await storage.listAllMemoryByKeyShape('commerce.benefit.', '', { valueContains: payment }),
    ...await storage.listAllMemoryByKeyShape('commerce.benefit.', '', { infix: payment }),
    ...(orderId ? await storage.listAllMemoryByKeyShape('commerce.benefit.chk_tok_', '', { valueContains: `checkout:${orderId}:` }) : []),
  ];
  const out = new Map<string, OwnedShare>();
  for (const r of rows) {
    const trackingCode = r.key.slice('commerce.benefit.'.length);
    for (const e of (r.value as { items?: BeneficiaryEntry[] } | null)?.items ?? []) {
      if (e.fromGhii !== sellerGhii) continue;
      const names = e.payment === payment || codeOf(payment, trackingCode)
        || (!!orderId && trackingCode.startsWith('chk_tok_') && !!e.reference?.startsWith(`checkout:${orderId}:`));
      if (names) out.set(`${r.ownerGaii}\n${trackingCode}`, { ...e, trackingCode, beneficiaryGhii: r.ownerGaii });
    }
  }
  return [...out.values()].sort((a, b) => (`${a.trackingCode}\n${a.beneficiaryGhii}` < `${b.trackingCode}\n${b.beneficiaryGhii}` ? -1 : 1));
}

/** What the books hold as the income of one payment, in micros; null when they hold none. */
async function earnedOf(storage: Storage, sellerGhii: string, payment: string): Promise<number | null> {
  const income = (await storage.listVouchers({ ownerGhii: sellerGhii, trackingCode: payment }))
    .filter(v => v.direction === 'income' && !v.reversesVoucherId).reduce((s, v) => s + v.amountMinor, 0);
  return income > 0 ? income * 10_000 : null;
}

/** Write on the seller's order and the buyer's checkout what has gone back of the sale. */
async function noteReturned(storage: Storage, order: CheckoutSessionRecord, amount: number): Promise<void> {
  const returned = { amount, at: new Date().toISOString() };
  for (const [owner, key] of [[order.sellerGhii, `commerce.order.${order.id}`], [order.buyerGhii, `commerce.session.${order.id}`]] as const) {
    await updateMemoryRecord(storage, owner, key, rec => {
      const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
      if (!cur || cur.status !== 'completed' || (cur.returned?.amount ?? 0) >= amount) return UNCHANGED;
      return { value: { ...cur, returned } as unknown as Record<string, unknown> };
    });
  }
}

/**
 * What has gone back of the payment in all, and what the payment took, in micros. `ofSale` is what is known
 * to be of the sale: the refunds the seller made here of delivered lines (went-back.ts).
 */
export interface SaleRefund { sellerGhii: string; payment: string; returned: number; charged: number; whole: boolean; ofSale?: number }

/**
 * A checkout books its sale when every line is delivered. A refund that comes before that finds nothing to
 * take back, and the payment provider reports it once, so it is written on the running session and the
 * session's last writes take it back (session-close.ts). Answers whether a running checkout of this payment
 * took the note; it is written only while the session is `completing`, and the last writes read it there.
 */
async function noteOnRunningCheckout(storage: Storage, a: SaleRefund): Promise<boolean> {
  const running = await storage.listAllMemoryByKeyShape('commerce.session.', '', { valueEquals: { field: 'status', value: 'completing' } });
  const mine = (s: CheckoutSessionRecord | null): s is CheckoutSessionRecord =>
    s?.status === 'completing' && s.sellerGhii === a.sellerGhii && s.collectedTrackingCode === a.payment;
  for (const row of running) {
    if (!mine(row.value as unknown as CheckoutSessionRecord | null)) continue;
    let noted = false;
    await updateMemoryRecord(storage, row.ownerGaii, row.key, rec => {
      const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
      noted = mine(cur);
      if (!noted || (cur!.refundReported?.payment === a.payment && cur!.refundReported.returned >= a.returned)) return UNCHANGED;
      const refundReported = { payment: a.payment, returned: a.returned, charged: a.charged, whole: a.whole };
      return { value: { ...cur, refundReported } as unknown as Record<string, unknown> };
    });
    if (noted) return true;
  }
  return noteOnGuestCheckout(storage, a);
}

/**
 * The same for a checkout of a buyer without an account (ucp-guest-checkout.ts), which is under the seller:
 * it is paid and its order is not written, or its order is written and the sale is not booked.
 */
async function noteOnGuestCheckout(storage: Storage, a: SaleRefund): Promise<boolean> {
  const running = (s: UcpGuestSession | null): boolean => s?.status === 'complete_in_progress' && s.closing?.receipt?.trackingCode === a.payment;
  // A checkout whose sale is not booked names its order, and the order was written before that name. The
  // order is read after the checkout, so one written while this refund is looked at is found too.
  const waitsToBook = async (s: UcpGuestSession | null): Promise<boolean> => {
    if (s?.status !== 'completed' || !s.toBook || !s.orderId) return false;
    const order = (await storage.getMemory(a.sellerGhii, `commerce.order.${s.orderId}`))?.value as unknown as CheckoutSessionRecord | undefined;
    return order?.receipt?.trackingCode === a.payment;
  };
  for (const [field, value] of [['status', 'complete_in_progress'], ['toBook', 'yes'], ['toBook', 'booking']] as const) {
    for (const row of await storage.listAllMemoryByKeyShape('commerce.ucp.session.', '', { valueEquals: { field, value } })) {
      if (row.ownerGaii !== a.sellerGhii) continue;
      const seen = row.value as unknown as UcpGuestSession;
      if (!running(seen) && !await waitsToBook(seen)) continue;
      let noted = false;
      await updateMemoryRecord(storage, row.ownerGaii, row.key, rec => {
        const cur = (rec?.value ?? null) as UcpGuestSession | null;
        // The order can be written since the row was read: a checkout paid with this payment stays the same one.
        noted = running(cur) || (!!cur?.toBook && cur.id === seen.id);
        if (!noted || (cur!.refundReported?.returned ?? 0) >= a.returned) return UNCHANGED;
        return { value: { ...cur, refundReported: { payment: a.payment, returned: a.returned, charged: a.charged, whole: a.whole } } as unknown as Record<string, unknown> };
      });
      if (noted) return true;
    }
  }
  return false;
}

/**
 * Take one refund out of the books of the sale `payment` paid for. `whole` says that all of the payment
 * went back. Everything is written in one transaction, and a call that changes nothing tells nobody.
 *
 * A LINE THAT WAS NOT DELIVERED GOES BACK FIRST: what went back of a payment is counted against the money
 * of its undelivered lines and then against the sale, also when the checkout could not return that money
 * itself, because the seller owes it to the buyer. A refund the seller makes of a delivered line is known
 * to be of the sale (recordAuthorRefund).
 */
export async function takeBackSaleBooks(
  storage: Storage, config: AimeatConfig, a: SaleRefund,
): Promise<SaleBooksTakenBack> {
  if (!a.payment || (!a.whole && !(a.returned > 0)) || await noteOnRunningCheckout(storage, a)) return { fee: 0, taken: [], kept: [] };
  return takeBackBooked(storage, config, a);
}

/** The same for a sale whose bookings are made, without looking for a checkout that still runs. */
export async function takeBackBooked(storage: Storage, config: AimeatConfig, a: SaleRefund): Promise<SaleBooksTakenBack> {
  const none: SaleBooksTakenBack = { fee: 0, taken: [], kept: [] };
  const order = await orderOf(storage, a.sellerGhii, a.payment);
  const shares = await sharesOf(storage, a.sellerGhii, a.payment, order?.id ?? null);
  const sale = await saleTotalOfFee(storage, a.sellerGhii, a.payment)
    ?? shares.find(s => (s.saleTotal ?? 0) > 0)?.saleTotal
    ?? (order?.receipt && order.receipt.charged > 0 ? order.receipt.charged : null)
    ?? await earnedOf(storage, a.sellerGhii, a.payment)
    ?? a.charged;
  if (!(sale > 0)) return none;
  const back: SaleReturn = { sale, returned: a.whole ? sale : Math.min(sale, Math.max(a.ofSale ?? 0, a.returned - Math.max(0, a.charged - sale))) };
  if (back.returned <= 0) return none;

  const done = await storage.transaction(async () => {
    const out: SaleBooksTakenBack = { fee: 0, taken: [], kept: [] };
    out.fee = await reverseMoneyPlatformFee(storage, { sellerGhii: a.sellerGhii, trackingCode: a.payment, back });
    for (const holder of await payableHolders(storage, a.sellerGhii)) await reversePayable(storage, holder, a.payment, back);
    for (const s of shares) {
      const change = await takeBackShare(storage, { beneficiaryGhii: s.beneficiaryGhii, trackingCode: s.trackingCode, fromGhii: a.sellerGhii, back });
      if (change?.taken) out.taken.push(change);
      if (change?.kept) out.kept.push(change);
    }
    if (order) await noteReturned(storage, order, back.returned);
    return out;
  });
  await tellSellerOfKept(storage, a.sellerGhii, a.payment, done.kept);
  if (done.fee || done.taken.length || done.kept.length) emitChange('commerce', a.sellerGhii);
  return done;
}

/**
 * A renewal whose charge an earlier run made and a later run booked (renewal-charge.ts): the provider can
 * have reported a refund of it between the two, when the books held no sale. It is asked what is left of the
 * payment once the renewal is booked. Best effort: the renewal is made, so a failure is logged.
 */
export async function takeBackEarlierRefund(
  ctx: { storage: Storage; config: AimeatConfig },
  a: { handler: PaymentHandler; seller: { ghii: string; owner: string; psp?: unknown }; payment: string; amount: number },
): Promise<void> {
  try {
    const now = await a.handler.holds?.(ctx, { trackingCode: a.payment, seller: a.seller });
    if (!now || (now.held && now.left === undefined)) return;
    await takeBackSaleBooks(ctx.storage, ctx.config, {
      sellerGhii: a.seller.ghii, payment: a.payment, returned: now.held ? Math.max(0, a.amount - now.left!) : a.amount, charged: a.amount, whole: !now.held,
    });
  } catch (err) {
    logger.error('[commerce] whether an earlier renewal charge was refunded in part is not known; its fee and shares stay whole', {
      seller: a.seller.ghii, payment: a.payment, error: String(err),
    });
  }
}

/** The one notification of a refund whose shares were released or paid before it. A test payment moved no money, so nobody settles anything. */
async function tellSellerOfKept(storage: Storage, sellerGhii: string, payment: string, all: ShareTakenBack[]): Promise<void> {
  const byParty = new Map<string, number>();
  for (const k of all) if (!k.test) byParty.set(`${k.beneficiaryGhii}\n${k.currency}`, (byParty.get(`${k.beneficiaryGhii}\n${k.currency}`) ?? 0) + k.kept);
  if (!byParty.size) return;
  const shares = [...byParty].map(([who, sum]) => {
    const [ghii, currency] = who.split('\n') as [string, string];
    return `${ghii}: ${formatMoneyMajor(sum)} ${currency}`;
  }).join(', ').slice(0, 1000);
  await notify(storage, sellerGhii, {
    type: 'refund_shares_kept',
    title: 'A payment went back to the buyer, and you had already released a share of it',
    body: `The return of the payment ${payment} does not take these shares back, because you had released or paid them: ${shares}. You and the person who got the share agree between you whether it is returned.`,
    i18n: { key: 'refund_shares_kept', vars: { payment, shares } },
    link: '/v1/profile?tab=wallet',
  });
}

/**
 * A share booked after its sale was refunded: a paid extension call splits the money when the call runs
 * (services/extension-access/ext-pay-token.ts), and the refund can come between the checkout and the call. The refund's
 * part is taken off the share that was just booked.
 */
export async function takeBackFromLateShare(
  storage: Storage, a: { sellerGhii: string; order: string; trackingCode: string; beneficiaries: string[] },
): Promise<void> {
  const order = (await storage.getMemory(a.sellerGhii, `commerce.order.${a.order}`))?.value as unknown as CheckoutSessionRecord | undefined;
  const back: SaleReturn = { sale: order?.receipt?.charged ?? 0, returned: order?.returned?.amount ?? 0 };
  if (back.sale <= 0 || back.returned <= 0) return;
  for (const beneficiaryGhii of new Set(a.beneficiaries)) {
    await takeBackShare(storage, { beneficiaryGhii, trackingCode: a.trackingCode, fromGhii: a.sellerGhii, back });
  }
}

/**
 * The books of a refund the seller made on this node (coherence C5). Their payment provider's webhook
 * reports the same refund when they have one, and finds everything done; a seller without a webhook had
 * no voucher of the refund at all. `amount` is what this refund returned. A payment can be refunded in
 * more than one part, so what has gone back in all is asked from the provider, and counted from the refunds
 * made here for a payment method that cannot say it (went-back.ts). Two refunds of one payment are booked
 * one after the other. Best effort: the money has moved, so a failure is logged.
 */
export async function recordAuthorRefund(
  storage: Storage, config: AimeatConfig,
  a: { handler: PaymentHandler; seller: { ghii: string; owner: string; psp?: unknown }; payment: string; amount: number; currency: string; what: string; test: boolean },
): Promise<void> {
  if (!a.payment) return;
  let lock: Awaited<ReturnType<typeof takeLock>> = false;
  try {
    lock = await takeLock('author-refund', `${a.seller.ghii}\n${a.payment}`, REFUND_LOCK);
    if (!lock) throw new Error('another refund of this payment is being booked');
    const order = await orderOf(storage, a.seller.ghii, a.payment);
    // The charge was the delivered lines and the ones that were not delivered.
    const charged = order?.receipt ? order.receipt.charged + (order.undelivered?.amount ?? 0) : a.amount;
    let whole = false;
    // What the provider says was refunded in all; not known, it is what this node returned itself.
    let refunds: number | undefined;
    let lost = 0;
    let answered = false;
    if (a.handler.holds) {
      try {
        const now = await a.handler.holds({ config, storage }, { trackingCode: a.payment, seller: a.seller });
        answered = true;
        whole = !now.held;
        lost = now.lost ?? 0;
        refunds = now.refunded ?? (whole ? charged : now.left === undefined ? undefined : Math.max(0, charged - now.left));
      } catch (err) {
        logger.warn('[commerce] the payment provider did not say how much of a payment has gone back; the refunds made on this node are booked', { payment: a.payment, error: String(err) });
      }
    }
    const back = await countWentBack(storage, a.seller.ghii, a.payment, { refunds, charged, ofSale: a.amount }, true);
    // The provider's answer is what the operator and the beneficiaries lose, with the refunds made here that it
    // has not counted yet, and it holds a chargeback that it has not reported. The payment's record can start
    // from the seller's own vouchers, so it says the sum only without an answer (Jouni, 2026-12-29).
    const all = answered ? Math.max(refunds ?? 0, back.ofSale) + lost : back.all;
    await takeBackSaleBooks(storage, config, {
      sellerGhii: a.seller.ghii, payment: a.payment, returned: all, charged, ofSale: back.ofSale, whole: whole || Math.round(all / 10_000) >= Math.round(charged / 10_000),
    });
    if (a.test) return;
    const returnedMinor = Math.round(back.refunds / 10_000);
    const voucher = await bookProviderRefund(storage, a.seller.ghii, {
      // One name for each refund made here: the sum of them grows with each, and the provider's total can hold two at once.
      eventId: `refund:${a.payment}:${Math.round(back.ofSale / 10_000)}`, date: await businessDay(storage, a.seller.ghii), payment: a.payment, currency: a.currency,
      source: 'checkout', returnedMinor, chargedMinor: Math.round(charged / 10_000), ours: true, what: a.what,
    });
    if (voucher) emitChange('finance', a.seller.ghii);
  } catch (err) {
    logger.error('[commerce] a refund the seller made was not booked; the seller books it by hand', {
      seller: a.seller.ghii, payment: a.payment, amount: a.amount, currency: a.currency, error: String(err),
    });
  } finally {
    if (lock) await lock.release();
  }
}
