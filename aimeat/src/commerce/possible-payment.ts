/**
 * @file src/commerce/possible-payment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment whose outcome is not known: the payment provider was asked to take it and did
 *   not say whether it did. Two kinds reach this file.
 *
 *   A STABLECOIN PAYMENT (x402). The facilitator's /settle call timed out, failed on the network,
 *   answered a server error, or answered "failed" together with the hash of a transfer it had sent.
 *   The transfer from the buyer to the seller may or may not have been confirmed.
 *
 *   A CARD PAYMENT (Stripe, commerce/stripe-handler.ts). Stripe did not answer the charge in time, or
 *   answered a server error, and gave no answer when it was asked again with the same idempotency key.
 *
 *   WHY. The checkout treated any collect error as "nothing was taken": the session opened again and
 *   nothing kept the proof's nonce or payer. If the transfer had gone out, the buyer had paid the
 *   seller, a retry with the same proof failed on the used nonce, so the buyer had to pay a second
 *   time, and neither the seller nor the operator heard of the first payment (secaudit2026oct22,
 *   x402-facilitator.settle-error-releases-claim-without-reconciliation; developer decision
 *   2026-10-25). Now the handler throws PossiblePaymentError, and the checkout (and the A2A route)
 *   keeps a "possible payment" record under the seller, notifies the seller in their language and
 *   tells the operator, and the buyer is told not to pay again yet. The card handler had the same
 *   defect until 2026-12-22 (security review portion 34, F-8e15f49456, F-c409b47272).
 *
 *   ASKED AGAIN. A card payment can be asked about: Stripe answers a repeated idempotency key with the
 *   first charge. The error carries `pending`, what to send again, and commerce/collect-payment.ts
 *   sends it before the buyer's next payment. When the answer comes, resolvePossiblePayment closes the
 *   record. A stablecoin payment is not asked about here: asking the facilitator, or the chain, whether
 *   the nonce settled is later work, and until then the seller and the operator check it by hand.
 *
 *   THE RECORD. `commerce.possible.{reference}` under the seller's GHII: the checkout session id, or
 *   `a2a:<work id>` on the A2A route; one record for each payment (payment-record.ts). `commerce.` is a
 *   service-owned prefix (utils/reserved-keys.ts), so no memory route can rewrite it, and the seller
 *   reads it with GET /v1/memory/<key>.
 * @structure POSSIBLE_PREFIX · StablecoinPossiblePayment · CardPossiblePayment · PossiblePayment ·
 *   PossiblePaymentError · recordPossiblePayment · recordPossiblePaymentOf · resolvePossiblePayment
 * @usage
 *   try { settled = await facilitator.settle(p, r); } catch (e) { throw new PossiblePaymentError(reference, {...}); }
 *   if (err instanceof PossiblePaymentError) await recordPossiblePayment(ctx, { reference, sellerGhii, buyer, amount, currency, rail, possible: err.possible });
 * @version-history
 *   2026-12-25 -- Nothing is written for a seller whose account was deleted while the payment was made; the
 *     operator is told (security review portion 58).
 *   2026-12-22 -- A card payment too (CardPossiblePayment, code PAYMENT_OUTCOME_UNKNOWN), a stablecoin
 *     transfer's hash, one record for each payment, and resolvePossiblePayment (security review portion
 *     34, F-8e15f49456, F-c409b47272). `pending` is a list, and an answer can be `returned` (change-prover).
 *   2026-11-10 -- The seller's notice opens the wallet (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v1.0.0 -- 2026-10-25 -- Initial (secaudit2026oct22, lead 4432).
 */
import type { CheckoutSessionRecord, PaymentContext, PendingPayment } from './types.js';
import type { Storage } from '../storage/interface.js';
import { PaymentError } from './payment-handlers.js';
import { keepPaymentRecord, changePaymentRecord, tellOperatorOfPayment, tellOperatorSellerGone, plainText, quoted } from './payment-record.js';
import { logger } from '../utils/logger.js';
import { notify } from '../services/notify.js';

/** Key prefix of the possible-payment record under the seller's GHII. */
export const POSSIBLE_PREFIX = 'commerce.possible.';

/** What the node knows of a stablecoin settlement it did not hear back about. */
export interface StablecoinPossiblePayment {
  /** The proof's single-use EIP-3009 nonce: what the facilitator and the chain know the transfer by. */
  nonce: string;
  /** The buyer's wallet address the proof pays from. */
  payer: string;
  /** The seller's payout address the proof pays to. */
  payTo: string;
  /** The amount in the asset's micro units, as signed. */
  amountMicros: number;
  /** USDC or EURC. */
  asset: string;
  network: string;
  /** The hash of the transfer, when the facilitator named one. */
  transaction?: string;
  /** What the facilitator call answered instead: the timeout or the error. */
  reason: string;
}

/** What the node knows of a card charge it did not hear back about. */
export interface CardPossiblePayment {
  /** The charge's idempotency key: what the provider knows the request by. */
  chargeKey: string;
  /** What the charge carries in its description, which the seller finds it by in their Stripe. */
  description: string;
  amountMicros: number;
  currency: string;
  /** What the provider answered instead: the timeout or the error. */
  reason: string;
}

export type PossiblePayment = StablecoinPossiblePayment | CardPossiblePayment;

const isCard = (p: PossiblePayment): p is CardPossiblePayment => 'chargeKey' in p;
const idOf = (p: PossiblePayment): string => (isCard(p) ? p.chargeKey : p.nonce);
/** The payment a stored record is about. */
const paymentOf = (r: Record<string, unknown>): unknown => r.chargeKey ?? r.nonce;

/**
 * The provider did not say whether money moved. Status 502, code X402_SETTLE_UNKNOWN for a stablecoin
 * and PAYMENT_OUTCOME_UNKNOWN for a card; the message is the buyer's, in plain words, with the reference.
 * `pending` is what to send again to learn the outcomes, for a rail that can be asked: every charge of the
 * purchase that has no answer yet, when the error comes from collectPayment.
 */
export class PossiblePaymentError extends PaymentError {
  constructor(public reference: string, public possible: PossiblePayment, public pending: PendingPayment[] = []) {
    super(isCard(possible) ? 'PAYMENT_OUTCOME_UNKNOWN' : 'X402_SETTLE_UNKNOWN', 502, isCard(possible)
      ? 'The card payment provider did not answer in time, so it is not known whether the card was charged. '
        + 'Do not pay in another way yet. Try again in a minute: this server first asks about the same payment, so the card is charged at most once. '
        + `The seller and the people who run this server were told, with the reference ${reference}.`
      : 'The payment service did not answer in time, so it is not known whether your stablecoin payment went through. '
        + `Do not pay again yet. The seller and the people who run this server were told, with the reference ${reference}, `
        + 'and they can check whether the payment arrived.');
  }
}

export interface PossiblePaymentInput {
  /** The checkout session id, or `a2a:<work id>`. */
  reference: string;
  sellerGhii: string;
  /** Who bought: a GHII, a peer's GAII, or a guest's description. */
  buyer: string;
  /** The price in micros of `currency`. */
  amount: number;
  currency: string;
  rail: string;
  possible: PossiblePayment;
}

/** recordPossiblePayment for a checkout session: its id is the reference, its buyer and price are what was paid. */
export function recordPossiblePaymentOf(ctx: PaymentContext, session: CheckoutSessionRecord, rail: string, err: PossiblePaymentError): Promise<void> {
  const buyer = session.buyerGhii || (session.guest ? `guest:${session.guest.platform}${session.guest.email ? `:${session.guest.email}` : ''}` : '');
  return recordPossiblePayment(ctx, {
    reference: session.id, sellerGhii: session.sellerGhii, buyer, amount: session.total, currency: session.currency, rail, possible: err.possible,
  });
}

/**
 * Keep and announce a possible payment. Writes the record under the seller's GHII, logs at error
 * level, tells the operator and notifies the seller. Never throws: the buyer's answer must still go
 * out if any of these fail, and each failure is logged. The same payment recorded again updates its
 * record and tells nobody a second time.
 *
 * With `ctx.accounts`, a seller whose account was deleted while the payment was made gets no record and no
 * notice, and the operator is told instead, as in undelivered-payment.ts.
 */
export async function recordPossiblePayment(ctx: PaymentContext, input: PossiblePaymentInput): Promise<void> {
  const { reference, sellerGhii, rail, possible } = input;
  const { accounts } = ctx;
  let buyer = plainText(input.buyer, 300);
  const money = `${(input.amount / 1_000_000).toFixed(2)} ${input.currency}`;
  const reason = plainText(possible.reason, 300);
  const record = {
    type: 'aimeat:PossiblePayment',
    about: isCard(possible)
      ? 'The card payment provider did not say whether this charge was made. Look for it in your Stripe by its description. '
        + 'If it was made, deliver the order or refund the payment; if not, nothing is owed. When the buyer tries again, the node asks about the same charge first and closes this record from the answer.'
      : 'The payment service did not answer when this payment was settled, so it is not known whether the money moved. '
        + 'Check your payout address for a transfer from the payer with this nonce. If it arrived, deliver the order or return the payment; '
        + 'if not, nothing is owed. The buyer was told not to pay again until this is checked.',
    reference,
    buyer,
    seller: sellerGhii,
    amount: input.amount,
    currency: input.currency,
    rail,
    ...(isCard(possible)
      ? { chargeKey: possible.chargeKey, description: possible.description }
      : {
        payer: possible.payer, payTo: possible.payTo, nonce: possible.nonce, asset: possible.asset, network: possible.network,
        ...(possible.transaction ? { transaction: plainText(possible.transaction, 200) } : {}),
      }),
    reason,
    status: 'unconfirmed',
    createdAt: new Date().toISOString(),
  };
  logger.error('[commerce] payment outcome unknown: possible payment kept for the seller', {
    reference, seller: sellerGhii, buyer, amount: input.amount, currency: input.currency, rail, payment: idOf(possible), reason,
    ...(isCard(possible) ? {} : { payer: possible.payer, transaction: possible.transaction }),
  });

  let key = `${POSSIBLE_PREFIX}${reference}`;
  const keep = (buyerName: string) => {
    buyer = plainText(buyerName, 300);
    return keepPaymentRecord(ctx.storage, sellerGhii, POSSIBLE_PREFIX, reference, idOf(possible), paymentOf, { ...record, buyer });
  };
  try {
    const kept = accounts ? await accounts.writeForSeller(sellerGhii, input.buyer, keep) : await keep(input.buyer);
    if (!kept) {
      buyer = plainText(await accounts!.nameOf(input.buyer), 300);
      return await tellOperatorSellerGone(ctx, {
        reference, payment: idOf(possible),
        subject: `Possible payment, seller deleted: ${reference}`,
        body: [
          `A payment of **${money}** was not confirmed by the payment provider, and the seller's account was deleted while it was made. It is not known whether the money moved to the seller.`,
          '',
          `- Reference: ${quoted(reference, 200)}`,
          `- Payment reference: ${quoted(idOf(possible), 200)} (${rail})`,
          `- Buyer: ${buyer ? quoted(buyer) : 'unknown'}`,
          ...(isCard(possible) ? [`- The charge's description: ${quoted(possible.description)}`] : [`- Paying from ${quoted(possible.payer, 100)} to ${quoted(possible.payTo, 100)}`]),
          `- What the provider answered: ${quoted(reason)}`,
          '',
          'There is no seller\'s record of this payment, because the account is gone. This message is the only one about it.',
        ],
      });
    }
    key = kept.key;
    if (!kept.first) return;
  } catch (err) {
    logger.error('[commerce] the possible-payment record could not be stored', { reference, payment: idOf(possible), error: String(err) });
  }

  await tellOperatorOfPayment(ctx, {
    sellerGhii, reference,
    subject: `Possible payment, not confirmed: ${reference}`,
    body: isCard(possible)
      ? [
        `The card payment provider did not say whether a charge of **${money}** was made, so it is not known whether the money moved to the seller.`,
        '',
        `- Reference: ${quoted(reference, 200)}`,
        `- Buyer: ${buyer ? quoted(buyer) : 'unknown'}`,
        `- Seller: ${sellerGhii}, on their own Stripe account`,
        `- The charge's description: ${quoted(possible.description)}`,
        `- What the provider answered: ${quoted(reason)}`,
        '',
        `The seller has the record under ${quoted(key, 300)} and was notified. When the buyer tries again, the node asks about the same charge first.`,
      ]
      : [
        `The x402 payment service did not confirm that **${money}** was settled, so it is not known whether the money moved to the seller.`,
        '',
        `- Reference: ${quoted(reference, 200)}`,
        `- Buyer: ${buyer ? quoted(buyer) : 'unknown'}, paying from ${quoted(possible.payer, 100)}`,
        `- Seller: ${sellerGhii}, payout address ${possible.payTo}`,
        `- ${possible.asset} on ${possible.network}, proof nonce ${quoted(possible.nonce, 100)}`,
        ...(possible.transaction ? [`- The transfer the payment service named: ${quoted(possible.transaction, 200)}`] : []),
        `- What the payment service answered: ${quoted(reason)}`,
        '',
        `The seller has the record under ${quoted(key, 300)} and was notified. The buyer was told not to pay again until it is checked. `
          + 'Look for the transfer with this nonce at the payment service or on the chain.',
      ],
  });

  // notify() is best-effort and never throws. The wallet lists the purchases and sales and the payout
  // rails; without a link a press did nothing.
  const since = accounts?.noticeFor(sellerGhii) ?? {};
  await notify(ctx.storage, sellerGhii, isCard(possible)
    ? {
      ...since,
      type: 'payment_possible',
      title: `A payment of ${money} may have arrived`,
      body: `The card payment provider did not say whether a buyer's card was charged. Look in your Stripe for a payment with the description "${possible.description}". If it is there, deliver the order or refund it. Reference: ${reference}.`,
      i18n: { key: 'payment_possible_card', vars: { amount: money, description: possible.description, reference } },
      link: '/v1/profile?tab=wallet',
    }
    : {
      ...since,
      type: 'payment_possible',
      title: `A payment of ${money} may have arrived`,
      body: `The payment service did not answer when a buyer paid you, so it is not known whether the money arrived. Check your payout address for a transfer from ${possible.payer}. If it arrived, deliver the order or return the payment. Reference: ${reference}.`,
      i18n: { key: 'payment_possible', vars: { amount: money, payer: possible.payer, reference } },
      link: '/v1/profile?tab=wallet',
    });
}

/**
 * The provider answered about a possible card payment: `charged` (with the payment's tracking code),
 * `returned` (charged, and the money went back since) or `not_charged`. Closes its record, when there is
 * one. Never throws: the answer decides the purchase, and a record that could not be closed is logged.
 */
export async function resolvePossiblePayment(
  storage: Storage, sellerGhii: string, reference: string, chargeKey: string,
  answer: { status: 'charged' | 'returned' | 'not_charged'; trackingCode?: string },
): Promise<void> {
  try {
    await changePaymentRecord(storage, sellerGhii, POSSIBLE_PREFIX, reference, chargeKey, paymentOf, cur => (cur.status === 'unconfirmed'
      ? { ...cur, status: answer.status, ...(answer.trackingCode ? { trackingCode: answer.trackingCode } : {}), resolvedAt: new Date().toISOString() }
      : null));
  } catch (err) {
    logger.warn('[commerce] the record of a possible payment could not be closed', { reference, error: String(err) });
  }
}
