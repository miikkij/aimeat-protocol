/**
 * @file src/commerce/session-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The checkout-session lifecycle of the commerce core (TARGET-033): resolve line
 *   items through the sellable-resolver registry (agent offers in core, org offerings in EE),
 *   create/read/update/cancel sessions, and complete a session — charge the pacing amount in
 *   morsels → collect the money total from the buyer through a money handler (none when free) →
 *   fulfill each line item as an agent TASK on the offer-ask path → pay out per item (default
 *   seller payout, or the sellable's custom distribute e.g. EE commission split) → record the
 *   operator's money fee → close. The completion is session-complete.ts, re-exported here. When the
 *   first line fails after the collect, the handler is asked to refund and the message says what the
 *   refund did, leaving the session open for retry; when a later line fails, its price goes back and the
 *   session is completed with the lines that were delivered (session-fulfil.ts);
 *   a payment taken and not returned is recorded for the seller (undelivered-payment.ts). Sessions are memory records — `commerce.session.{id}`
 *   under the buyer owner's GHII, `commerce.order.{id}` under the seller owner's GHII — no
 *   storage-schema changes.
 * @structure CommerceError (re-export) · createSession · getSession · listSessions · listReachedSessions · listOrders ·
 *   updateSessionItems · cancelSession · removeSession · completeSession (re-export) ·
 *   bookSessionlessSale · settleSessionlessSale
 * @usage import { createSession, completeSession } from '../commerce/session-service.js';
 * @version-history
 *   2026-12-30 -- A checkout names the app that opened it, and listReachedSessions gives an app its own
 *     checkouts (checkout-opener.ts).
 *   2026-12-26 -- createSession takes idempotencyKey: the same content under it answers the same checkout
 *     (checkout-key.ts; security review portion U4).
 *   2026-12-26 -- The income of a sale without a session is written in the transaction of its fee, and only
 *     while the seller's account stands (security review portion U3).
 *   2026-12-25 -- A line that states the price the buyer read is refused PRICE_CHANGED with both prices when it
 *     is another one now, before a session is stored or changed (expected-price.ts; security review portion 56).
 *   2026-12-23 -- The fee and the shares of a sale without a checkout session name their payment and say
 *     whether it was a test payment (security review portion 43, F-52cac75f0b).
 *   2026-12-22 -- A sale without a checkout session books the seller's income too (sale-income.ts),
 *     so a seller with no webhook has it in the books (security review portion 34, coherence C5).
 *   2026-12-22 -- A session is stored through writeSessionWithinCeilings (session-record.ts), in the name
 *     of the session that asks (`writer`), and a new one is marked `chargeTerms` (types.ts).
 *   v3.3.0 -- 2026-12-22 -- A deactivated seller's items open and change no checkout (seller-open.ts); a new
 *     session keeps an empty list of card pages, so only a page the node opened completes it; the
 *     completion moved to session-complete.ts, session-fulfil.ts and session-close.ts, whose headers say
 *     what changed (security review portion 34, F-22861b3a43, F-46fb32636b).
 *   2026-12-17 -- A failed completion is signalled to the usage watch with its code (kind 9; services/usage-watch/watch.ts).
 *   v3.2.0 -- 2026-11-28 -- The session record carries ttlHours while unfinished and none once completed, on every write; createSession and updateSessionItems refuse a line input or a record past the memory value limit, and a new one past the key limit or byte quota (413 QUOTA_EXCEEDED); createSession counts one turn of the memory write tier against the buyer's account (429 RATE_LIMITED); removeSession removes an unfinished session (commerce/session-record.ts; secaudit2026nov26).
 *   2026-11-27 -- A line whose sellable says `platformFee: false` (an app's own membership) books no platform fee; fulfil gets the collect's tracking code (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 *   2026-11-25 -- The spend question is checkoutSpendRefusal (app-checkout-reach.ts): an app without contract:spend completes its own subscription on the card page.
 *   2026-11-15 -- completeSession asks the team approval gate after the agent's own limit (services/team-record/action-gate.ts, T7).
 *   2026-11-04 -- completeSession writes the completed session and the seller's order copy in one transaction with the sale's fee and beneficiary bookings (commerce/settle-purchase.ts; the line step moved to checkout-shares.ts); bookSessionlessSale books through settlePurchase, and settleSessionlessSale books with the caller's last write (codebase analysis 2026-11-03, item B2).
 *   2026-10-27 -- updateSessionItems and cancelSession write the stored session only while it is open (session-claim.ts changeOpenSession; secaudit2026oct26).
 *   2026-10-27 -- A subscription line whose plan period changed since the quote is refused PRICE_CHANGED (secaudit2026oct26).
 *   2026-10-25 -- A collect whose x402 settlement outcome is unknown (PossiblePaymentError) is kept as a possible payment for the seller and the operator before the session opens again (commerce/possible-payment.ts; secaudit2026oct22, lead 4432).
 *   2026-10-25 — A refunded fulfilment failure keeps the payment's tracking code on the session; a retry whose collect answers it again is refused PAYMENT_REFUNDED, and the next collect carries `attempt` (session-claim.ts; secaudit2026oct22).
 *   2026-10-18 — getSession expires an overdue session on its version (session-claim.ts expireOverdueSession): of two reads at the same moment one writes it and counts the stage.
 *   2026-10-16 — meteredCoordinateOf moved to commerce/metered-coordinate.ts, unchanged, to keep this file under 800 lines.
 *   2026-10-16 — A failed fulfilment after the collect words the buyer's message from the refund's outcome: only a refund the rail confirmed says "refunded"; a payment taken and not returned (x402, a failed Stripe refund) says so, names the checkout reference, and is stored as `commerce.undelivered.{id}` under the seller, logged and told to the operator (QA audit F5-01, F7e-01, S8-05).
 *   2026-10-16 — completeSession claims the session (open → completing, compare-and-swap) before the
 *     pacing and the collect, puts it back on a refusal, and records the collected tracking code
 *     before fulfilment (QA audit S8-04); the invoice rail is refused for a line delivered at once
 *     unless the seller gives that credit (INVOICE_NOT_ACCEPTED, QA audit S8-03). Both in session-claim.ts.
 *   2026-10-15 — A fulfilment that refuses on a limit (CommerceError 429, e.g. PACING_PACK_CAP) is refunded and answered with its own code and status, not 502 FULFILLMENT_FAILED (feature-list audit #137).
 *   v3.1.0 — 2026-10-14 — Completion compares each line's quote with the live price and the session
 *     total with the sum of its lines before charging, and refuses a difference with 409
 *     PRICE_CHANGED (the session stays open). The record itself is service-owned now
 *     (utils/reserved-keys.ts), so no memory route writes it (QA audit 2026-10-14, K4).
 *   v3.0.0 — 2026-10-11 — Money price and pacing amount (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa): a session is always in a money currency (0 = free) and carries `pacingMorsels`; completion charges the pacing first (chargePacing: burn share, operator share, provider credit), needs a money handler only for a money total, and puts `pacing` on the receipt. No morsel handler; an open 'morsel' session from before is refused with SESSION_REPRICED.
 *   v2.10.0 — 2026-10-09 — The seller's order copy carries each line's sellerResult where a fulfilment
 *     gives one, so an ext-call's one-time pay token stays with the buyer (secrets audit 2026-10-09, S-3).
 *   v2.9.0 — 2026-10-08 — A session carries its attribution (where the checkout came from), and a
 *     completed one is counted for the seller under it (services/visibility/, AI visibility layer A).
 *   v2.8.0 — 2026-10-05 — An agent's amount is reserved against its daily limit in one compare-and-swap
 *     right before the collect, and released when the collect fails or the fulfilment is refunded
 *     (secaudit 2026-10, PKG-6).
 *   v2.7.0 — 2026-10-02 — A line whose buyer turned automatic renewal on asks the handler to keep the
 *     payment method (`saveForLater`), and the fulfilment sees what was kept (package sale design).
 *   v2.6.0 — 2026-10-02 — An agent pays money only within the daily purchase limit its owner set on
 *     its card (agent-purchase-limit.ts): refused before the collect, counted after the completion.
 *     The caller now carries `sub`, the principal the limit is about.
 *   v2.5.1 — 2026-09-26 — The buyer and seller names on the payment rows come from localAccountName
 *     (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local
 *     namesake (secaudit 2026-09, F-1).
 *   v2.5.0 — 2026-09-01 — `bookSessionlessSale`: the seller's fee and split legs for a MONEY sale
 *     with no checkout session behind it, which is what a buyer from another node makes over the
 *     A2A door. Same rate, same two functions, placed beside the leg it must stay in step with.
 *   v2.4.0 — 2026-08-29 — A money platform fee is always booked `receivable`. The Stripe branch wrote
 *     `connect`, which named the EE Connect platform removed on 2026-07-28: with the seller as
 *     merchant of record on their own key, nothing deducts the fee from the charge, so the label told
 *     the operator's dashboard the money had been collected when it had only been earned. Found while
 *     auditing the legal texts, where the same stale model had reached the operator's own
 *     understanding of where the 2 % goes. No stored record changes meaning: nothing reads `mode`.
 *   v2.3.0 — 2026-08-10 — Security audit H-3: completeSession asks appSpendRefusal before collecting.
 *     It is the one place money leaves the buyer, and all four completion doors (REST, UCP, ACP, MCP)
 *     reached handler.collect() without the spend scope or the per-app ceiling ever being checked.
 *   v2.2.0 — 2026-07-14 — createFulfillmentTask extracted to fulfillment.ts so the app-tool task
 *     path shares it (TARGET-034 phase B)
 *   v2.1.0 — 2026-07-14 — Fulfill seam: a sellable's custom fulfill() (app-tool capability invoke)
 *     replaces the default TASK path per item; caller JWT threaded from the completing adapter;
 *     app/input persisted on line items (TARGET-034 phase A)
 *   v2.0.1 — 2026-07-14 — Fee rounding through the money.ts chokepoint (percentFee)
 *   v2.0.0 — 2026-07-13 — Resolver registry + collect/payout orchestration + distribute seam (phase 4)
 *   v1.0.0 — 2026-07-13 — Initial session service (TARGET-033 phase 1)
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CheckoutSessionRecord, CheckoutLineItem, CheckoutAttribution } from './types.js';
import { putRecord } from './platform-fee.js';
import type { SellableRef } from './sellable-resolvers.js';
import { CommerceError } from './errors.js';
import { expectedPriceOf, linePriceChanged } from './expected-price.js';
import { requireSellerOpen } from './seller-open.js';
import { commerceFeePercent } from '../services/morsel/marketplace-fee.js';
import { isMoneyCurrency, percentFee, MONEY_CURRENCIES } from './money.js';
import { recordAccountEvent } from '../services/account/events.js';
import { logger } from '../utils/logger.js';
import { settlePurchase, type BookingStep } from './settle-purchase.js';
import type { PaymentAccounts } from './payment-accounts.js';
import { saleMovedNoMoney } from './seller-money-mode.js';
import { saleTotalOfFee } from './platform-fee.js';
import { emitChange, emitRecordChange } from '../services/event-bus.js';
import type { RoomWriter } from '../services/quota/room.js';
import {
  SESSION_KEY_PREFIX, sessionRecordKey as sessionKey, sessionRecordTtlHours, sessionLineInputRefusal, writeSessionWithinCeilings, takeCheckoutOpenTurn, prepareSessionRemoval,
} from './session-record.js';
import { expireOverdueSession, changeOpenSession } from './session-claim.js';
import { openUnderKey } from './checkout-key.js';
import { openerReaches, openingApp, type CheckoutOpener, type OpenerAuth } from './checkout-opener.js';
import { listAllMemoryPages } from '../storage/memory-pages.js';
import { readStoredSession, resolveOne, agentStage, legacyMorselSessionRefusal, requireOpen } from './session-shared.js';

export { CommerceError } from './errors.js';
// Moved to platform-fee.ts (2026-10-11); re-exported for the callers that import it from here.
export { recordMoneyPlatformFee } from './platform-fee.js';
// Moved to session-complete.ts (2026-12-22); re-exported for the callers that import it from here.
export { completeSession } from './session-complete.js';

/** Lifetime of an open session (lazy expiry — checked on read and on complete). */
const sessionTtlMs = (config: AimeatConfig) => (config.commerceSessionTtlMinutes || 60) * 60 * 1000;

/** Resolve raw items, enforce the single-seller rule, and price the lines. */
async function resolveItems(
  storage: Storage,
  config: AimeatConfig,
  rawItems: SellableRef[],
  buyerOwner: string,
  currency: string,
): Promise<{ items: CheckoutLineItem[]; sellerOwner: string; sellerGhii: string; total: number; pacing: number }> {
  if (!rawItems.length) throw new CommerceError('EMPTY_CART', 400, 'A checkout session needs at least one line item');
  const items: CheckoutLineItem[] = [];
  let sellerOwner = '';
  let sellerGhii = '';
  let total = 0;
  let pacing = 0;
  for (const raw of rawItems) {
    const quantity = Math.max(1, Math.trunc(raw.quantity ?? 1));
    const sellable = await resolveOne(storage, config, { ...raw, currency }, buyerOwner);
    // Before the session is stored: a price the buyer did not read opens and changes no checkout.
    const changed = linePriceChanged(sellable.title, { price: sellable.unitPrice, currency }, expectedPriceOf(raw));
    if (changed) throw changed;
    if (!sellerOwner) { sellerOwner = sellable.sellerOwner; sellerGhii = sellable.sellerGhii; }
    else if (sellerOwner !== sellable.sellerOwner) {
      throw new CommerceError('MULTI_SELLER_CART', 422, 'All line items in one checkout session must belong to the same seller');
    }
    items.push({
      kind: sellable.kind, agent: sellable.agentGaii, offerId: sellable.offerId,
      app: raw.app, input: raw.input,
      quantity, title: sellable.title, unitPrice: sellable.unitPrice, tollMorsels: sellable.tollMorsels,
    });
    total += sellable.unitPrice * quantity;
    pacing += sellable.tollMorsels * quantity;
  }
  // A deactivated seller sells nothing: asked here for a new checkout and a changed one, and again
  // before the money moves (session-complete.ts). A cart that costs nothing is no sale.
  if (total > 0 || pacing > 0) await requireSellerOpen(storage, sellerGhii);
  return { items, sellerOwner, sellerGhii, total, pacing };
}

/**
 * Price the cart in the requested money currency, or, when none was named (or the deprecated
 * 'morsel'), in the first money currency every line can be priced in. Free lines price at 0 in any.
 * The currency a buyer read a price in is tried first, so an item sold in two is charged in that one.
 */
async function resolveInSomeCurrency(
  storage: Storage, config: AimeatConfig, rawItems: SellableRef[], buyerOwner: string, requested: string | undefined,
): Promise<Awaited<ReturnType<typeof resolveItems>> & { currency: string }> {
  if (requested && requested.toLowerCase() !== 'morsel') {
    return { ...await resolveItems(storage, config, rawItems, buyerOwner, requested), currency: requested };
  }
  let lastErr: unknown = null;
  const read = MONEY_CURRENCIES.filter(c => rawItems.some(i => expectedPriceOf(i)?.currency === c));
  for (const currency of new Set<string>([...read, ...MONEY_CURRENCIES])) {
    try {
      return { ...await resolveItems(storage, config, rawItems, buyerOwner, currency), currency };
    } catch (err) {
      if (!(err instanceof CommerceError) || err.code !== 'CURRENCY_NOT_SUPPORTED') throw err;
      lastErr = err;
    }
  }
  throw lastErr ?? new CommerceError('CURRENCY_NOT_SUPPORTED', 422, 'These items share no money currency');
}

export async function createSession(
  storage: Storage,
  config: AimeatConfig,
  args: {
    buyerOwner: string;
    buyerIdentity: string;
    items: SellableRef[];
    note?: string;
    /**
     * A money code. Absent, or the 'morsel' a 3.x client may still send, which is read as absent:
     * the first money currency every line can be priced in; a cart of free items is priced at 0 EUR.
     */
    currency?: string;
    /** Where the checkout came from (services/visibility/attribution.ts). */
    attribution?: CheckoutAttribution;
    /** Refuse, before anything is stored, a line with no money price (the ACP and UCP surfaces). */
    requireMoney?: boolean;
    /**
     * The session that opens it, for the ordinary write of a free checkout (session-record.ts). Left
     * out, no deleted record is given up for it: a purchase in money needs none.
     */
    writer?: RoomWriter;
    /** The buyer's own name for this checkout: the same content under it answers the same checkout (checkout-key.ts). */
    idempotencyKey?: string;
    /** The app that opens it, for a caller that is an app grant (checkout-opener.ts openingApp). */
    openedBy?: CheckoutOpener;
  },
): Promise<CheckoutSessionRecord> {
  if (!args.idempotencyKey) return openSession(storage, config, args, `cs_${randomUUID()}`);
  const buyerGhii = `${args.buyerOwner}@${config.nodeId}`;
  return openUnderKey({
    buyerGhii, app: args.openedBy?.app, key: args.idempotencyKey,
    content: { items: args.items, note: args.note ?? null, currency: args.currency ?? null },
  }, id => getSession(storage, buyerGhii, id, config), id => openSession(storage, config, args, id));
}

/** Open a new checkout under `id`. */
async function openSession(
  storage: Storage, config: AimeatConfig, args: Parameters<typeof createSession>[2], id: string,
): Promise<CheckoutSessionRecord> {
  // Refused before anything is resolved or stored (commerce/session-record.ts): a line input larger
  // than one memory value, and an account that opened as many checkouts as the memory write tier
  // allows in its window. Every surface opens through here, so they share one allowance.
  const inputRefusal = sessionLineInputRefusal(config, args.items);
  if (inputRefusal) throw inputRefusal;
  await takeCheckoutOpenTurn(config, args.buyerIdentity || `${args.buyerOwner}@${config.nodeId}`);
  const resolved = await resolveInSomeCurrency(storage, config, args.items, args.buyerOwner, args.currency);
  const { items, sellerOwner, sellerGhii, total, pacing, currency } = resolved;
  if (args.requireMoney && items.some(i => i.unitPrice <= 0)) {
    throw new CommerceError('MONEY_PRICE_REQUIRED', 422,
      'ACP and UCP sell in money, and a morsel is not a currency. These items have no money price, so they are not sold through this checkout.');
  }
  const now = new Date();
  const session: CheckoutSessionRecord = {
    id,
    status: 'open',
    buyerOwner: args.buyerOwner,
    buyerGhii: `${args.buyerOwner}@${config.nodeId}`,
    buyerIdentity: args.buyerIdentity,
    ...(args.openedBy ? { openedBy: args.openedBy } : {}),
    sellerOwner, sellerGhii,
    items, currency, total,
    ...(pacing > 0 ? { pacingMorsels: pacing } : {}),
    note: args.note,
    ...(args.attribution ? { attribution: args.attribution } : {}),
    // No card page is open yet. An absent list is read as a checkout from before the node kept the
    // pages, which a page the seller made on their own Stripe could complete (F-46fb32636b).
    cardPages: [],
    // A charge's key covers its amount and terms (types.ts). A checkout from before that keeps the old key.
    chargeTerms: true,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + sessionTtlMs(config)).toISOString(),
  };
  // The record answers to the memory value limit and, in a full account, to the room kept for
  // purchases, and lives for the session's lifetime plus a day (commerce/session-record.ts).
  await writeSessionWithinCeilings(storage, config, session,
    () => putRecord(storage, session.buyerGhii, sessionKey(session.id), session, sessionRecordTtlHours(session)), args.writer ?? null);
  agentStage(storage, config, session, 'created');
  return session;
}

/**
 * Read a session; lazily flip an overdue `open` session to `expired` (persisted). With `config`, an
 * agent's checkout that expired is counted for the seller.
 */
export async function getSession(
  storage: Storage,
  buyerGhii: string,
  id: string,
  config?: AimeatConfig,
): Promise<CheckoutSessionRecord | null> {
  const session = await readStoredSession(storage, buyerGhii, id);
  if (!session) return null;
  if (session.status === 'open' && Date.now() > new Date(session.expiresAt).getTime()) {
    const { stored, expired } = await expireOverdueSession(storage, buyerGhii, sessionKey(id));
    if (expired && stored) agentStage(storage, config, stored, 'expired');
    return stored;
  }
  return session;
}

/** The buyer's sessions, newest first (lazy expiry NOT applied here — status shown as stored). */
export async function listSessions(storage: Storage, buyerGhii: string, limit = 50): Promise<CheckoutSessionRecord[]> {
  const { items } = await storage.listAllMemory({ prefix: 'commerce.session.', ownerPrefix: buyerGhii, limit });
  return items
    .map((r) => r.value as unknown as CheckoutSessionRecord)
    .filter((s) => s && s.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * The buyer's sessions this caller reaches, newest first: every one, or an app's own (checkout-opener.ts).
 * An app's are chosen before the limit is applied, so checkouts it may not see never take a place in it.
 */
export async function listReachedSessions(storage: Storage, buyerGhii: string, auth: OpenerAuth, limit = 50): Promise<CheckoutSessionRecord[]> {
  if (!openingApp(auth)) return listSessions(storage, buyerGhii, limit);
  const { items } = await listAllMemoryPages(storage, { prefix: SESSION_KEY_PREFIX, ownerPrefix: buyerGhii });
  return items
    .map((r) => r.value as unknown as CheckoutSessionRecord)
    .filter((s) => s && s.id && openerReaches(s, auth))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/** The seller's received orders (completed sessions mirrored under their GHII), newest first. */
export async function listOrders(storage: Storage, sellerGhii: string, limit = 50): Promise<CheckoutSessionRecord[]> {
  const { items } = await storage.listAllMemory({ prefix: 'commerce.order.', ownerPrefix: sellerGhii, limit });
  return items
    .map((r) => r.value as unknown as CheckoutSessionRecord)
    .filter((s) => s && s.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * The seller's side of a MONEY sale that has no checkout session behind it.
 *
 * THE FEE IS A PROPERTY OF THE TRANSACTION, NOT OF THE BUYER'S ACCOUNT. The checkout session is
 * where the local path happens to book it; it is not what makes it legitimate. A sale over the A2A
 * door is made by a party with no account here and therefore no session, and charging it nothing
 * would turn "have no account here" into the cheapest way to buy — which is the incentive this
 * product least wants to create.
 *
 * SO IT IS THE SAME RATE, FROM THE SAME PLACE. `commerceFeePercent(config)` and `percentFee` are the
 * two the checkout path calls, called here for the same reason: a second formula is a second rate
 * the day somebody edits one of them. `test/unit/fee-parity.test.ts` asserts the two roads produce
 * the same number for the same amount.
 *
 * IT MUST STAY IN STEP with `completeSession`'s fee leg (session-complete.ts), which moved to its own
 * file on 2026-12-22: the parity test above is what holds the two together.
 *
 * `buyerRef` is a GHII on every local path and a foreign agent's own identity on the A2A one. It is
 * RECORDED, never resolved: this function must not be the place that quietly invents a local
 * account for a party that does not have one.
 *
 * Never throws. The money has already moved and the buyer already has what they paid for; a
 * bookkeeping failure is logged, not turned into a failed sale.
 *
 * The fee, the shares and the seller's income are one transaction. `accounts` are those read when the
 * payment started (payment-accounts.ts): with them it is written only while the seller's account stands,
 * and nothing is booked under a name an erasure has freed.
 */
export async function bookSessionlessSale(
  storage: Storage,
  config: AimeatConfig,
  args: SessionlessSale,
  accounts?: PaymentAccounts,
): Promise<{ fee: number; net: number }> {
  const test = await saleMovedNoMoney(storage, config, args);
  const { fee, net, steps } = sessionlessSale(config, args, test);
  await bookDelivered(storage, config, args, { steps, test }, accounts);
  return { fee, net };
}

/** The bookings of a sessionless sale that is stored already. Never throws. */
async function bookDelivered(
  storage: Storage, config: AimeatConfig, args: SessionlessSale, b: { steps: BookingStep[]; test: boolean }, accounts?: PaymentAccounts,
): Promise<void> {
  const book = () => settlePurchase(storage, config, { from: 'delivered', steps: b.steps, income: incomeOf(args, b.test) });
  try {
    const booked = accounts ? await accounts.claim([args.sellerGhii], book) : await book();
    if (booked !== 'gone' && booked.earned) emitChange('finance', args.sellerGhii);
  } catch (err) {
    logger.error(SESSIONLESS_BOOKING_FAILED, { seller: args.sellerGhii, trackingCode: args.trackingCode, error: String(err) });
  }
}

/**
 * Book what is missing of a sale whose booking a stop of the process cut off. The fee and the shares are
 * written in one transaction, so a fee record says that both are there; the income is booked once per
 * payment. A sale without a fee is booked again, and its shares count once. `accounts` as above.
 */
export async function finishSessionlessSale(storage: Storage, config: AimeatConfig, args: SessionlessSale, accounts?: PaymentAccounts): Promise<void> {
  if (await saleTotalOfFee(storage, args.sellerGhii, args.trackingCode) === null) { await bookSessionlessSale(storage, config, args, accounts); return; }
  await bookDelivered(storage, config, args, { steps: [], test: await saleMovedNoMoney(storage, config, args) }, accounts);
}

/**
 * The same sale, booked in one transaction with the purchase's last write (`deliver`, storage calls
 * only): a failure of that write leaves no fee and no share booked, and is thrown to the caller, which
 * refunds as before. A booking failure is still only logged (commerce/settle-purchase.ts). The income is in
 * the same transaction, so a `deliver` that holds the seller's account holds it for the income too.
 */
export async function settleSessionlessSale<T>(
  storage: Storage,
  config: AimeatConfig,
  args: SessionlessSale,
  deliver: () => Promise<T>,
): Promise<{ fee: number; net: number; delivered: T }> {
  const test = await saleMovedNoMoney(storage, config, args);
  const { fee, net, steps } = sessionlessSale(config, args, test);
  const settled = await settlePurchase(storage, config, { from: 'paid', deliver, steps, income: incomeOf(args, test) });
  if (settled.earned) emitChange('finance', args.sellerGhii);
  return { fee, net, delivered: settled.delivered as T };
}

/** The seller's income of a sessionless sale: what the buyer paid, under the payment's own id. */
const incomeOf = (args: SessionlessSale, test: boolean) => ({
  sellerGhii: args.sellerGhii, payment: args.trackingCode, amount: args.gross, currency: args.currency,
  what: `Sale ${args.reference}`, counterparty: args.buyerRef, test,
});

/** A money sale with no checkout session behind it, as bookSessionlessSale takes it. */
export interface SessionlessSale {
  gross: number; currency: string;
  sellerGhii: string; buyerRef: string;
  /** The metered coordinate the sale happened at — what the seller's split is keyed to. */
  ext: string; action: string;
  trackingCode: string; handler: string; reference: string;
}

const SESSIONLESS_BOOKING_FAILED = '[commerce] sessionless sale bookkeeping failed; the seller keeps the whole cut';

/** The fee, the seller's net and the bookings of one sessionless sale. `test`: the payment moved no money, and both bookings say so. */
function sessionlessSale(config: AimeatConfig, args: SessionlessSale, test: boolean): { fee: number; net: number; steps: BookingStep[] } {
  const fee = percentFee(args.gross, commerceFeePercent(config));
  const net = args.gross - fee;
  // MONEY ONLY, like the checkout leg beside it: morsels pace usage, they are not revenue, and a
  // fraction of them is not a share. A morsel-priced sale cannot reach this road anyway — the A2A
  // door refuses one outright — so this is the guard staying true rather than a live branch.
  if (!isMoneyCurrency(args.currency)) return { fee: 0, net: args.gross, steps: [] };
  return {
    fee, net,
    steps: [{
      books: [
        { kind: 'fee', fee, currency: args.currency, sellerGhii: args.sellerGhii, buyerRef: args.buyerRef, trackingCode: args.trackingCode, handler: args.handler, saleTotal: args.gross, test },
        // Then whoever the seller owes a share of their cut. Out of the seller's NET, never added to
        // what the buyer paid — identical to both the checkout and the contracted paths.
        {
          kind: 'shares', sellerGhii: args.sellerGhii, ext: args.ext, action: args.action, net, currency: args.currency,
          trackingCode: `a2a_${args.trackingCode}_${args.action}`, buyerRef: args.buyerRef, reference: args.reference,
          payment: args.trackingCode, saleTotal: args.gross, test,
        },
      ],
      tolerant: { message: SESSIONLESS_BOOKING_FAILED, context: { seller: args.sellerGhii, trackingCode: args.trackingCode } },
    }],
  };
}

export async function updateSessionItems(
  storage: Storage,
  config: AimeatConfig,
  session: CheckoutSessionRecord,
  rawItems: SellableRef[],
  /** The session that changes it, as createSession's `writer`. */
  writer?: RoomWriter,
): Promise<CheckoutSessionRecord> {
  requireOpen(session);
  legacyMorselSessionRefusal(session);
  const inputRefusal = sessionLineInputRefusal(config, rawItems);
  if (inputRefusal) throw inputRefusal;
  const { items, sellerOwner, sellerGhii, total, pacing } = await resolveItems(storage, config, rawItems, session.buyerOwner, session.currency);
  // The changed record answers to the same limits as a new one (commerce/session-record.ts).
  const changed: CheckoutSessionRecord = { ...session, items, sellerOwner, sellerGhii, total, pacingMorsels: pacing };
  // Written on the stored session while it is still open (session-claim.ts changeOpenSession).
  const updated = await writeSessionWithinCeilings(storage, config, changed, () => changeOpenSession(storage, session, sessionKey(session.id), cur => ({
    ...cur, items, sellerOwner, sellerGhii, total, pacingMorsels: pacing, updatedAt: new Date().toISOString(),
  })), writer ?? null);
  agentStage(storage, config, updated, 'updated');
  return updated;
}

/** Cancel an open session. With `config`, an agent's cancel is counted for the seller as abandoned. */
export async function cancelSession(
  storage: Storage,
  session: CheckoutSessionRecord,
  config?: AimeatConfig,
): Promise<CheckoutSessionRecord> {
  requireOpen(session);
  // Decided on the stored session: a cancel that read before a completion does not overwrite the
  // completed record and its receipt (secaudit2026oct26).
  const updated = await changeOpenSession(storage, session, sessionKey(session.id), cur => ({ ...cur, status: 'cancelled', updatedAt: new Date().toISOString() }));
  // Only the buyer. A cancelled checkout never reached the seller as anything but an open session,
  // so telling them one was abandoned would report a non-event on somebody else's account.
  void recordAccountEvent(storage, {
    ownerGhii: session.buyerGhii, kind: 'checkout_cancelled', actorGaii: session.buyerGhii,
    subject: session.id,
    data: { what: session.items.map(i => i.title).filter(Boolean).join(', ').slice(0, 120) },
  });
  agentStage(storage, config, updated, 'canceled');
  return updated;
}

/**
 * Remove the buyer's unfinished session (open, cancelled, expired). A completed or completing one is
 * refused with the reason and kept; an open one is cancelled on its version first, so no completion
 * claims it before the delete (commerce/session-record.ts). False when there is no such session.
 */
export async function removeSession(storage: Storage, buyerGhii: string, id: string, removedBy?: string): Promise<boolean> {
  const key = sessionKey(id);
  const { found, refusal } = await prepareSessionRemoval(storage, buyerGhii, key);
  if (refusal) throw refusal;
  if (!found) return false;
  const deleted = await storage.deleteMemory(buyerGhii, key, removedBy ?? buyerGhii);
  if (deleted) emitRecordChange('memory', buyerGhii, 'owner');
  return deleted;
}
