/**
 * @file src/commerce/ucp-guest-checkout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The place's own Universal Commerce Protocol checkout for a buyer with no account
 *   here (UCP 2026-08-25, layer E): an AI shopping platform such as Copilot or Gemini creates a
 *   checkout for a person, pays it with a Stripe shared payment token charged on the SELLER's own
 *   Stripe, and receives the order and its fulfilment events as signed webhooks.
 *
 *   THE BUYER IS A GUEST. There is no AIMEAT account to debit or to notify, so this is not
 *   commerce/session-service.ts's buyer-centred checkout with a flag on it. It prices every line
 *   through the same sellable resolvers (the buyer is the marker GUEST_BUYER, which no account can
 *   have), charges through the same Stripe handler, books the seller's side with the same
 *   bookSessionlessSale every sale without an account uses, and creates the same fulfilment tasks.
 *
 *   WHERE IT LIVES. The checkout is kept under the SELLER's namespace (`commerce.ucp.session.<id>`)
 *   and expires on its own after 54 hours (six of them open, the UCP default, and two days for
 *   replays); the id carries the seller's account name, so a later call finds it without an index.
 *   An order is the seller's ordinary order record (`commerce.order.<id>`), so it shows wherever the
 *   seller's orders show, with `guest` and `ucpOrder` beside the usual fields.
 *
 *   WHAT IS SOLD. Offers and app tools with a price in euros or dollars. A checkout has one currency,
 *   decided when it is created: the one the platform prefers (`context.currency`), else the one the
 *   place's feeds show, else another one the payment handlers here settle, and the first of them
 *   every line has a price in. It never changes afterwards: an update and the completion price the
 *   lines in the checkout's own currency, and the card is charged in it. A line with no price in a
 *   currency taken here is refused by name. A package installs on a node and is refused with
 *   item_unavailable; an app's one-time product and a shop item are listed in the feeds and refused
 *   here with the page they are bought on. Every line is fulfilled by a task: an offer's goes to the seller's agent,
 *   an app tool's to the owner, because running a tool for a buyer needs the buyer's own token.
 *
 *   NOTHING IS TAKEN ON TRUST BUT THE TOKEN. The price is the seller's, re-read at completion. The
 *   shared payment token is bound by Stripe to an amount and the seller; a forged one fails at
 *   Stripe. A checkout is bound to the platform profile that created it, and every later call must
 *   name the same profile.
 *
 *   A PAYMENT ENDS IN AN ORDER, A REFUND OR A RECORD. The completion claims the checkout, writes what it
 *   is about to charge, charges through commerce/collect-payment.ts, and keeps the paid order on the
 *   checkout before it writes anything else. A process that stops at any of these steps leaves enough for
 *   sweepStuckCheckouts to finish the order, return the money, or tell the seller and the operator.
 * @structure (re-exported from ucp-guest-session.ts: the checkout record and its shapes) ·
 *   PaidOrderPendingError · completeGuestCheckout · sweepStuckCheckouts · onUcpTaskDone ·
 *   deliverOrderWebhook · runUcpUpkeep
 * @usage const s = await createGuestCheckout(storage, config, { profileUrl, lineItems, buyer });
 * @version-history
 *   2026-12-30 — The upkeep reads each account's checkout and waiting webhook in its own types, for the
 *     account that holds it, and goes on past one it cannot handle (security review portion 98).
 *   2026-12-26 — The fee, the shares, the income and the pending webhook of an order are written only while the
 *     seller's account stands (security review portion U3).
 *   2026-12-25 — A payment made while the seller's account was erased goes back, or the operator is told, and
 *     no order is written under the erased name; the platform was answered that the checkout is locked.
 *   2026-12-24 — A full refund reported while the checkout completed ends its undelivered tasks (Jouni, 2026-12-24).
 *   2026-12-22 — Security review portion 34: the completion charges the checkout it claimed, refuses a
 *     changed price, keeps its payment before the order (`closing`) and is finished by the upkeep when it
 *     stopped (F-2312a46215, F-8cb5cbeb36, F-a16734915b); an order's id is its own; each task names its
 *     line; a webhook queued while another is sent is kept. The checkout record moved to ucp-guest-session.ts.
 *   2026-12-22 — The buyer's address is checked by the shared isValidEmail (utils/email-validator.ts).
 *   2026-12-05 — A checkout is in euros or dollars (UcpGuestSession.currency), chosen at the create
 *     and kept to the charge and the booking; a feed id resolves whatever currency its feed showed.
 *   2026-11-04 — runUcpUpkeep no longer skips a storage without listMemoryKeysByPrefix: it is
 *     required on Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-11-04 — The sale is booked after the order and the completed checkout are written, not
 *     before; the receipt's fee is computed by the same rate and function (codebase analysis
 *     2026-11-03, item B2).
 *   2026-10-27 — The PUT and the cancel change the stored checkout only while it may change
 *     (changeStoredCheckout), so one read before a completion's claim cannot reopen it
 *     (secaudit2026oct26, commerce/session-service:stale-session-write-reopens-consumed-payment).
 *   v1.2.1 — 2026-10-25 — The per-seller limit of 500 counts open checkouts that have not run out of
 *     time; every kept record counts toward a bound of 2000 (openCheckoutsOf; secaudit2026oct22).
 *   v1.2.0 — 2026-10-25 — A line's total is its exact amount rounded once to cents, the checkout's
 *     total is their sum, and completion charges exactly that sum (ucpTotalCents, ucpChargeMicros):
 *     the platform was shown per-unit rounded totals and charged the exact total (secaudit2026oct22).
 *   v1.1.0 — 2026-10-18 — Written on the record's version (services/record-cas.ts): readGuestCheckout's
 *     lazy cancel decides on the stored checkout, onUcpTaskDone adds its line to the order as stored,
 *     and deliverOrderWebhook claims the pending record for one send (claimPending) and writes its
 *     retry onto the record it claimed (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.0.1 — 2026-10-11 — An item with no money price is not sold to a guest: it is free and paced, and
 *     a guest has no morsel balance (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   v1.0.0 — 2026-10-08 — Initial (AI visibility, layer E).
 */
import { randomUUID } from 'node:crypto';
import type { Storage, AgentTaskRecord } from '../storage/interface.js';
import type { AimeatConfig } from '../config.js';
import type { CheckoutSessionRecord, CheckoutLineItem, PaymentContext, PendingPayment, RefundOutcome } from './types.js';
import {
  SESSION_PREFIX, SESSION_WRITE, ORDER_WRITE, sessionKey, orderKey, parseCheckout, nowIso, newOrderId, orderPermalink, priceLines, statusOf,
  requireChangeable, requireSelling, changeStoredCheckout, readGuestCheckout, ucpChargeMicros, toUcpOrder, sellerOfOrderId,
  UcpError, type UcpCaller, type UcpGuestSession, type UcpLine,
} from './ucp-guest-session.js';
import { getPaymentHandler, PaymentError } from './payment-handlers.js';
import { STRIPE_HANDLER_ID, checkoutChargeKey, sellerAccountMark } from './stripe-handler.js';
import { collectPayment, heldPayment, EarlierPaymentHeldError, type Collected } from './collect-payment.js';
import { PossiblePaymentError, recordPossiblePaymentOf } from './possible-payment.js';
import { refundCollected, refundSentence, recordUndeliveredPayment, returnPaymentWithNoSale, settleUndeliveredPayment } from './undelivered-payment.js';
import { paymentAccounts, type PaymentAccounts } from './payment-accounts.js';
import { AccountGoneError } from '../services/account/late-write.js';
import { readPsp } from './psp-record.js';
import { bookSessionlessSale, finishSessionlessSale, type SessionlessSale } from './session-service.js';
import { takeLock } from '../services/ephemeral-claims.js';
import { takeBackBooked } from './sale-refund-books.js';
import { endOrderTasks } from './order-refund.js';
import { percentFee } from './money.js';
import { commerceFeePercent } from '../services/morsel/marketplace-fee.js';
import { createFulfillmentTask } from './fulfillment.js';
import { localAccountOf } from '../utils/gaii.js';
import { dateValue, objectValue, textValue, wholeValue } from '../utils/stored-value.js';
import { INPUT_LIMITS } from '../models/input-limits.js';
import { safeFetch } from '../utils/url-validator.js';
import { logger } from '../utils/logger.js';
import { recordAccountEvent } from '../services/account/events.js';
import { recordPurchase, recordCheckoutStage } from '../services/visibility/visibility-counter.js';
import { platformProfile } from '../services/ucp/platform-profile.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { ucpSigningKey } from '../services/ucp/ucp-keys.js';
import { signMessage } from '../services/ucp/http-signatures.js';

export {
  UCP_VERSION, GUEST_BUYER, UcpError, sellerOfSessionId, sellerOfOrderId, sellerOfLines, createGuestCheckout, requireGuestCheckout, requireGuestRoom,
  readGuestCheckout, updateGuestCheckout, cancelGuestCheckout, sellerPaymentHandlers, ucpTotalCents, ucpChargeMicros, toUcpCheckout, toUcpOrder, readUcpOrder,
  type UcpStatus, type UcpBuyer, type UcpLine, type UcpLineInput, type UcpGuestSession, type UcpCaller,
} from './ucp-guest-session.js';

/** Webhook retries: a delivery that fails waits this long before the next try. Then it gives up. */
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000, 12 * 3_600_000, 24 * 3_600_000];
const PENDING_PREFIX = 'commerce.ucp.pending.';
const pendingKey = (orderId: string): string => `${PENDING_PREFIX}${orderId}`;

interface InstrumentInput { id?: unknown; handler_id?: unknown; type?: unknown; selected?: unknown; credential?: { type?: unknown; token?: unknown } }

/** The checkout is paid and its order is not written yet. The upkeep writes it; the platform must not pay again. */
export class PaidOrderPendingError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'PaidOrderPendingError';
  }
}

const refusalOf = (code: string, message: string): UcpError => new UcpError(200, code, message, code === 'payment_failed' || code === 'price_changed' ? 'recoverable' : 'requires_buyer_input');

/** Count where a completion stopped, and refuse. */
function failed(storage: Storage, config: AimeatConfig, session: UcpGuestSession, code: string, message: string): never {
  recordCheckoutStage(storage, config, { sellerGhii: session.sellerGhii, family: session.platformFamily, stage: 'failed', code });
  throw refusalOf(code, message);
}

/** Refuse a completion that claimed nothing: the reason is written only while the stored checkout may change. */
async function refuseCompletion(storage: Storage, config: AimeatConfig, session: UcpGuestSession, code: string, message: string): Promise<never> {
  await changeStoredCheckout(storage, session, session.id, (cur) => ({ ...cur, lastError: { code, message, at: nowIso() }, updatedAt: nowIso() }));
  return failed(storage, config, session, code, message);
}

/** Change the checkout while this completion holds it. Null when it does not any more. */
async function changeClaimed(storage: Storage, claimed: UcpGuestSession, change: (cur: UcpGuestSession) => UcpGuestSession): Promise<UcpGuestSession | null> {
  let mine = false;
  const out = await updateRecord(storage, claimed.sellerGhii, sessionKey(claimed.id), parseCheckout, (cur) => {
    mine = cur?.status === 'complete_in_progress' && cur.completing?.claim === claimed.completing?.claim;
    return mine ? change(cur!) : UNCHANGED;
  }, SESSION_WRITE);
  return mine ? out : null;
}

/** The checkout open again after a completion that placed no order. */
function reopened(cur: UcpGuestSession, code: string, message: string, change: Partial<UcpGuestSession> = {}): UcpGuestSession {
  const rest = { ...cur };
  delete rest.completing;
  delete rest.charging;
  const next = { ...rest, ...change, lastError: { code, message, at: nowIso() }, updatedAt: nowIso() };
  return { ...next, status: statusOf(next) };
}

/** End a completion that placed no order: the checkout opens again with the reason, and the platform reads it. */
async function endCompletion(
  storage: Storage, config: AimeatConfig, claimed: UcpGuestSession, code: string, message: string, change: Partial<UcpGuestSession> = {},
): Promise<never> {
  await changeClaimed(storage, claimed, (cur) => reopened(cur, code, message, change));
  return failed(storage, config, claimed, code, message);
}

/**
 * Claim the checkout for one completion, on its version, and answer it AS STORED: the lines and the
 * buyer that are paid for are the ones it had at the claim, not the ones of an earlier read, so a PUT
 * that lands between the read and the claim is not lost (F-2312a46215).
 */
async function claimCheckout(storage: Storage, session: UcpGuestSession): Promise<UcpGuestSession> {
  return changeStoredCheckout(storage, session, session.id, (cur) => ({
    ...cur, status: 'complete_in_progress', completing: { claim: randomUUID(), at: nowIso() }, updatedAt: nowIso(),
  }));
}

const sameAsShown = (shown: UcpLine[], now: UcpLine[]): boolean => shown.length === now.length
  && shown.every((l, i) => l.sku === now[i]!.sku && l.quantity === now[i]!.quantity && l.unitPrice === now[i]!.unitPrice);

/** The checkout as a purchase record: what the shared payment functions read and what the order starts from. */
function purchaseOf(session: UcpGuestSession): CheckoutSessionRecord {
  const buyer = session.buyer!;
  const name = [buyer.first_name, buyer.last_name].filter(Boolean).join(' ') || null;
  const now = nowIso();
  return {
    id: session.id, status: 'completing', buyerOwner: '', buyerGhii: '',
    buyerIdentity: `${session.platformFamily === 'other' ? 'An AI shopping platform' : `A ${session.platformFamily} agent`} for ${name ?? buyer.email} <${buyer.email}>`,
    sellerOwner: session.sellerOwner, sellerGhii: session.sellerGhii,
    items: session.lines.map((l): CheckoutLineItem => ({
      kind: l.kind, agent: l.kind === 'offer' ? l.agent : session.sellerGhii, offerId: l.offerId,
      ...(l.app ? { app: l.app } : {}), quantity: l.quantity, title: l.title, unitPrice: l.unitPrice,
    })),
    currency: session.currency, total: ucpChargeMicros(session.lines),
    attribution: { channel: 'ai', family: session.platformFamily, via: 'agent' },
    guest: { source: 'ucp', platform: session.platformFamily, email: buyer.email ?? null, name, profileUrl: session.platformProfile },
    createdAt: now, updatedAt: now, expiresAt: now,
  };
}

/** The order of a paid checkout, before its tasks. */
function orderOf(config: AimeatConfig, session: UcpGuestSession, purchase: CheckoutSessionRecord, trackingCode: string): CheckoutSessionRecord {
  const now = nowIso();
  // The receipt's fee and net, by the rate and the function bookSessionlessSale books with.
  const fee = percentFee(purchase.total, commerceFeePercent(config));
  return {
    ...purchase, id: newOrderId(session.sellerOwner), status: 'completed',
    receipt: { handler: STRIPE_HANDLER_ID, charged: purchase.total, earned: purchase.total - fee, fee, trackingCode },
    ucpOrder: {
      checkoutId: session.id, lineIds: session.lines.map((l) => l.id), itemIds: session.lines.map((l) => l.itemId),
      events: [{ id: `ev_${randomUUID()}`, occurred_at: now, type: 'processing', line_items: session.lines.map((l) => ({ id: l.id, quantity: l.quantity })) }],
      fulfilled: {}, taskLines: {},
    },
    fulfillment: { taskIds: [] },
    createdAt: now, updatedAt: now, expiresAt: now,
  };
}

/** The charge a completion was about to make, as the next completion asks about it (commerce/collect-payment.ts). */
function chargeInDoubt(s: UcpGuestSession): PendingPayment[] {
  const by = s.charging;
  if (!by) return s.pendingPayments ?? [];
  const chargeKey = checkoutChargeKey(s.id, by.instrument, by.attempt, s.chargeTerms ? { amount: by.amount, currency: s.currency } : null);
  return [...(s.pendingPayments ?? []).filter((p) => p.chargeKey !== chargeKey), {
    handler: STRIPE_HANDLER_ID, instrument: by.instrument, amount: by.amount, currency: s.currency, at: s.updatedAt, chargeKey,
    seller: { ghii: s.sellerGhii, owner: s.sellerOwner, account: by.account }, ...(by.attempt ? { attempt: by.attempt } : {}),
  }];
}

/**
 * Place the order: re-price, charge the shared payment token on the seller's Stripe, write the
 * order and its tasks, book the seller's side, and send the first order webhook.
 *
 * What was paid is kept on the checkout (`closing`) before anything else is written, so from then on the
 * order is written now or by the upkeep, and the checkout is never charged again (F-8cb5cbeb36).
 */
export async function completeGuestCheckout(
  storage: Storage, config: AimeatConfig, id: string, profileUrl: string, payment: unknown, caller?: UcpCaller,
): Promise<UcpGuestSession> {
  const session = await readGuestCheckout(storage, config, id, profileUrl, caller);
  requireChangeable(session);
  const NO_EMAIL = 'buyer.email is required: a digital product is delivered by email.';
  if (!session.buyer?.email) return refuseCompletion(storage, config, session, 'missing', NO_EMAIL);
  const instruments = Array.isArray((payment as { instruments?: unknown })?.instruments)
    ? (payment as { instruments: InstrumentInput[] }).instruments : [];
  const chosen = instruments.length === 1 ? instruments[0] : instruments.find((x) => x?.selected === true);
  const token = chosen?.credential?.type === 'stripe_payment_token' && typeof chosen.credential.token === 'string' ? chosen.credential.token : '';
  if (!/^spt_[A-Za-z0-9_]{4,200}$/.test(token)) {
    return refuseCompletion(storage, config, session, 'payment_failed', 'payment.instruments needs exactly one selected instrument whose credential is a stripe_payment_token.');
  }
  await requireSelling(storage, session.sellerGhii);

  // Held against a second completion arriving at the same time.
  const claimed = await claimCheckout(storage, session);
  if (!claimed.buyer?.email) return endCompletion(storage, config, claimed, 'missing', NO_EMAIL);

  let repriced: UcpLine[];
  try {
    // In the checkout's own currency: the prices are the seller's as they stand now, and the
    // currency is the one the platform was shown.
    const priced = await priceLines(storage, config, claimed.lines.map((l) => ({ item: { id: l.itemId }, quantity: l.quantity })), [claimed.currency]);
    if (priced.sellerGhii !== claimed.sellerGhii) throw new UcpError(200, 'item_unavailable', 'An item is now sold by another seller. Open a new checkout.');
    repriced = priced.lines;
  } catch (e) {
    return endCompletion(storage, config, claimed, e instanceof UcpError ? e.code : 'item_unavailable', e instanceof UcpError ? e.message : 'An item is no longer sold.');
  }
  if (!sameAsShown(claimed.lines, repriced)) {
    // The buyer agreed to the price the platform showed them. The new one is stored for the platform to
    // show, and the next completion charges that (F-a16734915b).
    return endCompletion(storage, config, claimed, 'price_changed', 'The seller changed a price after this checkout was opened. Nothing was charged. Read the checkout again, show the buyer the new total, and complete it with their consent.', { lines: repriced });
  }
  const handler = getPaymentHandler(STRIPE_HANDLER_ID);
  const psp = await readPsp(storage, claimed.sellerGhii);
  const account = sellerAccountMark(config, psp);
  if (!handler || !account) return endCompletion(storage, config, claimed, 'payment_failed', 'This seller takes no card payment here yet.');
  if (!handler.currencies.includes(claimed.currency)) {
    return endCompletion(storage, config, claimed, 'payment_failed', `This seller's card payment takes no ${claimed.currency}.`);
  }

  const purchase = purchaseOf(claimed);
  const attempt = claimed.collectAttempt ? { attempt: claimed.collectAttempt } : {};
  const charging = await changeClaimed(storage, claimed, (cur) => ({ ...cur, charging: { instrument: token, account, amount: purchase.total, ...attempt }, updatedAt: nowIso() }));
  if (!charging) throw new UcpError(200, 'checkout_locked', 'The checkout is being completed and cannot change now.', 'recoverable');

  const ctx: PaymentContext = { config, storage, accounts: await paymentAccounts(storage, [claimed.sellerGhii]) };
  const seller = { ghii: claimed.sellerGhii, owner: claimed.sellerOwner, psp };
  let paid: Collected;
  try {
    paid = await collectPayment(ctx, handler, {
      buyerGhii: '', amount: purchase.total, currency: claimed.currency, reference: claimed.id, fee: 0, instrument: token, seller,
      ...attempt, ...(claimed.chargeTerms ? { keyTerms: true } : {}),
    }, { pending: claimed.pendingPayments, session: purchase });
  } catch (e) {
    if (!(e instanceof PaymentError)) logger.error('ucp: a charge ended with an error of this server; it is asked about before the next one', { checkout: claimed.id, error: String(e) });
    const pendingPayments = e instanceof PossiblePaymentError || e instanceof EarlierPaymentHeldError ? e.pending
      : e instanceof PaymentError ? claimed.pendingPayments : chargeInDoubt(charging);
    return endCompletion(storage, config, claimed, 'payment_failed', e instanceof PaymentError ? e.message : 'The payment did not go through.', { pendingPayments });
  }

  const order = orderOf(config, claimed, purchase, paid.trackingCode);
  let kept: UcpGuestSession | null;
  try {
    kept = await changeClaimed(storage, claimed, ({ charging: _made, ...cur }) => ({ ...cur, closing: order, pendingPayments: paid.stillHeld?.length ? paid.stillHeld : undefined, updatedAt: nowIso() }));
  } catch (e) {
    return returnUnkept(ctx, claimed, purchase, paid, seller, e);
  }
  // The upkeep ended this completion while the provider was answering: it recorded the charge, and the
  // next completion asks about it, so this one neither delivers nor refunds.
  if (!kept) {
    // No checkout at all: the seller's account was erased while the buyer paid, and nobody else holds the payment.
    if (!parseCheckout((await storage.getMemory(claimed.sellerGhii, sessionKey(claimed.id)))?.value)) return returnUnkept(ctx, claimed, purchase, paid, seller, new AccountGoneError());
    throw new UcpError(200, 'checkout_locked', 'The checkout is being completed and cannot change now.', 'recoverable');
  }

  try {
    return await finishOrder(storage, config, kept, ctx.accounts);
  } catch (first) {
    if (first instanceof AccountGoneError) return returnUnkept(ctx, claimed, purchase, paid, seller, first);
    logger.error('ucp: a paid order could not be written; trying once more', { checkout: claimed.id, trackingCode: paid.trackingCode, error: String(first) });
    try {
      return await finishOrder(storage, config, kept, ctx.accounts);
    } catch (e) {
      if (e instanceof AccountGoneError) return returnUnkept(ctx, claimed, purchase, paid, seller, e);
      logger.error('ucp: a paid order is not written yet; the upkeep writes it', { checkout: claimed.id, trackingCode: paid.trackingCode, error: String(e) });
      throw new PaidOrderPendingError(e);
    }
  }
}

/** The checkout could not keep its payment, so no order can be promised: return the money, or record that the seller holds it. */
async function returnUnkept(
  ctx: PaymentContext, claimed: UcpGuestSession, purchase: CheckoutSessionRecord, paid: Collected, seller: { ghii: string; owner: string; psp?: unknown }, why: unknown,
): Promise<never> {
  const { config, storage } = ctx;
  if (why instanceof AccountGoneError) {
    // Nobody holds the checkout any more, so it is not opened again and nothing is counted for the erased seller.
    const { refund, sellerGone } = await returnPaymentWithNoSale(ctx, {
      session: purchase, handler: paid.handler, trackingCode: paid.trackingCode, buyerGhii: '', seller,
      reason: 'The seller\'s account was deleted while the payment was made.',
    });
    throw refusalOf('payment_failed', `The seller's account was deleted while the payment was made, so there is no order. ${refundSentence(refund, claimed.id, { sellerGone })}`);
  }
  const refund = await refundCollected(ctx, paid.handler, { buyerGhii: '', amount: purchase.total, trackingCode: paid.trackingCode, seller });
  const back = refund.outcome === 'refunded' || refund.outcome === 'nothing_captured';
  logger.error('ucp: a paid checkout could not be written', { checkout: claimed.id, trackingCode: paid.trackingCode, refund: refund.outcome, error: String(why) });
  if (!back) {
    await recordUndeliveredPayment(ctx, { session: purchase, trackingCode: paid.trackingCode, rail: paid.handler.id, refund, reason: 'This server could not write the order.' });
  }
  const held = [...(paid.stillHeld ?? []), ...(back ? [] : [heldPayment(ctx, {
    handler: paid.handler.id, seller, amount: purchase.total, currency: purchase.currency, trackingCode: paid.trackingCode, saved: paid.saved,
  })])];
  const message = `The order could not be written on this server. ${refundSentence(refund, claimed.id, { paysAgain: true })}`;
  try {
    return await endCompletion(storage, config, claimed, 'payment_failed', message, {
      pendingPayments: held.length ? held : undefined, ...(back ? { collectAttempt: (claimed.collectAttempt ?? 0) + 1 } : {}),
    });
  } catch (e) {
    if (!(e instanceof UcpError)) logger.error('ucp: a checkout could not be opened again; the upkeep opens it', { checkout: claimed.id, error: String(e) });
    throw refusalOf('payment_failed', message);
  }
}

const parseOrder = (v: unknown): CheckoutSessionRecord | null => (v ? structuredClone(v) : null) as CheckoutSessionRecord | null;

/**
 * Write what a paid checkout still lacks: its order, a task for each line, its own completion, and the
 * sale. Each step sees what an earlier try wrote, so the upkeep runs it again after a stop. Answers the
 * completed checkout, and throws what the storage threw. `accounts` are those of the payment: the order is
 * then written only while the seller's account stands, and an erased one is AccountGoneError.
 */
async function finishOrder(storage: Storage, config: AimeatConfig, session: UcpGuestSession, accounts?: PaymentAccounts): Promise<UcpGuestSession> {
  const { sellerGhii, closing } = session;
  const writeOrder = () => updateRecord(storage, sellerGhii, orderKey(closing!.id), parseOrder, (cur) => (cur ? UNCHANGED : closing!), ORDER_WRITE);
  const order = (await (accounts ? accounts.write([sellerGhii], writeOrder) : writeOrder())) ?? closing!;
  await createOrderTasks(storage, sellerGhii, order);
  const done = await updateRecord(storage, sellerGhii, sessionKey(session.id), parseCheckout, (cur): UcpGuestSession | typeof UNCHANGED => {
    if (cur?.status !== 'complete_in_progress' || !cur.closing || cur.returning) return UNCHANGED;
    const rest = { ...cur };
    delete rest.completing;
    delete rest.charging;
    delete rest.closing;
    return { ...rest, status: 'completed', orderId: order.id, lastError: null, toBook: 'yes', updatedAt: nowIso() };
  }, SESSION_WRITE);
  if (done?.status !== 'completed') throw new Error('the checkout is not being completed any more');
  return bookOrder(storage, config, done, order, accounts);
}

/** A fulfilment task for each line that has none. A line whose task cannot be created stays with the seller, who sees the order. */
async function createOrderTasks(storage: Storage, sellerGhii: string, order: CheckoutSessionRecord): Promise<void> {
  const lineIds = order.ucpOrder!.lineIds;
  const has = new Set(Object.values(order.ucpOrder!.taskLines ?? {}));
  for (const [i, item] of order.items.entries()) {
    if (has.has(lineIds[i]!)) continue;
    let taskId: string;
    try {
      taskId = await createFulfillmentTask(storage, order, item, item.kind === 'app-tool' ? sellerGhii : undefined);
    } catch (e) {
      logger.error('ucp: a fulfilment task could not be created; the seller fulfils by hand', { order: order.id, line: lineIds[i], error: String(e) });
      continue;
    }
    // Which line the task delivers is written with it: a line without a task moved every later one by a place.
    await updateRecord(storage, sellerGhii, orderKey(order.id), parseOrder, (cur) => (cur?.ucpOrder ? {
      ...cur, fulfillment: { ...cur.fulfillment, taskIds: [...(cur.fulfillment?.taskIds ?? []), taskId] },
      ucpOrder: { ...cur.ucpOrder, taskLines: { ...cur.ucpOrder.taskLines, [taskId]: lineIds[i]! } },
    } : UNCHANGED), ORDER_WRITE);
  }
}

/** The sale of a completed checkout, as its fee, its shares and its income are booked. */
const saleOf = (done: UcpGuestSession, order: CheckoutSessionRecord): SessionlessSale => ({
  gross: order.total, currency: order.currency, sellerGhii: done.sellerGhii, buyerRef: `ucp:${done.platformProfile}`,
  ext: 'ucp', action: 'checkout', trackingCode: order.receipt!.trackingCode, handler: STRIPE_HANDLER_ID, reference: order.id,
});

/**
 * End a booking that a stop of the process cut off: what is missing of it is booked first. One upkeep at a
 * time, because a second one could write a fee again that a refund was taken from.
 */
async function endStoppedBooking(storage: Storage, config: AimeatConfig, s: UcpGuestSession): Promise<void> {
  const lock = await takeLock('ucp-stopped-booking', s.id, { standMs: 60_000, waitMs: 0 });
  if (!lock) return;
  try {
    // Before the records are read: an account erased since then books nothing.
    const accounts = await paymentAccounts(storage, [s.sellerGhii]);
    const order = s.orderId ? parseOrder((await storage.getMemory(s.sellerGhii, orderKey(s.orderId)))?.value) : null;
    const now = parseCheckout((await storage.getMemory(s.sellerGhii, sessionKey(s.id)))?.value);
    if (order?.receipt && now?.toBook === 'booking') await finishSessionlessSale(storage, config, saleOf(s, order), accounts);
    await endBooking(storage, config, s);
  } finally {
    await lock.release();
  }
}

/**
 * Book a completed checkout's sale and tell the seller and the platform, once: `toBook` goes from `yes` to
 * `booking` on the record's version first. The booking comes after the last write of the order
 * (commerce/settle-purchase.ts), so an order that cannot be written leaves no fee and no share booked. A
 * refund reported before `toBook` is taken off is on the checkout, and is taken back then (endBooking).
 * The bookings and the pending webhook are written only while the seller's account stands: `accounts` of the
 * payment, or, for the upkeep, read here before the claim, which an erased seller's checkout does not pass.
 */
async function bookOrder(storage: Storage, config: AimeatConfig, done: UcpGuestSession, order: CheckoutSessionRecord, paidBy?: PaymentAccounts): Promise<UcpGuestSession> {
  const accounts = paidBy ?? await paymentAccounts(storage, [done.sellerGhii]);
  let mine = false;
  const booked = await updateRecord(storage, done.sellerGhii, sessionKey(done.id), parseCheckout, (cur): UcpGuestSession | typeof UNCHANGED => {
    mine = cur?.status === 'completed' && cur.toBook === 'yes';
    return mine ? { ...cur!, toBook: 'booking', updatedAt: nowIso() } : UNCHANGED;
  }, SESSION_WRITE);
  if (!mine) return booked ?? done;
  const { sellerGhii, platformFamily: family } = done;
  const { total, currency } = order;
  const trackingCode = order.receipt!.trackingCode;
  await settleUndeliveredPayment(storage, sellerGhii, done.id, trackingCode);
  await bookSessionlessSale(storage, config, saleOf(done, order), accounts);
  const ended = await endBooking(storage, config, done);
  recordCheckoutStage(storage, config, { sellerGhii, family, stage: 'completed' });
  recordPurchase(storage, config, { sellerGhii, channel: 'ai', family, via: 'agent', amount: total, currency });
  void recordAccountEvent(storage, {
    ownerGhii: sellerGhii, kind: 'payment_received', actorGaii: sellerGhii, subject: order.id,
    link: `/v1/profile?tab=wallet&order=${encodeURIComponent(order.id)}`,
    data: { amount: `${(total / 1_000_000).toFixed(2)} ${currency}`, what: order.items.map((i) => i.title).join(', ').slice(0, 120), who: order.buyerIdentity.slice(0, 120) },
  }, config);
  try {
    await queueOrderWebhook(storage, config, sellerGhii, order.id, accounts);
  } catch (e) {
    logger.error('ucp: the webhook of a new order could not be queued; the platform reads the order itself', { order: order.id, error: String(e) });
  }
  return ended ?? booked ?? done;
}

/**
 * The booking of a checkout is made: take a refund that was reported before it out of the books, and then
 * `toBook` off the checkout. In this order, so a failure or a stop leaves `booking`, and the upkeep ends it;
 * a refund taken back twice changes the books once. Null when it could not be ended now.
 */
async function endBooking(storage: Storage, config: AimeatConfig, s: UcpGuestSession): Promise<UcpGuestSession | null> {
  try {
    for (;;) {
      const now = parseCheckout((await storage.getMemory(s.sellerGhii, sessionKey(s.id)))?.value);
      if (now?.toBook !== 'booking') return now;
      const refund = now.refundReported;
      if (refund) await takeBackBooked(storage, config, { ...refund, sellerGhii: s.sellerGhii });
      // The report came before the order had its tasks, so nothing ended them then.
      if (refund?.whole) await endOrderTasks(storage, s.sellerGhii, refund.payment);
      let same = false;
      const out = await updateRecord(storage, s.sellerGhii, sessionKey(s.id), parseCheckout, (cur) => {
        // A refund reported meanwhile is taken back before `toBook` goes.
        same = cur?.toBook === 'booking' && (cur.refundReported?.returned ?? 0) === (refund?.returned ?? 0);
        if (!same) return UNCHANGED;
        const rest = { ...cur! };
        delete rest.toBook;
        return rest;
      }, SESSION_WRITE);
      if (same) return out;
    }
  } catch (e) {
    logger.error('ucp: the booking of a checkout could not be ended; the upkeep ends it', { checkout: s.id, error: String(e) });
    return null;
  }
}

/** How long a paid order may wait for its writes before the upkeep makes them. */
const FINISH_AFTER_MS = 5 * 60_000;
/** How long a completion may hold a checkout without a paid order: longer than a charge can take. */
const STUCK_AFTER_MS = 10 * 60_000;
/** How long a paid order may stay unwritten before its payment is returned. */
const RETURN_AFTER_MS = 60 * 60_000;

/**
 * End the completions a stopped process left behind. A paid order is written; one that cannot be
 * written for an hour is returned to the buyer, or recorded for the seller and the operator. A
 * completion that was charging opens again with that charge in doubt, which the next completion asks
 * about and people are told of now. A completed checkout whose sale is not booked is booked.
 */
export async function sweepStuckCheckouts(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<{ finished: number; returned: number; reopened: number }> {
  const out = { finished: 0, returned: 0, reopened: 0 };
  const read = async (field: string, value: string): Promise<UcpGuestSession[]> =>
    // A checkout is ended for the account that holds it. The account can write the record too, so one that
    // names another seller, another key or no time is none of ours.
    (await storage.listAllMemoryByKeyShape(SESSION_PREFIX, '', { valueEquals: { field, value } })).flatMap((r) => {
      const s = objectValue(r.value) as unknown as UcpGuestSession | undefined;
      return s && s.sellerGhii === r.ownerGaii && r.key === `${SESSION_PREFIX}${s.id}` && dateValue(s.updatedAt) ? [s] : [];
    });
  const waited = (s: UcpGuestSession): number => now - Date.parse(s.updatedAt);
  for (const s of await read('status', 'complete_in_progress')) {
    // A checkout claimed before 2026-12-22 says nothing about its charge, so it is left as it is.
    if (!s.completing || waited(s) <= FINISH_AFTER_MS) continue;
    try {
      if (s.closing) {
        if (await finishOrReturn(storage, config, s, waited(s) > RETURN_AFTER_MS)) out.finished++; else out.returned++;
      } else if (waited(s) > STUCK_AFTER_MS && await reopenStuck(storage, config, s)) out.reopened++;
    } catch (e) {
      logger.error('ucp: a stuck checkout could not be ended; the next upkeep tries again', { checkout: s.id, error: String(e) });
    }
  }
  for (const s of await read('toBook', 'yes')) {
    if (waited(s) <= FINISH_AFTER_MS || !s.orderId) continue;
    try {
      const order = parseOrder((await storage.getMemory(s.sellerGhii, orderKey(s.orderId)))?.value);
      if (order) { await bookOrder(storage, config, s, order); out.finished++; }
    } catch (e) {
      logger.error('ucp: the sale of a checkout could not be booked; the next upkeep tries again', { checkout: s.id, error: String(e) });
    }
  }
  for (const s of await read('toBook', 'booking')) {
    if (waited(s) <= FINISH_AFTER_MS) continue;
    await endStoppedBooking(storage, config, s)
      .catch(e => logger.error('ucp: a stopped booking could not be ended; the next upkeep tries again', { checkout: s.id, error: String(e) }));
  }
  return out;
}

/** Write a paid order, or, when `giveUp` and it still cannot be written, return its payment. True when it is written. */
async function finishOrReturn(storage: Storage, config: AimeatConfig, s: UcpGuestSession, giveUp: boolean): Promise<boolean> {
  if (!s.returning) {
    try {
      await finishOrder(storage, config, s);
      return true;
    } catch (e) {
      const written = await storage.getMemory(s.sellerGhii, orderKey(s.closing!.id));
      if (!giveUp || written) throw e;
      // Marked first: from here no try writes the order, so the buyer never has both it and the money.
      if (!await changeClaimed(storage, s, (cur) => ({ ...cur, returning: true }))) throw e;
    }
  }
  const { closing } = s;
  const ctx: PaymentContext = { config, storage };
  const { trackingCode, handler: rail } = closing!.receipt!;
  const handler = getPaymentHandler(rail);
  const purchase = { ...closing!, id: s.id };
  const refund: RefundOutcome = handler
    ? await refundCollected(ctx, handler, { buyerGhii: '', amount: closing!.total, trackingCode, seller: { ghii: s.sellerGhii, owner: s.sellerOwner, psp: await readPsp(storage, s.sellerGhii) } })
    : { outcome: 'not_possible' };
  if (refund.outcome !== 'refunded' && refund.outcome !== 'nothing_captured') {
    await recordUndeliveredPayment(ctx, { session: purchase, trackingCode, rail, refund, reason: 'This server could not write the order for an hour.' });
  }
  const message = `The order could not be written on this server. ${refundSentence(refund, s.id)}`;
  await changeClaimed(storage, s, ({ completing: _claim, closing: _closing, returning: _returning, ...cur }) => ({
    ...cur, status: 'canceled', lastError: { code: 'payment_failed', message, at: nowIso() }, updatedAt: nowIso(),
  }));
  return false;
}

/** Open a checkout again whose completion stopped before it kept a payment. */
async function reopenStuck(storage: Storage, config: AimeatConfig, s: UcpGuestSession): Promise<boolean> {
  const pending = chargeInDoubt(s);
  const open = await changeClaimed(storage, s, (cur) => reopened(cur, 'payment_failed',
    'The server stopped while it completed this checkout. Complete it again: it asks about the earlier payment first, so the card is charged at most once.',
    { pendingPayments: pending.length ? pending : undefined }));
  if (!open) return false;
  logger.error('ucp: a completion stopped and its checkout is open again', { checkout: s.id, seller: s.sellerGhii, charging: !!s.charging });
  const doubt = s.charging ? pending.at(-1)! : null;
  if (doubt) {
    await recordPossiblePaymentOf({ config, storage }, purchaseOf(s), STRIPE_HANDLER_ID, new PossiblePaymentError(s.id, {
      chargeKey: doubt.chargeKey, description: `AIMEAT checkout ${s.id}`, amountMicros: doubt.amount, currency: doubt.currency, reason: 'The server stopped while it was charging.',
    }, pending));
  }
  return true;
}

// ── Fulfilment and webhooks ───────────────────────────────────────────────────────────────────

/**
 * A fulfilment task of a UCP order finished: its line is delivered, the order gains a `delivered`
 * event and the platform hears about it. Called from the task completion fan-out for every task;
 * a task that is not a UCP order's returns at once. Never throws.
 */
export async function onUcpTaskDone(storage: Storage, config: AimeatConfig, task: AgentTaskRecord): Promise<void> {
  try {
    const orderId = task.scope?.find((s) => s.name === 'commerce_session')?.value;
    if (typeof orderId !== 'string' || !orderId.startsWith('uco_')) return;
    const seller = sellerOfOrderId(orderId, config);
    if (!seller || seller !== task.ownerGaii) return;
    // Written on the order's version (services/record-cas.ts), so two tasks of one order finishing
    // at the same moment each add their line to the order as stored.
    let delivered = false;
    await updateRecord(storage, seller, orderKey(orderId), (v) => (v ? structuredClone(v) : null) as CheckoutSessionRecord | null, (order) => {
      delivered = false;
      if (!order?.ucpOrder) return UNCHANGED;
      // An order written before taskLines matches its tasks to its lines by position.
      const known = order.ucpOrder.taskLines?.[task.id];
      const idx = known ? order.ucpOrder.lineIds.indexOf(known) : order.ucpOrder.taskLines ? -1 : (order.fulfillment?.taskIds ?? []).indexOf(task.id);
      const item = order.items[idx];
      if (!item) return UNCHANGED;
      const lineId = order.ucpOrder.lineIds[idx] ?? `li_${idx + 1}`;
      if ((order.ucpOrder.fulfilled[lineId] ?? 0) >= item.quantity) return UNCHANGED;
      order.ucpOrder.fulfilled[lineId] = item.quantity;
      order.ucpOrder.events.push({
        id: `ev_${randomUUID()}`, occurred_at: nowIso(), type: 'delivered',
        line_items: [{ id: lineId, quantity: item.quantity }],
        // UCP asks for tracking on every event past processing; a digital delivery's tracking is the
        // order itself and the task that delivered it.
        tracking_number: task.id, tracking_url: orderPermalink(config, orderId),
        description: 'Delivered by the seller.',
      });
      order.updatedAt = nowIso();
      delivered = true;
      return order;
    }, ORDER_WRITE);
    if (!delivered) return;
    await queueOrderWebhook(storage, config, seller, orderId);
  } catch (e) {
    logger.error('ucp: a delivered task could not update its order', { task: task.id, error: String(e) });
  }
}

interface Pending { orderId: string; attempts: number; nextAt: string; lastStatus: number | null; sendingUntil?: string }

/** How long a delivery holds its claim on the pending record: the send's timeout and some margin. */
const SEND_CLAIM_MS = 30_000;
/** A stored pending record with each field in its own type; null when nothing is pending. The account can write it too. */
const parsePending = (raw: unknown): Pending | null => {
  const v = objectValue(raw);
  if (!v) return null;
  const sendingUntil = dateValue(v.sendingUntil);
  return {
    orderId: textValue(v.orderId, INPUT_LIMITS.key) ?? '', attempts: wholeValue(v.attempts) ?? 0,
    nextAt: dateValue(v.nextAt) ?? '', lastStatus: wholeValue(v.lastStatus) ?? null, ...(sendingUntil ? { sendingUntil } : {}),
  };
};

/**
 * Claim the pending webhook for one send, on the record's version (services/record-cas.ts). Of two
 * deliveries at the same moment (the send right after a queue and the upkeep run), one holds it and
 * sends; the other sees the claim and leaves it. A claim older than SEND_CLAIM_MS is taken over, so a
 * process that stopped mid-send does not hold the webhook forever. `null` when nothing is pending.
 */
async function claimPending(storage: Storage, sellerGhii: string, orderId: string): Promise<{ pending: Pending | null; busy: boolean }> {
  const out: { pending: Pending | null; busy: boolean } = { pending: null, busy: false };
  await updateRecord(storage, sellerGhii, pendingKey(orderId), parsePending, (cur) => {
    out.pending = cur;
    out.busy = !!cur?.sendingUntil && Date.parse(cur.sendingUntil) > Date.now();
    if (!cur || out.busy) return UNCHANGED;
    out.pending = { ...cur, sendingUntil: new Date(Date.now() + SEND_CLAIM_MS).toISOString() };
    return out.pending;
  }, ORDER_WRITE);
  return out;
}

/** Remove the pending webhook this send claimed, on its version: one queued meanwhile is another snapshot, and is kept. */
async function dropPending(storage: Storage, sellerGhii: string, orderId: string, claimed: Pending): Promise<void> {
  const rec = await storage.getMemory(sellerGhii, pendingKey(orderId));
  if (parsePending(rec?.value)?.sendingUntil !== claimed.sendingUntil) return;
  await storage.deleteMemoryIfVersion(sellerGhii, pendingKey(orderId), rec!.version);
}

async function queueOrderWebhook(storage: Storage, config: AimeatConfig, sellerGhii: string, orderId: string, accounts?: PaymentAccounts): Promise<void> {
  // Over a record another send claimed too: that send leaves this one, which carries the newer snapshot.
  const queue = () => updateRecord<Pending | null>(storage, sellerGhii, pendingKey(orderId), parsePending, () => ({ orderId, attempts: 0, nextAt: nowIso(), lastStatus: null }), ORDER_WRITE);
  if (await (accounts ? accounts.claim([sellerGhii], queue) : queue()) === 'gone') return;
  void deliverOrderWebhook(storage, config, sellerGhii, orderId);
}

/**
 * Send the order's current snapshot to the platform's webhook, signed with the node's UCP key. On
 * success the pending record goes; on failure it waits for the next try (BACKOFF_MS), and after
 * the last one it is dropped and the failure is logged. Never throws.
 */
export async function deliverOrderWebhook(storage: Storage, config: AimeatConfig, sellerGhii: string, orderId: string): Promise<boolean> {
  const { pending, busy } = await claimPending(storage, sellerGhii, orderId);
  if (!pending) return true;
  if (busy) return false;
  try {
    const order = (await storage.getMemory(sellerGhii, orderKey(orderId)))?.value as CheckoutSessionRecord | undefined;
    const profileUrl = order?.guest?.profileUrl;
    const profile = profileUrl ? await platformProfile(profileUrl) : null;
    const key = await ucpSigningKey(storage);
    if (!order || !profile?.webhookUrl || !key) throw new Error(!order ? 'order gone' : !profile?.webhookUrl ? 'the platform names no webhook' : 'no signing key');
    const body = JSON.stringify(toUcpOrder(order, config));
    const base = config.baseUrl.replace(/\/$/, '');
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'webhook-timestamp': String(Math.floor(Date.now() / 1000)),
      'webhook-id': randomUUID(),
      'ucp-agent': `profile="${base}/.well-known/ucp"`,
    };
    const signed = signMessage({ method: 'POST', url: profile.webhookUrl, headers }, body, key);
    const res = await safeFetch(profile.webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': headers['content-type']!, 'Webhook-Timestamp': headers['webhook-timestamp']!,
        'Webhook-Id': headers['webhook-id']!, 'UCP-Agent': headers['ucp-agent']!, ...signed,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      await dropPending(storage, sellerGhii, orderId, pending);
      return true;
    }
    throw Object.assign(new Error(`the platform answered ${res.status}`), { status: res.status });
  } catch (e) {
    const attempts = pending.attempts + 1;
    if (attempts > BACKOFF_MS.length) {
      logger.error('ucp: an order webhook was given up after every retry', { orderId, error: String(e) });
      await dropPending(storage, sellerGhii, orderId, pending);
      return false;
    }
    logger.warn('ucp: an order webhook will be tried again', { orderId, attempts, error: String(e) });
    // Onto the record this send claimed, on its version: a webhook queued again meanwhile (a newer
    // snapshot) has its own send and is left as it is.
    const next: Pending = {
      orderId, attempts, nextAt: new Date(Date.now() + BACKOFF_MS[attempts - 1]!).toISOString(),
      lastStatus: (e as { status?: number }).status ?? null,
    };
    await updateRecord(storage, sellerGhii, pendingKey(orderId), parsePending,
      (cur) => (cur && cur.sendingUntil === pending.sendingUntil ? next : UNCHANGED), ORDER_WRITE);
    return false;
  }
}

/** The scheduled upkeep: deliver every webhook whose next try is due. */
export async function runUcpUpkeep(storage: Storage, config: AimeatConfig): Promise<{ tried: number; delivered: number }> {
  let tried = 0;
  let delivered = 0;
  for (const { ownerGaii, key } of await storage.listMemoryKeysByPrefix(PENDING_PREFIX)) {
    if (!localAccountOf(ownerGaii)) continue;
    try {
      const pending = parsePending((await storage.getMemory(ownerGaii, key))?.value);
      if (!pending || Date.parse(pending.nextAt) > Date.now()) continue;
      tried++;
      // The key names the order: queueOrderWebhook writes both from one id.
      if (await deliverOrderWebhook(storage, config, ownerGaii, key.slice(PENDING_PREFIX.length))) delivered++;
    } catch (e) {
      logger.error('ucp: a waiting order webhook could not be handled; the next upkeep tries again', { seller: ownerGaii, key, error: String(e) });
    }
  }
  return { tried, delivered };
}
