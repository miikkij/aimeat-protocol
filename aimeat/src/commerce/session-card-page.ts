/**
 * @file src/commerce/session-card-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A checkout session and the card pages opened for it: the late card page rule of
 *   commerce/late-card-page.ts, for the one kind of purchase that can hold several pages.
 *
 *   WHY. A card page is paid on Stripe, on the seller's account, before the node is told. It stays
 *   payable for at least 30 minutes after it was opened, also when the checkout ends sooner, was
 *   cancelled, was changed, was paid with another page, or its seller's account was closed. The
 *   completion refused such a checkout before it looked at the page, and the webhook answered that the
 *   checkout was closed: the seller kept the money, the buyer got nothing, and nobody was told (security
 *   review portion 34, F-4a8f4b62e6).
 *
 *   THE RULE. A checkout whose page was paid is completed when it still can be, also after its expiry
 *   (session-service.ts). When it cannot be, refusePaidPage reads the page back from Stripe:
 *     - not paid: the refusal is answered as it is;
 *     - it is the payment that completed the checkout, or its money went back already: the same;
 *     - paid: the payment goes back, once, and the refusal says so. When Stripe does not take the
 *       refund, the seller holds the money as an undelivered payment and is told, with the operator
 *       (undelivered-payment.ts).
 *   The refund is claimed on the session's version (`returnedPayments`), and the payment joins
 *   `refundedTrackingCodes`, so a completion at the same moment cannot take it as payment. A claim that
 *   has no outcome after two minutes is taken over: its request stopped, and the refund's own key makes
 *   Stripe answer a second request with the first refund.
 *
 *   ONLY PAGES THE NODE OPENED for this checkout count. A page the seller made on their own Stripe with
 *   the checkout's id completes nothing (F-46fb32636b).
 *
 *   A PAGE WITHOUT A PURCHASE (returnOrphanPage). The buyer removed the checkout, or its record's
 *   lifetime ended, and the page was paid after that. The page names the node that opened it, so this
 *   node returns the money of its own pages and leaves another node's alone.
 *   A PAYMENT THE SELLER HOLDS. A page's payment that could not go back stays on an open checkout
 *   (`pendingPayments`, commerce/collect-payment.ts), as one of a failed delivery does. Before a new page
 *   is opened, settleBeforeCardPage uses it or returns it: a person cannot pay on a second page while the
 *   first payment is with the seller. When it pays for the checkout as it is, the answer is the address the
 *   person comes back to after paying, with that payment as the instrument, so nobody pays again.
 * @structure cardPageOf · notOurCardPage · PaidPageRefused · refusePaidPage · settleBeforeCardPage · returnOrphanPage
 * @usage
 *   const page = cardPageOf(session, handlerId, instrument);
 *   if (page) return refusePaidPage(ctx, session, key, page, refusal);   // always throws
 *   const ready = await settleBeforeCardPage(ctx, session, returnUrl);   // before a page is opened
 * @version-history
 *   v1.2.0 — 2026-12-25 — The payment of a page goes back also when the buyer's account was erased while Stripe
 *     answered; it answered PAYMENT_BEING_RETURNED and returned nothing. Nothing is written under the name of a
 *     seller or a buyer whose account is gone (security review portion 58).
 *   v1.1.1 — 2026-12-22 — What goes back is what is left of the page's payment after a refund the seller made
 *     by hand (security review portion 34, change-prover).
 *   v1.1.0 — 2026-12-22 — A page's payment that did not go back stays on the checkout, and no new page is
 *     opened before it is used or returned: settleBeforeCardPage (security review portion 34, change-prover).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-4a8f4b62e6, F-46fb32636b).
 */
import type { CheckoutSessionRecord, PaymentContext, PendingPayment, RefundOutcome } from './types.js';
import { CommerceError } from './errors.js';
import { PaymentError, getPaymentHandler } from './payment-handlers.js';
import { STRIPE_CHECKOUT_HANDLER_ID, readCardPage, paidReturnUrl, type CardPageFacts } from './stripe-checkout.js';
import { temporaryFailure } from './late-card-page.js';
import { refundCollected, refundSentence, recordUndeliveredPayment, settleUndeliveredPayment } from './undelivered-payment.js';
import { heldPayment, settleHeldPayments } from './collect-payment.js';
import { claimSessionForCompletion, releaseSessionClaim } from './session-claim.js';
import { readPsp } from './psp-record.js';
import { paymentAccounts } from './payment-accounts.js';
import { AccountGoneError } from '../services/account/late-write.js';
import { accountMark } from '../services/account/mark.js';
import { erasedPartyPseudonym } from '../storage/erased-party.js';
import { sessionRecordTtlHours, sessionRecordKey } from './session-record.js';
import { readStoredSession } from './session-shared.js';
import { updateMemoryRecord, UNCHANGED } from '../services/record-cas.js';
import { localAccountName, localAccountOf } from '../utils/gaii.js';
import { logger } from '../utils/logger.js';

/** How long a refund that was begun may stand without an outcome before another request takes it over. */
const RETURN_STALE_MS = 2 * 60_000;

/** The card page of this checkout that a completion names as its payment, or null (another rail, or another page). */
export function cardPageOf(session: CheckoutSessionRecord, handlerId: string | undefined, instrument: unknown): string | null {
  if (handlerId !== STRIPE_CHECKOUT_HANDLER_ID || typeof instrument !== 'string') return null;
  return session.cardPages?.includes(instrument) ? instrument : null;
}

/**
 * The refusal of a completion that names a card page the node did not open for this checkout, or null.
 * A checkout with no list at all is older than the list of pages and is taken as before.
 */
export function notOurCardPage(session: CheckoutSessionRecord, handlerId: string | undefined, instrument: unknown): PaymentError | null {
  if (handlerId !== STRIPE_CHECKOUT_HANDLER_ID || typeof instrument !== 'string' || !session.cardPages) return null;
  if (session.cardPages.includes(instrument)) return null;
  // The payment the seller holds, as settleBeforeCardPage named it: collectPayment asks about it first.
  if (session.pendingPayments?.some(p => p.taken?.trackingCode === instrument)) return null;
  return new PaymentError('PAYMENT_MISMATCH', 409, 'That card payment was not made on a card page of this checkout. Open the card page of this checkout to pay.');
}

/** A refusal of a checkout whose card page was paid, with what happened to that payment. */
export class PaidPageRefused extends CommerceError {
  constructor(refusal: { code: string; statusCode: number; message: string }, public outcome: RefundOutcome['outcome'], sentence: string) {
    super(refusal.code, refusal.statusCode, `${refusal.message.trim()}${/[.!?]$/.test(refusal.message.trim()) ? '' : '.'} ${sentence}`);
  }
}

/** What the buyer reads about the payment of a card page that did not complete the checkout. */
function pageSentence(outcome: RefundOutcome['outcome'], sessionId: string, sellerGone = false): string {
  return outcome === 'refunded' ? 'The payment you made on this card page was refunded.' : refundSentence({ outcome }, sessionId, { sellerGone });
}

interface Refusal extends Error { code: string; statusCode: number }

/**
 * Refuse a completion of `session` that names its card page `page`, after the page's payment was
 * looked at and, when it was made, returned. Always throws: the refusal itself when nobody paid on the
 * page, a PaidPageRefused when somebody did, or the error of a provider that did not answer, which a
 * later try or the webhook asks again.
 */
export async function refusePaidPage(asked: PaymentContext, session: CheckoutSessionRecord, key: string, page: string, refusal: Refusal): Promise<never> {
  if (temporaryFailure(refusal)) throw refusal;
  const accounts = asked.accounts ?? await paymentAccounts(asked.storage, [session.sellerGhii, session.buyerGhii]);
  const ctx: PaymentContext = { ...asked, accounts };
  const stored = await readStoredSession(ctx.storage, session.buyerGhii, session.id);
  // Another completion is at work on this checkout, perhaps with this very payment: it decides.
  if (!stored || stored.status === 'completing') throw refusal;
  // The page is on the Stripe of the seller it was opened for, whoever sells the cart now.
  const sellerGhii = stored.cardPageSellers?.[page] ?? session.sellerGhii;
  await accounts.add(sellerGhii);
  const psp = await readPsp(ctx.storage, sellerGhii);
  const facts = await readCardPage(ctx.config, psp, page);
  if (!facts || facts.reference !== session.id || !facts.paid || !facts.payment) throw refusal;
  if (stored.receipt?.trackingCode === facts.payment) throw refusal;

  const payment = facts.payment;
  const held = heldPayment(ctx, {
    handler: STRIPE_CHECKOUT_HANDLER_ID, seller: { ghii: sellerGhii, owner: localAccountName(sellerGhii), psp },
    amount: facts.left, currency: facts.currency || session.currency, trackingCode: payment,
  });
  type Turn = 'mine' | 'busy' | RefundOutcome['outcome'];
  let turn: Turn = 'busy';
  await updateMemoryRecord(ctx.storage, session.buyerGhii, key, rec => {
    const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
    turn = 'busy';
    // The buyer's account was erased while Stripe answered, and the checkout with it. Nobody else holds this
    // payment: it goes back here. Two requests that both do it return it once (giveBack's refund key).
    if (!cur) { turn = facts.refunded ? 'refunded' : 'mine'; return UNCHANGED; }
    if (cur.status === 'completing') return UNCHANGED;
    const before = cur.returnedPayments?.[payment];
    if (before?.outcome) { turn = before.outcome; return UNCHANGED; }
    // Back with the buyer already: Stripe says so, or the completion that failed to deliver returned it.
    const back = facts.refunded || (!before && (cur.refundedTrackingCodes ?? []).includes(payment));
    if (before && !back && Date.now() - Date.parse(before.at) < RETURN_STALE_MS) return UNCHANGED;
    turn = back ? 'refunded' : 'mine';
    return sessionWrite(withReturn(cur, held, back ? 'refunded' : undefined));
  });
  const settled = turn as Turn;
  if (settled === 'busy') {
    throw new CommerceError('PAYMENT_BEING_RETURNED', 409, 'The payment of this card page is being returned right now. Read the checkout again in a minute.');
  }
  if (settled !== 'mine') throw new PaidPageRefused(refusal, settled, pageSentence(settled, session.id));

  const { outcome, sellerGone } = await giveBack(ctx, { sellerGhii, psp, facts, session: { ...session, sellerGhii }, reason: `${refusal.code}: ${refusal.message}` });
  const note = (keep: PendingPayment | null) => updateMemoryRecord(ctx.storage, session.buyerGhii, key, rec => {
    const cur = (rec?.value ?? null) as CheckoutSessionRecord | null;
    return cur ? sessionWrite(withReturn(cur, held, outcome, keep)) : UNCHANGED;
  });
  try {
    // The checkout names the seller of a payment that stays with them, so it is written while they are here.
    await accounts.write([sellerGhii], () => note(held));
  } catch (err) {
    if (!(err instanceof AccountGoneError)) throw err;
    await note(null);
  }
  // A failed delivery left this payment with the seller, and it has gone back now.
  if (outcome === 'refunded') await settleUndeliveredPayment(ctx.storage, sellerGhii, session.id, payment, 'returned');
  logger.warn('[commerce] a paid card page came back for a checkout that cannot be completed with it', { session: session.id, code: refusal.code, status: stored.status, refund: outcome });
  throw new PaidPageRefused(refusal, outcome, pageSentence(outcome, session.id, sellerGone));
}

/**
 * The session with one payment marked as returned, or as being returned. A new page then has a key of its
 * own (updatedAt). One that did not go back stays on the list of a checkout that is not completed, as `keep`:
 * null when its seller's account was erased, because nobody here can use or return it then.
 */
function withReturn(cur: CheckoutSessionRecord, held: PendingPayment, outcome: RefundOutcome['outcome'] | undefined, keep: PendingPayment | null = held): CheckoutSessionRecord {
  const now = new Date().toISOString();
  const payment = held.chargeKey;
  const others = (cur.pendingPayments ?? []).filter(p => p.taken?.trackingCode !== payment);
  const pending = !outcome ? cur.pendingPayments ?? []
    : keep && cur.status !== 'completed' && (outcome === 'failed' || outcome === 'not_possible') ? [...others, keep] : others;
  return {
    ...cur, updatedAt: now, pendingPayments: pending.length ? pending : undefined,
    refundedTrackingCodes: [...(cur.refundedTrackingCodes ?? []).filter(c => c !== payment), payment].slice(-20),
    returnedPayments: { ...(cur.returnedPayments ?? {}), [payment]: { at: cur.returnedPayments?.[payment]?.at ?? now, ...(outcome ? { outcome } : {}) } },
  };
}

const sessionWrite = (next: CheckoutSessionRecord) => ({
  value: next as unknown as Record<string, unknown>, visibility: 'owner' as const, tags: ['commerce'], ttlHours: sessionRecordTtlHours(next),
});

/**
 * Before a card page is opened for a checkout: use or return the payments the seller holds from earlier
 * tries, under the same claim a completion takes, so the two never run at once. Answers the session to
 * open the page for, or `paid`: the address with the held payment that completes the checkout as it is.
 * Throws EARLIER_PAYMENT_HELD when one could not go back.
 */
export async function settleBeforeCardPage(ctx: PaymentContext, asked: CheckoutSessionRecord, returnUrl: string): Promise<{
  session: CheckoutSessionRecord; paid?: { url: string; stripeSession: string };
}> {
  if (asked.status !== 'open' || asked.total <= 0 || !asked.pendingPayments?.some(p => p.taken)) return { session: asked };
  const key = sessionRecordKey(asked.id);
  await claimSessionForCompletion(ctx.storage, asked, key);
  let session = await readStoredSession(ctx.storage, asked.buyerGhii, asked.id) ?? asked;
  let settled: Awaited<ReturnType<typeof settleHeldPayments>> | null = null;
  try {
    settled = await settleHeldPayments(ctx, session);
  } finally {
    if (settled) session = { ...session, pendingPayments: settled.pending.length ? settled.pending : undefined };
    await releaseSessionClaim(ctx.storage, session, key);
  }
  if (settled.refusal) throw settled.refusal;
  const code = settled.pays?.taken?.trackingCode;
  session = await readStoredSession(ctx.storage, asked.buyerGhii, asked.id) ?? session;
  return code ? { session, paid: { url: paidReturnUrl(returnUrl, session.id, code), stripeSession: code } } : { session };
}

/** Return what is left of the payment of one card page, or keep it as undelivered for the seller and the operator. */
async function giveBack(ctx: PaymentContext, a: {
  sellerGhii: string; psp: unknown; facts: CardPageFacts; session: CheckoutSessionRecord; reason: string;
}): Promise<{ outcome: RefundOutcome['outcome']; sellerGone: boolean }> {
  const payment = a.facts.payment!;
  const handler = getPaymentHandler(STRIPE_CHECKOUT_HANDLER_ID);
  const refund: RefundOutcome = handler
    ? await refundCollected(ctx, handler, {
      buyerGhii: a.session.buyerGhii, amount: a.facts.left, trackingCode: payment, refundKey: `${payment}-page`,
      seller: { ghii: a.sellerGhii, owner: localAccountName(a.sellerGhii), psp: a.psp },
    })
    : { outcome: 'failed', detail: 'This server has no card page handler now.' };
  let sellerGone = false;
  if (refund.outcome === 'failed' || refund.outcome === 'not_possible') {
    ({ sellerGone } = await recordUndeliveredPayment(ctx, {
      session: { ...a.session, currency: a.facts.currency || a.session.currency }, amount: a.facts.left,
      trackingCode: payment, rail: STRIPE_CHECKOUT_HANDLER_ID, refund, reason: a.reason,
    }));
  }
  return { outcome: refund.outcome, sellerGone };
}

/**
 * A paid card page the seller's webhook names and no purchase of this node matches: when this node
 * opened it, its payment goes back. Answers whether money was returned (or is kept as undelivered for
 * the seller). Asked again for the same page it does nothing more: the page then reads as refunded, and
 * the refund has its own key. Throws when Stripe does not answer, so the event is sent again.
 */
export async function returnOrphanPage(asked: PaymentContext, sellerGhii: string, page: string, named: { id: string; node: unknown }): Promise<boolean> {
  if (!page || !named.id || typeof named.node !== 'string' || named.node !== asked.config.nodeId) return false;
  const ctx: PaymentContext = { ...asked, accounts: asked.accounts ?? await paymentAccounts(asked.storage, [sellerGhii]) };
  const psp = await readPsp(ctx.storage, sellerGhii);
  const facts = await readCardPage(ctx.config, psp, page);
  if (!facts || facts.node !== ctx.config.nodeId || facts.reference !== named.id || !facts.paid || facts.refunded || !facts.payment) return false;
  // A buyer whose account was erased, the purchase with it, is named in nobody's books.
  const buyerErased = localAccountOf(facts.buyer) !== null && await accountMark(ctx.storage, facts.buyer) === null;
  const { outcome } = await giveBack(ctx, {
    sellerGhii, psp, facts, reason: 'The purchase this card page was opened for is gone from the server.',
    session: { id: named.id, buyerGhii: buyerErased ? erasedPartyPseudonym() : facts.buyer, sellerGhii, total: facts.amount, currency: facts.currency, items: [] } as unknown as CheckoutSessionRecord,
  });
  logger.warn('[commerce] a paid card page has no purchase on this server any more; its payment was handled', { purchase: named.id, seller: sellerGhii, stripeSession: page, refund: outcome });
  return true;
}
