/**
 * @file src/commerce/refund-ends.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a payment that went back to the buyer ends, for every kind of sale. Two Stripe events
 *   say so (routes/commerce-webhooks.ts): `charge.refunded` with `refunded: true`, and
 *   `charge.dispute.closed` with status `lost`, a chargeback the bank decided for the buyer, whatever part
 *   of the payment it was about. What ends: a package sold to an
 *   account, a package for a place or a buyer's node, a package sold with a claim code, a membership or
 *   a plan, one product of an app, a data package a buyer without an account bought, what a captured
 *   hold booked, the undelivered tasks of an order (order-refund.ts), and a priced data space agreement
 *   (services/dataspace/sale-refund.ts). Each kind keeps its own record of the payment and ends only what
 *   names it, among this seller's sales. Work that was delivered stays with the buyer.
 *
 *   ONE FAILURE DOES NOT KEEP THE OTHERS. Each kind is tried, what failed is answered by name, and the
 *   caller lets the payment provider report the refund again. An end that was made is not made twice.
 * @structure RefundDeps · RefundEnds · endWhatWasPaid
 * @usage const r = await endWhatWasPaid({ storage, config, peers, endAgreements }, sellerGhii, 'pi_…', ['pi_…', 'ch_…']);
 * @version-history
 *   v1.3.0 — 2026-12-24 — The undelivered tasks of an order and a data space agreement end too (Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-23 — A lost chargeback ends the same (wish-a-lost-chargeback-ends-the-right-the-payment-bought).
 *   v1.1.0 — 2026-12-23 — A captured hold (security review portion 43, F-9bea51658d).
 *   v1.0.0 — 2026-12-22 — Initial: extracted from routes/commerce-webhooks.ts, with the data package of a
 *     buyer without an account added (security review portion 34, F-0554a40a5a, coherence C3).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { refundByTrackingCode } from '../services/packages/sale/package-account-sale.js';
import { endPlaceSaleByCharge } from '../services/packages/sale/package-place-refund.js';
import { endPartyPurchasesByCharge } from '../services/exchange/party-refund.js';
import { endMembershipsByCharge, type WentBackBy } from './membership-end.js';
import { endProductPurchasesByCharge } from './product-sale.js';
import { endHoldByCharge } from './hold-book.js';
import { endOrderTasks } from './order-refund.js';
import { logger } from '../utils/logger.js';

export interface RefundEnds {
  /** The webhook's word for the first kind that ended, and every end in words; empty when nothing ended. */
  action: string;
  detail: string;
  /** The kinds that could not be ended now, each with its reason. */
  failed: string[];
}

/**
 * `peers` revokes a place's package at another server. `endAgreements` is services/dataspace/sale-refund.ts
 * endAgreementsByCharge: a data space agreement books its sale through the checkout's own module, so importing it
 * here would be an import cycle. A caller whose payment cannot be of that kind answers 0.
 */
export interface RefundDeps {
  storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo>;
  endAgreements: (sellerGhii: string, refs: readonly string[]) => Promise<number>;
}

/** `payment` is the PaymentIntent; `refs` every id the report names the payment by; `via` how the money went back, for an app's audit log. */
export async function endWhatWasPaid(
  deps: RefundDeps, sellerGhii: string, payment: string | null, refs: string[],
  via: WentBackBy = 'refund',
): Promise<RefundEnds> {
  const { storage, config } = deps;
  // `quiet`: the end is not in the answer's words; the buyer and the seller see it on the package itself.
  const kinds: Array<{ action: string; words: string; quiet?: boolean; end: () => Promise<string | number | null> }> = [
    { action: 'package_sale_refunded', words: 'package sale ended', quiet: true, end: async () => (payment ? refundByTrackingCode(storage, config, sellerGhii, payment) : null) },
    { action: 'place_purchase_refunded', words: 'place purchase ended', end: async () => (payment ? endPlaceSaleByCharge(deps, sellerGhii, payment) : null) },
    { action: 'membership_refunded', words: 'memberships ended', end: () => endMembershipsByCharge(storage, config, sellerGhii, refs, via) },
    { action: 'product_purchase_refunded', words: 'product purchases ended', end: () => endProductPurchasesByCharge(storage, sellerGhii, refs) },
    { action: 'party_purchase_refunded', words: 'data package purchases ended', end: () => endPartyPurchasesByCharge(storage, config, sellerGhii, refs) },
    { action: 'hold_refunded', words: 'captured hold taken back', end: async () => (payment ? endHoldByCharge(storage, sellerGhii, payment) : null) },
    { action: 'order_refunded', words: 'undelivered order tasks ended', end: async () => (payment ? endOrderTasks(storage, sellerGhii, payment, via) : null) },
    { action: 'agreement_refunded', words: 'data space agreements ended', end: () => deps.endAgreements(sellerGhii, refs) },
  ];
  const out: RefundEnds = { action: 'ignored', detail: '', failed: [] };
  for (const k of kinds) {
    try {
      const ended = await k.end();
      if (!ended) continue;
      if (out.action === 'ignored') out.action = k.action;
      if (!k.quiet) out.detail += `${out.detail ? '; ' : ''}${k.words}: ${ended}`;
    } catch (err) {
      out.failed.push(`${k.words}: ${err instanceof Error ? err.message : String(err)}`);
      logger.error('refund-ends: a refunded purchase could not be ended; the payment provider reports it again', { seller: sellerGhii, payment, kind: k.action, error: String(err) });
    }
  }
  return out;
}
