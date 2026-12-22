/**
 * @file src/commerce/collect-payment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Collect a payment for a purchase whose earlier payment may exist: the one path every
 *   purchase that is charged through handler.collect uses, so an unknown outcome is never read as
 *   "not paid" (security review portion 34, F-8e15f49456, F-8cb5cbeb36).
 *
 *   THE FIRST TIME, collectPayment is handler.collect. When the provider does not say what came of the
 *   charge, the handler throws PossiblePaymentError with `pending`: what to send again. The caller keeps
 *   that on its own purchase record (the checkout session's `pendingPayment`), records the possible
 *   payment for the seller (possible-payment.ts recordPossiblePaymentOf) and tells the buyer.
 *
 *   THE NEXT TIME, the caller passes what it kept. The same charge is asked about first, with the same
 *   idempotency key, before the buyer's new payment is looked at:
 *     - it was made, in this amount: it is the payment, and nothing else is charged;
 *     - it was made, and the purchase costs something else now: it goes back (or is kept as undelivered),
 *       and the buyer's new payment is collected;
 *     - it was not made (the provider refused it): the buyer's new payment is collected;
 *     - the provider still does not say: PossiblePaymentError again, and nothing new is charged.
 *   Stripe forgets an idempotency key after 24 hours. A pending payment older than 23 hours is not
 *   asked about, because the question would be a new charge; its record stays with the seller.
 * @structure CollectArgs · Collected · collectPayment
 * @usage
 *   try { paid = await collectPayment(ctx, handler, args, { pending: record.pendingPayment, session }); }
 *   catch (err) { if (err instanceof PossiblePaymentError) { keep err.pending; await recordPossiblePaymentOf(ctx, session, handler.id, err); } throw err; }
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-8e15f49456).
 */
import type { CheckoutSessionRecord, PaymentContext, PaymentHandler, PendingPayment, SavedPayment } from './types.js';
import { getPaymentHandler } from './payment-handlers.js';
import { PossiblePaymentError, resolvePossiblePayment } from './possible-payment.js';
import { refundCollected, recordUndeliveredPayment } from './undelivered-payment.js';
import { logger } from '../utils/logger.js';

export type CollectArgs = Parameters<PaymentHandler['collect']>[1];

/** A collected payment and the handler that took it. */
export interface Collected { trackingCode: string; saved?: SavedPayment; handler: PaymentHandler }

/** How long a pending payment can be asked about: under the 24 hours Stripe keeps an idempotency key. */
const ASK_WINDOW_MS = 23 * 3_600_000;

/** A definite "this was not charged": a refusal of the provider, not a missing key or an error on its side. */
function refused(err: unknown): boolean {
  const e = err as { statusCode?: unknown; code?: unknown } | null;
  return typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500 && e.code !== 'PSP_NOT_CONFIGURED';
}

/**
 * Collect with `args`, after the pending payment of an earlier try was asked about. `session` is the
 * purchase as its records name it: its id, its buyer, its seller, its lines. `prepaid` says that the
 * buyer's new payment is made already (a card page), so the earlier one goes back and the new one is
 * taken. The answer names the handler that took the payment, which a payout and a refund go through:
 * it is the earlier one's when the earlier payment is the payment.
 */
export async function collectPayment(
  ctx: PaymentContext, handler: PaymentHandler, args: CollectArgs,
  opts: { pending?: PendingPayment; session: CheckoutSessionRecord; prepaid?: boolean },
): Promise<Collected> {
  const { pending, session } = opts;
  const collect = async (a: CollectArgs): Promise<Collected> => ({ ...await handler.collect(ctx, a), handler });
  if (!pending || Date.now() - Date.parse(pending.at) > ASK_WINDOW_MS) return collect(args);
  const asked = getPaymentHandler(pending.handler);
  if (!asked) return collect(args);
  let made: { trackingCode: string; saved?: SavedPayment } | null = null;
  try {
    made = await asked.collect(ctx, {
      ...args, instrument: pending.instrument, amount: pending.amount, currency: pending.currency,
      attempt: pending.attempt, saveForLater: pending.saveForLater,
    });
  } catch (err) {
    if (err instanceof PossiblePaymentError || !refused(err)) throw err;
  }
  // The repeated request answers as it did the first time, also when the seller refunded the payment
  // after they were told about it. So the payment itself is asked whether it is still held.
  const held = made ? await (asked.stillHeld?.(ctx, { trackingCode: made.trackingCode, seller: args.seller }) ?? Promise.resolve(true)) : false;
  await resolvePossiblePayment(ctx.storage, session.sellerGhii, args.reference, pending.chargeKey,
    made ? { charged: true, trackingCode: made.trackingCode } : { charged: false });
  if (!made) return collect(args);
  // A number no earlier try used, so the next charge has a key of its own.
  const next: CollectArgs = { ...args, attempt: Date.now() };
  if (!held) return collect(next);
  if (!opts.prepaid && pending.amount === args.amount && pending.currency === args.currency) return { ...made, handler: asked };

  // The purchase changed after that charge, or is paid already: the money goes back before anything
  // else is charged.
  const refund = await refundCollected(ctx, asked, {
    buyerGhii: args.buyerGhii, amount: pending.amount, trackingCode: made.trackingCode, seller: args.seller, refundKey: `${made.trackingCode}-changed`,
  });
  if (refund.outcome !== 'refunded' && refund.outcome !== 'nothing_captured') {
    await recordUndeliveredPayment(ctx, {
      session, trackingCode: made.trackingCode, rail: asked.id, refund, amount: pending.amount,
      reason: 'The purchase was changed after this payment, whose outcome was not known at the time.',
    });
  }
  logger.warn('[commerce] an earlier payment of a changed purchase was found and returned', { reference: args.reference, trackingCode: made.trackingCode, refund: refund.outcome });
  return collect(next);
}
