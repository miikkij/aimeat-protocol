/**
 * @file src/commerce/payment-reversal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment that went back to the buyer ends every right it bought from this seller. Two
 *   Stripe events say so, and both take this one path (routes/commerce-webhooks.ts): `charge.refunded`
 *   with `refunded: true`, and `charge.dispute.closed` with status `lost`, a chargeback the bank decided
 *   for the buyer, whatever part of the payment it was about. Until 2026-12-23 a lost chargeback ended nothing, so the
 *   buyer had the money and the access both.
 *
 *   What ends: a package sold to an account, a node's package purchase or renewal with its grant, an app
 *   membership or an extension plan's subscription, and one product of an app bought without an account.
 *   Each function reads only this seller's sales and does nothing the second time.
 *
 *   A payment the seller holds because its delivery failed keeps its record (undelivered-payment.ts):
 *   Stripe goes on saying that the charge is disputed, and a disputed payment is never used for a
 *   purchase (collect-payment.ts askHeld).
 * @structure ReversedPayment · endRightsOfPayment
 * @usage const ended = await endRightsOfPayment({ storage, config, peers }, sellerGhii, { intentId, refs, via: 'chargeback' });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, moved from routes/commerce-webhooks.ts and called for a lost chargeback
 *     too (wish-a-lost-chargeback-ends-the-right-the-payment-bought).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { refundByTrackingCode } from '../services/packages/sale/package-account-sale.js';
import { endPlaceSaleByCharge } from '../services/packages/sale/package-place-refund.js';
import { endMembershipsByCharge } from './membership-end.js';
import { endProductPurchasesByCharge } from './product-sale.js';

export interface ReversedPayment {
  /** Stripe's PaymentIntent, which a sale on this node keeps as its tracking code. */
  intentId: string | null;
  /** Every reference the event gives for the payment: the intent, the charge, the invoice. */
  refs: string[];
  /** How the money went back, for the app's audit log. */
  via: 'refund' | 'chargeback';
}

/** What ended: the kind of right the webhook's answer names first, and one line for each. */
export interface EndedRights { place: string | null; memberships: number; products: number; detail: string }

/** End every right the payment bought among `sellerGhii`'s sales. */
export async function endRightsOfPayment(
  deps: { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> }, sellerGhii: string, paid: ReversedPayment,
): Promise<EndedRights> {
  const { storage, config } = deps;
  // A package this seller sells to accounts (services/packages/sale/package-account-sale.ts).
  if (paid.intentId) await refundByTrackingCode(storage, config, sellerGhii, paid.intentId);
  // A node's payment for a package: its grant and its automatic renewal (package-place-refund.ts).
  const place = paid.intentId ? await endPlaceSaleByCharge(deps, sellerGhii, paid.intentId) : null;
  // A membership or a plan, bought on this node's checkout or on the seller's own Stripe (membership-end.ts).
  const memberships = await endMembershipsByCharge(storage, config, sellerGhii, paid.refs, paid.via);
  // One product of an app bought without an account (product-sale.ts).
  const products = await endProductPurchasesByCharge(storage, sellerGhii, paid.refs);
  const detail = [
    place ? `place purchase ended: ${place}` : '',
    memberships ? `memberships ended: ${memberships}` : '',
    products ? `product purchases ended: ${products}` : '',
  ].filter(Boolean).join('; ');
  return { place, memberships, products, detail };
}
