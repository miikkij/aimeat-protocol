/**
 * @file src/services/exchange/party-buy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An OUTSIDE BUYER of a data package (plan doc-mvwxcas3dom3, D5.4): a person or a program
 *   with no AIMEAT account buys a datapackage offering and becomes an outside party of the provider
 *   (services/parties/), with a key, a contract and a named share. Wish
 *   wish-exchange-lisatestaus-ulkopuolinen-ostaja point 5: a client outside AIMEAT uses an offer.
 *
 *   WHY A RAIL OF ITS OWN. The node's checkouts price for a buyer that is an account (commerce/
 *   session-service.ts) or for an AI shopping platform's guest with a shared payment token
 *   (commerce/ucp-guest-checkout.ts). A party is neither, so this is a small checkout over the same
 *   money handlers: Stripe's hosted card page on the provider's own Stripe account
 *   (`com.stripe.checkout`), or the test double (`test.money`) on a node that runs it. The seller's
 *   side is booked with settleSessionlessSale, as every sale without an account is.
 *
 *   TWO STEPS. openPartyPurchase prices the purchase from the listing (never from the request) and
 *   keeps it, open, for an hour; with the card page it answers the page's address. completePartyPurchase
 *   claims the open purchase, collects the payment, and only then makes the party (or finds it, on a
 *   renewal), its key, its contract and its share. A failure after the collect refunds and reopens.
 *
 *   PAID IN ADVANCE. A party has no balance to charge per read, so the contract is prepaid: `per_month`
 *   buys whole months (a subscription whose period runs to the end of what was bought), `per_read` a
 *   block of reads (a bundle). Every read inside it settles at 0 (services/metered/access.ts); the next
 *   one past it is 402 PREPAID_ENDED, and the party buys again with its own credential, which tops up
 *   the same contract and keeps the same key.
 *
 *   THE SHARE is a consent record like any named share (services/parties/shares.ts), bound to the
 *   purchase by node-written metadata `contract`; the buyer accepted the usage terms by buying, which
 *   the share records as its terms acceptance. Its reads go through the read gate, the read log and the
 *   per-party rate limit that exist; nothing here keeps a second log or a second limit.
 *
 *   WHERE IT LIVES. One record per provider per month, `party-purchases.<yyyy-mm>` (service-owned,
 *   utils/reserved-keys.ts), written on its version; the purchase id names the provider and the month,
 *   so a later call finds it without an index. A month takes at most 2000 purchases that are paid or
 *   still waiting for their payment; an opening that expired unpaid does not count, and the record
 *   keeps only the newest 500 of those.
 *
 *   A FAILED DELIVERY. The party, its contract, its share, the completed purchase and the seller's
 *   booking are one storage transaction (writeDelivery), so when a step after the collect fails nothing
 *   of it is stored, a purchase of the same party beside it keeps all it paid for, and a returned
 *   payment never shows as a sale. The payment goes back through the account checkout's refund helper
 *   with the seller's payment settings, and the buyer reads what the rail did
 *   (commerce/undelivered-payment.ts). A refunded payment is kept on the purchase, so the same payment
 *   cannot complete it again.
 *
 *   PAID ON THE CARD PAGE. The buyer pays on Stripe's page before calling complete, so for the card
 *   page the payment is read back before anything is refused: a buyer who paid inside the hour and
 *   comes back after it gets the purchase, and an offering that cannot be sold any more refunds the
 *   payment. The seller's Stripe webhook completes a purchase whose buyer never comes back
 *   (completePartyPurchaseFromStripe, called by commerce/stripe-checkout-complete.ts), through the
 *   same completion; nobody reads that answer, so the buyer's next complete with the same card page
 *   receives it once (handOver), with a new party's first key made at that moment.
 * @structure PartyPurchase · PURCHASE_TTL_MS · openPartyPurchase · completePartyPurchase · readPartyPurchase ·
 *   isPartyPurchaseId · completePartyPurchaseFromStripe
 * @usage
 *   const opened = await openPartyPurchase(deps, offeringId, body, renewalCtx);
 *   const done = await completePartyPurchase(deps, purchaseId, { handler: 'test.money', instrument: 'x' });
 *   const r = await completePartyPurchaseFromStripe(deps, sellerGhii, purchaseId, stripeSessionId);
 * @version-history
 *   2026-12-27 -- A first purchase from a listing that is not shown (./shown.ts) is refused as from one that does
 *     not exist; a renewal and an open purchase go on (consumer accounts phase 5).
 *   2026-12-25 -- A payment made while the seller's account was erased goes back, or the operator is told, and
 *     nothing is delivered under the erased name; it was answered as busy with the money kept.
 *   2026-12-23 -- A delivery is one storage transaction (writeDelivery) in place of steps undone one by one: a
 *     purchase that failed or was refunded beside another one took reads or the share of it, or left a share
 *     that read without a contract (security review portion 48).
 *   2026-12-23 -- Two first purchases of one party at the same moment both keep what they paid for: the contract
 *     names its party (partyUid; security review portion 48).
 *   2026-12-23 -- The room for a new party is asked with partyPlaceFree, as the write asks it: the parties of a
 *     data space do not take the places of the others (security review portion 48, F-f083e8b6e5).
 *   2026-12-22 -- Security review portion 36. An expired opening whose card page may have been paid is not dropped
 *     from the record (F-690bee88d5). A completion whose process stopped lapses after ten minutes and the next
 *     one goes on from what it wrote, adding the sale once (F-5945c2e8a0). A party name in use and a provider
 *     with no room for a party are refused before anybody pays (F-c8c22f27bb). A renewal on another plan says
 *     what it ends, before the payment and in the delivery (coherence C4). The contract takes the price and the
 *     read limit the buyer paid for, not the listing's at the completion, and is built by metered/meter.ts
 *     withPrepaid, as a Dataspace agreement's is (coherence remarks 2 and 13).
 *   2026-12-22 -- A renewal tops the contract up from what it holds when it is written, and undoing one takes
 *     back what it added: two renewals at once added one, and a running read or a failed renewal wrote an
 *     earlier copy over a paid one (security review portion 36, F-8982a083ee, F-8158e52bc6).
 *   2026-12-22 -- A new party of a removed party's name does not get the reads or the time the removed one
 *     had paid for: a contract is topped up only for the party whose share names it (security review
 *     portion 30).
 *   2026-12-22 -- A purchase the webhook could not complete for a temporary reason throws, so Stripe sends the
 *     event again; an error with no status is a 500, not a refusal (security review portion 34, F-ad5de6d00f).
 *   2026-12-17 -- The late card page rule moved to commerce/late-card-page.ts unchanged, so the other purchases
 *     paid on the card page follow it (secaudit portion 28, coherence C1).
 *   2026-12-12 -- isPartyPurchaseId reads the id's whole shape. It took every `pp_` id, so a place's purchase
 *     of a package (`pp_<24 hex>`) paid on a card page and finished by the seller's webhook was answered
 *     checkout_not_found here and never carried out.
 *   2026-11-08 -- buyable() answers 403 ACCOUNT_DISABLED while the provider's account is deactivated, so a
 *     purchase is neither opened nor completed (nothing charged); a card page already paid takes the
 *     refund for an offering that cannot be sold, and the refusal names the deactivation
 *     (secaudit2026nov08b round 15, exchange-party-buy/deactivated-provider-package-sold-to-refused-party).
 *   2026-11-04 — The completion write and the sale's booking commit in one transaction
 *     (settleSessionlessSale, commerce/settle-purchase.ts; codebase analysis 2026-11-03, item B2).
 *   v1.2.0 — 2026-11-03 — secaudit2026nov02d round 13b: a card page purchase paid inside its hour and
 *     completed after it is delivered (or refunded when the offering cannot be sold any more), an
 *     unpaid expired one still answers 410; the seller's Stripe webhook completes a party purchase
 *     through the same completion, and the buyer's next complete with the same card page receives the
 *     answer and a new party's key once; the sale is booked after the last write that can fail, so a
 *     failed delivery leaves no booked sale behind its refund.
 *   v1.1.0 — 2026-11-02 — secaudit2026nov02d round 13: a failed delivery undoes the contract top-up, the
 *     share and the party it made; the refund goes through refundCollected with the seller's payment
 *     settings, the buyer is told it was refunded only when it was, and an unreturned payment is
 *     recorded for the seller and the operator; a refunded payment does not complete the purchase
 *     again; an opening that expired unpaid does not count toward the month's cap.
 *   v1.0.1 — 2026-11-01 — The card page handler is refused with 409 PROVIDER_TAKES_NO_CARD before
 *     anything is written when the provider has no Stripe account (it answered 500 and left an open
 *     purchase); a card page Stripe refuses removes the purchase and answers Stripe's refusal (WP10d).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D5.4).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { Storage, ConsentRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CheckoutSessionRecord } from '../../commerce/types.js';
import { getOffering, type Offering } from './market.js';
import { offeringShown } from './shown.js';
import {
    createEntitlement, readContractForCall, type MeteredEntitlement, type PricingSpec, type DatapackageSurface,
} from '../metered/entitlements.js';
import { givenUpBySale, withPrepaid, type GivenUp, type PrepaidSale } from '../metered/meter.js';
import { givenUpView, givenUpWords } from './accept.js';
import { PER_MONTH_SECONDS } from './datapackage.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { getPaymentHandler, PaymentError } from '../../commerce/payment-handlers.js';
import { sellerKey } from '../../commerce/stripe-handler.js';
import { percentFee } from '../../commerce/money.js';
import { commerceFeePercent } from '../morsel/marketplace-fee.js';
import { settleSessionlessSale } from '../../commerce/session-service.js';
import { openStripeCheckout, STRIPE_CHECKOUT_HANDLER_ID } from '../../commerce/stripe-checkout.js';
import { TEST_MONEY_HANDLER_ID } from '../../commerce/test-money-handler.js';
import { readPsp } from '../../commerce/psp-record.js';
import { latePurchase, expiredAfterCollect, openPurchaseStale, CardPageNotSettled } from '../../commerce/late-card-page.js';
import { refundCollected, refundSentence, recordUndeliveredPayment, returnPaymentWithNoSale, settleUndeliveredPayment } from '../../commerce/undelivered-payment.js';
import { paymentAccounts } from '../../commerce/payment-accounts.js';
import { AccountGoneError } from '../account/late-write.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { grantConsent } from '../consent/write.js';
import { PARTY_NAME_RE, partyPlaceFree, partyRefOf, partyView, type PartyKind, type PartyRecord } from '../parties/contract.js';
import { newPartyKey, newPartyKeyId, newPartyUid } from '../parties/keys.js';
import { insertParty, findPartyByUid, readParties, changeParty } from '../parties/store.js';
import { connectionFileOf, isLiveShare, partySharesOf, setShareMeta, sharePatternOf, shareMetaOf, shareView } from '../parties/shares.js';
import type { PartyContext } from '../parties/verify.js';
import { emitChange } from '../event-bus.js';
import { deactivatedSince } from '../account/deactivated.js';
import { logger } from '../../utils/logger.js';
import { trimOf } from '../../utils/trim-end.js';

/** How long an open purchase waits for its payment. */
export const PURCHASE_TTL_MS = 60 * 60 * 1000;
const MAX_PER_MONTH = 2000;
/** How many openings that expired unpaid a month's record keeps (the newest); they do not count toward MAX_PER_MONTH. */
const EXPIRED_KEPT = 500;
/**
 * The most expired openings with a card page a month's record holds while their payment may still arrive (three
 * days, commerce/late-card-page.ts). Such an opening is never dropped, so past this number a new purchase is
 * refused. A seller with thousands of buyers a month who left the card page has a few hundred of them.
 */
const CARD_PAGES_WAITING = 5000;
/**
 * How long one request's claim to complete a purchase holds. Reading the payment back and writing the delivery
 * take seconds; after this a purchase whose process stopped is completed by the buyer's next request or by the
 * webhook Stripe sends again.
 */
export const COMPLETING_HOLD_MS = 10 * 60_000;
const HANDLERS = [STRIPE_CHECKOUT_HANDLER_ID, TEST_MONEY_HANDLER_ID];

export interface PartyPurchase {
    id: string;
    offeringId: string;
    providerGhii: string;
    providerOwner: string;
    packageName: string;
    party: { name: string; displayName: string; kind: PartyKind; contact?: string };
    /** Set on a renewal: the party (uid) whose contract this purchase tops up. */
    renewalOf?: string;
    model: 'per_month' | 'per_read';
    /** Months bought (per_month) or reads bought (per_read). */
    quantity: number;
    /** What is paid, in 6-decimal micro-units, and in which currency. */
    amount: number;
    currency: string;
    /** The reads a month of the listing allows, as it stated them when the purchase was opened (per_month). */
    rate?: { callsPerWindow: number; windowSeconds: number };
    handler: string;
    status: 'open' | 'completing' | 'completed';
    /** The request completing it now, and since when. A claim older than COMPLETING_HOLD_MS has lapsed. */
    completing?: { claim: string; at: string };
    /** A payment collected for this purchase that has delivered nothing yet: a later try uses it and takes no other. */
    paid?: { trackingCode: string };
    createdAt: string;
    expiresAt: string;
    completedAt?: string;
    trackingCode?: string;
    /** The party it was delivered to. */
    partyUid?: string;
    entitlementId?: string;
    shareId?: string;
    /** Tracking codes of payments refunded after a failed delivery: a collect that answers one again is not a payment. */
    refundedTrackingCodes?: string[];
    /** The Stripe card pages the node opened for this purchase: the webhook completes it only from one of them. */
    cardPages?: string[];
    /** The card page (Stripe session id) whose payment the webhook completed the purchase with. */
    paidWith?: string;
    /**
     * Set when the webhook completed the purchase and no buyer has read the answer yet: the buyer's
     * next complete with the same card page receives it once, and a new party's key is made then.
     */
    handover?: { keyPending: boolean };
}

/** How a completion was asked for. */
export interface CompleteOptions {
    /** The seller's Stripe webhook completes it: no buyer reads this answer (see handOver). */
    unattended?: boolean;
}

/** Whether a purchase takes one of the month's slots: paid (or being paid), or open and still waiting for its payment. */
const holdsSlot = (p: PartyPurchase, nowMs: number): boolean => p.status !== 'open' || Date.parse(p.expiresAt) > nowMs;

/** Whether a request may complete it: open, or left `completing` by a process that stopped. */
function takesCompletion(p: PartyPurchase, nowMs: number): boolean {
    if (p.status === 'open') return true;
    // A claim kept before claims had a time counts from the end of the purchase's hour.
    return p.status === 'completing' && nowMs - Date.parse(p.completing?.at ?? p.expiresAt) > COMPLETING_HOLD_MS;
}

/** `since`: set by buyable() when the provider's account is deactivated (the day, YYYY-MM-DD). */
type Refusal = { ok: false; status: number; code: string; message: string; since?: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

const b64u = (s: string): string => Buffer.from(s, 'utf8').toString('base64url');
const monthOf = (iso: string): string => iso.slice(0, 7);
const recordKey = (month: string): string => `party-purchases.${month}`;

/**
 * A party purchase id: `pp_<provider, base64url>_<YYYYMM>_<32 hex>`. A place's purchase of a package
 * shares the prefix (`pp_<24 hex>`, package-place-purchase.ts), so an id is told by its whole shape.
 */
const PARTY_ID = /^pp_([A-Za-z0-9_-]{1,120})_(\d{4})(\d{2})_[0-9a-f]{32}$/;

/** The provider and the month a purchase id names, or null for an id this node did not mint. */
function locate(id: string, nodeId: string): { providerGhii: string; month: string } | null {
    const m = PARTY_ID.exec(id);
    if (!m) return null;
    const owner = Buffer.from(m[1]!, 'base64url').toString('utf8');
    if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(owner)) return null;
    return { providerGhii: `${owner}@${nodeId}`, month: `${m[2]}-${m[3]}` };
}

const parseRecord = (v: unknown): { purchases: PartyPurchase[] } => ({
    purchases: Array.isArray((v as { purchases?: unknown })?.purchases) ? (v as { purchases: PartyPurchase[] }).purchases : [],
});

/** The purchase as its buyer and the provider read it. */
function purchaseView(p: PartyPurchase): Record<string, unknown> {
    return {
        id: p.id, offering_id: p.offeringId, package: `pkg:${p.providerOwner}/${p.packageName}`, model: p.model, quantity: p.quantity,
        amount: p.amount, currency: p.currency, handler: p.handler, status: p.status, created_at: p.createdAt, expires_at: p.expiresAt,
        ...(p.completedAt ? { completed_at: p.completedAt } : {}), ...(p.renewalOf ? { renewal: true } : {}),
    };
}

/** A party name from a display name: a slug and a short random tail, so two buyers named alike do not collide. */
function partyNameFor(asked: unknown, displayName: string): string | null {
    if (typeof asked === 'string' && asked.trim()) return PARTY_NAME_RE.test(asked.trim()) ? asked.trim() : null;
    const slug = trimOf(displayName.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 30) || 'buyer';
    return `${slug}-${randomBytes(3).toString('hex')}`;
}

/** Whether the provider's payment settings hold a Stripe key the card page can use (the check sellerKey makes). */
function sellerTakesCards(config: AimeatConfig, psp: unknown): boolean {
    try {
        return !!sellerKey(config, { psp });
    } catch (err) {
        if (err instanceof PaymentError && err.code === 'PSP_NOT_CONFIGURED') return false;
        throw err;
    }
}

/** The datapackage offering a party may buy, or the refusal. */
async function buyable(storage: Storage, offeringId: string): Promise<{ ok: true; o: Offering; surface: DatapackageSurface } | Refusal> {
    const o = await getOffering(storage, offeringId);
    if (!o || o.state !== 'listed') return refuse(404, 'NOT_FOUND', 'No such listed offering.');
    if (o.kind !== 'datapackage' || o.surface?.kind !== 'datapackage') return refuse(409, 'NOT_SOLD_TO_PARTIES', 'Only a data package is sold to a buyer without an AIMEAT account. Sign in to an account to buy this.');
    if (o.unit !== 'money') return refuse(409, 'NOT_SOLD_TO_PARTIES', 'This data package has no money price, so a buyer without an account cannot pay for it. Ask the provider to share it with you by name.');
    // Every read of a party of a deactivated account answers 403 ACCOUNT_DISABLED (parties/verify.ts),
    // so the purchase waits the same way rather than charging for reads that are refused
    // (secaudit2026nov08b round 15). Nothing is deleted: the offering sells again after reactivation.
    const deactivated = await deactivatedSince(storage, o.providerGhii);
    if (deactivated) return { ...refuse(403, 'ACCOUNT_DISABLED', `${providerDeactivated(deactivated)} Nothing was charged. Buy it again after the operator of this server reactivates the account.`), since: deactivated };
    return { ok: true, o, surface: o.surface };
}

/** Why a deactivated provider's package is not sold now; the refusal adds what happened to the payment. */
const providerDeactivated = (since: string): string => `The account that sells this data package was deactivated on ${since}, so it sells nothing now.`;

/**
 * Price and keep an open purchase of a datapackage offering. `renewal` is the verified party of the
 * provider buying again; without it the body names the new party. With the card page handler the
 * answer carries its address (`return_url` is where the buyer comes back with `stripe_session`).
 */
export async function openPartyPurchase(
    deps: { storage: Storage; config: AimeatConfig }, offeringId: string, body: Record<string, unknown>, renewal: PartyContext | null,
): Promise<{ ok: true; purchase: Record<string, unknown>; pay: Record<string, unknown> } | Refusal> {
    const { storage, config } = deps;
    const found = await buyable(storage, offeringId);
    if (!found.ok) return found;
    const { o, surface } = found;
    // A party that has bought before may buy more reads; nobody new buys from a listing that is not shown.
    if (!renewal && !await offeringShown(storage, o)) return refuse(404, 'NOT_FOUND', 'No such listed offering.');
    const currency = o.currency ?? 'EUR';
    if (renewal && renewal.owner !== o.providerOwner) return refuse(403, 'FORBIDDEN', 'Your party key belongs to another provider. Buy without it to become this provider\'s party.');
    const handlerId = typeof body.handler === 'string' ? body.handler : TEST_MONEY_HANDLER_ID;
    const handler = HANDLERS.includes(handlerId) ? getPaymentHandler(handlerId) : undefined;
    if (!handler || !handler.currencies.includes(o.currency ?? 'EUR')) {
        return refuse(422, 'UNKNOWN_PAYMENT_HANDLER', `Pay with ${HANDLERS.filter(h => getPaymentHandler(h)).join(' or ') || 'a card'}: this server has no handler "${handlerId}" for ${o.currency}.`);
    }
    // The card page is the provider's own Stripe account. Without one nothing can be paid, so the
    // purchase is refused here, before anything is written.
    const psp = handler.id === STRIPE_CHECKOUT_HANDLER_ID ? await readPsp(storage, o.providerGhii) : null;
    if (handler.id === STRIPE_CHECKOUT_HANDLER_ID && !sellerTakesCards(config, psp)) {
        const others = HANDLERS.filter(h => h !== STRIPE_CHECKOUT_HANDLER_ID && getPaymentHandler(h)?.currencies.includes(o.currency ?? 'EUR'));
        return refuse(409, 'PROVIDER_TAKES_NO_CARD', 'The seller cannot take card payments yet, because they have not connected a Stripe account. '
            + (others.length
                ? `This server also takes ${others.join(' or ')}: buy again with "handler": "${others[0]}".`
                : 'This server has no other way to pay for it. Ask the seller to set up card payments, or to share the data with you by name.'));
    }

    // The party: the renewing one, or the new one the body names.
    let party: PartyPurchase['party'];
    if (renewal) {
        party = { name: renewal.party.name, displayName: renewal.party.displayName, kind: renewal.party.kind, ...(renewal.party.contact ? { contact: renewal.party.contact } : {}) };
    } else {
        const p = (body.party ?? {}) as Record<string, unknown>;
        const displayName = typeof p.display_name === 'string' ? p.display_name.trim().slice(0, 120) : '';
        if (!displayName) return refuse(400, 'INVALID_INPUT', 'party.display_name is who buys: a person\'s or a program\'s name.');
        const kind = (p.kind ?? 'person') as PartyKind;
        if (kind !== 'person' && kind !== 'program') return refuse(400, 'INVALID_INPUT', 'party.kind is "person" or "program".');
        const contact = typeof p.contact === 'string' ? p.contact.trim().slice(0, 320) : '';
        if (kind === 'person' && !isValidEmail(contact)) return refuse(400, 'INVALID_INPUT', 'A person buying gives an e-mail address (party.contact): the provider sends notices there, and it is personal data the provider holds.');
        if (contact && kind === 'program' && !isValidEmail(contact)) return refuse(400, 'INVALID_INPUT', 'party.contact is an e-mail address.');
        const name = partyNameFor(p.name, displayName);
        if (!name) return refuse(400, 'INVALID_INPUT', 'party.name is 1 to 40 characters: lowercase letters, digits and dashes.');
        // Asked before anybody pays. The completion asks again, because another buyer may take the name or the
        // last place meanwhile, and then the payment goes back.
        const { parties } = await readParties(storage, o.providerGhii);
        if (parties.some(x => x.name === name)) return refuse(409, 'PARTY_EXISTS', PARTY_REFUSED.exists + ' Nothing was charged. Choose another party.name, or buy with that party\'s own key to add to what it has.');
        if (!partyPlaceFree(parties, { kind })) return refuse(409, 'QUOTA_EXCEEDED', PARTY_REFUSED.full + ' Nothing was charged. Ask the provider to make room.');
        party = { name, displayName, kind, ...(contact ? { contact } : {}) };
    }

    // The quantity and the amount, from the listing.
    let quantity: number, amount: number, rate: PartyPurchase['rate'];
    if (surface.model === 'per_month') {
        const months = body.months === undefined ? 1 : body.months;
        if (typeof months !== 'number' || !Number.isInteger(months) || months < 1 || months > 12) return refuse(400, 'INVALID_INPUT', 'months is a whole number from 1 to 12.');
        const plan = o.plans.find(p => p.id === 'per_month');
        if (!plan || plan.model !== 'subscription') return refuse(409, 'NOT_PRICED', 'This listing has no monthly plan.');
        quantity = months; amount = plan.periodPrice * months;
        rate = { callsPerWindow: plan.callsPerWindow, windowSeconds: plan.windowSeconds };
    } else {
        const reads = body.reads === undefined ? 1000 : body.reads;
        if (typeof reads !== 'number' || !Number.isInteger(reads) || reads < 1 || reads > 1_000_000) return refuse(400, 'INVALID_INPUT', 'reads is a whole number of reads from 1 to 1000000.');
        quantity = reads; amount = o.basePrice * reads;
    }

    const now = new Date();
    const createdAt = now.toISOString();
    const id = `pp_${b64u(o.providerOwner)}_${createdAt.slice(0, 4)}${createdAt.slice(5, 7)}_${randomBytes(16).toString('hex')}`;
    const purchase: PartyPurchase = {
        id, offeringId: o.offeringId, providerGhii: o.providerGhii, providerOwner: o.providerOwner, packageName: surface.packageName,
        party, ...(renewal ? { renewalOf: renewal.party.uid } : {}), model: surface.model, quantity, amount, currency, ...(rate ? { rate } : {}),
        handler: handler.id, status: 'open', createdAt, expiresAt: new Date(now.getTime() + PURCHASE_TTL_MS).toISOString(),
    };
    let full = false;
    await updateRecord(storage, o.providerGhii, recordKey(monthOf(createdAt)), parseRecord, cur => {
        // An opening nobody paid for before it expired takes no slot, so unpaid openings cannot use
        // up the provider's month. The record keeps the newest EXPIRED_KEPT of them and drops older ones.
        // One whose card page may have been paid is kept: dropped, the payment would have no purchase.
        const nowMs = now.getTime();
        const waiting = (p: PartyPurchase): boolean => !holdsSlot(p, nowMs) && !openPurchaseStale(p.expiresAt, p.cardPages, nowMs);
        full = cur.purchases.filter(p => holdsSlot(p, nowMs)).length >= MAX_PER_MONTH || cur.purchases.filter(waiting).length >= CARD_PAGES_WAITING;
        if (full) return UNCHANGED;
        const expired = cur.purchases.filter(p => !holdsSlot(p, nowMs) && !waiting(p));
        const dropped = new Set(expired.slice(0, Math.max(0, expired.length - EXPIRED_KEPT)).map(p => p.id));
        return { purchases: [...cur.purchases.filter(p => !dropped.has(p.id)), purchase] };
    }, { tag: 'party-purchases' });
    if (full) return refuse(429, 'TOO_MANY_PURCHASES', 'This provider takes no more purchases this month. Try again later.');

    const completeUrl = `${config.baseUrl.replace(/\/+$/, '')}/v1/exchange/purchases/${id}/complete`;
    let pay: Record<string, unknown> = { handler: handler.id, amount, currency: purchase.currency, complete_url: completeUrl };
    if (handler.id === STRIPE_CHECKOUT_HANDLER_ID) {
        const returnUrl = typeof body.return_url === 'string' && /^https:\/\//.test(body.return_url) ? body.return_url : `${config.baseUrl.replace(/\/+$/, '')}/v1/exchange/purchases/${id}`;
        const asSession = {
            id, status: 'open', total: amount, currency: purchase.currency, buyerGhii: partyRefOf(o.providerOwner, party.name, config.nodeId),
            items: [{ title: `${o.title} (${surface.model === 'per_month' ? `${quantity} month(s)` : `${quantity} reads`})` }],
            updatedAt: createdAt, expiresAt: purchase.expiresAt,
        } as unknown as CheckoutSessionRecord;
        let page: { url: string; stripeSession: string };
        try {
            page = await openStripeCheckout(config, asSession, psp, returnUrl);
            // The webhook completes the purchase only from a card page the node opened for it, as for
            // an account checkout (commerce/stripe-checkout-complete.ts).
            const stripeSession = page.stripeSession;
            await changePurchase(storage, config.nodeId, id, p => ({ ...p, cardPages: [...(p.cardPages ?? []), stripeSession].slice(-5) }));
        } catch (err) {
            // Stripe refused the page: the purchase can never be paid, so it does not stay open.
            await updateRecord(storage, o.providerGhii, recordKey(monthOf(createdAt)), parseRecord,
                cur => cur.purchases.some(p => p.id === id) ? { purchases: cur.purchases.filter(p => p.id !== id) } : UNCHANGED,
                { tag: 'party-purchases' });
            if (err instanceof PaymentError) return refuse(err.statusCode, err.code, err.message);
            throw err;
        }
        pay ={ ...pay, card_page_url: page.url, note: 'Pay on the card page; you come back with stripe_session, which you POST to complete_url as the instrument.' };
    } else {
        pay = { ...pay, note: 'POST complete_url with { "handler": "test.money", "instrument": "<any text>" }: the test double settles with no real money.' };
    }
    // A renewal on another plan or in another currency ends what the party paid for earlier; the buyer reads
    // that before paying.
    const held = renewal ? await readContractForCall(storage, renewal.partyRef, o.ext, o.action) : null;
    const lost = givenUpBySale(held, { model: PLAN_OF[surface.model], currency }, now.getTime());
    const note = lost ? ` This purchase ends ${givenUpWords(lost)}, and nothing of it is paid back.` : '';
    return {
        ok: true, purchase: { ...purchaseView(purchase), ...(lost ? { gives_up: givenUpView(lost) } : {}) },
        pay: { ...pay, ...(note ? { note: `${String(pay.note ?? '')}${note}` } : {}) },
    };
}

/** Read one purchase (its id is its bearer secret). */
export async function readPartyPurchase(storage: Storage, nodeId: string, id: string): Promise<PartyPurchase | null> {
    const at = locate(id, nodeId);
    if (!at) return null;
    const rec = await storage.getMemory(at.providerGhii, recordKey(at.month));
    return parseRecord(rec?.value).purchases.find(p => p.id === id) ?? null;
}

/** Change one purchase on the record's version. Answers the purchase as written, or null. */
async function changePurchase(storage: Storage, nodeId: string, id: string, change: (p: PartyPurchase) => PartyPurchase | typeof UNCHANGED): Promise<PartyPurchase | null> {
    const at = locate(id, nodeId);
    if (!at) return null;
    let after: PartyPurchase | null = null;
    await updateRecord(storage, at.providerGhii, recordKey(at.month), parseRecord, cur => {
        const i = cur.purchases.findIndex(p => p.id === id);
        if (i < 0) return UNCHANGED;
        const next = change(cur.purchases[i]!);
        if (next === UNCHANGED) { after = cur.purchases[i]!; return UNCHANGED; }
        after = next;
        const purchases = [...cur.purchases];
        purchases[i] = next;
        return { purchases };
    }, { tag: 'party-purchases' });
    return after;
}

/** The purchase view, for the GET route. */
export { purchaseView };

/** The contract plan each way of buying a package makes. */
const PLAN_OF = { per_month: 'subscription', per_read: 'bundle' } as const;

/** Why a new party cannot be made, by what insertParty answers. */
const PARTY_REFUSED = {
    exists: 'A party of that name exists.', full: 'The provider holds the most outside parties one account may.',
} as const;

/** The price of one month or one read, as the buyer paid it. */
const unitPrice = (p: PartyPurchase): number => p.amount / p.quantity;

/** What a purchase buys, at the price and the read limit the buyer was shown when it was opened. */
function saleOf(p: PartyPurchase, o: Offering): PrepaidSale {
    if (p.model === 'per_read') return { model: 'bundle', calls: p.quantity, blockPrice: p.amount };
    const plan = o.plans.find(x => x.id === 'per_month');
    const { callsPerWindow, windowSeconds } = p.rate ?? (plan?.model === 'subscription' ? plan : { callsPerWindow: 60, windowSeconds: 60 });
    return { model: 'subscription', periods: p.quantity, periodSeconds: PER_MONTH_SECONDS, periodPrice: unitPrice(p), callsPerWindow, windowSeconds };
}

const BUSY = 'This purchase is being completed by another request. Try again in a few minutes: a request that stopped before it finished is taken over after ten.';

/** This request's claim on the purchase lapsed, and another request holds it. */
class ClaimLost extends Error {}

const EXPIRED = (): Refusal => refuse(410, 'PURCHASE_EXPIRED', 'This purchase waited too long for its payment. Start a new one.');

/**
 * Collect the payment of an open purchase and deliver it: the party (new, with its key), the prepaid
 * contract and the named share bound to it, and the connection file. A completed purchase answers 409
 * ALREADY_COMPLETED; its key was in the first answer only, or, when the webhook completed it, in the
 * buyer's first complete after that (handOver).
 */
export async function completePartyPurchase(
    deps: { storage: Storage; config: AimeatConfig }, id: string, input: { handler?: unknown; instrument?: unknown }, opts: CompleteOptions = {},
): Promise<{ ok: true; data: Record<string, unknown> } | Refusal> {
    const { storage, config } = deps;
    const stored = await readPartyPurchase(storage, config.nodeId, id);
    if (!stored) return refuse(404, 'NOT_FOUND', 'No such purchase.');
    if (stored.status === 'completed') {
        if (stored.handover && !opts.unattended) return handOver(deps, stored, input);
        return refuse(409, 'ALREADY_COMPLETED', 'This purchase is complete. Its key was in the answer that completed it.');
    }
    // The card page is paid on Stripe before this call, so its payment is read back before the purchase
    // counts as expired or the offering as gone: a buyer who paid inside the hour and comes back after
    // it is delivered, and money paid for an offering that cannot be sold any more goes back. Any other
    // handler collects below, so nothing is paid when it is refused here.
    const card = stored.handler === STRIPE_CHECKOUT_HANDLER_ID;
    // The rule is commerce/late-card-page.ts, which every purchase paid on the card page follows.
    const lateCheck = stored.status === 'open' ? latePurchase(stored.expiresAt, stored.handler) : { late: false, refuse: false };
    if (lateCheck.refuse) return EXPIRED();
    if (typeof input.handler === 'string' && input.handler !== stored.handler) return refuse(422, 'HANDLER_MISMATCH', `This purchase is paid with ${stored.handler}.`);
    const handler = getPaymentHandler(stored.handler);
    if (!handler) return refuse(422, 'UNKNOWN_PAYMENT_HANDLER', `This server has no handler ${stored.handler} any more.`);
    const found = await buyable(storage, stored.offeringId);
    if (!found.ok && !card) return found;

    // The seller's payment settings go to the collect and to a refund alike: the card rail refunds on
    // the seller's own Stripe account and has no key without them. Read before the claim, so a read that
    // fails leaves the purchase open. The seller's account is read with them, for a sale that is stored
    // after the payment (commerce/payment-accounts.ts).
    const ctx = { config, storage, accounts: await paymentAccounts(storage, [stored.providerGhii]) };
    const seller = { ghii: stored.providerGhii, owner: stored.providerOwner, psp: await readPsp(storage, stored.providerGhii) };

    // Claim it: one completion charges a purchase, and a second one waits for the first to finish. The claim
    // of a process that stopped lapses, and this request delivers for the payment the stopped one took.
    const claim = randomUUID();
    const claimed = await changePurchase(storage, config.nodeId, id, p => (takesCompletion(p, Date.now())
        ? { ...p, status: 'completing', completing: { claim, at: new Date().toISOString() } } : UNCHANGED));
    if (claimed?.completing?.claim !== claim) return refuse(409, 'PURCHASE_BUSY', BUSY);
    /** Change the purchase while this request holds it; ClaimLost when another one does by now. */
    const whileMine = async (change: (p: PartyPurchase) => PartyPurchase): Promise<void> => {
        let mine = false;
        await changePurchase(storage, config.nodeId, id, p => {
            mine = p.completing?.claim === claim;
            return mine ? change(p) : UNCHANGED;
        });
        if (!mine) throw new ClaimLost();
    };
    const reopen = (keep: Partial<PartyPurchase> = {}) => changePurchase(storage, config.nodeId, id, p => (p.completing?.claim === claim
        ? { ...p, ...keep, status: 'open', completing: undefined } : UNCHANGED));

    const ref = partyRefOf(stored.providerOwner, stored.party.name, config.nodeId);
    const fee = percentFee(stored.amount, commerceFeePercent(config));
    let trackingCode: string;
    try {
        // A card page is read back, so it answers the one payment made there. Any other method would charge again,
        // so a payment an earlier try collected, which delivered nothing and did not go back, is used.
        trackingCode = claimed.paid && !card ? claimed.paid.trackingCode : (await handler.collect(ctx, {
            buyerGhii: ref, amount: stored.amount, currency: stored.currency, reference: id, fee, instrument: input.instrument, seller,
        })).trackingCode;
    } catch (err) {
        await reopen();
        const e = err as { code?: string; statusCode?: number; message?: string };
        // An error with no status (a storage fault) is no refusal, as in commerce/late-card-page.ts.
        const status = e.statusCode ?? 500;
        // Nothing was paid: an expired purchase answers as expired, a gone offering as gone. A failure
        // on the payment provider's side keeps its own answer, so the buyer tries again.
        if (expiredAfterCollect(lateCheck, err)) return EXPIRED();
        if (!found.ok && status < 500) return found;
        return refuse(status, e.code ?? 'PAYMENT_FAILED', e.message ?? 'The payment did not go through.');
    }
    // A card page read back again answers the same payment, refunded or not: a payment this purchase
    // gave back after a failed delivery does not pay for it again.
    if ((claimed.refundedTrackingCodes ?? []).includes(trackingCode)) {
        await reopen();
        return refuse(402, 'PAYMENT_REFUNDED', 'This payment was refunded because the purchase could not be delivered, so it does not pay for it again. Start a new purchase to buy.');
    }

    /** What the delivery leaves for after its commit: audit rows, events and refreshes. */
    const follow: Array<() => void | Promise<void>> = [];
    const after = (f: () => void | Promise<void>): void => { follow.push(f); };
    try {
        await whileMine(p => ({ ...p, paid: { trackingCode } }));
        // A card payment for an offering that cannot be sold any more goes back (the catch refunds).
        // The same for a provider deactivated after the card page was paid (secaudit2026nov08b round 15).
        if (!found.ok) {
            const why = found.since ? `${providerDeactivated(found.since)} The purchase cannot be delivered` : 'The seller no longer sells this offering here, so the purchase cannot be delivered';
            throw Object.assign(new Error(why), { code: found.code, statusCode: found.status });
        }
        const { o } = found;
        const paidWith = opts.unattended && typeof input.instrument === 'string' ? input.instrument.slice(0, 200) : undefined;
        // ONE TRANSACTION: the party, its contract, its share, the purchase's own record and the seller's
        // booking are stored together or not at all, so a delivery that fails leaves nothing to undo and
        // takes nothing from another purchase that is delivered at the same moment.
        const { delivered: data } = await settleSessionlessSale(storage, config, {
            gross: stored.amount, currency: stored.currency, sellerGhii: stored.providerGhii, buyerRef: ref,
            ext: o.ext, action: o.action, trackingCode, handler: handler.id, reference: id,
        }, () => ctx.accounts.write([stored.providerGhii], async () => {
            const { answer, ...done } = await writeDelivery(deps, claimed, found, { withKey: !opts.unattended, after });
            await whileMine(p => ({
                ...p, status: 'completed', completing: undefined, paid: undefined, completedAt: new Date().toISOString(), trackingCode,
                partyUid: done.partyUid, entitlementId: done.entitlementId, shareId: done.shareId,
                ...(opts.unattended ? { handover: { keyPending: done.newParty }, ...(paidWith ? { paidWith } : {}) } : {}),
            }));
            return answer;
        }));
        // Delivered and stored. What follows is told, never taken back: a failure here is logged.
        // A payment an earlier try could not return pays for what is delivered now, so nothing is owed for it.
        for (const f of [...follow, () => settleUndeliveredPayment(storage, stored.providerGhii, id, trackingCode)]) {
            try { await f(); } catch (err) { logger.error('exchange-party-buy: a step after a delivery failed', { purchase: id, error: String(err) }); }
        }
        emitChange('consent', stored.providerGhii);
        return { ok: true, data };
    } catch (err) {
        const session = {
            id, buyerGhii: ref, sellerGhii: stored.providerGhii, total: stored.amount, currency: stored.currency,
            items: [{ title: `${found.ok ? found.o.title : stored.packageName} (${stored.model === 'per_month' ? `${stored.quantity} month(s)` : `${stored.quantity} reads`})` }],
        } as unknown as CheckoutSessionRecord;
        const now = await readPartyPurchase(storage, config.nodeId, id);
        if (!now) {
            // The seller's account was erased while the buyer paid, and the purchase with it: no request holds
            // it, so this one returns the payment. A request that took the claim over after it lapsed may have
            // returned it already.
            const { refund, sellerGone } = await returnPaymentWithNoSale(ctx, {
                session, handler, trackingCode, buyerGhii: ref, seller, reason: 'The seller\'s account was deleted while the payment was made.',
                maybeReturned: Date.now() - Date.parse(claimed.completing.at) > COMPLETING_HOLD_MS,
            });
            return refuse(410, 'ACCOUNT_GONE', `The seller's account was deleted while the payment was made, so the purchase cannot be delivered. ${refundSentence(refund, id, { sellerGone })}`);
        }
        // Another request took the purchase over: it delivers or refunds.
        if (err instanceof ClaimLost || now.completing?.claim !== claim) return refuse(409, 'PURCHASE_BUSY', BUSY);
        // The money moved and the delivery did not, and nothing of it is stored: give the money back
        // through the account checkout's refund helper, and reopen the purchase.
        const e = err as { code?: string; statusCode?: number; message?: string };
        let sellerGone = false;
        const refund = await refundCollected(ctx, handler, { buyerGhii: ref, amount: stored.amount, trackingCode, seller });
        if (refund.outcome === 'refunded') {
            await reopen({ paid: undefined, refundedTrackingCodes: [...(claimed.refundedTrackingCodes ?? []), trackingCode].slice(-20) });
        } else {
            await reopen(refund.outcome === 'nothing_captured' ? { paid: undefined } : { paid: { trackingCode } });
            if (refund.outcome === 'failed' || refund.outcome === 'not_possible') {
                ({ sellerGone } = await recordUndeliveredPayment(ctx, { session, trackingCode, rail: handler.id, refund, reason: e.message ?? 'unknown error' }));
            }
        }
        const why = (e.message ?? 'The purchase could not be delivered').trim();
        const said = refund.outcome === 'refunded'
            ? `${why}; the payment was refunded.`
            : `${why}${/[.!?]$/.test(why) ? '' : '.'} ${refundSentence(refund, id, { sellerGone })}`;
        return refuse(err instanceof AccountGoneError ? err.status : e.statusCode ?? 500, e.code ?? 'DELIVERY_FAILED', said);
    }
}

/** What a delivery wrote, and the answer for its buyer. */
interface Delivery { answer: Record<string, unknown>; partyUid: string; newParty: boolean; entitlementId: string; shareId: string }

/**
 * Write what a paid purchase delivers: the party (a new one with its first key), the prepaid contract and the
 * named share bound to it. Called inside the storage transaction that also completes the purchase and books the
 * sale, so a throw here stores nothing. `after` takes what may run only once that transaction is committed.
 *
 * The provider's list of parties is written first, on every purchase, so a deletion of the party waits for
 * this delivery and then ends what it wrote, or is there already and the delivery is refused. The contract
 * comes next and the shares are read after it, so two purchases of one party share one contract and one share.
 */
async function writeDelivery(
    deps: { storage: Storage; config: AimeatConfig }, bought: PartyPurchase, sold: { o: Offering; surface: DatapackageSurface },
    opts: { withKey: boolean; after: (f: () => void | Promise<void>) => void },
): Promise<Delivery> {
    const { storage, config } = deps;
    const { o, surface } = sold;
    const { id, providerGhii } = bought;
    const ref = partyRefOf(bought.providerOwner, bought.party.name, config.nodeId);

    // The party: the renewing one, or a new one made now, with its first key. Completed by the webhook, a new
    // party gets its key when the buyer comes back (handOver): nobody reads this answer.
    let party: PartyRecord | undefined;
    let key: string | undefined;
    if (bought.renewalOf) {
        const renewing = bought.renewalOf;
        party = await changeParty(storage, providerGhii, bought.party.name, p => (p.uid === renewing ? { ...p } : UNCHANGED));
        if (party?.uid !== renewing) throw Object.assign(new Error('The party this purchase renews no longer exists.'), { code: 'PARTY_NOT_FOUND', statusCode: 404 });
    } else {
        const fresh = opts.withKey ? newPartyKey() : null;
        const at = new Date().toISOString();
        key = fresh?.key;
        party = {
            uid: newPartyUid(), name: bought.party.name, displayName: bought.party.displayName, kind: bought.party.kind,
            ...(bought.party.contact ? { contact: bought.party.contact } : {}),
            status: 'active', createdAt: at, createdBy: `exchange:${o.offeringId}`,
            keys: fresh ? [{ id: newPartyKeyId(), hash: fresh.hash, createdAt: at, lastUsedAt: null }] : [], failedAttempts: 0, lastSeenAt: null,
        };
        const outcome = await insertParty(storage, providerGhii, party);
        if (outcome !== 'ok') throw Object.assign(new Error(PARTY_REFUSED[outcome]), { code: outcome === 'full' ? 'QUOTA_EXCEEDED' : 'PARTY_EXISTS', statusCode: 409 });
    }

    // The prepaid contract, keyed on the party's identity like any consumer's. That is the party's NAME, so the
    // one found may be what a removed party of the same name had paid for. It is topped up only when it names
    // THIS party by its uid, or a share of this party names it (a contract from before 2026-12-23 has no uid).
    const { uid } = party;
    const held = await partySharesOf(storage, providerGhii, party, config.nodeId);
    const ours = (c: MeteredEntitlement): boolean => c.partyUid === uid || held.some(s => shareMetaOf(s).contract?.entitlementId === c.entitlementId);
    // Topped up from what the contract holds when it is written: a read that runs now, or another paid
    // purchase of the same party, its first one included, is not written over.
    const ent = await createEntitlement(storage, {
        consumerGaii: ref, providerGhii: o.providerGhii, ext: o.ext, action: o.action,
        capabilityLabel: `${surface.packageName} v${surface.ifaceVersion}`, unit: 'money', pricePerCall: unitPrice(bought),
        currency: bought.currency, pricing: live => withPrepaid(live, saleOf(bought, o), Date.now()), prepaidSale: id, capUnits: null, contractRef: `offering:${o.offeringId}`, surface, tollMorsels: 0,
        createdBy: `exchange:purchase:${id}`, carrySpend: ours, partyUid: uid, after: opts.after,
    });

    // The share: the live one this party's contract has, else a new one bound to the purchase.
    let share = (await partySharesOf(storage, providerGhii, party, config.nodeId)).find(c => isLiveShare(c) && shareMetaOf(c).contract?.offeringId === o.offeringId);
    if (!share) {
        // Granted in the provider's name: listing the package for sale is the provider's consent to
        // share it with whoever buys, under the listing's terms (the purchase is the record of it).
        const granted = await grantConsent({ storage, config, after: opts.after }, { ownerGaii: providerGhii, roles: ['owner'], scopes: [], collectionMethod: 'exchange-purchase' }, {
            recipient: ref, dataPattern: sharePatternOf(surface.packageName),
            purpose: `Bought on EXCHANGE (offering ${o.offeringId}, purchase ${id}) under its usage terms.`,
            metadata: { terms_required: false },
        });
        if (!granted.ok) throw Object.assign(new Error(granted.message), { code: granted.code, statusCode: granted.status });
        share = granted.value;
    }
    const written = await setShareMeta(storage, share, {
        contract: { offeringId: o.offeringId, entitlementId: ent.entitlementId, ifaceVersion: surface.ifaceVersion },
        termsAcceptedAt: shareMetaOf(share).termsAcceptedAt ?? new Date().toISOString(),
    });
    share = written ?? share;
    const answer = await deliveryAnswer(deps, bought, o.title, party, share, { entitlementId: ent.entitlementId, pricing: ent.pricing, lost: ent.droppedPaid }, key);
    return { answer, partyUid: uid, newParty: !bought.renewalOf, entitlementId: ent.entitlementId, shareId: share.id };
}

/** The answer a completed purchase gives its buyer: the party, the share, the contract and the connection file. */
async function deliveryAnswer(
    deps: { storage: Storage; config: AimeatConfig }, stored: PartyPurchase, title: string, party: PartyRecord, share: ConsentRecord,
    contract: { entitlementId: string; pricing: PricingSpec | null; lost?: GivenUp | null }, key: string | undefined,
): Promise<Record<string, unknown>> {
    const { pricing, lost } = contract;
    const until = pricing?.model === 'subscription' ? `until ${pricing.validUntil.slice(0, 10)}` : `for ${pricing?.model === 'bundle' ? pricing.callsRemaining : stored.quantity} reads`;
    return {
        purchase: purchaseView({ ...stored, status: 'completed' }),
        party: partyView(party, partyRefOf(stored.providerOwner, party.name, deps.config.nodeId)),
        share: shareView(share),
        contract: { entitlement_id: contract.entitlementId, model: stored.model, pricing, ...(lost ? { replaced_plan: givenUpView(lost) } : {}) },
        connection: await connectionFileOf(deps, stored.providerGhii, party, share, key),
        ...(key ? { key_note: 'The key is in the connection file and is shown once. Keep it: buying again with it tops up the same contract.' } : {}),
        say: `${party.displayName} can read "${title}" ${until}. Copies taken stay with the buyer; new reads stop when the purchase is used up.`
            + (lost ? ` This purchase ended ${givenUpWords(lost)}.` : ''),
    };
}

/**
 * The buyer's first complete after the webhook completed the purchase: the answer the buyer would
 * have had, once, with a new party's first key made now (the webhook made the party without one, as
 * nobody could read it). Only the card page that paid hands it over. A second call finds it handed
 * over and answers ALREADY_COMPLETED, as any completed purchase does.
 */
async function handOver(
    deps: { storage: Storage; config: AimeatConfig }, stored: PartyPurchase, input: { instrument?: unknown },
): Promise<{ ok: true; data: Record<string, unknown> } | Refusal> {
    const { storage, config } = deps;
    if (stored.paidWith && input.instrument !== stored.paidWith) {
        return refuse(409, 'ALREADY_COMPLETED', 'This purchase was paid on another card page and is complete. '
            + 'Send the stripe_session value from the address the card page sent you back to, and you receive the key once.');
    }
    // One handover: the call that takes the mark makes the answer, and a call at the same moment finds none.
    let pending: PartyPurchase['handover'];
    await changePurchase(storage, config.nodeId, stored.id, p => {
        pending = p.handover;
        if (!pending) return UNCHANGED;
        const rest: PartyPurchase = { ...p };
        delete rest.handover;
        return rest;
    });
    const taken = pending;
    if (!taken) return refuse(409, 'ALREADY_COMPLETED', 'This purchase is complete. Its key was in the answer that completed it.');
    const putBack = () => changePurchase(storage, config.nodeId, stored.id, p => (p.handover ? UNCHANGED : { ...p, handover: taken }));
    // The mark stays, so every later call reads the same answer rather than "complete".
    const gone = async (what: string): Promise<Refusal> => {
        await putBack();
        return refuse(404, 'PURCHASE_ENDED', `The seller removed the ${what} this purchase made, so it cannot be delivered. `
            + `Contact the seller and give them the purchase id ${stored.id}.`);
    };

    let key: string | undefined;
    let keyId: string | undefined;
    let partyName: string | undefined;
    try {
        const party = stored.partyUid ? await findPartyByUid(storage, stored.providerGhii, stored.partyUid) : undefined;
        if (!party) return await gone('outside party');
        partyName = party.name;
        const share = stored.shareId ? (await partySharesOf(storage, stored.providerGhii, party, config.nodeId)).find(c => c.id === stored.shareId) : undefined;
        if (!share) return await gone('share');
        const o = await getOffering(storage, stored.offeringId);
        const ref = partyRefOf(stored.providerOwner, party.name, config.nodeId);
        const contract = o ? await readContractForCall(storage, ref, o.ext, o.action) : null;
        let holder = party;
        if (taken.keyPending) {
            const fresh = newPartyKey();
            const id = newPartyKeyId();
            const written = await changeParty(storage, stored.providerGhii, party.name, p => ({
                ...p, keys: [...p.keys, { id, hash: fresh.hash, createdAt: new Date().toISOString(), lastUsedAt: null }],
            }));
            if (!written) return await gone('outside party');
            holder = written; key = fresh.key; keyId = id;
        }
        const data = await deliveryAnswer(deps, stored, o?.title ?? stored.packageName, holder, share,
            {
                entitlementId: stored.entitlementId ?? contract?.entitlementId ?? '', pricing: contract?.pricing ?? null,
                // What this purchase ended; a later one's is in its own answer.
                lost: contract?.prepaidSales?.at(-1) === stored.id ? contract.droppedPaid : null,
            }, key);
        return { ok: true, data };
    } catch (err) {
        // Nothing was handed over: a key made for this answer goes again, and the next call tries anew.
        logger.error('exchange-party-buy: delivering a completed purchase failed', { purchase: stored.id, error: String(err) });
        if (keyId && partyName) {
            const made = keyId;
            try {
                await changeParty(storage, stored.providerGhii, partyName, p => ({ ...p, keys: p.keys.filter(k => k.id !== made) }));
            } catch (undoErr) {
                logger.error('exchange-party-buy: removing a key made for an answer that failed did not work', { purchase: stored.id, key: made, error: String(undoErr) });
            }
        }
        await putBack();
        return refuse(503, 'TRY_AGAIN', 'The purchase is paid and complete, and its answer could not be made just now. Send the same request again in a minute.');
    }
}

/** Whether an AIMEAT session id a card page carries is a party purchase's (the card page names it in its metadata). */
export const isPartyPurchaseId = (id: string): boolean => PARTY_ID.test(id);

/**
 * Complete a party purchase from the seller's signed Stripe webhook (checkout.session.completed), for a
 * buyer who paid on the card page and did not come back. The same completion as the buyer's return,
 * with the Stripe session as the payment, so the payment is read back from Stripe and the delivery is
 * only a reason to look; whichever comes first completes it and the other finds it complete. Only a
 * card page the node opened for the purchase completes it, as for an account checkout. Answers in the
 * words completeFromStripeCheckout uses for an account checkout.
 */
export async function completePartyPurchaseFromStripe(
    deps: { storage: Storage; config: AimeatConfig }, sellerGhii: string, id: string, stripeSession: string,
): Promise<'checkout_completed' | 'checkout_already_closed' | 'checkout_not_found' | 'checkout_not_completed'> {
    const stored = await readPartyPurchase(deps.storage, deps.config.nodeId, id);
    if (!stored || stored.providerGhii !== sellerGhii || stored.handler !== STRIPE_CHECKOUT_HANDLER_ID || !stripeSession) return 'checkout_not_found';
    if (stored.status === 'completed') return 'checkout_already_closed';
    if (stored.cardPages && !stored.cardPages.includes(stripeSession)) {
        logger.warn('exchange-party-buy: a webhook named a Stripe session the node did not open for this purchase; not completed', { purchase: id, seller: sellerGhii, stripeSession });
        return 'checkout_not_found';
    }
    const r = await completePartyPurchase(deps, id, { handler: stored.handler, instrument: stripeSession }, { unattended: true });
    if (r.ok) return 'checkout_completed';
    if (r.code === 'ALREADY_COMPLETED') return 'checkout_already_closed';
    logger.warn('exchange-party-buy: a paid card page did not complete its purchase from the webhook', { purchase: id, seller: sellerGhii, code: r.code });
    // Another request is completing it, or the provider or the node failed: whether this payment bought
    // anything is not decided yet, so the webhook answers an error and Stripe sends the event again.
    if (r.code === 'PURCHASE_BUSY' || r.status >= 500) throw new CardPageNotSettled(id, r.code);
    return 'checkout_not_completed';
}
