/**
 * @file src/commerce/late-card-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a purchase past its expiry still completes: the one rule every purchase that is
 *   paid on Stripe's card page follows (a data package party purchase, an app membership or product
 *   bought without an account, a place's package purchase).
 *
 *   THE RULE (party-buy.ts, secaudit2026nov02d round 13b). A card page is paid on Stripe before the
 *   completion is called, so its payment is read back before the purchase counts as expired: a person
 *   who paid while the page was open and comes back (or whose webhook arrives) after the purchase's
 *   expiry is delivered. A rail that pays at the collect (the test money rail) is refused as expired
 *   before anything is paid. When the late collect fails with a refusal (a status under 500: not paid,
 *   another payment), the purchase answers as expired; a failure on the provider's side keeps its own
 *   answer, so the person tries again. The three copies written after the party purchase refused a paid
 *   page as expired before the collect, so the money stayed with the seller with nothing delivered and
 *   no record (secaudit portion 28, F-a8df76e4cb and coherence C1).
 *
 *   HOW LONG AN OPEN PURCHASE IS KEPT. Stripe retries a webhook for up to three days, so an open
 *   purchase with a card page is swept three days after its expiry, not at it.
 *
 *   A PAID PAGE FOR A PURCHASE THAT WILL NOT BE CARRIED OUT (refuseAfterPaidPage). A completion that
 *   refuses after the page was paid (the price changed, the role is no longer sold) reads the page's
 *   payment back first: paid, the purchase is marked failed on its version (so a second return refunds
 *   nothing again), the payment goes back (refundCollected), or the seller holds it as undelivered
 *   (recordUndeliveredPayment), and the refusal is answered with what happened to the money. A page
 *   not paid, or another rail, answers the refusal as it is. A page Stripe does not answer about is
 *   neither: that error is thrown, and the next try asks again.
 *
 *   A CHECKOUT SESSION follows the same rule through commerce/session-card-page.ts, because it can hold
 *   several pages and stay open after one of them was refunded.
 * @structure LATE_CARD_PAGE_MS · latePurchase() · temporaryFailure() · CardPageNotSettled ·
 *   expiredAfterCollect() · openPurchaseStale() · PaidPageRefusal · refuseAfterPaidPage()
 * @usage
 *   const late = latePurchase(p.expiresAt, handlerId); if (late.refuse) throw EXPIRED;
 *   try { collected = await handler.collect(...) } catch (err) { if (expiredAfterCollect(late, err)) throw EXPIRED; throw err; }
 *   if (priceChanged) await refuseAfterPaidPage(ctx, { purchase, instrument, buyerRef, seller, refusal, claim, note, log });
 * @version-history
 *   2026-12-25 — refuseAfterPaidPage: a purchase whose record or seller was erased while the page was read
 *     returns its payment, or the operator is told; it was answered as a refusal with the money kept.
 *   2026-12-22 — temporaryFailure: an error with no status, or a status of 500 or more, is never a refusal,
 *     in expiredAfterCollect and in refuseAfterPaidPage (security review portion 34, F-c03d392a61, F-ad5de6d00f).
 *   2026-12-17 — refuseAfterPaidPage: the place purchase's refund of a paid page it refuses, as one step
 *     the guest membership uses too (secaudit portion 28, F-a8df76e4cb, C1).
 *   v1.0.0 — 2026-12-17 — Initial: party-buy.ts's rule as one function, used by the guest membership,
 *     the app product and the place's package purchase too (secaudit portion 28, F-a8df76e4cb, C1).
 */
import type { CheckoutSessionRecord, PaymentContext } from './types.js';
import { CommerceError } from './errors.js';
import { getPaymentHandler } from './payment-handlers.js';
import { STRIPE_CHECKOUT_HANDLER_ID } from './stripe-checkout.js';
import { refundCollected, recordUndeliveredPayment, refundSentence, returnPaymentWithNoSale } from './undelivered-payment.js';
import { paymentAccounts } from './payment-accounts.js';
import { logger } from '../utils/logger.js';

/** How long past its expiry an open purchase with a card page is kept: Stripe's webhook retry window. */
export const LATE_CARD_PAGE_MS = 3 * 86_400_000;

/** Whether the purchase is past its expiry, and whether that refuses it before the collect. */
export interface LateCheck { late: boolean; refuse: boolean }

/** A purchase paid with `handlerId` and open until `expiresAt`, asked to complete at `now`. */
export function latePurchase(expiresAt: string, handlerId: string, now = Date.now()): LateCheck {
  const late = Date.parse(expiresAt) <= now;
  return { late, refuse: late && handlerId !== STRIPE_CHECKOUT_HANDLER_ID };
}

/**
 * Whether an error says nothing about the purchase: a status of 500 or more, or no status at all (a
 * timeout, a storage fault). A later try can succeed, so it is never answered as a refusal, and a
 * webhook that meets it asks Stripe to send the event again (stripe-checkout-complete.ts).
 */
export function temporaryFailure(err: unknown): boolean {
  const e = err as { statusCode?: unknown; status?: unknown } | null;
  const status = typeof e?.statusCode === 'number' ? e.statusCode : typeof e?.status === 'number' ? e.status : 500;
  return status >= 500;
}

/**
 * A paid card page the webhook could not settle now: the provider did not answer, the node failed, or
 * another request is completing the same purchase. The webhook route answers 500, and Stripe sends the
 * event again for up to three days (F-ad5de6d00f). An answer of 200 ended the tries.
 */
export class CardPageNotSettled extends Error {
  constructor(public purchase: string, public why: string) {
    super(`The paid card page of ${purchase} is not settled yet (${why}); Stripe sends the event again.`);
  }
}

/** Whether a collect that threw on a late purchase answers as expired: a refusal, not a provider failure. */
export function expiredAfterCollect(check: LateCheck, err: unknown): boolean {
  return check.late && !temporaryFailure(err);
}

/** Whether a sweep removes an open purchase: past its expiry, and past the retry window when it has a card page. */
export function openPurchaseStale(expiresAt: string, cardPages: readonly unknown[] | undefined, now = Date.now()): boolean {
  return Date.parse(expiresAt) + (cardPages?.length ? LATE_CARD_PAGE_MS : 0) < now;
}

/** A purchase a completion refuses, asked with `instrument`, and how its record is marked. */
export interface PaidPageRefusal {
  /** The purchase: its id (the collect's reference and the undelivered record's key), its price, its card pages. */
  purchase: { id: string; amount: number; currency: string; title: string; cardPages: readonly string[] };
  instrument: unknown;
  /** Who paid, as the collect names the buyer (`guest:<id>`, `place:<node>`). */
  buyerRef: string;
  seller: { ghii: string; owner: string; psp?: unknown };
  refusal: CommerceError;
  /**
   * Marks the purchase failed on its version with the payment's reference; false when it was no longer open,
   * 'gone' when the purchase record does not exist any more. Storage calls only: it runs in the seller's hold.
   */
  claim: (trackingCode: string) => Promise<boolean | 'gone'>;
  /** Writes on the purchase what happened to the money. */
  note: (failure: string) => Promise<void>;
  /** The module name the warning is logged under. */
  log: string;
}

/**
 * A purchase that will not be carried out, asked with one of its card pages: when that page was paid,
 * the payment goes back, or the seller holds it as undelivered, and the purchase is marked failed.
 * Throws the refusal's code and status, with what happened to the money; a page not paid (or a rail
 * that pays only at completion) throws the refusal as it is.
 */
export async function refuseAfterPaidPage(given: PaymentContext, a: PaidPageRefusal): Promise<never> {
  const { purchase: p, refusal } = a;
  if (!(typeof a.instrument === 'string' && p.cardPages.includes(a.instrument))) throw refusal;
  const handler = getPaymentHandler(STRIPE_CHECKOUT_HANDLER_ID);
  if (!handler) throw refusal;
  const accounts = given.accounts ?? await paymentAccounts(given.storage, [a.seller.ghii]);
  const ctx: PaymentContext = { ...given, accounts };
  let trackingCode: string;
  try {
    trackingCode = (await handler.collect(ctx, {
      buyerGhii: a.buyerRef, amount: p.amount, currency: p.currency, reference: p.id, fee: 0, instrument: a.instrument, seller: a.seller,
    })).trackingCode;
  } catch (err) {
    // Stripe did not say whether the page was paid: the person, or the webhook, tries again. Answered as
    // the refusal, a paid page was dropped with no refund and no record (F-c03d392a61).
    if (temporaryFailure(err)) throw err;
    throw refusal;
  }
  const session = { id: p.id, buyerGhii: a.buyerRef, sellerGhii: a.seller.ghii, total: p.amount, currency: p.currency, items: [{ title: p.title }] } as unknown as CheckoutSessionRecord;
  const reason = `${refusal.code}: ${refusal.message}`;
  // One return refunds: the purchase is claimed on its version first.
  const claimed = await accounts.claim([a.seller.ghii], () => a.claim(trackingCode));
  // The purchase record, or the seller, went away while the page was read: there is nothing to mark.
  if (claimed === 'gone') {
    const { refund, sellerGone } = await returnPaymentWithNoSale(ctx, { session, handler, trackingCode, buyerGhii: a.buyerRef, seller: a.seller, reason });
    throw new CommerceError(refusal.code, refusal.statusCode, `${refusal.message} ${refundSentence(refund, p.id, { sellerGone })}`);
  }
  if (!claimed) throw refusal;
  const refund = await refundCollected(ctx, handler, { buyerGhii: a.buyerRef, amount: p.amount, trackingCode, seller: a.seller });
  const returned = refund.outcome === 'refunded' || refund.outcome === 'nothing_captured';
  const sellerGone = !returned
    && (await recordUndeliveredPayment(ctx, { session, trackingCode, rail: handler.id, refund, reason })).sellerGone;
  const failure = sellerGone
    ? `${refusal.message} ${refundSentence(refund, p.id, { sellerGone })}`
    : `${refusal.message} The card payment ${returned ? 'was refunded' : 'was taken and not returned, and the seller was told to refund it'}.`;
  await a.note(failure);
  logger.warn(`${a.log}: a paid card page came back for a purchase that will not be carried out`, { purchase: p.id, code: refusal.code, refund: refund.outcome });
  throw new CommerceError(refusal.code, refusal.statusCode, failure);
}
