/**
 * @file src/commerce/stripe-checkout-complete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finish an AIMEAT checkout from the Stripe webhook when the person paid on the hosted
 *   card page and never came back to the app (commerce/stripe-checkout.ts). Its own file so the
 *   webhook route does not reach into the session service, and the card page module stays free of it.
 *
 *   The delivery names the AIMEAT session and its buyer in the Stripe session's metadata, which the
 *   node itself wrote when it opened the page. The checkout must belong to the seller whose signed
 *   webhook this is, and completion then reads the payment back from Stripe (the handler's collect),
 *   so the delivery is a reason to look, never the proof. A checkout that is already complete is the
 *   normal case when the person did come back, and is answered as such.
 *
 *   What the page paid is delivered as the buyer who opened it (card-page-opener.ts): an app tool that
 *   runs an extension action runs with the buyer's token, and Stripe's notice carries none.
 *
 *   A card page the node opened for an outside buyer's purchase of a data package names that purchase
 *   (`pp_…`) instead of a checkout; it is completed by the same rule through
 *   services/exchange/party-buy.ts completePartyPurchaseFromStripe.
 *
 *   WHAT AN ANSWER MEANS TO STRIPE. An answer is the end: Stripe marks the event as delivered. So this
 *   function answers only when the payment is settled one way: it completed the purchase, the purchase
 *   was closed already, the payment went back, or the seller holds it with a record. When Stripe or the
 *   node failed, or another request is completing the same purchase, it throws CardPageNotSettled, the
 *   route answers 500, and Stripe sends the event again for up to three days (security review portion
 *   34, F-ad5de6d00f). The buyer is not here, so what happened to their payment is told to them by a
 *   notice, when they have an account.
 *
 *   A PAGE WITH NO PURCHASE. The purchase was removed before the page was paid: when this node opened
 *   the page, the payment goes back (session-card-page.ts returnOrphanPage).
 * @structure CardPageResult · completeFromStripeCheckout
 * @version-history
 *   v1.7.1 — 2026-12-25 — The buyer's notice reaches only the account that opened the checkout: one erased while
 *     the page was completed is told nothing.
 *   v1.7.0 — 2026-12-24 — The lines are delivered as the opener of the page. An app tool that runs an extension
 *     action was refunded every time the person did not come back.
 *   v1.6.0 — 2026-12-22 — A temporary failure throws, so Stripe sends the event again; a page paid for a
 *     checkout that expired, was cancelled, changed or was paid already is completed late or its
 *     payment goes back; a page whose purchase is gone goes back; the buyer is told (security review
 *     portion 34, F-ad5de6d00f, F-4a8f4b62e6).
 *   v1.5.1 — 2026-12-12 — A place purchase the seller does not hold (NOT_FOUND, PAYMENT_MISMATCH) is logged,
 *     so the operator sees a paid card page that completed nothing.
 *   v1.5.0 — 2026-12-11 — A card page opened for a place's purchase of a package (`pp_…`) completes
 *     that purchase (services/packages/sale/package-place-purchase.ts), so the place is granted when
 *     the person never comes back.
 *   v1.4.0 — 2026-12-01 — A card page opened for one product of an app (`ap_…`) completes that
 *     purchase (commerce/product-sale.ts).
 *   v1.3.0 — 2026-11-27 — A card page opened for a membership bought without an account (`gm_…`)
 *     completes that purchase (commerce/membership-guest.ts).
 *   v1.2.0 — 2026-11-03 — A party purchase's card page completes that purchase (secaudit2026nov02d
 *     round 13b, party-buy: the webhook did not complete a party purchase whose buyer never came back).
 *   v1.1.0 — 2026-10-27 — Completes only from a card page the node opened for the checkout
 *     (session.cardPages), when the checkout records them (secaudit2026oct26,
 *     commerce/stripe-checkout-complete:seller-paid-session-records-buyer-adult).
 *   v1.0.0 — 2026-10-18 — Initial (Comicland v3 A-4).
 */
import type { AimeatConfig } from '../config-types.js';
import type { Storage } from '../storage/interface.js';
import type { CheckoutSessionRecord } from './types.js';
import { getSession, completeSession } from './session-service.js';
import { STRIPE_CHECKOUT_HANDLER_ID } from './stripe-checkout.js';
import { isPartyPurchaseId, completePartyPurchaseFromStripe } from '../services/exchange/party-buy.js';
import { isGuestMembershipId, completeGuestPurchase } from './membership-guest.js';
import { isProductPurchaseId, appOfProductBuyer, completeProductPurchase } from './product-sale.js';
import { isPlacePurchaseId, completePlacePurchase } from '../services/packages/sale/package-place-purchase.js';
import { CardPageNotSettled, temporaryFailure } from './late-card-page.js';
import { deliveryTokenFor } from './card-page-opener.js';
import { PaidPageRefused, returnOrphanPage } from './session-card-page.js';
import { recordUndeliveredPayment } from './undelivered-payment.js';
import { paymentAccounts, type PaymentAccounts } from './payment-accounts.js';
import { stripeMinorToMicros } from './money.js';
import { notify } from '../services/notify.js';
import { logger } from '../utils/logger.js';

/** What came of a paid card page. `checkout_payment_returned`: the purchase could not be completed with it, and the payment was returned or is with the seller, with a record. */
export type CardPageResult = 'checkout_completed' | 'checkout_already_closed' | 'checkout_not_found' | 'checkout_not_completed' | 'checkout_payment_returned';

/** A code that says the money of this payment was dealt with, although its status is 500 or more. */
const SETTLED_CODES = new Set(['FULFILLMENT_FAILED']);

/** Whether the event has to be sent again: nothing is decided about this payment yet. */
const sendAgain = (err: unknown): boolean => temporaryFailure(err) && !SETTLED_CODES.has(String((err as { code?: unknown } | null)?.code ?? ''));

export async function completeFromStripeCheckout(
  storage: Storage, config: AimeatConfig, sellerGhii: string, object: Record<string, unknown>,
): Promise<CardPageResult> {
  const meta = (object.metadata ?? {}) as Record<string, unknown>;
  const id = String(meta.aimeat_session ?? '');
  const buyer = String(meta.aimeat_buyer ?? '');
  const cs = typeof object.id === 'string' ? object.id : '';
  const result = await completeNamed(storage, config, sellerGhii, object, { id, buyer, cs });
  if (result !== 'checkout_not_found') return result;
  // Nothing of this node matches: when the node opened the page, its payment goes back.
  try {
    return await returnOrphanPage({ config, storage }, sellerGhii, cs, { id, node: meta.aimeat_node }) ? 'checkout_payment_returned' : 'checkout_not_found';
  } catch (err) {
    logger.error('[stripe-checkout] a paid card page with no purchase could not be looked at; Stripe sends the event again', { purchase: id, seller: sellerGhii, stripeSession: cs, error: String(err) });
    throw new CardPageNotSettled(id, String((err as { code?: unknown }).code ?? 'ERROR'));
  }
}

/** The purchase the page names, completed by the function of its kind. */
async function completeNamed(
  storage: Storage, config: AimeatConfig, sellerGhii: string, object: Record<string, unknown>, a: { id: string; buyer: string; cs: string },
): Promise<CardPageResult> {
  const { id, buyer, cs } = a;
  // An outside buyer's purchase of a data package: the same completion as the buyer's own return.
  if (isPartyPurchaseId(id)) return completePartyPurchaseFromStripe({ storage, config }, sellerGhii, id, cs);
  // A membership bought without an account (commerce/membership-guest.ts), by the same rule.
  if (isGuestMembershipId(id)) {
    return byItsOwn('a paid membership purchase', { id, sellerGhii, cs }, () => completeGuestPurchase(storage, config, id, cs, { sellerGhii }));
  }
  // A place's purchase of a package (services/packages/sale/package-place-purchase.ts), by the same rule.
  if (isPlacePurchaseId(id)) {
    const r = await byItsOwn('a paid place purchase', { id, sellerGhii, cs }, () => completePlacePurchase(storage, config, id, cs, { sellerGhii }));
    // A paid card page whose purchase this seller does not hold: the operator's only trace of it.
    if (r === 'checkout_not_found') logger.warn('[stripe-checkout] a paid card page named a place purchase this seller does not hold; not completed', { purchase: id, seller: sellerGhii, stripeSession: cs });
    return r;
  }
  // One product of an app bought without an account (commerce/product-sale.ts), by the same rule.
  // The card page's `aimeat_buyer` names the app, which the node itself wrote when it opened the page.
  if (isProductPurchaseId(id)) {
    const appId = appOfProductBuyer(buyer);
    if (!appId) return 'checkout_not_found';
    return byItsOwn('a paid product purchase', { id, sellerGhii, cs }, () => completeProductPurchase(storage, config, appId, id, cs, { sellerGhii }));
  }
  return completeCheckout(storage, config, sellerGhii, object, a);
}

/** Run one kind's own completion and put its outcome in the webhook's words, or throw when the event has to come again. */
async function byItsOwn(what: string, a: { id: string; sellerGhii: string; cs: string }, complete: () => Promise<{ already: boolean }>): Promise<CardPageResult> {
  try {
    return (await complete()).already ? 'checkout_already_closed' : 'checkout_completed';
  } catch (err) {
    const code = String((err as { code?: unknown }).code ?? '');
    if (code === 'NOT_FOUND' || code === 'PAYMENT_MISMATCH') return 'checkout_not_found';
    logger.error(`[stripe-checkout] ${what} did not complete`, { purchase: a.id, seller: a.sellerGhii, code, error: String(err) });
    if (sendAgain(err)) throw new CardPageNotSettled(a.id, code || 'ERROR');
    return 'checkout_not_completed';
  }
}

/** A checkout session's card page. */
async function completeCheckout(
  storage: Storage, config: AimeatConfig, sellerGhii: string, object: Record<string, unknown>, a: { id: string; buyer: string; cs: string },
): Promise<CardPageResult> {
  const { id, buyer, cs } = a;
  const session = id && buyer ? await getSession(storage, buyer, id, config) : null;
  if (!session || !cs) return 'checkout_not_found';
  // Only a card page the node opened for this checkout completes it from the webhook. A Checkout
  // Session the seller made on its own account with the same metadata is not the buyer's payment
  // (secaudit2026oct26). A checkout whose page was opened before the node kept them has no list, and is
  // taken as before; every checkout opened since 2026-12-22 has one, empty until a page is opened
  // (F-46fb32636b).
  if (session.cardPages && !session.cardPages.includes(cs)) {
    logger.warn('[stripe-checkout] a webhook named a Stripe session the node did not open for this checkout; not completed', { session: id, seller: sellerGhii, stripeSession: cs });
    return 'checkout_not_found';
  }
  // The page's seller, who may no longer be the cart's: the buyer can move an open cart to another one.
  if ((session.cardPageSellers?.[cs] ?? session.sellerGhii) !== sellerGhii) return 'checkout_not_found';
  // The usual second delivery: the person came back, and this payment completed the checkout.
  if (session.status === 'completed' && session.receipt?.trackingCode && session.receipt.trackingCode === object.payment_intent) return 'checkout_already_closed';
  // The buyer hears of it on the account that opened this checkout, never on a later one with the same name.
  const accounts = await paymentAccounts(storage, [session.buyerGhii, sellerGhii]);
  const tellBuyer = (returned: boolean): Promise<void> => tellBuyerOf(storage, session, accounts, returned);
  try {
    // No caller for the spend questions: the person approved the payment on Stripe's page, and the card
    // page route asked an app's spend permission before opening it. The token is for the delivery only.
    await completeSession(storage, config, session, STRIPE_CHECKOUT_HANDLER_ID, cs, await deliveryTokenFor({ config, storage }, session, cs), null);
    return 'checkout_completed';
  } catch (err) {
    const code = String((err as { code?: unknown }).code ?? '');
    if (err instanceof PaidPageRefused) {
      await tellBuyer(err.outcome === 'refunded' || err.outcome === 'nothing_captured');
      return 'checkout_payment_returned';
    }
    // Another request is completing it, or returning this payment: how that ends is read at the next delivery.
    if (code === 'PAYMENT_BEING_RETURNED' || code === 'SESSION_CHANGED') throw new CardPageNotSettled(id, code);
    if (code === 'SESSION_NOT_OPEN') {
      if ((await getSession(storage, buyer, id, config))?.status === 'completing') throw new CardPageNotSettled(id, 'COMPLETING');
      return 'checkout_already_closed';
    }
    logger.error('[stripe-checkout] a paid card page did not complete its checkout', { session: id, seller: sellerGhii, code, error: String(err) });
    if (sendAgain(err)) throw new CardPageNotSettled(id, code || 'ERROR');
    if (code === 'FULFILLMENT_FAILED') {
      const now = await getSession(storage, buyer, id, config);
      await tellBuyer(!!now?.refundedTrackingCodes?.length);
    }
    // The seller removed their Stripe key after the page was opened: the node can neither read the page
    // nor return the money, and the signed event says that it was paid.
    if (code === 'PSP_NOT_CONFIGURED' && object.payment_status === 'paid') {
      await recordUndeliveredPayment({ config, storage, accounts }, {
        session, trackingCode: typeof object.payment_intent === 'string' ? object.payment_intent : cs, rail: STRIPE_CHECKOUT_HANDLER_ID,
        refund: { outcome: 'failed', detail: 'The seller has no Stripe key on this server now.' },
        reason: 'The card page was paid after the seller removed their Stripe key.',
        ...(typeof object.amount_total === 'number' ? { amount: stripeMinorToMicros(object.amount_total) } : {}),
      });
      await tellBuyer(false);
      return 'checkout_payment_returned';
    }
    return 'checkout_not_completed';
  }
}

/** Tell a buyer who did not come back what happened to the payment they made on the card page. */
async function tellBuyerOf(storage: Storage, session: CheckoutSessionRecord, accounts: PaymentAccounts, returned: boolean): Promise<void> {
  const link = `/v1/profile?tab=wallet&checkout=${encodeURIComponent(session.id)}`;
  const since = accounts.noticeFor(session.buyerGhii);
  // notify() is best-effort and never throws.
  await notify(storage, session.buyerGhii, returned ? {
    ...since, type: 'payment_returned', link,
    title: 'Your card payment was refunded',
    body: `The purchase could not be completed with the payment you made on the card page, so it was refunded. Checkout reference: ${session.id}.`,
    i18n: { key: 'payment_returned_buyer', vars: { session: session.id } },
  } : {
    ...since, type: 'payment_returned', link,
    title: 'Your card payment did not complete the purchase',
    body: `The purchase could not be completed and the payment did not go back to you yet. The seller has a record of it. Contact the seller and give them the checkout reference ${session.id}.`,
    i18n: { key: 'payment_not_returned_buyer', vars: { session: session.id } },
  });
}
