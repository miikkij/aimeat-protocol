/**
 * @file src/commerce/payment-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts every record of a payment that needs a person shares: a payment taken and
 *   not delivered (undelivered-payment.ts), a payment whose outcome nobody knows (possible-payment.ts)
 *   and a sale that stopped after its payment (session-close.ts).
 *
 *   ONE RECORD FOR EACH PAYMENT. A record's key was its purchase (`commerce.undelivered.<checkout>`),
 *   and a checkout whose delivery failed can be paid again, so the second payment's record replaced
 *   the first one and the seller lost the reference of money they still held (security review portion
 *   34, F-435ef76d41). The first payment of a purchase keeps that key. Another payment of the same
 *   purchase is stored beside it, under the purchase and a digest of the payment's reference. The same
 *   payment written again updates its own record.
 *
 *   TEXT THE SELLER WROTE. The reason of a failed delivery is what the seller's own extension or tool
 *   answered, and it was put into a Markdown message the operator receives (F-1da4aa5557). plainText
 *   makes it one line without control characters, and quoted sets it as code, so a link or an
 *   instruction in it is shown as text.
 *
 *   HOW MANY MESSAGES. The operator gets at most PAYMENT_TELLS_PER_DAY messages a day about one
 *   seller, and after that one message which says that the rest are in the records and the log. No
 *   record and no log line is left out.
 * @structure plainText · quoted · paymentRecordKeys · keepPaymentRecord · readPaymentRecord · changePaymentRecord ·
 *   tellOperatorOfPayment · tellOperatorSellerGone · PAYMENT_TELLS_PER_DAY
 * @usage
 *   const { key, first } = await keepPaymentRecord(storage, sellerGhii, 'commerce.undelivered.', sessionId, trackingCode, r => r.trackingCode, record);
 *   await tellOperatorOfPayment(ctx, { sellerGhii, reference, subject, body });
 * @version-history
 *   v1.2.0 — 2026-12-25 — tellOperatorSellerGone (security review portion 58).
 *   v1.1.0 — 2026-12-22 — readPaymentRecord (security review portion 34, change-prover).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-435ef76d41, F-1da4aa5557; coherence remarks 9 and 10).
 */
import { createHash } from 'node:crypto';
import type { PaymentContext } from './types.js';
import type { Storage } from '../storage/interface.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { spendOnce, windowCounter } from '../services/ephemeral-claims.js';
import { erasedPartyPseudonym } from '../storage/erased-party.js';
import { findOperatorGhii } from '../services/operators.js';
import { sendDirectMessage } from '../services/message/send.js';
import { logger } from '../utils/logger.js';

type PaymentRecord = Record<string, unknown>;

/** One line of plain text, at most `max` characters: no control characters and no line breaks. */
export function plainText(text: unknown, max = 500): string {
  // eslint-disable-next-line no-control-regex -- the control characters are what is taken out
  return String(text ?? '').slice(0, max * 4).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim().slice(0, max);
}

/** The same text as a Markdown code span, so nothing in it is read as a link or as formatting. */
export function quoted(text: unknown, max = 300): string {
  const line = plainText(text, max).replace(/`/g, '\'');
  return line ? `\`${line}\`` : 'not given';
}

/** The key of a purchase's first payment record, and the one another payment of the same purchase gets. */
export function paymentRecordKeys(prefix: string, reference: string, paymentId: string): { first: string; other: string } {
  const digest = createHash('sha256').update(paymentId).digest('hex').slice(0, 16);
  return { first: `${prefix}${reference}`, other: `${prefix}${reference}.${digest}` };
}

const parse = (v: unknown): PaymentRecord | null => (v && typeof v === 'object' ? v as PaymentRecord : null);

/**
 * Store the record of one payment under the seller. `idOf` reads the payment's reference from a stored
 * record. Answers the key it is under and whether this payment had no record before.
 */
export async function keepPaymentRecord(
  storage: Storage, sellerGhii: string, prefix: string, reference: string, paymentId: string,
  idOf: (r: PaymentRecord) => unknown, record: PaymentRecord,
): Promise<{ key: string; first: boolean }> {
  const keys = paymentRecordKeys(prefix, reference, paymentId);
  for (const key of [keys.first, keys.other]) {
    let mine = false;
    let first = false;
    await updateRecord<PaymentRecord | null>(storage, sellerGhii, key, parse, cur => {
      mine = !cur || idOf(cur) === paymentId;
      first = !cur;
      if (!mine) return UNCHANGED;
      // The record's first day stays, so a second try does not make an old payment look new.
      return { ...record, ...(cur?.createdAt ? { createdAt: cur.createdAt } : {}) };
    }, { tag: 'commerce', visibility: 'owner' });
    if (mine) return { key, first };
  }
  throw new Error(`The payment record of ${reference} could not be stored: both of its keys hold another payment`);
}

/** The stored record of one payment, or null when there is none. */
export async function readPaymentRecord(
  storage: Storage, sellerGhii: string, prefix: string, reference: string, paymentId: string, idOf: (r: PaymentRecord) => unknown,
): Promise<PaymentRecord | null> {
  const keys = paymentRecordKeys(prefix, reference, paymentId);
  for (const key of [keys.first, keys.other]) {
    const record = parse((await storage.getMemory(sellerGhii, key))?.value);
    if (record && idOf(record) === paymentId) return record;
  }
  return null;
}

/** Change the stored record of one payment, or do nothing when there is none. Answers whether it changed. */
export async function changePaymentRecord(
  storage: Storage, sellerGhii: string, prefix: string, reference: string, paymentId: string,
  idOf: (r: PaymentRecord) => unknown, change: (cur: PaymentRecord) => PaymentRecord | null,
): Promise<boolean> {
  const keys = paymentRecordKeys(prefix, reference, paymentId);
  for (const key of [keys.first, keys.other]) {
    let done = false;
    await updateRecord<PaymentRecord | null>(storage, sellerGhii, key, parse, cur => {
      done = false;
      const next = cur && idOf(cur) === paymentId ? change(cur) : null;
      if (!next) return UNCHANGED;
      done = true;
      return next;
    }, { tag: 'commerce', visibility: 'owner' });
    if (done) return true;
  }
  return false;
}

/** The most messages the operator gets in a day about the payments of one seller. */
export const PAYMENT_TELLS_PER_DAY = 5;
const DAY_MS = 86_400_000;
const tells = windowCounter('payment-operator-tell');

/**
 * Tell the operator about a payment whose seller's account was deleted while it was made. There is no
 * record under the seller that says it was told, so each payment is told once a day at most: the buyer's
 * return and the provider's webhook can both reach it. The message does not name the deleted account.
 */
export async function tellOperatorSellerGone(ctx: PaymentContext, a: { reference: string; payment: string; subject: string; body: string[] }): Promise<void> {
  try {
    if (!await spendOnce('payment-seller-gone', `${a.reference}\n${a.payment}`, Date.now() + DAY_MS)) return;
  } catch (err) {
    logger.warn('[commerce] it could not be read whether the operator was told about a payment; they are told now', { reference: a.reference, error: String(err) });
  }
  await tellOperatorOfPayment(ctx, { sellerGhii: erasedPartyPseudonym(), reference: a.reference, subject: a.subject, body: a.body });
}

/**
 * Tell the operator about one payment, as a system fault. Never throws: the buyer's answer must still
 * go out, and a failure is logged. The caller has logged the payment itself already.
 */
export async function tellOperatorOfPayment(
  ctx: PaymentContext, a: { sellerGhii: string; reference: string; subject: string; body: string[] },
): Promise<void> {
  try {
    const operator = await findOperatorGhii(ctx.storage, ctx.config);
    if (!operator) return;
    const { count } = await tells.bump(a.sellerGhii, { windowMs: DAY_MS });
    if (count > PAYMENT_TELLS_PER_DAY + 1) return;
    const last = count === PAYMENT_TELLS_PER_DAY + 1;
    await sendDirectMessage({ storage: ctx.storage, config: ctx.config, peers: new Map() }, {
      senderGhii: operator,
      recipientGhii: operator,
      subject: last ? `More payments of ${a.sellerGhii} need a look` : a.subject,
      body: last
        ? [
          `More than ${PAYMENT_TELLS_PER_DAY} payments to ${a.sellerGhii} needed a look within a day. The next ones of the same day are not sent to you one by one.`,
          '',
          `Each of them has its own record under the seller's account (\`commerce.undelivered.\` and \`commerce.possible.\`) and its own line in the server's log. The newest reference is ${quoted(a.reference, 200)}.`,
        ].join('\n')
        : a.body.join('\n'),
      kind: 'system-fault',
      skipContactGate: true,
      sendLimit: 'exempt',
    });
  } catch (err) {
    logger.warn('[commerce] the operator could not be told about a payment', { reference: a.reference, error: String(err) });
  }
}
