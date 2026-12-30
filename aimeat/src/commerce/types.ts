/**
 * @file src/commerce/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared types for the protocol-agnostic commerce core (TARGET-033): the normalized
 *   Sellable (an agent offer priced in morsels), the CheckoutSession lifecycle record persisted as
 *   a memory record (no schema changes), and the PaymentHandler provider contract that payment
 *   methods implement (core ships morsels; EE registers real-money handlers via the
 *   registries). Protocol adapters (native REST, UCP, ACP, x402) are thin shells over
 *   these — see doc-t033-commerce-spec in the dev organism's design space.
 * @structure Sellable · FulfillArgs · FulfillOutcome · CheckoutLineItem · CheckoutReceipt ·
 *   CheckoutSessionRecord · PaymentContext · PaymentResult · RefundOutcome · PaymentHandler
 * @usage import type { CheckoutSessionRecord, PaymentHandler } from '../commerce/types.js';
 * @version-history
 *   2026-12-30 — CheckoutSessionRecord.openedBy, the app that opened the checkout.
 *   2026-12-26 — CheckoutSessionRecord.completion, for a completion asked with a key (security review portion U4).
 *   2026-12-25 — PaymentContext.accounts (security review portion 58).
 *   2026-12-24 — CheckoutSessionRecord.cardPageOpeners, who opened each card page.
 *   2026-12-24 — fulfillment.ended: the tasks a full refund ended.
 *   2026-12-23 — CheckoutReceipt.test, CheckoutSessionRecord.returned and refundReported, and the payout's
 *     `test` (security review portion 43).
 *   2026-12-22 — ucpOrder.taskLines (security review portion 34, F-a16734915b).
 *   2026-12-22 — PendingPayment names its seller and account, and a session keeps every one of them
 *     (pendingPayments), a payment the seller holds too (`taken`); collect takes `repeat`, `keyTerms` and
 *     `chargeKey` and `whole`, a handler can say what the seller still `holds` of a payment (PaymentHeld),
 *     and a session is marked `chargeTerms` (security review portion 34, change-prover).
 *   2026-12-22 — CheckoutSessionRecord: pendingPayments, returnedPayments, undelivered, closing and
 *     stoppedAt; PendingPayment and UndeliveredLines; chargeSaved takes `again` and refund takes
 *     `refundKey` (security review portion 34).
 *   2026-11-27 — Sellable.platformFee (false: no fee on the line) and the collect's trackingCode on
 *     FulfillArgs.payment (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 *   2026-10-27 — CheckoutSessionRecord.cardPages, the card pages the node opened (secaudit2026oct26).
 *   2026-10-25 — CheckoutSessionRecord: refundedTrackingCodes and collectAttempt; collect takes
 *     `attempt` (secaudit2026oct22).
 *   2026-10-16 — PaymentHandler.refund answers a RefundOutcome (refunded, not_possible, failed,
 *     nothing_captured) instead of nothing, so the buyer's message can say what the rail did (QA audit F5-01).
 *   2026-10-16 — CheckoutSessionRecord: status `completing` and collectedTrackingCode (QA audit S8-04);
 *     Sellable.fulfillsAsTask (QA audit S8-03).
 *   v1.6.0 — 2026-10-11 — A morsel is pacing, never a price: Sellable.priceMorsels is unitPrice (it
 *     always carried money micro-units), and a sellable, a line, a session and a receipt carry their
 *     pacing in morsels beside the money (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   v1.5.0 — 2026-10-09 — FulfillOutcome.sellerResult: what the seller's order copy carries in place of
 *     a result that belongs to the buyer alone (secrets audit 2026-10-09, S-3).
 *   v1.4.0 — 2026-10-08 — CheckoutSessionRecord.guest: a buyer with no account (an AI shopping
 *     platform), for agent orders from Stripe's Agentic Commerce Suite and UCP platform checkouts.
 *   v1.3.0 — 2026-10-08 — CheckoutAttribution: the channel a checkout came from, carried on the
 *     session so the completed purchase is counted under it (services/visibility/attribution.ts).
 *   v1.2.0 — 2026-10-02 — SavedPayment: collect may keep the payment method for later charges
 *     (`saveForLater`), and the optional chargeSaved charges it without the buyer; fulfilment sees
 *     what was saved (package sale design: automatic renewal).
 *   v1.1.0 — 2026-07-14 — Fulfill seam (Sellable.fulfill) + app-tool line-item fields (app, input)
 *     + per-item fulfillment results on the session record (TARGET-034 phase A)
 *   v1.0.0 — 2026-07-13 — Initial commerce core types (TARGET-033 phase 1)
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { StoredCardPageOpener } from './card-page-opener.js';
import type { CheckoutOpener } from './checkout-opener.js';
import type { PaymentAccounts } from './payment-accounts.js';

/** Everything a custom distribution needs about one settled line item. */
export interface DistributeArgs {
  session: CheckoutSessionRecord;
  item: CheckoutLineItem;
  /** Gross line total the buyer paid, the fee taken from it, and what remains to distribute. */
  gross: number;
  fee: number;
  net: number;
  trackingCode: string;
}

/** A normalized "thing for sale" — an agent offer, a priced app-tool, a priced extension call. */
export interface Sellable {
  /** Resolver kind: 'offer' | 'app-tool' | 'ext-call' | future kinds. */
  kind: string;
  agentGaii: string;
  agentName: string;
  offerId: string;
  title: string;
  sellerOwner: string;
  sellerGhii: string;
  /**
   * Unit price in the session's money currency, in 6-decimal micro-units; 0 when the item is free,
   * and for self-purchase (an owner "buying" from their own agent is free).
   */
  unitPrice: number;
  /**
   * Pacing amount per unit: morsels charged from the buyer's owner at completion, part burned and the
   * rest credited to the seller (services/metered/settlement.ts chargePacing). Never a price. 0 for
   * self-purchase and for an item that declares none.
   */
  tollMorsels: number;
  /**
   * The SELLER's PSP credentials for money currencies (opaque to core; e.g. { provider:'stripe',
   * secretKey }). Loaded by the resolver from the seller's own records — money always settles on
   * the seller's account, never the node's.
   */
  psp?: unknown;
  /**
   * Custom revenue distribution replacing the default seller payout (e.g. EE: member cut +
   * org-wallet cut per commission %). Runs after the buyer charge; the fee leg is already routed.
   */
  distribute?: (ctx: PaymentContext, args: DistributeArgs) => Promise<void>;
  /**
   * Custom fulfillment replacing the default agent-TASK path (e.g. app-tool: invoke the backing
   * capability synchronously and return its result on the receipt). A throw here refunds the
   * collect and leaves the session open for retry — exactly like the default path.
   */
  fulfill?: (ctx: PaymentContext, args: FulfillArgs) => Promise<FulfillOutcome>;
  /**
   * True when `fulfill` only queues an agent task (an app-tool with no backing capability), so the
   * line is delivered later and the seller can still decline it. A line with a fulfil step and no
   * such flag is delivered while the checkout completes (commerce/session-claim.ts).
   */
  fulfillsAsTask?: boolean;
  /**
   * True when this line's revenue split names its payees per call (a dynamic split on an ext-call):
   * the checkout books no shares, and the seller's net is split when the paid call runs, by the
   * payees its result names (services/extension-access/ext-pay-token.ts; Comicland v3 A-6).
   */
  sharesAtUse?: boolean;
  /**
   * False when the operator takes no platform fee on this line: an app's own membership, which is a
   * person selling to a person (commerce/membership-sale.ts). The checkout then books no fee for it.
   */
  platformFee?: false;
}

/**
 * A payment method the PSP keeps for later charges without the buyer present: its reference ids on
 * the SELLER's own PSP account, never the card itself (package sale design: automatic renewal).
 */
export interface SavedPayment { customer?: string; payment_method?: string }

/** What a custom fulfillment sees for one line item. */
export interface FulfillArgs {
  session: CheckoutSessionRecord;
  item: CheckoutLineItem;
  /** The buyer's bearer token, threaded from the completing request (capability invokes need it). */
  callerJwt?: string;
  /**
   * The handler that collected, the payment it saved for later charges when one was asked for, and the
   * collect's tracking code (a refund of the payment names it).
   */
  payment?: { handler: string; saved?: SavedPayment; trackingCode?: string };
}

/** A custom fulfillment yields a TASK id and/or an inline result (surfaced on the session). */
export interface FulfillOutcome {
  taskId?: string;
  result?: unknown;
  /**
   * What the SELLER's copy of the order carries in place of `result`, when the result holds something
   * that belongs to the buyer alone (an ext-call's one-time pay token). Absent: the seller's copy
   * carries `result` as the buyer's does.
   */
  sellerResult?: unknown;
}

/** One line of a checkout session, resolved against the live offer at creation/update time. */
export interface CheckoutLineItem {
  /** Sellable kind — re-resolved through the same resolver at complete time. */
  kind: string;
  /** Provider agent — full GAII. */
  agent: string;
  offerId: string;
  /** app-tool: "ownerName/appId" so the resolver can find the tool manifest again. */
  app?: string;
  /** app-tool: the buyer's tool input, persisted with the quote and passed to the invoke. */
  input?: Record<string, unknown>;
  quantity: number;
  /** Snapshot fields resolved from the offer (price may change later; the session keeps its quote). */
  title: string;
  unitPrice: number;
  /** Pacing morsels per unit, quoted with the price. Absent on lines opened before 2026-10-11. */
  tollMorsels?: number;
}

/** What the pacing of a completed session moved, in whole morsels (never a price). */
export interface PacingReceipt {
  morsels: number;
  burned: number;
  fee: number;
  providerEarned: number;
  trackingCode: string;
}

/**
 * A payment of a purchase that is not settled. Two kinds:
 *   - a charge whose outcome the payment provider did not give: what to send again to learn it. A
 *     repeated request with the same idempotency key gets the first charge's answer, so nothing is
 *     charged twice;
 *   - with `taken`, a payment that was made, that delivered nothing and that did not go back to the buyer:
 *     the seller holds it. It pays for the purchase or goes back before anything else is charged.
 */
export interface PendingPayment {
  handler: string;
  /** Set on a payment the seller holds. Its `chargeKey` is then the tracking code, and `instrument` is empty. */
  taken?: {
    trackingCode: string;
    saved?: SavedPayment;
    /** A part of it went back to the buyer already. `amount` is then what is left. */
    partly?: boolean;
    /** The buyer was told that the seller recorded it as returned, so the next try may take a new payment. */
    told?: boolean;
  };
  /**
   * The seller the charge was made for, and a digest of the payment key it was made with: the key names
   * the seller's account at the provider and its test or live mode. The cart can move to another seller,
   * and a seller can change their key; the charge is asked about where it was made, or not at all.
   */
  seller: { ghii: string; owner: string; account: string };
  /** The payment method the charge named; the idempotency key is built from it. */
  instrument: string;
  attempt?: number;
  amount: number;
  currency: string;
  saveForLater?: boolean;
  /** The charge's idempotency key, which the possible-payment record is stored under. */
  chargeKey: string;
  at: string;
}

/** What a seller still holds of one payment, as the provider says it now (PaymentHandler.holds). */
export interface PaymentHeld {
  /** False when all of it went back to the buyer: refunds and disputes the seller lost. */
  held: boolean;
  /** What is left of it, in micros. Set only when a part went back. */
  left?: number;
  /** What the seller refunded of it, in micros, without what lost disputes took. Set when the provider says it. */
  refunded?: number;
  /** What disputes the seller lost took of it, in micros. Set only when they did. */
  lost?: number;
  /** The buyer's bank asks for the money back and has not decided. */
  disputed?: boolean;
}

/** The part of an order that was paid and not delivered, and what happened to its money. */
export interface UndeliveredLines {
  items: CheckoutLineItem[];
  /** The money of those lines, in micros of the session's currency. */
  amount: number;
  refund: RefundOutcome['outcome'];
  /** Why the first of them failed, and what happened to the money, in words for the buyer. */
  message: string;
}

export interface CheckoutReceipt {
  /** The money handler that collected, or 'none' for a session with nothing to pay in money. */
  handler: string;
  charged: number;
  earned: number;
  fee: number;
  trackingCode: string;
  pacing?: PacingReceipt;
  /** Paid with a test payment or on a test network: no money moved, and no sum of money counts the sale. */
  test?: true;
}

/**
 * The checkout session lifecycle record. Persisted as a memory record `commerce.session.{id}`
 * under the BUYER owner's GHII; on completion a `commerce.order.{id}` copy is written under the
 * SELLER owner's GHII (their orders-received list). All state transitions go through
 * session-service.ts — `open → completed | cancelled | expired`.
 */
/**
 * Where a checkout came from: a channel and an AI family from closed lists, never a URL. Set when
 * the session opens and read when it completes, so a purchase is counted under its channel without
 * a cookie. Absent when the buyer opted out (Sec-GPC, DNT) or the door gave nothing to go on.
 */
export interface CheckoutAttribution {
  channel: 'ai' | 'search' | 'social' | 'referral' | 'direct' | 'internal';
  family: string | null;
  /** `page`: a person on a page. `agent`: an AI at a checkout endpoint. */
  via: 'page' | 'agent';
}

export interface CheckoutSessionRecord {
  id: string;
  /**
   * `completing`: one completion has claimed the session (commerce/session-claim.ts) and no other
   * may charge it; it ends `completed`, or back at `open` when the completion was refused before any
   * money stayed moved.
   */
  status: 'open' | 'completing' | 'completed' | 'cancelled' | 'expired';
  /** The collected payment's tracking code, written before fulfilment while the session is `completing`. */
  collectedTrackingCode?: string;
  /**
   * Tracking codes of payments refunded after a failed fulfilment of this checkout. A collect that
   * answers one of them again (a card page read back, an idempotent replay) is not taken as payment.
   */
  refundedTrackingCodes?: string[];
  /** How many collects of this checkout were refunded; a money rail keys a new charge on it. */
  collectAttempt?: number;
  /**
   * The Stripe Checkout Session ids of the card pages the node opened for this checkout, newest last.
   * A completion takes only one of these (commerce/session-card-page.ts, stripe-checkout-complete.ts).
   * An empty list says that no page was opened; absent, the checkout is older than 2026-12-22.
   */
  cardPages?: string[];
  /**
   * The payments of this checkout that are not settled: a card charge whose outcome the provider did not
   * give, and a payment the seller holds for nothing (`taken`). Each stays until it has an answer, and is
   * asked about before anything else is charged (commerce/collect-payment.ts).
   */
  pendingPayments?: PendingPayment[];
  /**
   * The amount, the currency and whether the card is kept are part of the idempotency key of this
   * checkout's card charge. Written when the checkout is opened, since 2026-12-22. A checkout without it
   * keeps the key it was opened with, so a charge an earlier version made, and got no answer about, is
   * found again under that key instead of made twice.
   */
  chargeTerms?: true;
  /**
   * The charge a `completing` session is about to make: its handler, and what the charge is known by (a
   * card's payment method and attempt, a stablecoin proof's nonce and payer). Read when the completion
   * stopped before it said what came of the charge (commerce/session-close.ts).
   */
  charging?: { handler: string; account?: string; instrument?: string; attempt?: number; saveForLater?: boolean; nonce?: string; payer?: string };
  /**
   * What the completion was asked with, when the request had an `idempotency_key`: the key and the payment,
   * each as a hash. Written by the claim and removed when the session opens again, so a retry of a completion
   * that was made is answered with it (commerce/checkout-key.ts). Not on the seller's copy.
   */
  completion?: { key: string; content: string };
  /** The seller each card page was opened for, when the cart moved to another seller later the page is still theirs. */
  cardPageSellers?: Record<string, string>;
  /**
   * Who opened each card page, by page: the delivery runs as them when the person paid and did not come
   * back (commerce/card-page-opener.ts). Removed when the checkout completes.
   */
  cardPageOpeners?: Record<string, StoredCardPageOpener>;
  /**
   * Payments on this checkout's card pages that will not complete it, by tracking code: when the node
   * began to return each, and how that ended (commerce/session-card-page.ts).
   */
  returnedPayments?: Record<string, { at: string; outcome?: RefundOutcome['outcome'] }>;
  /**
   * The lines a completed checkout could not deliver, and their money. `items` and `total` then hold
   * the delivered lines only (commerce/session-fulfil.ts).
   */
  undelivered?: UndeliveredLines;
  /**
   * The last writes of a completion whose lines are delivered, kept until they are made, so a stopped
   * completion is finished instead of left open (commerce/session-close.ts).
   */
  closing?: { completed: CheckoutSessionRecord; order: CheckoutSessionRecord; bookings: unknown[] };
  /** When the seller and the buyer were told that this completion stopped after its payment (commerce/session-close.ts). */
  stoppedAt?: string;
  /**
   * A refund the payment provider reported while this completion ran, in micros: nothing was booked yet, so
   * the last writes take it back from what they book (commerce/sale-refund-books.ts, session-close.ts).
   */
  refundReported?: { payment: string; returned: number; charged: number; whole: boolean };
  /**
   * The payment of this completed checkout went back in full, and what its lines gave the buyer is not all
   * ended yet: written with the completion, removed when it is ended, and tried again every hour until then
   * (commerce/session-close.ts).
   */
  refundEnds?: 'waiting';
  /** Buyer: bare owner name + owner GHII (the balance holder) + the acting principal for attribution. */
  buyerOwner: string;
  buyerGhii: string;
  buyerIdentity: string;
  /**
   * The app that opened it, when an app grant did: such a caller reaches only its own checkouts
   * (commerce/checkout-opener.ts). Absent for a checkout the person or an agent opened, and on every one
   * from before 2026-12-30. Not on the seller's copy.
   */
  openedBy?: CheckoutOpener;
  /** Seller: one session = one seller owner (all line items must share it). */
  sellerOwner: string;
  sellerGhii: string;
  items: CheckoutLineItem[];
  /**
   * An ISO money code (amounts in 6-decimal micro-units). A session of free items is priced at 0 in
   * the node's default currency. 'morsel' appears only on sessions stored before 2026-10-11, and is
   * read through presentSession() (commerce/session-present.ts) as free plus paced.
   */
  currency: string;
  total: number;
  /** Pacing morsels for the whole session (sum of line tollMorsels × quantity). Never part of `total`. */
  pacingMorsels?: number;
  note?: string;
  receipt?: CheckoutReceipt;
  /**
   * What of the payment went back to the buyer after the sale was completed, in all, and when the last of
   * it did. On the buyer's session and on the seller's order (commerce/sale-refund-books.ts). `total`
   * stays what the sale was.
   */
  returned?: { amount: number; at: string };
  /** Fulfillment: agent tasks created on completion (offer-ask → TASK path) and/or inline
   *  results from custom fulfillments (app-tool capability invokes). */
  fulfillment?: {
    taskIds: string[]; results?: Array<{ sku: string; result: unknown }>;
    /** The tasks that were not delivered when the payment went back in full, and ended with it (commerce/order-refund.ts). */
    ended?: { taskIds: string[]; at: string; why: 'refund' | 'chargeback' };
  };
  /** Where the checkout came from (AI visibility). Absent on sessions opened before 2026-10-08. */
  attribution?: CheckoutAttribution;
  /**
   * A buyer with no account here: an AI shopping platform buying for a person (layer E). Set on an
   * order taken from Stripe's Agentic Commerce Suite (`stripe-acs`) or a UCP platform checkout
   * (`ucp`); `buyerOwner` and `buyerGhii` are then empty, and the contact is the seller's to fulfil.
   */
  guest?: { source: 'stripe-acs' | 'ucp'; platform: string; email: string | null; name: string | null; eventId?: string; profileUrl?: string };
  /**
   * The UCP order view of an order placed through the place's own UCP checkout
   * (commerce/ucp-guest-checkout.ts): the checkout it came from, each line's UCP id and item id,
   * the append-only fulfilment events, and how much of each line was delivered.
   */
  ucpOrder?: {
    checkoutId: string;
    lineIds: string[];
    itemIds?: string[];
    events: Array<Record<string, unknown>>;
    fulfilled: Record<string, number>;
    /** Each fulfilment task and the line it delivers. An order without it matches them by position. */
    taskLines?: Record<string, string>;
  };
  createdAt: string;
  updatedAt: string;
  /** Open sessions expire lazily after this instant (checked on read + on complete). */
  expiresAt: string;
}

/** Injected into payment handlers, so a handler never reaches for storage or config on its own. */
export interface PaymentContext {
  config: AimeatConfig;
  storage: Storage;
  /** The seller's and the buyer's account as they were before the collect (commerce/payment-accounts.ts). */
  accounts?: PaymentAccounts;
}

export interface PaymentResult {
  charged: number;
  earned: number;
  fee: number;
  trackingCode: string;
}

/**
 * A money payment method provider. Core registers all of them: `com.stripe.spt` (cards on the
 * SELLER's own Stripe account), `io.aimeat.invoice` (settled offline) and `com.coinbase.x402`
 * (stablecoin, when enabled) — one registry, one contract. No handler settles morsels: a morsel is
 * pacing, charged by the session service beside the money price.
 *
 * The money flow is split so custom distributions reuse the same handler:
 * `collect` takes the gross from the buyer, `payout` pays one recipient, `refund` reverses a
 * collect. The session service orchestrates: collect → fulfill → payouts/distribute → fee leg.
 */
/**
 * What a handler's refund did, so no message says a payment came back when it did not.
 * - `refunded`: the rail reversed the charge.
 * - `not_possible`: the rail cannot reverse a charge (an onchain stablecoin transfer is final).
 * - `failed`: the rail can reverse, and the reversal did not go through.
 * - `nothing_captured`: nothing was taken online (a manual invoice), so nothing is owed.
 * `detail` is for the log and the stored record, never for the buyer's message.
 */
export interface RefundOutcome {
  outcome: 'refunded' | 'not_possible' | 'failed' | 'nothing_captured';
  detail?: string;
}

export interface PaymentHandler {
  /** Reverse-DNS handler id advertised in the UCP profile (e.g. `io.aimeat.invoice`). */
  id: string;
  /** Human-readable name for discovery surfaces. */
  title: string;
  /** Money currencies this handler settles (e.g. ['USD', 'EUR']). */
  currencies: string[];
  /**
   * Take the gross amount from the buyer (or their payment instrument).
   * Throws { code, statusCode, message } on failure (e.g. INSUFFICIENT_BALANCE → 402).
   */
  collect(ctx: PaymentContext, args: {
    buyerGhii: string;
    amount: number;
    currency: string;
    reference: string;
    /** The operator's platform fee on this sale (minor units) — booked separately, not deducted at the rail. */
    fee: number;
    /** Opaque payment instrument from the adapter (e.g. a Stripe SPT); unused by morsels. */
    instrument?: unknown;
    /** The session's seller — money handlers charge on the SELLER's own PSP credentials (psp). */
    seller?: { ghii: string; owner: string; psp?: unknown };
    /**
     * Set from 1 once an earlier collect of this checkout was refunded: a rail whose charge is keyed
     * for idempotency puts it into the key, so the retry is a new charge, not the refunded one.
     */
    attempt?: number;
    /**
     * This charge may have been made before. A keyed rail answers the first charge again, also when its
     * money went back since, so the handler asks the provider whether it is still held and throws
     * ReturnedPaymentError when it is not. A handler that sees by itself that the answer is a repeated
     * one asks without this.
     */
    repeat?: boolean;
    /**
     * A repeated charge of which a part went back is refused too, as a ReturnedPaymentError with
     * `partly`. Set by a caller that returns the rest (commerce/collect-payment.ts).
     */
    whole?: boolean;
    /**
     * Put the amount, the currency and `saveForLater` into the charge's idempotency key
     * (CheckoutSessionRecord.chargeTerms). Left out, the key is the reference, the attempt and the card.
     */
    keyTerms?: boolean;
    /** The idempotency key of the charge that is asked about again, as it was first sent. */
    chargeKey?: string;
    /**
     * What the buyer is paying FOR, as the URL they were quoted at. Optional and additive: a
     * checkout session is the usual answer and the handler derives it from `reference`, so nothing
     * that omits this changes.
     *
     * It exists because a payment proof is signed against requirements that NAME the resource, and
     * the A2A door quotes a foreign caller at the agent's own address rather than at a checkout
     * session it has no account to hold. A handler rebuilding a different resource string than the
     * one the buyer signed is a proof a strict facilitator refuses — so the quote and the collect
     * are handed the same string instead of each deriving one.
     */
    resource?: string;
    /** The line a receipt should carry. Same reasoning as `resource`; the handler has a default. */
    description?: string;
    /**
     * The buyer turned automatic renewal on: keep the payment method for later charges without them
     * present, on the seller's own account. A handler that cannot simply ignores it, and returns no
     * `saved`, so the renewal stays the buyer's to start.
     */
    saveForLater?: boolean;
  }): Promise<{ trackingCode: string; saved?: SavedPayment }>;
  /**
   * OPTIONAL: what the seller still holds of a payment this handler took, as the provider says it now.
   * Throws when the provider does not answer. A handler without it (a stablecoin transfer) cannot see
   * money the seller sent back by hand; the seller's record says it then (commerce/collect-payment.ts).
   */
  holds?(ctx: PaymentContext, args: { trackingCode: string; seller: { ghii: string; owner: string; psp?: unknown } }): Promise<PaymentHeld>;
  /**
   * OPTIONAL: charge a payment method saved at an earlier collect, with the buyer not present (an
   * automatic renewal). Throws when the charge fails or the bank asks the buyer to confirm it.
   */
  chargeSaved?(ctx: PaymentContext, args: {
    amount: number;
    currency: string;
    reference: string;
    saved: SavedPayment;
    seller?: { ghii: string; owner: string; psp?: unknown };
    /**
     * An earlier charge of this reference had an unknown outcome (PossiblePaymentError): the handler
     * first looks for it at the provider by the reference, and answers it when it was made. The
     * provider forgets an idempotency key after a day, so the key alone does not cover a later run.
     */
    again?: boolean;
  }): Promise<{ trackingCode: string }>;
  /**
   * OPTIONAL: the charge chargeSaved made for `reference`, when the provider has it and its money did not go
   * back; null when it made none. Charges nothing. Throws when the provider does not answer
   * (commerce/renewal-left-charges.ts).
   */
  findSaved?(ctx: PaymentContext, args: {
    amount: number;
    currency: string;
    reference: string;
    seller?: { ghii: string; owner: string; psp?: unknown };
  }): Promise<{ trackingCode: string } | null>;
  /** Pay one recipient their share of an already-collected amount. */
  payout(ctx: PaymentContext, args: {
    toGhii: string;
    amount: number;
    currency: string;
    buyerGhii: string;
    trackingCode: string;
    reference: string;
    /** The payment moved no money (seller-money-mode.ts movedNoMoney): the entry says so. */
    test?: boolean;
  }): Promise<void>;
  /**
   * Reverse a collect when fulfillment fails after payment. Must not throw: it answers what it did,
   * and the session service words the buyer's message from that answer (RefundOutcome).
   */
  refund(ctx: PaymentContext, args: {
    buyerGhii: string;
    amount: number;
    trackingCode: string;
    seller?: { ghii: string; owner: string; psp?: unknown };
    /**
     * Names this one refund, for a caller that may ask for it twice (a card page brought back by the
     * webhook and by the person): the provider then answers the second request with the first refund.
     */
    refundKey?: string;
  }): Promise<RefundOutcome>;
  /**
   * OPTIONAL hold rail (the covered-bid / escrow-by-deferred-capture primitives). `authorize`
   * places a hold on the buyer's instrument WITHOUT moving money; `capture` settles up to the
   * held amount onto the seller; `release` cancels the hold. A handler without these three
   * cannot back holds — the hold book answers HOLD_UNSUPPORTED for its currencies.
   */
  authorize?(ctx: PaymentContext, args: {
    buyerGhii: string;
    amount: number;
    currency: string;
    reference: string;
    instrument?: unknown;
    seller?: { ghii: string; owner: string; psp?: unknown };
  }): Promise<{ trackingCode: string }>;
  /** Settle part or all of a held amount onto the seller. Throws on failure. */
  capture?(ctx: PaymentContext, args: {
    amount: number;
    currency: string;
    trackingCode: string;
    reference: string;
    seller?: { ghii: string; owner: string; psp?: unknown };
  }): Promise<void>;
  /** Cancel a hold without settling. Throws on failure (callers doing sweeps may tolerate). */
  release?(ctx: PaymentContext, args: {
    trackingCode: string;
    seller?: { ghii: string; owner: string; psp?: unknown };
  }): Promise<void>;
}
