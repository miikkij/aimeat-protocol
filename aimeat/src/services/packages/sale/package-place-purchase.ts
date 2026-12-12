/**
 * @file services/packages/sale/package-place-purchase.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package this selling node sells to an AIMEAT place whose person has no account here
 *   (app catalogue task B5, decision-a-paid-catalogue-package-is-sold-to-every-place-by-the-store):
 *   the place asks with a request signed by its own node key, this node opens Stripe's card page on
 *   its seller of record's own Stripe, and when the payment is in, the place's node is granted the
 *   package on the repository with the same carryOutSale every sale here uses.
 *
 *   THE BUYER IS THE PLACE. The licence is the node's, so the buyer this node records is the marker
 *   `place.<node id>` (an account name has no dot, so no account can be it), and the subscription and
 *   the node's holder are keyed to it. Who on the place pressed Buy is the place's to keep; it rides
 *   along as `by` for the order only. A renewal is the node's too: it renews the subscription of
 *   whoever holds the node here, so a place whose package was bought in the store renews it the same.
 *
 *   1. placeOffers: what this node sells the place, at which price, with the seller's details and
 *      the node's own update date when it holds the package.
 *   2. openPlacePurchase: a purchase record (`pp_…`, system namespace `package-place-purchase`) and
 *      the card page for exactly the price priceSale() gives; the page comes back to the place.
 *   3. completePlacePurchase: from the place, when the person came back, or from this node's Stripe
 *      webhook when nobody did. The payment is read back from Stripe, never taken from the request.
 *      One completion grants: the record is claimed on its version first. A grant the repository
 *      refuses refunds the payment, or leaves an undelivered-payment record for the seller.
 *   4. setPlaceAutoRenew: the place stops its automatic renewal or turns it on again.
 *
 *   ONLY A SALE FOR MONEY. An offer the author grants on approval or at once is not sold to a place
 *   here, because both need a buyer this node can tell; such a package is got another way.
 *
 *   A node that runs the test money rail (utils/test-money-guard.ts) completes a purchase with it, so
 *   the path is proven end to end in E2E without Stripe.
 *
 *   LIFECYCLE: an open purchase lives 23 hours (a card page lives less than a day); sweepPlacePurchases
 *   deletes open ones past that and finished ones after 30 days. The order stays under the seller.
 * @structure NS_PLACE_PURCHASE · PLACE_PURCHASE_PURPOSE · PlaceNode · placeBuyer · isPlacePurchaseId ·
 *   setPlacePurchasePeers · placePurchasePeers · placeOffers · openPlacePurchase · completePlacePurchase · setPlaceAutoRenew ·
 *   sweepPlacePurchases
 * @version-history
 *   v1.2.0 — 2026-12-12 — A completed payment is noted by its PSP reference (package-place-refund.ts), so a full
 *     refund of it ends the grant and the automatic renewal; placePurchasePeers for that webhook.
 *   v1.1.1 — 2026-12-12 — The card page names the package by its own name when the sale has no title (saleTitle).
 *   v1.1.0 — 2026-12-12 — Automatic renewal for a place: setPlaceAutoRenew stops it or turns it on again with
 *     a request signed by the key the package was granted to; a renewal by hand may keep the card; the offer
 *     says whether a card is kept and whose (`held.card_kept`, `held.renews_by`), so the place decides who may
 *     change it from this node's record, also when this node's webhook finished the payment.
 *   v1.0.1 — 2026-12-11 — Of two purchases a place opened before either was paid, the second carried out
 *     is refunded with 409 ALREADY_HELD instead of charged and granted again: the node's holder is claimed
 *     before the grant (change-prover finding, wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   v1.0.0 — 2026-12-11 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import type { CheckoutSessionRecord } from '../../../commerce/types.js';
import { CommerceError } from '../../../commerce/errors.js';
import { getPaymentHandler } from '../../../commerce/payment-handlers.js';
import { STRIPE_CHECKOUT_HANDLER_ID, openStripeCheckout } from '../../../commerce/stripe-checkout.js';
import { TEST_MONEY_HANDLER_ID } from '../../../commerce/test-money-handler.js';
import { refundCollected, recordUndeliveredPayment } from '../../../commerce/undelivered-payment.js';
import { bookSessionlessSale } from '../../../commerce/session-service.js';
import { isMoneyCurrency, percentFee } from '../../../commerce/money.js';
import { commerceFeePercent } from '../../marketplace-fee.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import { priceSale, carryOutSale, readOfferAsSeller, saleTitle, type Deps } from './package-sale-checkout.js';
import { catalogueEntry, nodeHolder, subscriptionFor, claimNodeHolder, releaseNodeHolder, setAutoRenew } from './package-sale-catalogue.js';
import { readSellerProfile, sellerProfileReady, type SellerProfile } from './package-seller-profile.js';
import { notePlacePayment } from './package-place-refund.js';

export const NS_PLACE_PURCHASE = 'package-place-purchase';
/** The purpose a place signs its purchase requests with (package-sale-auth.ts). */
export const PLACE_PURCHASE_PURPOSE = 'package-place-purchase';
const KEY_PREFIX = 'pp.';
// Under a day: Stripe refuses a card page whose expiry is 24 hours or more from its creation.
const OPEN_MS = 23 * 3_600_000;
const KEEP_MS = 30 * 86_400_000;
/** How many packages one offers read prices. */
export const MAX_OFFERS = 20;

export interface PlaceNode { node_id: string; url: string; public_key: string }

/** The buyer this node records for a place: its licence is the node's. */
export const placeBuyer = (nodeId: string): string => `place.${nodeId}`;
export const isPlacePurchaseId = (id: string): boolean => /^pp_[a-f0-9]{24}$/.test(id);

export interface PlacePurchase {
    id: string; repository: string; groupId: string; act: 'buy' | 'renew';
    node: PlaceNode; buyer: string;
    /** Who on the place pressed Buy, as the place names them: for the order only. */
    by: string;
    title: string; amount: number; currency: string; autoRenew: boolean;
    status: 'open' | 'delivered' | 'failed';
    cardPages: string[];
    trackingCode?: string; result?: Record<string, unknown>; failure?: string;
    createdAt: string; expiresAt: string; finishedAt?: string;
}

const keyOf = (id: string): string => `${KEY_PREFIX}${id}`;
const parse = (v: unknown): PlacePurchase | null => {
    const p = v as PlacePurchase | undefined;
    return p && typeof p.id === 'string' && typeof p.groupId === 'string' && p.node && typeof p.node.node_id === 'string' ? p : null;
};

// process-local: the webhook completes a purchase without a request in hand, so the peers it grants
// through are set once at boot (server-bootstrap/commerce-rails.ts), as the package resolver's are;
// each process sets its own from the same stored peers.
let bootPeers: Map<string, PeerInfo> = new Map();
export function setPlacePurchasePeers(peers: Map<string, PeerInfo>): void { bootPeers = peers; }
/** The peers set at boot, for the seller's webhook that ends a refunded place purchase (package-place-refund.ts). */
export function placePurchasePeers(): Map<string, PeerInfo> { return bootPeers; }

/** The seller's details as a place shows them, or null when they are not set. */
function sellerView(p: SellerProfile | null): Record<string, unknown> | null {
    if (!sellerProfileReady(p)) return null;
    return { legal_name: p.legal_name, business_id: p.business_id, address: p.address, contact_email: p.contact_email, terms_url: p.terms_url, refund_terms_url: p.refund_terms_url };
}

/** The holder of a node's package here and its subscription, for the renewal a place asks. */
async function holding(storage: Storage, repository: string, groupId: string, nodeId: string) {
    const holder = await nodeHolder(storage, repository, groupId, nodeId);
    const sub = holder ? await subscriptionFor(storage, holder, repository, groupId, nodeId) : null;
    return { holder, sub };
}

/**
 * What this node sells `node`, one row per asked group: whether it is sold now, the price, the
 * renewal, the seller's details, and the node's own update date and renewal when it holds it.
 */
export async function placeOffers(deps: Deps, node: PlaceNode, repository: string, groupIds: string[]): Promise<Array<Record<string, unknown>>> {
    const out: Array<Record<string, unknown>> = [];
    for (const groupId of [...new Set(groupIds)].slice(0, MAX_OFFERS)) {
        const entry = await catalogueEntry(deps.storage, repository, groupId);
        if (!entry || entry.state === 'ended') { out.push({ group_id: groupId, state: 'not_sold' }); continue; }
        const { holder, sub } = await holding(deps.storage, repository, groupId, node.node_id);
        let state = entry.state === 'on_sale' ? 'on_sale' : 'paused';
        let included: number | null = null;
        try {
            const offer = await readOfferAsSeller(deps, repository, groupId);
            if (offer.state !== 'on_sale' || offer.terms?.grant !== 'payment') state = 'paused';
            included = offer.terms?.updates.included_days ?? null;
        } catch (err) {
            // The author's terms could not be read now: the place is told it is not sold, never a price.
            logger.warn('package-place-purchase: the author\'s offer could not be read for a place', { group: groupId, error: String(err) });
            state = 'paused';
        }
        out.push({
            group_id: groupId, state, price: entry.price, renewal: entry.renewal, updates_included_days: included,
            seller: sellerView(await readSellerProfile(deps.storage, entry.seller_of_record)),
            ...(holder ? { held: { updates_until: sub?.updates_until ?? null, auto_renew: sub?.auto_renew === true, renewable: !!sub?.renewal, card_kept: !!sub?.payment?.payment_method, renews_by: sub?.renews_by ?? null } } : {}),
        });
    }
    return out;
}

function sameOrigin(a: string, b: string): boolean {
    if (!URL.canParse(a) || !URL.canParse(b)) return false;
    return new URL(a).origin === new URL(b).origin;
}

/** The purchase as Stripe's card page reads a checkout: the amount, the title, the metadata. */
function asCheckout(p: PlacePurchase): CheckoutSessionRecord {
    return {
        id: p.id, status: 'open', total: p.amount, currency: p.currency, buyerGhii: `place:${p.node.node_id}`,
        items: [{ kind: 'package', agent: p.repository, app: p.groupId, offerId: p.act === 'renew' ? `renew:${p.node.node_id}` : 'buy', quantity: 1, title: p.title, unitPrice: p.amount, ...(p.autoRenew ? { input: { auto_renew: true } } : {}) }],
        expiresAt: p.expiresAt, updatedAt: p.createdAt, createdAt: p.createdAt,
    } as unknown as CheckoutSessionRecord;
}

/** Open a place's purchase and its card page. `returnUrl` is on the place; the person comes back there. */
export async function openPlacePurchase(
    deps: Deps,
    a: { node: PlaceNode; repository: string; groupId: string; act: 'buy' | 'renew'; by: string; returnUrl: string; autoRenew?: boolean },
): Promise<{ purchase: string; url: string | null; testMoney?: true; amount: number; currency: string }> {
    const { storage, config } = deps;
    if (!sameOrigin(a.returnUrl, a.node.url)) throw new CommerceError('INVALID_INPUT', 400, 'return_url is an address on the place that asks.');
    const { holder, sub } = await holding(storage, a.repository, a.groupId, a.node.node_id);
    const mine = placeBuyer(a.node.node_id);
    if (a.act === 'buy' && holder) {
        throw new CommerceError('ALREADY_HELD', 409, holder === mine
            ? 'This place has bought the package already. Renew it to get the updates again.'
            : 'This place holds the package through another purchase here. Renew it instead.');
    }
    if (a.act === 'renew' && !holder) throw new CommerceError('NO_RENEWAL', 404, 'This place has not bought the package here, so there is nothing to renew.');
    const buyer = a.act === 'renew' ? holder! : mine;
    const line = a.act === 'renew' ? { act: 'renew' as const, nodeId: a.node.node_id } : { act: 'buy' as const };
    const priced = await priceSale(deps, a.repository, a.groupId, line, buyer);
    if (a.act === 'buy' && priced.offer.terms?.grant !== 'payment') {
        throw new CommerceError('NOT_SOLD_TO_PLACES', 409, 'This package is not sold for money, so it is not bought from Get apps.');
    }
    if (priced.unitPrice <= 0) throw new CommerceError('NOTHING_TO_PAY', 409, 'This package has no price to pay here.');
    const seller = await readSellerProfile(storage, priced.entry.seller_of_record);
    if (!sellerProfileReady(seller)) {
        throw new CommerceError('SELLER_DETAILS_MISSING', 409, 'The seller has not set its company name and terms yet, so the package is not sold now.');
    }
    const now = new Date();
    const p: PlacePurchase = {
        id: `pp_${randomUUID().replace(/-/g, '').slice(0, 24)}`, repository: a.repository, groupId: a.groupId, act: a.act,
        node: { node_id: a.node.node_id, url: a.node.url, public_key: a.node.public_key }, buyer, by: String(a.by ?? '').slice(0, 200),
        title: a.act === 'renew' ? `${saleTitle(priced.entry, priced.offer, a.groupId)}: updates renewed` : saleTitle(priced.entry, priced.offer, a.groupId),
        amount: priced.unitPrice, currency: priced.currency,
        // A renewal keeps the card only for the place's own subscription, asked with the key it bought with.
        autoRenew: a.autoRenew === true && !!priced.entry.renewal
            && (a.act === 'buy' || (holder === mine && !!sub?.node_key && sub.node_key === a.node.public_key)),
        status: 'open', cardPages: [], createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + OPEN_MS).toISOString(),
    };
    const stripeReady = !!(priced.psp as { secretKey?: unknown } | undefined)?.secretKey;
    if (!stripeReady && getPaymentHandler(TEST_MONEY_HANDLER_ID)) {
        await storage.setMemory(record(p));
        return { purchase: p.id, url: null, testMoney: true, amount: p.amount, currency: p.currency };
    }
    const page = await openStripeCheckout(config, asCheckout(p), priced.psp, a.returnUrl);
    p.cardPages = [page.stripeSession];
    await storage.setMemory(record(p));
    return { purchase: p.id, url: page.url, amount: p.amount, currency: p.currency };
}

function record(p: PlacePurchase) {
    const now = new Date().toISOString();
    return {
        key: keyOf(p.id), ownerGaii: NS_PLACE_PURCHASE, value: p as unknown as Record<string, unknown>, visibility: 'private' as const,
        tags: ['package-sale'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    };
}

/** The order under the seller, beside its other orders, so the sale shows where the seller's sales show. */
async function writeOrder(storage: Storage, config: AimeatConfig, p: PlacePurchase, sellerOwner: string, sellerGhii: string, trackingCode: string, handler: string): Promise<void> {
    const now = new Date().toISOString();
    // The receipt's fee and net, by the rate and the function bookSessionlessSale books with.
    const fee = isMoneyCurrency(p.currency) ? percentFee(p.amount, commerceFeePercent(config)) : 0;
    const order = {
        ...asCheckout(p), status: 'completed', buyerOwner: '', buyerGhii: '',
        buyerIdentity: `The AIMEAT place ${p.node.node_id}${p.by ? ` for ${p.by}` : ''}`,
        sellerOwner, sellerGhii, receipt: { handler, charged: p.amount, earned: p.amount - fee, fee, trackingCode },
        guest: { source: 'place', node: p.node.node_id }, createdAt: p.createdAt, updatedAt: now, expiresAt: now,
    };
    await storage.setMemory({
        key: `commerce.order.${p.id}`, ownerGaii: sellerGhii, value: order as unknown as Record<string, unknown>, visibility: 'private',
        tags: ['commerce', 'order'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
}

/**
 * Collect and carry out a place's purchase. `instrument` is the Stripe session id (`cs_…`), or, on a
 * node running the test money rail, that rail's instrument. Finished already: answered as such,
 * nothing charged again. `nodeId`, when the place asks, must be the place that opened it;
 * `sellerGhii`, when the seller's webhook calls, must be the seller of record.
 */
export async function completePlacePurchase(
    storage: Storage, config: AimeatConfig, id: string, instrument: unknown,
    opts: { handler?: string; nodeId?: string; sellerGhii?: string; peers?: Map<string, PeerInfo> } = {},
): Promise<{ status: 'delivered'; already: boolean; result: Record<string, unknown> | null }> {
    const notFound = (): CommerceError => new CommerceError('NOT_FOUND', 404, 'No such purchase.');
    if (!isPlacePurchaseId(id)) throw notFound();
    const p = parse((await storage.getMemory(NS_PLACE_PURCHASE, keyOf(id)))?.value);
    if (!p || (opts.nodeId && opts.nodeId !== p.node.node_id)) throw notFound();
    if (p.status === 'delivered') return { status: 'delivered', already: true, result: p.result ?? null };
    if (p.status === 'failed') throw new CommerceError('FULFILLMENT_FAILED', 409, p.failure ?? 'This purchase could not be carried out.');
    if (Date.now() > Date.parse(p.expiresAt)) throw new CommerceError('PURCHASE_EXPIRED', 409, 'This purchase was opened more than a day ago. Start it again.');
    const deps: Deps = { storage, config, peers: opts.peers ?? bootPeers };
    const line = p.act === 'renew' ? { act: 'renew' as const, nodeId: p.node.node_id } : { act: 'buy' as const };
    const priced = await priceSale(deps, p.repository, p.groupId, line, p.buyer);
    if (opts.sellerGhii && opts.sellerGhii !== priced.sellerGhii) throw notFound();
    if (priced.unitPrice !== p.amount || priced.currency !== p.currency) {
        throw new CommerceError('PRICE_CHANGED', 409, 'The price changed after this purchase was opened. Start it again.');
    }
    const handlerId = opts.handler === TEST_MONEY_HANDLER_ID ? TEST_MONEY_HANDLER_ID : STRIPE_CHECKOUT_HANDLER_ID;
    const handler = getPaymentHandler(handlerId);
    if (!handler) throw new CommerceError('UNKNOWN_PAYMENT_HANDLER', 422, `Payment handler not available on this node: ${handlerId}`);
    if (handlerId === STRIPE_CHECKOUT_HANDLER_ID && !(typeof instrument === 'string' && p.cardPages.includes(instrument))) {
        throw new CommerceError('PAYMENT_MISMATCH', 409, 'That card payment was not made for this purchase.');
    }
    const sellerOwner = priced.entry.seller_of_record;
    const seller = { ghii: priced.sellerGhii, owner: sellerOwner, psp: priced.psp };
    const buyerRef = `place:${p.node.node_id}`;
    const collected = await handler.collect({ config, storage }, {
        buyerGhii: buyerRef, amount: p.amount, currency: p.currency, reference: p.id, fee: 0, instrument, seller,
        ...(p.autoRenew ? { saveForLater: true } : {}),
    });
    // One completion carries it out: the purchase is claimed on its version before the grant.
    let mine = false;
    await updateRecord(storage, NS_PLACE_PURCHASE, keyOf(id), parse, cur => {
        mine = false;
        if (!cur || cur.status !== 'open') return UNCHANGED;
        mine = true;
        return { ...cur, status: 'delivered' as const, trackingCode: collected.trackingCode, finishedAt: new Date().toISOString() };
    }, { tag: 'package-sale' });
    if (!mine) {
        const now = parse((await storage.getMemory(NS_PLACE_PURCHASE, keyOf(id)))?.value);
        return { status: 'delivered', already: true, result: now?.result ?? null };
    }
    // A purchase is the place's licence: of two purchases opened before either was paid, the first
    // carried out holds the node, and the other is refunded, never granted again. The holder is
    // claimed here, on the record's version, so two completions at the same moment grant once.
    let heldHere = false;
    if (line.act === 'buy') {
        const held = await claimNodeHolder(storage, p.repository, p.groupId, p.node.node_id, p.buyer);
        if (!held.claimed) {
            const refund = await refundCollected({ config, storage }, handler, { buyerGhii: buyerRef, amount: p.amount, trackingCode: collected.trackingCode, seller });
            if (refund.outcome !== 'refunded' && refund.outcome !== 'nothing_captured') {
                await recordUndeliveredPayment({ config, storage }, {
                    session: { id: p.id, buyerGhii: buyerRef, sellerGhii: priced.sellerGhii, total: p.amount, currency: p.currency, items: [{ title: p.title }] } as unknown as CheckoutSessionRecord,
                    trackingCode: collected.trackingCode, rail: handler.id, refund, reason: 'the place holds this package already',
                });
            }
            const failure = `This place holds the package already, so ${refund.outcome === 'refunded' ? 'this payment was refunded' : 'the seller was told to refund this payment'}. Renew it to get the updates again.`;
            await updateRecord(storage, NS_PLACE_PURCHASE, keyOf(id), parse, cur => (cur ? { ...cur, status: 'failed' as const, failure } : UNCHANGED), { tag: 'package-sale' });
            throw new CommerceError('ALREADY_HELD', 409, failure);
        }
        heldHere = true;
    }
    let result: Record<string, unknown>;
    try {
        result = await carryOutSale(deps, {
            entry: priced.entry, offer: priced.offer, line, buyer: p.buyer, order: p.id,
            input: { node: p.node, ...(p.autoRenew ? { auto_renew: true } : {}) }, payer: p.by || undefined,
            paid: { amount: p.amount, currency: p.currency },
            payment: { handler: handler.id, ...(collected.saved ? { saved: collected.saved } : {}) },
        });
    } catch (err) {
        // The node was claimed for this purchase above; the grant failed, so another purchase may hold it.
        if (heldHere) await releaseNodeHolder(storage, p.repository, p.groupId, p.node.node_id, p.buyer);
        // Paid and not carried out: the payment goes back, or the seller holds it as undelivered.
        const refund = await refundCollected({ config, storage }, handler, { buyerGhii: buyerRef, amount: p.amount, trackingCode: collected.trackingCode, seller });
        if (refund.outcome !== 'refunded' && refund.outcome !== 'nothing_captured') {
            await recordUndeliveredPayment({ config, storage }, {
                session: { id: p.id, buyerGhii: buyerRef, sellerGhii: priced.sellerGhii, total: p.amount, currency: p.currency, items: [{ title: p.title }] } as unknown as CheckoutSessionRecord,
                trackingCode: collected.trackingCode, rail: handler.id, refund, reason: String(err),
            });
        }
        const failure = `The package could not be granted (${(err as { code?: string }).code ?? 'SALE_REFUSED'}), so ${refund.outcome === 'refunded' ? 'the payment was refunded' : 'the seller was told to refund the payment'}.`;
        await updateRecord(storage, NS_PLACE_PURCHASE, keyOf(id), parse, cur => (cur ? { ...cur, status: 'failed' as const, failure } : UNCHANGED), { tag: 'package-sale' });
        logger.error('package-place-purchase: a paid purchase was not carried out', { purchase: id, node: p.node.node_id, group: p.groupId, refund: refund.outcome, error: String(err) });
        throw new CommerceError('FULFILLMENT_FAILED', 502, failure);
    }
    const kept = { updates_until: result.updates_until ?? null, ...(result.auto_renew !== undefined ? { auto_renew: result.auto_renew } : {}), renewed: result.renewed === true };
    await updateRecord(storage, NS_PLACE_PURCHASE, keyOf(id), parse, cur => (cur ? { ...cur, result: kept } : UNCHANGED), { tag: 'package-sale' });
    await writeOrder(storage, config, p, sellerOwner, priced.sellerGhii, collected.trackingCode, handler.id);
    // A full refund of this payment ends the grant and the automatic renewal (package-place-refund.ts).
    await notePlacePayment(storage, collected.trackingCode, { repository: p.repository, group_id: p.groupId, node_id: p.node.node_id });
    await bookSessionlessSale(storage, config, {
        gross: p.amount, currency: p.currency, sellerGhii: priced.sellerGhii, buyerRef,
        ext: `package:${p.groupId}`, action: p.act === 'renew' ? 'renewal' : 'sale', trackingCode: collected.trackingCode, handler: handler.id, reference: p.id,
    });
    return { status: 'delivered', already: false, result: kept };
}

/**
 * A place stops its automatic renewal, or turns it on again. Only the place's own subscription, and
 * only with a request signed by the key the package was granted to (`node_key`, which the repository's
 * card check accepted): any node can sign a request naming another node's id, and turning renewal on
 * charges the card the place kept. Off holds from the next period, because the date paid for stays.
 */
export async function setPlaceAutoRenew(
    storage: Storage, a: { node: PlaceNode; repository: string; groupId: string; autoRenew: boolean },
): Promise<{ auto_renew: boolean; updates_until: string | null }> {
    const { holder, sub } = await holding(storage, a.repository, a.groupId, a.node.node_id);
    if (!holder) throw new CommerceError('NOT_FOUND', 404, 'This place has not bought the package here.');
    if (holder !== placeBuyer(a.node.node_id)) {
        throw new CommerceError('HELD_BY_ACCOUNT', 409, 'An account of this server bought the package for this place, so that account changes its renewal here.');
    }
    if (!sub?.renewal) throw new CommerceError('NO_RENEWAL', 404, 'This package has no renewal to turn on or off.');
    if (!sub.node_key || sub.node_key !== a.node.public_key) {
        throw new CommerceError('NOT_THE_PLACE', 403, 'This request is not signed by the key the package was granted to.');
    }
    const out = await setAutoRenew(storage, holder, { repository: a.repository, group_id: a.groupId, node_id: a.node.node_id, auto_renew: a.autoRenew });
    if (!out.ok) throw new CommerceError(out.code, out.status, out.message);
    return { auto_renew: out.auto_renew, updates_until: out.updates_until };
}

/** Delete open purchases past their day and finished ones after 30 days. Answers how many went. */
export async function sweepPlacePurchases(storage: Storage, now = Date.now()): Promise<number> {
    const stale: string[] = [];
    for (let offset = 0; ; ) {
        const page = await storage.listAllMemory({ ownerPrefix: NS_PLACE_PURCHASE, prefix: KEY_PREFIX, limit: 1000, offset });
        for (const r of page.items) {
            if (r.ownerGaii !== NS_PLACE_PURCHASE) continue;
            const p = parse(r.value);
            const old = !p || (p.status === 'open' ? Date.parse(p.expiresAt) < now : Date.parse(p.finishedAt ?? p.createdAt) + KEEP_MS < now);
            if (old) stale.push(r.key);
        }
        offset += page.items.length;
        if (!page.items.length || offset >= page.total) break;
    }
    let n = 0;
    for (const key of stale) if (await storage.deleteMemory(NS_PLACE_PURCHASE, key)) n++;
    return n;
}
