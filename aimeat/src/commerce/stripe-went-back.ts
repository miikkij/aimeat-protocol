/**
 * @file src/commerce/stripe-went-back.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Asks Stripe what of one payment went back to the buyer, before a webhook report of a refund
 *   or of a lost chargeback changes anything for the operator, the beneficiaries or the buyer
 *   (routes/commerce-webhooks.ts). The seller chooses the webhook's signing secret, so a signature says
 *   that the sender knows it, and the amounts come from Stripe itself (Jouni, 2026-12-29).
 *
 *   THREE ANSWERS. Stripe says what went back, and the caller uses those amounts, also when they are zero.
 *   Stripe cannot be asked about this payment, and the caller goes by the report: there is no key here,
 *   Stripe refuses the key, the account of the key has no such payment (the seller changed accounts), or the
 *   payment is not one of Stripe's. Stripe does not answer: this throws, and the caller lets Stripe send the
 *   report again.
 * @structure StripeWentBack · stripeWentBack
 * @usage const says = await stripeWentBack(config, storage, { ghii, owner, psp }, 'pi_…'); // null: go by the report
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, C-4).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { openPspSecret } from './psp-secrets.js';
import { StripeAnswerError, stripePaymentHandler } from './stripe-handler.js';
import { logger } from '../utils/logger.js';

/** What went back of a payment, as Stripe says it now, in micros. */
export interface StripeWentBack {
  refunded: number;
  /** What the disputes the seller lost took. */
  lost: number;
  /** All of the payment went back. */
  whole: boolean;
}

/** Stripe answered, and the answer is that this key cannot read the payment. A 409 and a 429 ask to come again. */
const cannotBeAsked = (err: unknown): err is StripeAnswerError =>
  err instanceof StripeAnswerError && err.httpStatus >= 400 && err.httpStatus < 500 && err.httpStatus !== 409 && err.httpStatus !== 429;

export async function stripeWentBack(
  config: AimeatConfig, storage: Storage, seller: { ghii: string; owner: string; psp?: unknown }, payment: string | null,
): Promise<StripeWentBack | null> {
  // Every PaymentIntent is named like this; a payment of another kind (an invoice, x402) is not in Stripe.
  if (!payment?.startsWith('pi_') || !openPspSecret(config, (seller.psp as { secretKey?: unknown } | undefined)?.secretKey)) return null;
  try {
    const now = await stripePaymentHandler(config).holds!({ config, storage }, { trackingCode: payment, seller });
    const refunded = now.refunded ?? 0;
    const lost = now.lost ?? 0;
    // A payment that was never taken is not held either, and nothing of it went back.
    return { refunded, lost, whole: !now.held && refunded + lost > 0 };
  } catch (err) {
    if (!cannotBeAsked(err)) throw err;
    logger.warn('[commerce] Stripe does not show this payment with the seller\'s key; the webhook report is used as it is', {
      seller: seller.ghii, payment, status: err.httpStatus,
    });
    return null;
  }
}
