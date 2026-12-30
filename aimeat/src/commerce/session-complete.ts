/**
 * @file src/commerce/session-complete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Complete a checkout session: ask who may pay, resolve and re-price every line, claim the
 *   session, charge the pacing, collect the money, deliver the lines, pay out, and close it with its
 *   bookings. The one function every completion passes (REST, MCP, ACP, UCP, the Stripe webhook).
 *
 *   WHERE THE MONEY CAN BE, and what each case ends in:
 *     - not collected: the refusal, and the session is open for another try;
 *     - nobody knows (the provider did not answer): a possible payment for the seller, and the same
 *       charge is asked about before the next one (collect-payment.ts, possible-payment.ts);
 *     - collected, first line failed: the payment goes back and the session is open for another try;
 *     - collected, a later line failed: the price of what was not delivered goes back, and the session
 *       is completed with the lines that were (session-fulfil.ts);
 *     - collected and delivered: closed with the sale's bookings, by this request or, when it stops,
 *       by the hourly sweep (session-close.ts);
 *     - paid on a card page for a checkout that cannot be completed any more: the payment goes back
 *       (session-card-page.ts). A checkout past its expiry whose page was paid is completed.
 *   A payment that has to go back and does not is an undelivered payment: a record under the seller, a
 *   notice to them and a message to the operator (undelivered-payment.ts). While the session is open it
 *   also stays in `pendingPayments`, and the next completion uses it or returns it before it charges.
 *
 *   The seller's account is asked after the lines are resolved, right before the claim
 *   (seller-open.ts): a deactivated seller is not paid.
 * @structure CompletingCaller · completeSession
 * @usage import { completeSession } from '../commerce/session-service.js';   // re-exported there
 * @version-history
 *   2026-12-30 — The seller's copy leaves out which app opened the checkout (commerce/checkout-opener.ts).
 *   2026-12-28 — A line of an extension is resolved again as the extension it was quoted for (security review
 *     portions 85 and 86, F-1).
 *   2026-12-26 — opts.idempotencyKey: a completion sent again under its key answers the completed session, and
 *     another payment under it is refused (checkout-key.ts; security review portion U4).
 *   2026-12-26 — The pacing goes back through PacingCharge.reverse alone, which asks both accounts, so an
 *     erased seller is not named in the buyer's ledger (security review portion 60).
 *   2026-12-25 — An erasure during a delivery in part: the pacing is written only while both accounts stand,
 *     and what is owed back names both parts of the payment (security review portion 58, change-prover).
 *   2026-12-25 — The account of the seller or the buyer erased during the completion: the payment goes back, or
 *     the operator is told, and nothing is written under that name (security review portion 58).
 *   2026-12-24 — A completed session no longer holds who opened its card pages (card-page-opener.ts).
 *   2026-12-23 — The receipt, the fee, the shares and the payable entry of a test payment say so, and each
 *     line of the cart books its shares under a code of its own (security review portion 43, F-52cac75f0b,
 *     F-c091781bb4).
 *   v1.1.1 — 2026-12-22 — A card page whose payment went back in part, or by the seller's word, is refused by
 *     collectPayment, which has dealt with its money (security review portion 34, change-prover).
 *   v1.1.0 — 2026-12-22 — A payment the seller holds for nothing stays on the open session and pays for it, or
 *     goes back, before a new charge (security review portion 34, change-prover).
 *   v1.0.0 — 2026-12-22 — Moved from session-service.ts, whose history has the earlier changes. New: the
 *     seller's account (F-22861b3a43), a paid card page of a checkout that cannot be completed
 *     (F-4a8f4b62e6), a partial delivery (F-4e17898991), a stopped completion (F-4abec88323), an expiry
 *     and a claim decided on the stored session (F-2de9ba9175, F-97c72e4d33), an unknown card charge
 *     (F-8e15f49456). Security review portion 34.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CheckoutSessionRecord, PendingPayment, Sellable, PaymentContext, PaymentHandler, RefundOutcome, UndeliveredLines } from './types.js';
import type { X402PaymentPayload } from './x402-facilitator.js';
import { checkoutBeneficiaryStep } from './checkout-shares.js';
import { refundCollected, refundSentence, recordUndeliveredPayment, settleUndeliveredPayment } from './undelivered-payment.js';
import { PossiblePaymentError } from './possible-payment.js';
import { sellerAccountMark } from './stripe-handler.js';
import { movedNoMoney } from './seller-money-mode.js';
import { collectPayment, EarlierPaymentHeldError, heldPayment, settleHeldPayments, type Collected } from './collect-payment.js';
import { getPaymentHandler, listPaymentHandlers, LEGACY_MORSEL_HANDLER_ID, ReturnedPaymentError } from './payment-handlers.js';
import { chargePacing, pacingReceipt, type PacingCharge } from '../services/metered/settlement.js';
import { insufficientMorselsMessage } from './pacing-pack.js';
import { CommerceError } from './errors.js';
import { commerceFeePercent } from '../services/morsel/marketplace-fee.js';
import { checkoutSpendRefusal } from './app-checkout-reach.js';
import { percentFee } from './money.js';
import { logger } from '../utils/logger.js';
import type { BookingStep } from './settle-purchase.js';
import { agentPurchaseRefusal, reserveAgentPurchase, releaseAgentPurchase } from './agent-purchase-limit.js';
import {
  claimSessionForCompletion, releaseSessionClaim, releaseAfterRefund, refundedPaymentRefusal, recordCollected, invoiceRailRefusal, expireOverdueSession,
} from './session-claim.js';
import { completedUnder, completionMark, type CompletionMark } from './checkout-key.js';
import { teamAgentGate } from '../services/team-record/action-gate.js';
import { watchSignal } from '../services/usage-watch/watch.js';
import { AccountGoneError } from '../services/account/late-write.js';
import { paymentAccounts } from './payment-accounts.js';
import { reversePayable } from './payable-book.js';
import { sellerMaySell } from './seller-open.js';
import { latePurchase, expiredAfterCollect, temporaryFailure } from './late-card-page.js';
import { cardPageOf, notOurCardPage, refusePaidPage } from './session-card-page.js';
import { fulfilLines, returnUndeliveredLines, sumLines } from './session-fulfil.js';
import { closeCheckout, finishClosing } from './session-close.js';
import { namesAnExtension } from './sellable-resolvers.js';
import { sessionRecordKey as sessionKey } from './session-record.js';
import { readStoredSession, resolveOne, agentStage, legacyMorselSessionRefusal, requireOpen } from './session-shared.js';

/** The money handler that completes a session with a money total: the one named, settling its currency. */
function moneyHandler(session: CheckoutSessionRecord, handlerId: string | undefined): PaymentHandler {
  if (!handlerId || handlerId === LEGACY_MORSEL_HANDLER_ID) {
    const choices = listPaymentHandlers().filter(h => h.currencies.includes(session.currency)).map(h => h.id);
    throw new CommerceError('PAYMENT_HANDLER_REQUIRED', 422,
      `Name the payment handler for this ${session.currency} session (payment.handler)${choices.length ? `: ${choices.join(', ')}` : ''}.`);
  }
  const handler = getPaymentHandler(handlerId);
  if (!handler) throw new CommerceError('UNKNOWN_PAYMENT_HANDLER', 422, `Payment handler not available on this node: ${handlerId}`);
  if (!handler.currencies.includes(session.currency)) {
    throw new CommerceError('CURRENCY_MISMATCH', 422, `Handler ${handler.id} does not settle ${session.currency}`);
  }
  return handler;
}

export type CompletingCaller = { sub?: string; roles: string[]; scopes: string[]; appGrantId?: string | null } | null;

/**
 * Complete a session: collect the payment, fulfil, settle. An agent's outcome is counted for each
 * seller (AI visibility, layer C): `completed`, or `failed` with the code the checkout answered, or
 * `expired` when it ran out of time. Only the code is kept, never the message or the input.
 */
export async function completeSession(
  storage: Storage,
  config: AimeatConfig,
  session: CheckoutSessionRecord,
  handlerId?: string,
  instrument?: unknown,
  /** The buyer's bearer token from the completing request — custom fulfillments (app-tool
   *  capability invokes) authenticate with it; the default TASK path ignores it. */
  callerJwt?: string,
  /** The completing principal. Present for every door that a granted app can reach; see the spend
   *  gate below. Omitted only where no external principal can be the caller. */
  caller?: CompletingCaller,
  /** The buyer's own name for this completion: sent again, it answers the completed session (checkout-key.ts). */
  opts: { idempotencyKey?: string } = {},
): Promise<CheckoutSessionRecord> {
  const completion = opts.idempotencyKey ? completionMark(session.id, opts.idempotencyKey, handlerId, instrument) : undefined;
  // Before the count and the usage watch below: a request sent again is no new outcome and no failed payment.
  const before = completion ? completedUnder(session, completion) : null;
  if (before) return before;
  try {
    const done = await completeSessionInner(storage, config, session, handlerId, instrument, callerJwt, caller, completion);
    agentStage(storage, config, done, 'completed');
    return done;
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    // A retry against a session that already closed is not a new outcome: the first one was counted.
    if (typeof code === 'string' && code !== 'SESSION_NOT_OPEN') {
      if (code === 'SESSION_EXPIRED') agentStage(storage, config, session, 'expired');
      else agentStage(storage, config, session, 'failed', code);
      // A checkout that failed is an act the usage watch counts per buyer (kind 9: misusing payments).
      watchSignal({
        name: 'payment_failed', actor: caller?.sub && caller.sub.includes('#') ? caller.sub : session.buyerGhii, owner: session.buyerGhii,
        target: session.id, code, entry: 'checkout', outcome: 'refused',
      });
    }
    throw e;
  }
}

/** Resolve every line again and compare the quote with the live price. Throws the refusal when a line cannot be sold as quoted. */
async function linesAsQuoted(storage: Storage, config: AimeatConfig, session: CheckoutSessionRecord): Promise<Sellable[]> {
  // Re-resolve every line through the registry: revalidates availability and restores the
  // per-kind distribution behavior (callbacks cannot live inside the persisted session record).
  const sellables: Sellable[] = [];
  for (const item of session.items) {
    sellables.push(await resolveOne(storage, config, {
      kind: item.kind, agent: item.agent, offer_id: item.offerId, app: item.app, quantity: item.quantity,
      currency: session.currency,
      // The extension the quote was given for (Sellable.agentGaii is its stored name), never read again by its name.
      ...(namesAnExtension(item.kind) ? { storedExtension: item.agent } : {}),
    }, session.buyerOwner));
  }
  // The quote is compared with the live price before anything is charged: a price the seller changed
  // since the quote, or a session total that is not the sum of its lines, is refused and the session
  // stays open for the buyer to re-quote (PATCH items). Completion charged whatever the record said
  // (QA audit 2026-10-14, K4).
  const quotedTotal = session.items.reduce((n, item) => n + item.unitPrice * item.quantity, 0);
  const changed = session.items.findIndex((item, i) =>
    sellables[i].unitPrice !== item.unitPrice || sellables[i].tollMorsels !== (item.tollMorsels ?? sellables[i].tollMorsels)
    // A subscription's line title names its period: a period changed since the quote is a changed price (secaudit2026oct26).
    || ((item.kind === 'subscription' || item.kind === 'membership') && sellables[i].title !== item.title));
  if (changed >= 0 || quotedTotal !== session.total) {
    throw new CommerceError('PRICE_CHANGED', 409, changed >= 0
      ? `The price of "${session.items[changed].title}" changed after this checkout was opened. Update the items to get a new quote, then complete again.`
      : 'This checkout\'s total does not match its lines. Update the items to get a new quote, then complete again.');
  }
  return sellables;
}

/** What the claimed session keeps about the charge it is about to make (session-close.ts reads it when this process stops). */
function chargingOf(session: CheckoutSessionRecord, handler: PaymentHandler, instrument: unknown, saveForLater: boolean, account: string | null): CheckoutSessionRecord['charging'] {
  const proof = (instrument as X402PaymentPayload | undefined)?.payload?.authorization;
  return {
    handler: handler.id,
    ...(account ? { account } : {}),
    ...(typeof instrument === 'string' ? { instrument: instrument.slice(0, 500) } : {}),
    ...(session.collectAttempt ? { attempt: session.collectAttempt } : {}),
    ...(saveForLater ? { saveForLater } : {}),
    ...(proof?.nonce ? { nonce: String(proof.nonce).slice(0, 200), payer: String(proof.from ?? '').slice(0, 200) } : {}),
  };
}

async function completeSessionInner(
  storage: Storage,
  config: AimeatConfig,
  asked: CheckoutSessionRecord,
  handlerId: string | undefined,
  instrument: unknown,
  callerJwt: string | undefined,
  caller: CompletingCaller | undefined,
  completion: CompletionMark | undefined,
): Promise<CheckoutSessionRecord> {
  // Read first: each of them can be erased while the provider answers (payment-accounts.ts).
  const accounts = await paymentAccounts(storage, [asked.sellerGhii, asked.buyerGhii]);
  const ctx: PaymentContext = { config, storage, accounts };
  const key = sessionKey(asked.id);
  // The card page of this checkout that the completion names, when it names one: its payment is made
  // already, so a refusal below has to say where that money goes (session-card-page.ts).
  const page = cardPageOf(asked, handlerId, instrument);
  const refuse = (err: unknown): Promise<never> => {
    if (page && err instanceof Error && !temporaryFailure(err)) return refusePaidPage(ctx, asked, key, page, err as Error & { code: string; statusCode: number });
    throw err;
  };
  // Delivered by a completion that stopped before its last writes: they are made now.
  if (asked.status === 'completing' && asked.closing) {
    const finished = await finishClosing(storage, config, asked);
    if (finished) return finished;
  }
  // Past its expiry, a checkout whose card page was paid is completed (late-card-page.ts); any other is expired.
  const late = latePurchase(asked.expiresAt, page && handlerId ? handlerId : '');
  if (!(asked.status === 'expired' && page)) {
    try { requireOpen(asked); } catch (err) { return refuse(err); }
  }

  // SECURITY (audit H-3): this is the one place money leaves the buyer, so it is the one place the
  // spend permission has to be asked. `appSpendRefusal` enforces the `contract:spend` scope and the
  // per-app ceiling the owner set, and its own docblock says it must run "at EVERY place that
  // actually charges" — yet the four completion doors (REST, UCP, ACP, MCP) went straight to
  // handler.collect(), which debits the buyer GHII. Because an app-grant token resolves to the
  // owner's GHII, an app the owner approved for reading their notes could spend their balance.
  // Asking here rather than in each door is deliberate: a fifth door cannot forget it. An app's own
  // subscription paid on the card page passes without contract:spend (app-checkout-reach.ts).
  // These three are about who completes, not about the checkout, so a paid card page is left as it is:
  // the buyer, or the seller's webhook, completes it.
  const spendRefusal = await checkoutSpendRefusal(storage, caller ?? null, asked, handlerId);
  if (spendRefusal) throw spendRefusal;
  // The same question for an AGENT: money only within the daily limit its owner set on its card.
  const agentRefusal = await agentPurchaseRefusal(storage, config, asked, caller);
  if (agentRefusal) throw agentRefusal;
  // An agent that works for a team pays only after a lead approved this checkout
  // (services/team-record/action-gate.ts, T7). The ask is the session: one approval pays this one checkout.
  if (caller?.sub) {
    const teamHeld = await teamAgentGate({ storage, config }, caller.sub, 'pay',
      { session: asked.id }, `pay checkout ${asked.id} to ${asked.sellerOwner}`);
    if (teamHeld) throw new CommerceError(teamHeld.code, teamHeld.status, teamHeld.message);
  }
  const expired = (): CommerceError => new CommerceError('SESSION_EXPIRED', 409, 'Checkout session has expired; create a new one');
  if (late.refuse) {
    // On the stored session, and only while it is open: a completed one keeps its receipt (F-2de9ba9175).
    await expireOverdueSession(storage, asked.buyerGhii, key);
    throw expired();
  }
  const notOurs = notOurCardPage(asked, handlerId, instrument);
  if (notOurs) throw notOurs;
  if (page && (asked.cardPageSellers?.[page] ?? asked.sellerGhii) !== asked.sellerGhii) {
    return refuse(new CommerceError('PAYMENT_MISMATCH', 409, 'That card page was opened for another seller, before the items of this checkout changed. Open the card page again to pay.'));
  }

  // Everything the session can be refused for before money moves. A paid card page goes back then.
  let handler: PaymentHandler | null;
  let sellables: Sellable[];
  const saveForLater = asked.items.some(i => (i.input as { auto_renew?: unknown } | undefined)?.auto_renew === true);
  try {
    legacyMorselSessionRefusal(asked);
    // A session with nothing to pay in money needs no handler. A money session names one: there is no
    // morsel handler to fall back to, because a morsel is not a payment (ruling decision-morseli-on-
    // tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). The morsel handler id of a 3.x client is accepted and
    // ignored on a free session.
    handler = asked.total > 0 ? moneyHandler(asked, handlerId) : null;
    sellables = await linesAsQuoted(storage, config, asked);
    // The invoice rail for a line delivered at once only where the seller gives that credit (QA audit S8-03).
    const invoiceRefusal = invoiceRailRefusal(handler?.id, sellables);
    if (invoiceRefusal) throw invoiceRefusal;
    // A deactivated seller is not paid, in money or in pacing (F-22861b3a43). What costs nothing goes on.
    const closed = asked.total > 0 || (asked.pacingMorsels ?? 0) > 0 ? await sellerMaySell(storage, asked.sellerGhii, { paid: !!page }) : null;
    if (closed) throw closed;
    // One completion claims the session before any money moves; a refusal below puts it back (QA audit S8-04).
    await claimSessionForCompletion(storage, asked, key, { late: late.late && !!page, completion, ...(handler ? { charging: chargingOf(asked, handler, instrument, saveForLater, sellerAccountMark(config, sellables[0]?.psp)) } : {}) });
  } catch (err) {
    return refuse(err);
  }
  // From here the session is this completion's, and the stored record is the one it works from: what was
  // written between the read and the claim (a card page the node opened) is in it.
  const session: CheckoutSessionRecord = { ...asked, ...(await readStoredSession(storage, asked.buyerGhii, asked.id)) };

  // Per-item money math on the QUOTED prices the session carries, which equal the live prices above.
  const feePct = commerceFeePercent(config);
  const allLines = session.items.map((item, i) => {
    const gross = item.unitPrice * item.quantity;
    // A line the operator takes no fee on (an app's own membership, commerce/membership-sale.ts).
    const fee = sellables[i]!.platformFee === false ? 0 : percentFee(gross, feePct);
    return { item, gross, fee, net: gross - fee };
  });

  // 1) Collect the gross from the buyer.
  // The single-seller rule guarantees every sellable shares the seller; money handlers charge on
  // the SELLER's own PSP credentials (loaded by the resolver) — never on node-level keys.
  const seller = { ghii: session.sellerGhii, owner: session.sellerOwner, psp: sellables[0]?.psp };
  // An agent's amount is counted against its daily limit in the same step that checks the limit, right
  // before the collect, so two completions in the same instant cannot both pass (secaudit 2026-10,
  // PKG-6). The early check above stays: it refuses before the session is read further.
  const reserved = await reserveAgentPurchase(storage, config, session, caller);
  if (reserved) { await releaseSessionClaim(storage, session, key); throw reserved; }
  // Pacing first, before any money moves: a buyer who cannot cover it is refused having paid nothing.
  // The quoted amount, like the quoted prices. Part burns, the checkout's existing operator share is
  // kept, the rest goes to the seller (services/metered/settlement.ts chargePacing).
  // Both accounts are held: a pacing written after one was erased left its rows under the free name.
  const pace = (amount: number): Promise<PacingCharge | null | 'gone'> => accounts.claim([session.sellerGhii, session.buyerGhii], () => chargePacing({
    config, storage, caller: session.buyerIdentity || session.buyerGhii, payer: session.buyerGhii,
    providerGhii: session.sellerGhii, amount, label: `checkout:${session.id}`, feePercent: feePct,
  }));
  const first = await pace(session.pacingMorsels ?? 0);
  if (!first || first === 'gone') {
    await releaseAgentPurchase(storage, session, caller);
    await releaseSessionClaim(storage, session, key);
    return refuse(first === 'gone'
      ? new CommerceError('ACCOUNT_GONE', 410, 'This checkout cannot be completed, because an account it belongs to was deleted.')
      : new CommerceError('INSUFFICIENT_MORSELS', 402, insufficientMorselsMessage(config, session.pacingMorsels ?? 0)));
  }
  let paced: PacingCharge | null = first;
  /** Give the pacing back, when there is one: what was delivered in part may have none (below). */
  const unpace = async (): Promise<void> => { await paced?.reverse(); };
  let collected: Omit<Collected, 'handler'> & { handler: PaymentHandler | null };
  try {
    collected = handler
      ? await collectPayment(ctx, handler, {
        buyerGhii: session.buyerGhii, amount: session.total, currency: session.currency, reference: session.id,
        fee: allLines.reduce((n, l) => n + l.fee, 0), instrument, seller,
        ...(saveForLater ? { saveForLater } : {}), ...(session.collectAttempt ? { attempt: session.collectAttempt } : {}),
        ...(session.chargeTerms ? { keyTerms: true } : {}),
      }, { pending: session.pendingPayments, session, prepaid: !!page })
      // Free now: a payment the seller holds from before the items changed goes back. It never stops the delivery.
      : { trackingCode: `comtx_free_${session.id}`, handler: null, stillHeld: session.pendingPayments?.length ? (await settleHeldPayments(ctx, session)).pending : [] };
    // A payment this checkout refunded earlier (secaudit2026oct22). One the seller still holds is none.
    const refundedAgain = collected.wasHeld ? null : refundedPaymentRefusal(session, collected.trackingCode);
    if (refundedAgain) throw refundedAgain;
  } catch (err) {
    // Settled or not is unknown, or the seller holds an earlier payment: what to ask again is kept on the
    // session, so the next completion asks before it makes another charge.
    const asking = (err instanceof PossiblePaymentError || err instanceof EarlierPaymentHeldError) && err.pending.length ? { pendingPayments: err.pending } : {};
    await unpace();
    await releaseAgentPurchase(storage, session, caller);
    await releaseSessionClaim(storage, { ...session, ...asking }, key);
    // The page's own payment was looked at and dealt with there already: it went back, or it stays with the seller.
    if (err instanceof ReturnedPaymentError || err instanceof EarlierPaymentHeldError) throw err;
    if (page && expiredAfterCollect(late, err)) return refuse(expired());
    return refuse(err);
  }
  handler = collected.handler;
  const payment = { handler: handler?.id ?? 'none', trackingCode: collected.trackingCode, ...(collected.saved ? { saved: collected.saved } : {}) };

  // 2) Fulfillment. The payment's reference is written first: a completion that stops here shows what
  //    was charged. That write failing is a failure before the first delivery, like the first line's.
  //    An account erased while the provider answered refuses that write, so nothing is delivered.
  let recordError: unknown = null;
  if (handler) {
    await accounts.write([session.sellerGhii, session.buyerGhii], () => recordCollected(storage, session, key, collected.trackingCode))
      .catch((err: unknown) => { recordError = err; });
  }
  const done = recordError
    ? { taskIds: [], results: [], sellerResults: [], designations: [], delivered: 0, failed: { error: recordError } }
    : await fulfilLines(ctx, { session, sellables, callerJwt, payment });

  /**
   * Nothing was delivered, or the sale cannot be stored: `amount` of the payment goes back and the session
   * stays open for another try. The message about the money is built from what the rail answered: only
   * `refunded` may say the payment came back. A payment taken and not returned is stored for the seller,
   * logged and told to the operator (commerce/undelivered-payment.ts; QA audit F5-01).
   *
   * `part` is what returnUndeliveredLines did with the other lines' price before this. When that did not go
   * back, it is still owed: the record, the operator's message and the held payment name both sums.
   */
  const giveBack = async (err: unknown, amount: number, part?: UndeliveredLines): Promise<never> => {
    const unreturned = (outcome: RefundOutcome['outcome']): boolean => outcome === 'failed' || outcome === 'not_possible';
    const refund: RefundOutcome = handler && amount > 0
      ? await refundCollected(ctx, handler, { buyerGhii: session.buyerGhii, amount, trackingCode: collected.trackingCode, seller })
      : { outcome: 'nothing_captured' };
    await unpace();
    await releaseAgentPurchase(storage, { ...session, total: amount }, caller);
    const partOwed = part && unreturned(part.refund) ? part.amount : 0;
    const owed = partOwed + (unreturned(refund.outcome) ? amount : 0);
    // Taken and not returned: it stays on the session, and pays for it at the next try or goes back then.
    // The money can still go back meanwhile, by a refund that was made and not answered or by the seller.
    const held = handler && owed > 0
      ? heldPayment(ctx, { handler: handler.id, seller, amount: owed, currency: session.currency, trackingCode: collected.trackingCode, saved: collected.saved })
      : null;
    const pending: PendingPayment[] = [...(collected.stillHeld ?? []), ...(held ? [held] : [])];
    const reopened = { ...session, pendingPayments: pending.length ? pending : undefined };
    await (refund.outcome === 'refunded' ? releaseAfterRefund(storage, reopened, key, collected.trackingCode) : releaseSessionClaim(storage, reopened, key));
    if (collected.wasHeld && refund.outcome === 'refunded' && !partOwed) await settleUndeliveredPayment(storage, session.sellerGhii, session.id, collected.trackingCode, 'returned');
    const reason = err instanceof AccountGoneError
      ? `The ${await accounts.gone(session.sellerGhii) ? 'seller' : 'buyer'}'s account was deleted while this checkout was being completed.`
      : (err as { message?: string }).message ?? 'unknown error';
    // The part alone was recorded and told by returnUndeliveredLines already.
    const kept = handler && held && unreturned(refund.outcome)
      ? await recordUndeliveredPayment(ctx, { session, trackingCode: collected.trackingCode, rail: handler.id, refund, reason, ...(owed === session.total ? {} : { amount: owed }), ...(partOwed ? { grew: true } : {}) })
      : null;
    // What the buyer reads is about the whole payment, so a part that did not go back decides it.
    const money: RefundOutcome = part && !unreturned(refund.outcome) && (partOwed || refund.outcome === 'nothing_captured') ? { outcome: part.refund } : refund;
    const said = refundSentence(money, session.id, { paysAgain: true, sellerGone: kept?.sellerGone ?? (!!partOwed && await accounts.gone(session.sellerGhii)) });
    // A limit the fulfilment refuses on (429, e.g. the pacing pack's daily PACING_PACK_CAP) keeps its
    // own code and status, so the buyer learns which limit it was and that a later try can succeed.
    // Any other failure stays FULFILLMENT_FAILED 502.
    if (err instanceof CommerceError && err.statusCode === 429) {
      throw new CommerceError(err.code, err.statusCode, `${err.message} ${said}`);
    }
    const why = reason.trim();
    throw new CommerceError('FULFILLMENT_FAILED', 502, `The order could not be delivered: ${why}${/[.!?]$/.test(why) ? '' : '.'} ${said}`);
  };
  if (done.failed && done.delivered === 0) return giveBack(done.failed.error, session.total);

  // A later line failed: the buyer keeps what was delivered and pays for that only (session-fulfil.ts).
  let undelivered: UndeliveredLines | undefined;
  const items = session.items.slice(0, done.delivered);
  if (done.failed) {
    undelivered = await returnUndeliveredLines(ctx, { session, delivered: done.delivered, error: done.failed.error, handler, trackingCode: collected.trackingCode, seller });
    // A held payment has now paid for a part and the rest went back, so nothing of it is owed any more.
    if (collected.wasHeld && undelivered.refund === 'refunded') await settleUndeliveredPayment(storage, session.sellerGhii, session.id, collected.trackingCode);
    await releaseAgentPurchase(storage, { ...session, total: undelivered.amount }, caller);
    if (sumLines(undelivered.items).pacing > 0) {
      await unpace();
      const again = await pace(sumLines(items).pacing);
      // An account erased meanwhile has no pacing. The close below meets the same erasure and returns the money.
      paced = again === 'gone' ? null : again;
    }
  }
  const lines = allLines.slice(0, done.delivered);
  const total = lines.reduce((n, l) => n + l.gross, 0);
  const totalFee = lines.reduce((n, l) => n + l.fee, 0);

  // 3) Payouts: the sellable's custom distribution (EE commission splits) or the default
  //    seller payout. 4) Then the bookings, in one transaction with the completion write below.
  const bookings: BookingStep[] = [];
  // Said from the payment that was just taken: a key the seller changes later says nothing about it.
  const test = !!handler && total > 0 && movedNoMoney(config, { handler: handler.id, psp: seller.psp, instrument });
  const shareCodes = new Set<string>();
  if (handler) {
    for (let i = 0; i < lines.length; i++) {
      const { item, gross, fee, net } = lines[i]!;
      const sellable = sellables[i]!;
      if (gross <= 0) continue;   // a free line in a money session: nothing to pay out
      try {
        if (sellable.distribute) {
          await sellable.distribute(ctx, { session, item, gross, fee, net, trackingCode: collected.trackingCode });
        } else {
          await handler.payout(ctx, { toGhii: sellable.sellerGhii, amount: net, currency: session.currency, buyerGhii: session.buyerGhii, trackingCode: collected.trackingCode, reference: session.id, test });
        }
      } catch (err) {
        // The money is on the seller's own account and the buyer has the goods: an entry that cannot be
        // written does not stop the sale from being completed.
        logger.error('[commerce] the payout entry of a delivered line could not be written', { session: session.id, seller: sellable.sellerGhii, trackingCode: collected.trackingCode, amount: net, currency: session.currency, error: String(err) });
      }
      // The seller has their cut; now whoever they owe a share of it. Out of the seller's net,
      // never added to what the buyer paid — identical to the contracted path.
      const shares = checkoutBeneficiaryStep({
        sellable, session, net, trackingCode: collected.trackingCode,
        designations: done.designations[i] ?? [],
        line: i, codes: shareCodes, saleTotal: total, test,
      });
      if (shares) bookings.push(shares);
    }
    // Fee leg. No ledger movement — record the operator's platform-fee entry as a receivable, so the
    // cut is ACCOUNTED and shows in the dashboard as OWED. No rail collects it here: the seller charges
    // on their own account and the fee is invoiced out of band. (The pacing's operator share moved on
    // the morsel ledger above, in chargePacing.) Strict, as it always was: a failure fails the completion.
    if (totalFee > 0) {
      bookings.push({ books: [{
        kind: 'fee', fee: totalFee, currency: session.currency, sellerGhii: session.sellerGhii,
        buyerRef: session.buyerGhii, trackingCode: collected.trackingCode, handler: handler.id, saleTotal: total, test,
      }] });
    }
  }

  const completed: CheckoutSessionRecord = {
    ...session,
    status: 'completed',
    items, total,
    ...(undelivered ? { undelivered, pacingMorsels: paced?.morsels ?? 0 } : {}),
    // What only a completion at work needs.
    charging: undefined, pendingPayments: undefined, collectedTrackingCode: undefined, closing: undefined, cardPageOpeners: undefined,
    receipt: {
      handler: handler?.id ?? 'none', charged: total, earned: total - totalFee, fee: totalFee, trackingCode: collected.trackingCode,
      ...(paced && paced.morsels > 0 ? { pacing: pacingReceipt(paced) } : {}),
      ...(test ? { test: true as const } : {}),
    },
    fulfillment: { taskIds: done.taskIds, ...(done.results.length ? { results: done.results } : {}) },
    updatedAt: new Date().toISOString(),
  };
  // The completion write, the sale's bookings and what follows them (commerce/session-close.ts).
  try {
    return await closeCheckout(storage, config, key, session, {
      completed, bookings,
      order: { ...completed, completion: undefined, openedBy: undefined, fulfillment: { taskIds: done.taskIds, ...(done.sellerResults.length ? { results: done.sellerResults } : {}) } },
    }, accounts);
  } catch (err) {
    if (!(err instanceof AccountGoneError)) throw err;
    // The seller's or the buyer's account was erased during the delivery, so there is no sale to store. What
    // was written of the payout stays marked as reversed, and what is left of the payment goes back.
    if (handler) for (const s of sellables) await reversePayable(storage, s.sellerGhii, collected.trackingCode);
    return giveBack(err, total, undelivered);
  }
}
