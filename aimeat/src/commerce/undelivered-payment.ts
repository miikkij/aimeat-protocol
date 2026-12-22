/**
 * @file src/commerce/undelivered-payment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What happens when a checkout collected the money and then could not deliver.
 *
 *   The session service asks the payment handler to refund (`refundCollected`), words the buyer's
 *   message from what the handler answered (`refundSentence`), and, for every payment that was taken
 *   and NOT returned, keeps a durable record and tells the people who can act on it
 *   (`recordUndeliveredPayment`). Before this, the buyer was always told "Payment refunded": the x402
 *   refund cannot reverse an onchain transfer and a failed Stripe refund was only logged, so the
 *   sentence was false on both rails and nothing tied the payment to the failed delivery.
 *
 *   The record lives under the SELLER's account, because the seller holds the money and is the one
 *   who can send it back: `commerce.undelivered.{sessionId}`, one record for each payment that failed
 *   (a rare event, so the key budget is not at risk). A second payment of the same checkout is stored
 *   beside the first (payment-record.ts). `commerce.` is a reserved prefix (utils/reserved-keys.ts): the
 *   seller in person can change the record, and an app or an agent only with the permissions for the
 *   owner's reserved records. The operator gets a node message of kind `system-fault`, and the seller a
 *   notification. The record carries `status: 'open'`. The seller sets it to `returned` when they sent
 *   the money back on a rail the node cannot ask; a card payment is returned at Stripe, whose answer
 *   decides (recordSaysReturned, commerce/collect-payment.ts).
 *   When a later try delivers the order with the same payment, settleUndeliveredPayment closes the record.
 * @structure RefundOutcome (re-export) · UNDELIVERED_PREFIX · refundCollected · refundSentence ·
 *   recordUndeliveredPayment · recordSaysReturned · noteWhatIsLeft · settleUndeliveredPayment
 * @usage
 *   const refund = await refundCollected(ctx, handler, { buyerGhii, amount, trackingCode, seller });
 *   if (refund.outcome === 'failed' || refund.outcome === 'not_possible') await recordUndeliveredPayment(ctx, {...});
 *   throw new CommerceError('FULFILLMENT_FAILED', 502, `... ${refundSentence(refund, session.id)}`);
 * @version-history
 *   2026-12-22 — The record and the seller's notice say where a payment is returned: a card payment at Stripe,
 *     any other by the record (security review portion 34, change-prover).
 *   2026-12-22 — The seller's word: a record they set to `returned` is read before its payment is used
 *     (recordSaysReturned), the record says how, and it holds what is left after a part went back
 *     (noteWhatIsLeft) (security review portion 34, change-prover).
 *   2026-12-22 — settleUndeliveredPayment says how it ended: `delivered` or `returned`; refundSentence says
 *     when the held payment still pays for the open checkout (security review portion 34, change-prover).
 *   2026-12-22 — One record for each payment, not for each checkout; the reason is stored as one plain line
 *     and shown to the operator as code, who gets a bounded number of messages for one seller
 *     (payment-record.ts); `amount` for a payment returned in part; settleUndeliveredPayment
 *     (security review portion 34, F-435ef76d41, F-1da4aa5557, coherence remark 10).
 *   2026-11-10 — The seller's notice opens the wallet (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v1.0.0 — 2026-10-16 — Initial (QA audit F5-01, F7e-01, S8-05).
 */
import type { CheckoutSessionRecord, PaymentContext, PaymentHandler, RefundOutcome } from './types.js';
import type { Storage } from '../storage/interface.js';
import { getPaymentHandler } from './payment-handlers.js';
import { keepPaymentRecord, readPaymentRecord, changePaymentRecord, tellOperatorOfPayment, plainText, quoted } from './payment-record.js';
import { logger } from '../utils/logger.js';
import { notify } from '../services/notify.js';

export type { RefundOutcome };

/** Key prefix of the undelivered-payment record under the seller's GHII. */
export const UNDELIVERED_PREFIX = 'commerce.undelivered.';

/** The payment an undelivered record is about: its rail's tracking code. */
const paymentOf = (r: Record<string, unknown>): unknown => r.trackingCode;

const OUTCOMES = new Set<RefundOutcome['outcome']>(['refunded', 'not_possible', 'failed', 'nothing_captured']);

/**
 * Ask the handler to reverse a collect and return what it did. Never throws. A handler that throws
 * anyway, or answers nothing a RefundOutcome can be read from, counts as `failed`: a refund nobody
 * confirmed is not a refund.
 */
export async function refundCollected(
  ctx: PaymentContext,
  handler: PaymentHandler,
  args: Parameters<PaymentHandler['refund']>[1],
): Promise<RefundOutcome> {
  try {
    const answer = await handler.refund(ctx, args) as RefundOutcome | undefined;
    if (answer && OUTCOMES.has(answer.outcome)) return answer;
    return { outcome: 'failed', detail: `The payment method ${handler.id} did not say whether it refunded.` };
  } catch (err) {
    return { outcome: 'failed', detail: `The refund call failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) };
  }
}

/**
 * The sentence the buyer reads about their money. Only `refunded` says the payment came back; a
 * payment taken and not returned says so, and says what to do, with the checkout reference the
 * seller's record is filed under. `paysAgain` is for a checkout that stays open and keeps the payment
 * (commerce/collect-payment.ts): completing it again charges nothing more.
 */
export function refundSentence(refund: RefundOutcome, sessionId: string, opts: { paysAgain?: boolean } = {}): string {
  const again = opts.paysAgain
    ? 'While this checkout is open and its items are the same, you can complete it again: this payment then pays for it, and nothing more is charged. Do not open a new checkout for the same order until this is settled.'
    : 'Do not pay for this checkout again until it is settled.';
  switch (refund.outcome) {
    case 'refunded':
      return 'The payment was refunded.';
    case 'nothing_captured':
      return 'No payment was taken, so nothing is owed.';
    case 'not_possible':
      return 'The payment was taken and this payment method cannot return it, so the money was NOT refunded. '
        + `Contact the seller, or the people who run this server, and give them the checkout reference ${sessionId}: `
        + `the seller has a record of this payment. ${again}`;
    case 'failed':
    default:
      return 'The payment was taken and the refund did not go through, so the money was NOT returned. '
        + `Contact the seller, or the people who run this server, and give them the checkout reference ${sessionId}: `
        + `the seller has a record of this payment. ${again}`;
  }
}

export interface UndeliveredPaymentInput {
  session: CheckoutSessionRecord;
  trackingCode: string;
  /** The payment handler id that collected. */
  rail: string;
  refund: RefundOutcome;
  /** Why the fulfilment failed, as the error said it. */
  reason: string;
  /** What is owed back, in micros, when it is not the session's total (a part of the order was delivered). */
  amount?: number;
  /** The server stopped after the payment, so nobody knows whether the order was delivered (session-close.ts). */
  stopped?: boolean;
}

/**
 * Keep and announce a payment that was collected and not delivered and not returned. Writes the
 * record under the seller's GHII, logs at error level, tells the operator and notifies the seller.
 * Never throws: the buyer's answer must still go out if any of these fail, and each failure is logged.
 * The same payment recorded again updates its record and tells nobody a second time.
 */
export async function recordUndeliveredPayment(ctx: PaymentContext, input: UndeliveredPaymentInput): Promise<void> {
  const { session, trackingCode, rail, refund } = input;
  const amount = input.amount ?? session.total;
  const reason = plainText(input.reason, 500);
  const detail = refund.detail ? plainText(refund.detail, 300) : '';
  const buyer = plainText(session.buyerGhii || (session.guest ? `guest:${session.guest.platform}${session.guest.email ? `:${session.guest.email}` : ''}` : ''), 300);
  const record = {
    type: 'aimeat:UndeliveredPayment',
    about: input.stopped
      ? 'A checkout collected this payment and the server stopped before the sale was written, so it is not known whether the buyer received the order. '
        + 'The seller holds the money. Ask the buyer; deliver what is missing, or return the payment.'
      : 'A checkout collected this payment and could not deliver the order, and the payment was not returned. '
        + 'The seller holds the money. Return it to the buyer, or deliver the order. '
        + (getPaymentHandler(rail)?.holds
          ? 'Return it in the seller\'s account at the payment provider (Stripe): the node asks the provider, and writes "returned" here by itself. '
            + 'A status set here by hand does not settle it while the provider says that the seller has the money. It does when the seller\'s payment key has changed and the provider can no longer be asked.'
          : 'This server cannot see a payment of this kind go back. When the money is back with the buyer, '
            + 'the seller sets status of this record to "returned", signed in as themselves (the Memory page, or POST /v1/memory with this key). The buyer can then pay again.'),
    sessionId: session.id,
    trackingCode,
    buyer,
    seller: session.sellerGhii,
    amount,
    currency: session.currency,
    rail,
    refund: { outcome: refund.outcome, ...(detail ? { detail } : {}) },
    reason,
    items: session.items.map(i => plainText(i.title, 200)).filter(Boolean).slice(0, 20),
    status: 'open',
    createdAt: new Date().toISOString(),
  };
  logger.error('[commerce] payment collected, order not delivered, payment not returned', {
    session: session.id, trackingCode, buyer, seller: session.sellerGhii, amount,
    currency: session.currency, rail, refund: refund.outcome, detail, reason,
  });

  let key = `${UNDELIVERED_PREFIX}${session.id}`;
  try {
    const kept = await keepPaymentRecord(ctx.storage, session.sellerGhii, UNDELIVERED_PREFIX, session.id, trackingCode, paymentOf, record);
    key = kept.key;
    if (!kept.first) return;
  } catch (err) {
    logger.error('[commerce] the undelivered-payment record could not be stored', { session: session.id, trackingCode, error: String(err) });
  }

  const money = `${(amount / 1_000_000).toFixed(2)} ${session.currency}`;
  await tellOperatorOfPayment(ctx, {
    sellerGhii: session.sellerGhii,
    reference: session.id,
    subject: input.stopped ? `A paid checkout stopped: ${session.id}` : `Payment not returned: checkout ${session.id}`,
    body: [
      input.stopped
        ? `A checkout collected **${money}** and the server stopped before the sale was written, so it is not known whether the buyer received the order.`
        : `A checkout collected **${money}** and could not deliver the order, and the payment was **not returned** (${refund.outcome}).`,
      '',
      `- Checkout: ${quoted(session.id, 200)}`,
      `- Payment reference: ${quoted(trackingCode, 200)} (${rail})`,
      `- Buyer: ${buyer ? quoted(buyer) : 'unknown'}`,
      `- Seller: ${session.sellerGhii}`,
      `- Why the delivery failed, as the seller's service said it: ${quoted(reason, 500)}`,
      ...(detail ? [`- Why it was not returned: ${quoted(detail)}`] : []),
      '',
      `The seller has the record under ${quoted(key, 300)} and was notified. ${input.stopped
        ? 'The buyer was told that the purchase did not finish and that the seller delivers it or returns the payment.'
        : 'The buyer was told the money was not returned and to contact the seller or you.'}`,
    ],
  });

  // notify() is best-effort and never throws.
  await notify(ctx.storage, session.sellerGhii, input.stopped ? {
    type: 'payment_unfinished',
    title: `A sale of ${money} did not finish`,
    body: `The buyer paid and the server stopped before the sale was written, so it is not known whether they received the order. Ask the buyer. Deliver what is missing, or return the payment. Checkout reference: ${session.id}.`,
    i18n: { key: 'payment_unfinished', vars: { amount: money, session: session.id } },
    link: '/v1/profile?tab=wallet',
  } : {
    type: 'payment_not_delivered',
    title: `A payment of ${money} was taken and the order was not delivered`,
    body: `The order could not be delivered and the payment did not go back to the buyer, so you hold it. Return the payment to the buyer or deliver the order. Return a card payment in Stripe: changing the entry on the Memory page does not settle it. When you have returned a payment made in another way, open the entry ${key} on the Memory page and change its status to returned. The buyer can then pay again. Checkout reference: ${session.id}.`,
    i18n: { key: 'payment_not_delivered', vars: { amount: money, session: session.id } },
    // The wallet lists the purchases and sales; without a link a press did nothing.
    link: '/v1/profile?tab=wallet',
  });
}

/**
 * Whether the seller's record of a payment says that its money is back with the buyer: the node wrote so
 * after a refund, or the seller set `status` to `returned` themselves. It settles a payment only where the
 * provider cannot be asked (a stablecoin transfer); collect-payment.ts askHeld decides. Never throws: a record that cannot be read
 * says nothing, and that is logged.
 */
export async function recordSaysReturned(storage: Storage, sellerGhii: string, sessionId: string, trackingCode: string): Promise<boolean> {
  try {
    return (await readPaymentRecord(storage, sellerGhii, UNDELIVERED_PREFIX, sessionId, trackingCode, paymentOf))?.status === 'returned';
  } catch (err) {
    logger.warn('[commerce] the record of an undelivered payment could not be read', { session: sessionId, trackingCode, error: String(err) });
    return false;
  }
}

/**
 * Write on a payment's record how much of it the seller still has to return. Answers false when there is
 * no such record, or it could not be written, which is logged.
 */
export async function noteWhatIsLeft(storage: Storage, sellerGhii: string, sessionId: string, trackingCode: string, left: number): Promise<boolean> {
  try {
    return await changePaymentRecord(storage, sellerGhii, UNDELIVERED_PREFIX, sessionId, trackingCode, paymentOf, cur => ({ ...cur, amount: left }));
  } catch (err) {
    logger.warn('[commerce] the record of an undelivered payment could not be changed', { session: sessionId, trackingCode, left, error: String(err) });
    return false;
  }
}

/**
 * What an undelivered record waited for has happened: its payment `delivered` the order at a later try,
 * or its money is with the buyer again (`returned`, as the payment provider says it). The record says so,
 * and no longer tells the seller to act. Does nothing when there is no open record of it. Never throws: a
 * record that could not be closed is logged.
 */
export async function settleUndeliveredPayment(
  storage: Storage, sellerGhii: string, sessionId: string, trackingCode: string, how: 'delivered' | 'returned' = 'delivered',
): Promise<void> {
  try {
    await changePaymentRecord(storage, sellerGhii, UNDELIVERED_PREFIX, sessionId, trackingCode, paymentOf, cur => (
      cur.status === 'open' ? { ...cur, status: how, settledAt: new Date().toISOString() } : null));
  } catch (err) {
    logger.warn('[commerce] the record of an undelivered payment that is settled could not be closed', { session: sessionId, trackingCode, error: String(err) });
  }
}
