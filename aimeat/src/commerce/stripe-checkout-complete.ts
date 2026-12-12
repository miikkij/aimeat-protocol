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
 *   A card page the node opened for an outside buyer's purchase of a data package names that purchase
 *   (`pp_…`) instead of a checkout; it is completed by the same rule through
 *   services/exchange/party-buy.ts completePartyPurchaseFromStripe.
 * @structure completeFromStripeCheckout
 * @version-history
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
import { getSession, completeSession } from './session-service.js';
import { STRIPE_CHECKOUT_HANDLER_ID } from './stripe-checkout.js';
import { isPartyPurchaseId, completePartyPurchaseFromStripe } from '../services/exchange/party-buy.js';
import { isGuestMembershipId, completeGuestPurchase } from './membership-guest.js';
import { isProductPurchaseId, appOfProductBuyer, completeProductPurchase } from './product-sale.js';
import { isPlacePurchaseId, completePlacePurchase } from '../services/packages/sale/package-place-purchase.js';
import { logger } from '../utils/logger.js';

export async function completeFromStripeCheckout(
  storage: Storage, config: AimeatConfig, sellerGhii: string, object: Record<string, unknown>,
): Promise<'checkout_completed' | 'checkout_already_closed' | 'checkout_not_found' | 'checkout_not_completed'> {
  const meta = (object.metadata ?? {}) as Record<string, unknown>;
  const id = String(meta.aimeat_session ?? '');
  const buyer = String(meta.aimeat_buyer ?? '');
  const cs = typeof object.id === 'string' ? object.id : '';
  // An outside buyer's purchase of a data package: the same completion as the buyer's own return.
  if (isPartyPurchaseId(id)) return completePartyPurchaseFromStripe({ storage, config }, sellerGhii, id, cs);
  // A membership bought without an account (commerce/membership-guest.ts), by the same rule.
  if (isGuestMembershipId(id)) {
    try {
      const r = await completeGuestPurchase(storage, config, id, cs, { sellerGhii });
      return r.already ? 'checkout_already_closed' : 'checkout_completed';
    } catch (err) {
      const code = String((err as { code?: unknown }).code ?? '');
      if (code === 'NOT_FOUND' || code === 'PAYMENT_MISMATCH') return 'checkout_not_found';
      logger.error('[stripe-checkout] a paid membership purchase did not complete', { purchase: id, seller: sellerGhii, code, error: String(err) });
      return 'checkout_not_completed';
    }
  }
  // A place's purchase of a package (services/packages/sale/package-place-purchase.ts), by the same rule.
  if (isPlacePurchaseId(id)) {
    try {
      const r = await completePlacePurchase(storage, config, id, cs, { sellerGhii });
      return r.already ? 'checkout_already_closed' : 'checkout_completed';
    } catch (err) {
      const code = String((err as { code?: unknown }).code ?? '');
      if (code === 'NOT_FOUND' || code === 'PAYMENT_MISMATCH') {
        // A paid card page whose purchase this seller does not hold: the operator's only trace of it.
        logger.warn('[stripe-checkout] a paid card page named a place purchase this seller does not hold; not completed', { purchase: id, seller: sellerGhii, code, stripeSession: cs });
        return 'checkout_not_found';
      }
      logger.error('[stripe-checkout] a paid place purchase did not complete', { purchase: id, seller: sellerGhii, code, error: String(err) });
      return 'checkout_not_completed';
    }
  }
  // One product of an app bought without an account (commerce/product-sale.ts), by the same rule.
  // The card page's `aimeat_buyer` names the app, which the node itself wrote when it opened the page.
  if (isProductPurchaseId(id)) {
    const appId = appOfProductBuyer(buyer);
    if (!appId) return 'checkout_not_found';
    try {
      const r = await completeProductPurchase(storage, config, appId, id, cs, { sellerGhii });
      return r.already ? 'checkout_already_closed' : 'checkout_completed';
    } catch (err) {
      const code = String((err as { code?: unknown }).code ?? '');
      if (code === 'NOT_FOUND' || code === 'PAYMENT_MISMATCH') return 'checkout_not_found';
      logger.error('[stripe-checkout] a paid product purchase did not complete', { purchase: id, seller: sellerGhii, code, error: String(err) });
      return 'checkout_not_completed';
    }
  }
  const session = id && buyer ? await getSession(storage, buyer, id, config) : null;
  if (!session || session.sellerGhii !== sellerGhii || !cs) return 'checkout_not_found';
  if (session.status !== 'open') return 'checkout_already_closed';
  // Only a card page the node opened for this checkout completes it from the webhook. A Checkout
  // Session the seller made on its own account with the same metadata is not the buyer's payment
  // (secaudit2026oct26). A checkout whose page was opened before the node kept them is taken as before.
  if (session.cardPages && !session.cardPages.includes(cs)) {
    logger.warn('[stripe-checkout] a webhook named a Stripe session the node did not open for this checkout; not completed', { session: id, seller: sellerGhii, stripeSession: cs });
    return 'checkout_not_found';
  }
  try {
    // No caller: the person approved the payment on Stripe's page, and the card page route asked an
    // app's spend permission before opening it.
    await completeSession(storage, config, session, STRIPE_CHECKOUT_HANDLER_ID, cs, '', null);
    return 'checkout_completed';
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code === 'SESSION_NOT_OPEN') return 'checkout_already_closed';
    logger.error('[stripe-checkout] a paid card page did not complete its checkout', { session: id, seller: sellerGhii, code: String(code ?? ''), error: String(err) });
    return 'checkout_not_completed';
  }
}
