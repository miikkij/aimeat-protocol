/**
 * @file src/commerce/session-fulfil.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Deliver the lines of a paid checkout, and what happens when one of them fails.
 *
 *   THE LINES are delivered in order: a sellable's own fulfil step, or an agent TASK. The loop moved
 *   here from session-service.ts, unchanged.
 *
 *   A LINE THAT FAILS. The buyer pays the whole checkout in one payment. When the FIRST line fails,
 *   nothing was delivered: the whole payment goes back and the checkout stays open for another try, as
 *   it always did (session-service.ts). When a LATER line fails, the lines before it are with the buyer:
 *   a membership, a package, a tool's answer, morsels. Until 2026-12-22 the whole payment went back then
 *   too, so the buyer had them for nothing and could repeat it with a last line that fails on their own
 *   input (security review portion 34, F-4e17898991). A delivered line has no way back that is true for
 *   every kind, so the money follows the delivery: the price of the lines that were NOT delivered goes
 *   back, and the checkout is completed with the lines that were. `items`, `total` and the seller's order
 *   hold the delivered lines, and `undelivered` says what failed and what happened to its money.
 *
 *   When the payment method cannot return a part, the seller holds it as an undelivered payment of that
 *   amount and is told, with the operator (undelivered-payment.ts).
 * @structure FulfilledLines · fulfilLines · returnUndeliveredLines · sumLines
 * @usage
 *   const done = await fulfilLines(ctx, { session, sellables, callerJwt, payment });
 *   if (done.failed && done.delivered > 0) session.undelivered = await returnUndeliveredLines(ctx, {...});
 * @version-history
 *   v1.0.1 — 2026-12-25 — The words of a payment whose seller's account was erased (security review portion 58).
 *   v1.0.0 — 2026-12-22 — Initial: the loop of session-service.ts, moved, and the partial delivery
 *     (security review portion 34, F-4e17898991).
 */
import type { CheckoutLineItem, CheckoutSessionRecord, FulfillArgs, PaymentContext, PaymentHandler, RefundOutcome, Sellable, UndeliveredLines } from './types.js';
import type { DynamicDesignation } from './beneficiary-split.js';
import { takeDesignations } from './beneficiary-designation.js';
import { createFulfillmentTask } from './fulfillment.js';
import { refundCollected, refundSentence, recordUndeliveredPayment } from './undelivered-payment.js';
import { plainText } from './payment-record.js';

/** What the delivery of a checkout's lines gave. */
export interface FulfilledLines {
  taskIds: string[];
  results: Array<{ sku: string; result: unknown }>;
  /**
   * The seller's copy of the same results: a line whose result belongs to the buyer alone (an
   * ext-call's one-time pay token) gives the seller its sellerResult instead.
   */
  sellerResults: Array<{ sku: string; result: unknown }>;
  /** Per line, because one session can carry several priced lines. */
  designations: DynamicDesignation[][];
  /** How many lines were delivered, from the first one. */
  delivered: number;
  /** Why the next line failed; absent when every line was delivered. */
  failed?: { error: unknown };
}

/** Deliver the session's lines in order, up to the first one that fails. Never throws. */
export async function fulfilLines(ctx: PaymentContext, a: {
  session: CheckoutSessionRecord; sellables: Sellable[]; callerJwt: string | undefined; payment: FulfillArgs['payment'];
}): Promise<FulfilledLines> {
  const { session, sellables } = a;
  const out: FulfilledLines = { taskIds: [], results: [], sellerResults: [], designations: [], delivered: 0 };
  try {
    for (let i = 0; i < session.items.length; i++) {
      const item = session.items[i]!;
      const sellable = sellables[i]!;
      if (sellable.fulfill) {
        const outcome = await sellable.fulfill(ctx, { session, item, callerJwt: a.callerJwt, payment: a.payment });
        if (outcome.taskId) out.taskIds.push(outcome.taskId);
        if (outcome.result !== undefined) {
          // The capability may name who shares this sale, the same way it does on a contracted
          // call. Captured here because fulfillment runs before the payouts, and stripped so
          // the buyer's receipt never carries the seller's commercial arrangement.
          const shared = takeDesignations(outcome.result);
          out.designations[i] = shared.designations;
          const sku = `${item.kind}:${item.agent}:${item.offerId}`;
          out.results.push({ sku, result: shared.result });
          out.sellerResults.push({ sku, result: outcome.sellerResult !== undefined ? outcome.sellerResult : shared.result });
        }
      } else {
        out.taskIds.push(await createFulfillmentTask(ctx.storage, session, item));
      }
      out.delivered = i + 1;
    }
  } catch (error) {
    out.failed = { error };
  }
  return out;
}

/** The money and the pacing of some lines, at the prices the checkout quoted. */
export function sumLines(items: CheckoutLineItem[]): { total: number; pacing: number } {
  return {
    total: items.reduce((n, i) => n + i.unitPrice * i.quantity, 0),
    pacing: items.reduce((n, i) => n + (i.tollMorsels ?? 0) * i.quantity, 0),
  };
}

const money = (micros: number, currency: string): string => `${(micros / 1_000_000).toFixed(2)} ${currency}`;

/**
 * Return the price of the lines that were not delivered, when some of the checkout was. Answers what the
 * completed checkout says about them.
 */
export async function returnUndeliveredLines(ctx: PaymentContext, a: {
  session: CheckoutSessionRecord; delivered: number; error: unknown;
  handler: PaymentHandler | null; trackingCode: string; seller: { ghii: string; owner: string; psp?: unknown };
}): Promise<UndeliveredLines> {
  const { session, handler } = a;
  const items = session.items.slice(a.delivered);
  const amount = sumLines(items).total;
  const refund: RefundOutcome = handler && amount > 0
    ? await refundCollected(ctx, handler, { buyerGhii: session.buyerGhii, amount, trackingCode: a.trackingCode, seller: a.seller, refundKey: `${a.trackingCode}-part` })
    : { outcome: 'nothing_captured' };
  const why = plainText(a.error instanceof Error ? a.error.message : String(a.error), 500) || 'unknown error';
  let sellerGone = false;
  if (handler && (refund.outcome === 'failed' || refund.outcome === 'not_possible')) {
    ({ sellerGone } = await recordUndeliveredPayment(ctx, { session: { ...session, items }, trackingCode: a.trackingCode, rail: handler.id, refund, reason: why, amount }));
  }
  const said = refund.outcome === 'refunded'
    ? `Its price, ${money(amount, session.currency)}, was refunded.`
    : refund.outcome === 'nothing_captured' ? 'Nothing was charged for it.' : `Its price is ${money(amount, session.currency)}. ${refundSentence(refund, session.id, { sellerGone })}`;
  const what = items.map(i => `"${plainText(i.title, 120)}"`).join(', ');
  return {
    items, amount, refund: refund.outcome,
    message: `Not delivered: ${what}. ${why}${/[.!?]$/.test(why) ? '' : '.'} ${said}`,
  };
}
