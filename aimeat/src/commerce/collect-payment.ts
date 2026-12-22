/**
 * @file src/commerce/collect-payment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Collect a payment for a purchase whose earlier payment may exist: the one path every
 *   checkout session is charged through, so an unknown outcome is never read as "not paid" (security
 *   review portion 34, F-8e15f49456, F-8cb5cbeb36), a payment that went back to the buyer is never read as
 *   "paid", and a payment the seller holds for nothing is never followed by a second one.
 *
 *   THE FIRST TIME, collectPayment is handler.collect. When the provider does not say what came of the
 *   charge, the possible payment is recorded for the seller here (possible-payment.ts), and the
 *   PossiblePaymentError carries `pending`: every payment of this purchase that is not settled. The
 *   caller keeps that list on its own purchase record (the checkout session's `pendingPayments`).
 *
 *   A PAYMENT THE SELLER HOLDS (`taken`). It was made, the order was not delivered, and the refund did
 *   not go through. The caller puts it on the same list (heldPayment), and it stays there until it pays for
 *   the purchase or is back with the buyer.
 *
 *   THE NEXT TIME, the caller passes the list. Every payment in it is asked about first, at the seller it
 *   was made for and before the buyer's new payment is looked at: an unknown charge with the same
 *   idempotency key, a held one by its tracking code. While one of them has no answer, nothing new is
 *   charged and the whole list is kept. Then:
 *     - one is made, for this seller and in this amount: it is the payment, and nothing else is charged;
 *     - one is made, and the purchase is with another seller, costs something else or is paid already: it
 *       goes back at the seller who took it;
 *     - one was not made, or its money went back since: its record is closed.
 *   With none left to pay with, the buyer's new payment is collected. When one that has to go back does
 *   not, nothing new is charged: EarlierPaymentHeldError says what the buyer can do. A card page the buyer
 *   paid already is no new charge, so it is taken, and the caller keeps the held one (`stillHeld`).
 *
 *   WHERE A CHARGE CAN BE ASKED ABOUT. A key and a card token belong to one account at the provider, in test
 *   or live mode. Sent to another account the same request is refused, which says nothing of the first
 *   one, or is a new charge. So a charge is asked about only while its seller's payment key is the one it
 *   was made with; else it has no answer, and its seller has the record.
 *   Stripe forgets an idempotency key after 24 hours. An unknown charge older than 23 hours is not
 *   asked about, because the question would be a new charge; its record stays with the seller. A held
 *   payment has a tracking code, so it is asked about however old it is.
 *
 *   A PAYMENT THAT WENT BACK. A buyer who tries again after a failed delivery sends the same card, and the
 *   provider answers the first charge, also when its money went back meanwhile. The handler sees that and
 *   throws ReturnedPaymentError; the seller's record of it is closed, and the buyer, who asked to pay, is
 *   charged under a new key.
 *
 *   WHAT IS LEFT OF IT. A held payment pays only when what is left of it covers the purchase. A refund the
 *   seller made by hand and a dispute they lost are money that went back. When a part went back, the rest is
 *   returned and the whole price is charged once; while the rest cannot go back, nothing is charged, and
 *   each later try starts with it. A dispute the bank has not decided stops both the use and the refund.
 *
 *   THE SELLER'S OWN WORD: a record they set to `returned` (undelivered-payment.ts). Where the provider can be
 *   asked, the provider decides: when it says that the seller still has the money, nothing is charged,
 *   delivered or refunded, and the buyer reads both answers. Where it cannot be asked (a stablecoin
 *   transfer, an account the seller's key no longer opens), the word is taken. The buyer reads it once, in
 *   the refusal EARLIER_PAYMENT_RETURNED, before a new payment is taken (`told`).
 * @structure CollectArgs · Collected · EarlierPaymentHeldError · heldPayment · paysFor · collectPayment ·
 *   settleHeldPayments
 * @usage
 *   try { paid = await collectPayment(ctx, handler, args, { pending: record.pendingPayments, session }); }
 *   catch (err) { if (err instanceof PossiblePaymentError || err instanceof EarlierPaymentHeldError) keep err.pending on the record; throw err; }
 * @version-history
 *   v1.4.0 — 2026-12-22 — The provider's answer decides over the seller's record where it can be asked, and
 *     the buyer is told once before a payment is replaced on the seller's word alone (security review portion
 *     34, change-prover).
 *   v1.3.0 — 2026-12-22 — A held payment counts for what is left of it, less partial refunds and lost
 *     disputes, and the seller's record that says `returned` is taken as the answer (security review
 *     portion 34, change-prover).
 *   v1.2.0 — 2026-12-22 — A payment that was taken, delivered nothing and did not go back is on the list
 *     too, and is used or returned before a new charge, whatever the new charge's key is (security review
 *     portion 34, change-prover).
 *   v1.1.0 — 2026-12-22 — A payment that went back is no payment; a pending charge is asked about at its own
 *     seller; every unknown charge is kept until it has an answer; the possible payment is recorded here
 *     (security review portion 34, change-prover).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-8e15f49456).
 */
import type { CheckoutSessionRecord, PaymentContext, PaymentHandler, PendingPayment, RefundOutcome, SavedPayment } from './types.js';
import { getPaymentHandler, PaymentError, ReturnedPaymentError } from './payment-handlers.js';
import { PossiblePaymentError, recordPossiblePaymentOf, resolvePossiblePayment } from './possible-payment.js';
import {
  UNDELIVERED_PREFIX, refundCollected, recordUndeliveredPayment, recordSaysReturned, noteWhatIsLeft, settleUndeliveredPayment,
} from './undelivered-payment.js';
import { sellerAccountMark } from './stripe-handler.js';
import { readPsp } from './psp-record.js';
import { logger } from '../utils/logger.js';

export type CollectArgs = Parameters<PaymentHandler['collect']>[1];

/** A collected payment and the handler that took it. */
export interface Collected {
  trackingCode: string;
  saved?: SavedPayment;
  handler: PaymentHandler;
  /** This payment was held by the seller: an earlier try took it and delivered nothing. */
  wasHeld?: boolean;
  /** The other payments the seller still holds, which could not go back. The caller keeps them. */
  stillHeld?: PendingPayment[];
}

/** How long an unknown charge can be asked about: under the 24 hours Stripe keeps an idempotency key. */
const ASK_WINDOW_MS = 23 * 3_600_000;

type Seller = { ghii: string; owner: string; psp?: unknown };
type PaidFor = Pick<CheckoutSessionRecord, 'sellerGhii' | 'currency'> & { total: number };

/** What the provider says now of one payment that was not settled. */
type Answer =
  | { is: 'made'; pending: PendingPayment; payment: { trackingCode: string; saved?: SavedPayment; handler: PaymentHandler }; seller: Seller }
  /** `word`: only the seller's record says so, and the provider cannot be asked. */
  | { is: 'returned'; pending: PendingPayment; trackingCode: string; word?: boolean }
  | { is: 'not_made'; pending: PendingPayment }
  /** The seller has it, and it can be neither used nor returned from here: another payment key, no handler, an open dispute, or a seller's record that says the opposite of the provider. */
  | { is: 'stuck'; pending: PendingPayment; why?: 'disputed' | 'two_answers' }
  | { is: 'unknown'; pending: PendingPayment };

/**
 * An earlier payment of this purchase is with the seller, it does not pay for the purchase as it is now, and
 * it could not be returned. Nothing new was charged. `pending` is what the purchase keeps.
 */
export class EarlierPaymentHeldError extends PaymentError {
  constructor(reference: string, held: PendingPayment, public pending: PendingPayment[], why: WhyHeld) {
    super(why === 'said_returned' ? 'EARLIER_PAYMENT_RETURNED' : 'EARLIER_PAYMENT_HELD', why === 'no_answer' ? 502 : 409, heldSentence(reference, held, why));
  }
}

/**
 * Why nothing new is charged. `two_answers`: the seller's record says returned and the provider says held.
 * `said_returned`: only the seller's word says so, and the buyer reads it once before they pay again.
 */
type WhyHeld = 'not_returned' | 'stuck' | 'disputed' | 'two_answers' | 'said_returned' | 'no_answer';

/** What the buyer reads: which payment it is, that nothing new was charged, and every way on from here. */
function heldSentence(reference: string, held: PendingPayment, why: WhyHeld): string {
  const money = `${(held.amount / 1_000_000).toFixed(2)} ${held.currency}`;
  if (why === 'no_answer') {
    return `An earlier payment of ${money} for this checkout is with the seller, and the payment provider does not answer about it now. Nothing new was charged. Try again in a minute.`;
  }
  if (why === 'said_returned') {
    return `The seller recorded that your earlier payment of ${money} for this checkout went back to you. This server cannot check that. Nothing was charged now. `
      + 'If the money is with you, pay for this checkout again: that is a new payment of the whole price. '
      + `If it is not, first contact the seller, or the people who run this server, with the reference ${reference}.`;
  }
  // A payment the provider answers for is settled there. For any other, the seller's record settles it.
  const asked = why !== 'stuck' && !!getPaymentHandler(held.handler)?.holds;
  const what = why === 'two_answers'
    ? `The seller recorded that an earlier payment for this checkout went back to you, but the payment provider says that the seller still has ${money} of it.`
    : held.taken?.partly
      ? `An earlier payment for this checkout went back to you in part, and ${money} of it is still with the seller. It could not be returned now.`
      : why === 'disputed'
        ? `Your bank was asked to return an earlier payment of ${money} for this checkout, and it has not decided yet.`
        : `An earlier payment of ${money} for this checkout is with the seller, and it could not be returned now.`;
  const next = why === 'disputed' || why === 'two_answers'
    ? why === 'disputed' ? 'Complete this checkout again after the decision: the payment then pays for it, or you pay again. ' : ''
    : held.taken?.partly
      ? 'A payment that went back in part does not pay for this checkout. Complete it again later: the rest is returned first, and then you pay the whole price once. '
      : why === 'not_returned'
        ? 'It pays for the items it was made for: put them back into this checkout and complete it again, and nothing more is charged. '
        : '';
  return `${what} Nothing new was charged, so that you do not pay twice. ${next}`
    + `Or contact the seller, or the people who run this server, with the reference ${reference}: the seller has a record of the payment. `
    + (asked
      ? 'The seller returns it in their account at the payment provider (Stripe), and this checkout then takes a new payment. '
      : `When the money is back with you, the seller sets status to "returned" in their record ${UNDELIVERED_PREFIX}${reference}, and this checkout then takes a new payment. `)
    + 'If you do not want to wait, a new checkout for the same items takes a new payment, and the seller still owes you this one.';
}

/** The entry of a payment that was taken, delivered nothing and did not go back, for the purchase's list. */
export function heldPayment(ctx: PaymentContext, a: {
  handler: string; seller: Seller; amount: number; currency: string; trackingCode: string; saved?: SavedPayment;
}): PendingPayment {
  return {
    handler: a.handler, instrument: '', amount: a.amount, currency: a.currency, chargeKey: a.trackingCode, at: new Date().toISOString(),
    seller: { ghii: a.seller.ghii, owner: a.seller.owner, account: sellerAccountMark(ctx.config, a.seller.psp) ?? '' },
    taken: { trackingCode: a.trackingCode, ...(a.saved ? { saved: a.saved } : {}) },
  };
}

/** Whether a payment is for this seller and what is left of it is this amount, so that it pays for the purchase as it is now. */
export const paysFor = (p: PendingPayment, s: PaidFor): boolean => p.seller.ghii === s.sellerGhii && p.amount === s.total && p.currency === s.currency;

/** A definite "this was not charged": a refusal of the provider, not a missing key or an error on its side. */
function refused(err: unknown): boolean {
  const e = err as { statusCode?: unknown; code?: unknown } | null;
  return typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500 && e.code !== 'PSP_NOT_CONFIGURED';
}

/** Ask about one unknown charge, at the seller and on the account it was made for. */
async function ask(ctx: PaymentContext, args: CollectArgs, pending: PendingPayment): Promise<Answer> {
  const handler = getPaymentHandler(pending.handler);
  const psp = await readPsp(ctx.storage, pending.seller.ghii);
  if (!handler || sellerAccountMark(ctx.config, psp) !== pending.seller.account) return { is: 'unknown', pending };
  const seller: Seller = { ghii: pending.seller.ghii, owner: pending.seller.owner, psp };
  try {
    const made = await handler.collect(ctx, {
      ...args, instrument: pending.instrument, amount: pending.amount, currency: pending.currency,
      attempt: pending.attempt, saveForLater: pending.saveForLater, seller, repeat: true, whole: true, chargeKey: pending.chargeKey,
    });
    return { is: 'made', pending, payment: { ...made, handler }, seller };
  } catch (err) {
    if (err instanceof ReturnedPaymentError && err.partly) {
      // Known now, and not whole: from here it is a payment the seller holds, as one of a failed delivery.
      await resolvePossiblePayment(ctx.storage, seller.ghii, args.reference, pending.chargeKey, { status: 'charged', trackingCode: err.trackingCode });
      const held = heldPayment(ctx, { handler: pending.handler, seller, amount: pending.amount, currency: pending.currency, trackingCode: err.trackingCode });
      return askHeld(ctx, args.reference, held, held.taken!);
    }
    if (err instanceof ReturnedPaymentError) return { is: 'returned', pending, trackingCode: err.trackingCode };
    if (!(err instanceof PossiblePaymentError) && refused(err)) return { is: 'not_made', pending };
    logger.warn('[commerce] an earlier charge of a purchase still has no answer', { reference: args.reference, seller: pending.seller.ghii, error: String(err) });
    return { is: 'unknown', pending };
  }
}

/**
 * Ask what the seller still holds of a payment. The provider decides when it can be asked; the seller's own
 * record does when it cannot (a stablecoin transfer, an account the seller's key no longer opens). When the
 * record says returned and the provider says held, the payment is neither used nor returned: the seller may
 * have sent the money in another way, so a refund could pay it back twice. Never a request that could charge.
 * The entry it answers with has what is left, so the caller compares and returns that.
 */
async function askHeld(ctx: PaymentContext, reference: string, pending: PendingPayment, taken: NonNullable<PendingPayment['taken']>): Promise<Answer> {
  const trackingCode = taken.trackingCode;
  const said = await saysReturned(ctx, pending.seller.ghii, reference, trackingCode);
  /** The seller's word, or `otherwise` when they said nothing. */
  const word = (otherwise: Answer): Answer => (said ? { is: 'returned', pending, trackingCode, word: true } : otherwise);
  const handler = getPaymentHandler(pending.handler);
  if (!handler) return word({ is: 'stuck', pending });
  const psp = await readPsp(ctx.storage, pending.seller.ghii);
  const seller: Seller = { ghii: pending.seller.ghii, owner: pending.seller.owner, psp };
  const made = (p: PendingPayment): Answer => ({ is: 'made', pending: p, payment: { trackingCode, saved: taken.saved, handler }, seller });
  if (!handler.holds) return word(made(pending));
  // A seller who changed their payment key: the payment is on the account the earlier one opens.
  if (sellerAccountMark(ctx.config, psp) !== pending.seller.account) return word({ is: 'stuck', pending });
  try {
    const now = await handler.holds(ctx, { trackingCode, seller });
    if (!now.held) return { is: 'returned', pending, trackingCode };
    const left = now.left === undefined ? pending : { ...pending, amount: now.left, taken: { ...taken, partly: true } };
    // Not used and not returned while the bank decides: a delivery now could end without the money.
    if (now.disputed) return { is: 'stuck', pending: left, why: 'disputed' };
    return said ? { is: 'stuck', pending: left, why: 'two_answers' } : made(left);
  } catch (err) {
    logger.warn('[commerce] the provider did not say whether the seller still holds an earlier payment', { reference, seller: seller.ghii, trackingCode: taken.trackingCode, error: String(err) });
    return refused(err) ? word({ is: 'stuck', pending }) : { is: 'unknown', pending };
  }
}

/** Whether the seller's record of a payment says that its money went back. Logged: the payment is not used then. */
async function saysReturned(ctx: PaymentContext, sellerGhii: string, reference: string, trackingCode: string): Promise<boolean> {
  const said = await recordSaysReturned(ctx.storage, sellerGhii, reference, trackingCode);
  if (said) logger.warn('[commerce] an earlier payment is not used: the seller\'s record says that its money went back', { reference, seller: sellerGhii, trackingCode });
  return said;
}

/**
 * The refusal the buyer reads once before a new payment replaces one that only the seller's word calls
 * returned, or null. They were told that completing again charges nothing more, and a card would be charged
 * with no step of theirs in between. `pending` is the purchase's list, with those payments marked as told.
 */
function tellOnce(reference: string, answers: Answer[], pending: PendingPayment[]): EarlierPaymentHeldError | null {
  const word = answers.filter(a => a.is === 'returned' && a.word && !a.pending.taken?.told).map(a => a.pending);
  if (!word.length) return null;
  const told = pending.map(p => (word.includes(p) ? { ...p, taken: { ...p.taken!, told: true } } : p));
  return new EarlierPaymentHeldError(reference, word[0]!, told, 'said_returned');
}

/** The entry of a payment made for the purchase as it is now, for a refusal that names it. */
function entryOf(ctx: PaymentContext, handler: PaymentHandler, args: CollectArgs, session: CheckoutSessionRecord, trackingCode: string): PendingPayment {
  const seller = { ghii: session.sellerGhii, owner: session.sellerOwner, psp: args.seller?.psp };
  return heldPayment(ctx, { handler: handler.id, seller, amount: args.amount, currency: args.currency, trackingCode });
}

/**
 * Refuse a payment the provider just answered as held (a repeated charge, a card page) when the seller's
 * record of it says returned. It goes on the purchase's list, beside `others`, so the next try asks again.
 */
async function refuseTwoAnswers(
  ctx: PaymentContext, handler: PaymentHandler, args: CollectArgs, session: CheckoutSessionRecord, trackingCode: string, others: PendingPayment[],
): Promise<void> {
  if (!await saysReturned(ctx, session.sellerGhii, args.reference, trackingCode)) return;
  const held = entryOf(ctx, handler, args, session, trackingCode);
  throw new EarlierPaymentHeldError(args.reference, held, [...others, held], 'two_answers');
}

/** Keep the seller's record of a payment that stays with them: what is left of it, or a new record when there is none. */
async function recordHeld(ctx: PaymentContext, session: CheckoutSessionRecord, held: PendingPayment, refund: RefundOutcome): Promise<void> {
  const { ghii, owner } = held.seller;
  const trackingCode = held.taken?.trackingCode ?? held.chargeKey;
  if (held.taken && await noteWhatIsLeft(ctx.storage, ghii, session.id, trackingCode, held.amount)) return;
  await recordUndeliveredPayment(ctx, {
    session: { ...session, sellerGhii: ghii, sellerOwner: owner, currency: held.currency },
    trackingCode, rail: held.handler, refund, amount: held.amount,
    reason: 'The purchase was changed or paid in another way after this payment, whose outcome was not known at the time.',
  });
}

/**
 * Return a payment this purchase is not paid with, at the seller who took it. Answers the entry to keep when
 * it did not go back, or null when it did.
 */
async function giveBack(ctx: PaymentContext, session: CheckoutSessionRecord, found: Extract<Answer, { is: 'made' }>): Promise<PendingPayment | null> {
  const { pending, payment, seller } = found;
  const refund = await refundCollected(ctx, payment.handler, {
    buyerGhii: session.buyerGhii, amount: pending.amount, trackingCode: payment.trackingCode, seller,
    // A held payment was refused a refund before, and Stripe keeps a refusal under its key for a day. A new
    // key cannot return it twice: the provider was just asked, and refuses more than what is left of it.
    ...(pending.taken ? {} : { refundKey: `${payment.trackingCode}-changed` }),
  });
  const back = refund.outcome === 'refunded' || refund.outcome === 'nothing_captured';
  logger.warn('[commerce] an earlier payment of a purchase that does not pay for it was looked at', { reference: session.id, seller: seller.ghii, trackingCode: payment.trackingCode, refund: refund.outcome });
  if (back) {
    if (pending.taken) await settleUndeliveredPayment(ctx.storage, seller.ghii, session.id, payment.trackingCode, 'returned');
    return null;
  }
  const held = pending.taken ? pending : heldPayment(ctx, {
    handler: payment.handler.id, seller, amount: pending.amount, currency: pending.currency, trackingCode: payment.trackingCode, saved: payment.saved,
  });
  await recordHeld(ctx, session, held, refund);
  return held;
}

/** Close the records an answer settles: the possible payment's, or the undelivered payment's when its money is back. */
async function closeRecords(ctx: PaymentContext, reference: string, a: Answer): Promise<void> {
  const seller = a.pending.seller.ghii;
  if (a.pending.taken) {
    if (a.is === 'returned') await settleUndeliveredPayment(ctx.storage, seller, reference, a.trackingCode, 'returned');
    return;
  }
  if (a.is === 'unknown' || a.is === 'stuck') return;
  await resolvePossiblePayment(ctx.storage, seller, reference, a.pending.chargeKey,
    a.is === 'made' ? { status: 'charged', trackingCode: a.payment.trackingCode }
      : a.is === 'returned' ? { status: 'returned', trackingCode: a.trackingCode } : { status: 'not_charged' });
}

/**
 * Return every payment that does not pay for the purchase, and close the records. `keep` names the one that
 * does. Answers the entries of those that are still with a seller.
 */
async function settleOthers(ctx: PaymentContext, session: CheckoutSessionRecord, answers: Answer[], keep: string | undefined): Promise<PendingPayment[]> {
  const still: PendingPayment[] = [];
  // The same payment can have two answers: the held one, and the charge that found it again.
  const seen = new Set<string | undefined>([keep]);
  for (const a of answers) {
    if (a.is === 'stuck') {
      await recordHeld(ctx, session, a.pending, { outcome: 'not_possible', detail: a.why === 'disputed' ? 'The buyer\'s bank has not decided about this payment yet.' : 'This server cannot reach the payment with the seller\'s present payment settings.' });
      still.push(a.pending);
    }
    if (a.is === 'made' && !seen.has(a.payment.trackingCode)) {
      seen.add(a.payment.trackingCode);
      const kept = await giveBack(ctx, session, a);
      if (kept) still.push(kept);
    }
    await closeRecords(ctx, session.id, a);
  }
  return still;
}

/**
 * Collect with `args`, after every payment of earlier tries was asked about. `session` is the
 * purchase as its records name it: its id, its buyer, its seller, its lines. `prepaid` says that the
 * buyer's new payment is made already (a card page), so an earlier one goes back and the new one is
 * taken. The answer names the handler that took the payment, which a payout and a refund go through:
 * it is the earlier one's when the earlier payment is the payment.
 */
export async function collectPayment(
  ctx: PaymentContext, handler: PaymentHandler, args: CollectArgs,
  opts: { pending?: PendingPayment[]; session: CheckoutSessionRecord; prepaid?: boolean },
): Promise<Collected> {
  const { session } = opts;
  const pendings = (opts.pending ?? []).filter(p => p.taken || Date.now() - Date.parse(p.at) <= ASK_WINDOW_MS);
  const answers: Answer[] = [];
  for (const p of pendings) answers.push(p.taken ? await askHeld(ctx, args.reference, p, p.taken) : await ask(ctx, args, p));

  // One without an answer may be the payment: nothing is charged, returned or closed until it is known.
  const unknown = answers.find(a => a.is === 'unknown')?.pending;
  if (unknown?.taken) throw new EarlierPaymentHeldError(args.reference, unknown, pendings, 'no_answer');
  if (unknown) {
    throw new PossiblePaymentError(args.reference, {
      chargeKey: unknown.chargeKey, description: `AIMEAT checkout ${args.reference}`, amountMicros: unknown.amount, currency: unknown.currency,
      reason: 'The payment provider still does not say what came of an earlier charge.',
    }, pendings);
  }

  if (opts.prepaid) {
    // The card page is read before anything goes back: it may be the payment the seller holds.
    const page = await handler.collect(ctx, args);
    const own = answers.find(a => a.pending.taken?.trackingCode === page.trackingCode);
    const pays = !own || (own.is === 'made' && !own.pending.taken?.partly);
    if (!own) await refuseTwoAnswers(ctx, handler, args, session, page.trackingCode, pendings);
    const stillHeld = await settleOthers(ctx, session, answers, pays ? page.trackingCode : undefined);
    if (pays) return { ...page, handler, ...(own ? { wasHeld: true } : {}), stillHeld };
    // The page's payment went back, or a part of it did and the rest goes back now: it is no payment.
    const left = stillHeld.find(p => p.taken?.trackingCode === page.trackingCode);
    if (left) throw new EarlierPaymentHeldError(args.reference, left, stillHeld, whyHeld(answers, left));
    throw new ReturnedPaymentError(page.trackingCode);
  }

  const payment = answers.find((a): a is Extract<Answer, { is: 'made' }> => a.is === 'made'
    && paysFor(a.pending, { sellerGhii: session.sellerGhii, currency: args.currency, total: args.amount }));
  const tell = payment ? null : tellOnce(args.reference, answers, pendings);
  if (tell) throw tell;
  const still = await settleOthers(ctx, session, answers, payment?.payment.trackingCode);
  if (payment) return { ...payment.payment, ...(payment.pending.taken ? { wasHeld: true } : {}), stillHeld: still };
  if (still.length) throw new EarlierPaymentHeldError(args.reference, still[0]!, still, whyHeld(answers, still[0]!));

  try {
    return await collectNew(ctx, handler, { ...args, whole: true, ...(answers.length ? { repeat: true } : {}) }, session);
  } catch (err) {
    // Settled or not is unknown: kept for the seller and the operator. The earlier ones have their answer.
    if (err instanceof PossiblePaymentError) await recordPossiblePaymentOf(ctx, session, handler.id, err);
    throw err;
  }
}

/**
 * The buyer's new payment. When the provider answers with one that went back, a new charge, because the buyer
 * asked to pay. Of one that went back in part, the rest first. One the provider says is held, and the
 * seller's record says is returned, delivers nothing and is followed by no charge.
 */
async function collectNew(ctx: PaymentContext, handler: PaymentHandler, args: CollectArgs, session: CheckoutSessionRecord): Promise<Collected> {
  const collect = async (a: CollectArgs): Promise<Collected> => {
    const made = { ...await handler.collect(ctx, a), handler };
    await refuseTwoAnswers(ctx, handler, args, session, made.trackingCode, []);
    return made;
  };
  try {
    return await collect(args);
  } catch (err) {
    if (!(err instanceof ReturnedPaymentError)) throw err;
    if (err.partly) await returnRest(ctx, handler, args, session, err.trackingCode);
    else await settleUndeliveredPayment(ctx.storage, session.sellerGhii, args.reference, err.trackingCode, 'returned');
    logger.info('[commerce] a repeated charge was one whose money went back; the buyer is charged again', { reference: args.reference, trackingCode: err.trackingCode });
    // A number no earlier try used, so the charge has a key of its own.
    return collect({ ...args, attempt: Date.now(), repeat: false });
  }
}

/** Return what is left of a repeated charge that is not on the purchase's list. Throws EarlierPaymentHeldError when it stays. */
async function returnRest(ctx: PaymentContext, handler: PaymentHandler, args: CollectArgs, session: CheckoutSessionRecord, trackingCode: string): Promise<void> {
  const held = entryOf(ctx, handler, args, session, trackingCode);
  const answers = [await askHeld(ctx, args.reference, held, held.taken!)];
  if (answers[0]!.is === 'unknown') throw new EarlierPaymentHeldError(args.reference, held, [held], 'no_answer');
  const still = await settleOthers(ctx, session, answers, undefined);
  if (still.length) throw new EarlierPaymentHeldError(args.reference, still[0]!, still, whyHeld(answers, still[0]!));
}

/**
 * Settle the payments the seller holds for this purchase without charging anything: before a card page is
 * opened, and for a purchase that costs nothing now. Answers the held payment that pays for the purchase
 * as it is, when there is one, and otherwise returns them. `pending` is what the purchase keeps: what
 * could not go back, and the unknown charges, which are not asked about here because the question is a
 * request that could charge. `refusal` says why a new payment waits, when a seller still holds one.
 */
export async function settleHeldPayments(ctx: PaymentContext, session: CheckoutSessionRecord): Promise<{
  pays: PendingPayment | null; pending: PendingPayment[]; refusal: EarlierPaymentHeldError | null;
}> {
  const all = session.pendingPayments ?? [];
  const others = all.filter(p => !p.taken);
  const answers: Answer[] = [];
  for (const p of all) if (p.taken) answers.push(await askHeld(ctx, session.id, p, p.taken));
  const pays = session.total > 0 ? answers.find(a => a.is === 'made' && paysFor(a.pending, session))?.pending ?? null : null;
  if (pays) return { pays, pending: all, refusal: null };
  const tell = session.total > 0 ? tellOnce(session.id, answers, all) : null;
  if (tell) return { pays: null, pending: tell.pending, refusal: tell };
  const silent = answers.filter(a => a.is === 'unknown').map(a => a.pending);
  const still = [...silent, ...await settleOthers(ctx, session, answers, undefined)];
  const pending = [...others, ...still];
  return { pays: null, pending, refusal: still.length ? new EarlierPaymentHeldError(session.id, still[0]!, pending, whyHeld(answers, still[0]!)) : null };
}

/** Why a payment is still with its seller: the refund did not go through, it cannot be reached from here, its bank decides, or nobody answers. */
function whyHeld(answers: Answer[], held: PendingPayment): WhyHeld {
  const a = answers.find(x => x.pending === held);
  if (a?.is === 'stuck') return a.why ?? 'stuck';
  return a?.is === 'unknown' ? 'no_answer' : 'not_returned';
}
