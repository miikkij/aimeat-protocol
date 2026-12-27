/**
 * @file src/services/packages/sale/package-sale-checkout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package sold through this node's ordinary checkout (https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e,
 *   section 3): the `package` sellable kind, and the act that carries a paid (or granted) sale out on
 *   the package repository.
 *
 *   THE LINE. `{ kind: 'package', agent: <repository node id>, app: <group id>, offer_id: 'buy' |
 *   'renew:<node id>', input: { node?: { node_id, url, public_key }, auto_renew?: boolean } }`. Only
 *   kind, agent, offer_id and app survive the checkout's re-resolution; `input` rides on the line to
 *   fulfilment.
 *
 *   RESOLVE. The price is the selling node's own (package-sale-catalogue.ts): the catalogue's price for
 *   a purchase, the renewal price the buyer accepted for a renewal, nothing for an offer that grants on
 *   approval or at once. The author's terms are read from the repository by the signed seller request
 *   on every resolve, so a paused or ended offer, or a node that stopped being a seller, refuses before
 *   any money moves. The line's seller is the seller of record, and the money lands on that account's
 *   own payment account (commerce.psp), as for every sale on this node.
 *
 *   FULFIL (after the money is collected; a throw refunds it). A purchase with the buyer's node grants
 *   that node on the repository, with the end of updates the author's terms include and the terms id;
 *   without a node it asks for a claim code. An approval offer files a request for the seller of
 *   record instead. A renewal moves the date by the accepted period. The result names the seller of
 *   record, the supplier and the supplier's price: the seller's cost, not a share of the buyer's
 *   payment ("the platform records who sold, who supplied, and the amounts").
 * @structure priceSale() · packageSellableResolver() · carryOutSale() · parsePackageLine() · readOfferAsSeller() · offerSoldNow() ·
 *   decideSaleRequest() · reviewSale()
 * @version-history
 *   2026-12-27 — offerSoldNow: one check of the author's offer, for a sale and for the automatic renewal.
 *   2026-12-27 — While packages are off a renewal by hand does not turn automatic renewal on (security review
 *     portion U8).
 *   2026-12-26 — No first purchase while the operator has packages turned off; a renewal of a bought one
 *     goes on (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-25 — A renewal whose seller's account was erased while the repository answered is refused too, and
 *     the date is moved back.
 *   2026-12-23 — A renewal whose subscription went with the buyer's account while the repository answered is
 *     refused, so its payment goes back (security review portion 36).
 *   2026-12-22 — The payment of a claim-code sale is noted by its order, so a refund ends it (security
 *     review portion 34, coherence C3).
 *   2026-12-22 — A quantity above 1 is refused as the line is resolved: it was charged that many times and
 *     granted once. The sale's record of what was paid holds this line's price, not the cart's total. Two
 *     renewals of one node's updates at the same moment each add their period, and a renewal is written on
 *     the stored subscription (security review portion 34, coherence C6, F-f00197d594).
 *   2026-12-17 — A sale or a renewal for a node notes its payment by the PSP reference with the node's
 *     buyer (package-place-refund.ts), so a full refund of an account's purchase or renewal ends the grant
 *     and the automatic renewal, as it did for a place's only (secaudit portion 28, F-271c5e6c35).
 *   2026-12-12 — saleTitle: a sale with no title from the operator names the package by its own name on the
 *     card page and the order, where it showed the group id.
 *   2026-12-12 — A renewal paid with automatic renewal asked keeps the card and turns automatic renewal on;
 *     before, the card the checkout kept was dropped, so "renew by hand once with automatic renewal on" did
 *     nothing. A sale for a node keeps the node's key on the subscription (`node_key`), and a place's
 *     payment that kept the card names its payer there (`payer` → `renews_by`).
 *   2026-12-11 — priceSale: the resolver's checks and price as one function, so a place's purchase
 *     (package-place-purchase.ts) prices a line by the same rules; Deps and the offer views exported
 *     (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 *   2026-11-10 — The decision notices open the package (packageLink) (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v1.3.2 — 2026-10-18 — A sale naming a node claims its holder before the grant, and a decision
 *     claims its request before anything is granted, both on the record's version; two at the same
 *     moment grant once (wish-rahapolkujen-kilpatilanteet).
 *   v1.3.1 — 2026-10-11 — An absent currency, or the deprecated 'morsel', means the package's own
 *     currency, instead of a refusal; a package line carries no pacing (unitPrice, tollMorsels 0).
 *   v1.3.0 — 2026-10-06 — A purchase an agent completes with automatic renewal names that agent on the
 *     subscription (`auto_renew_by`; secaudit 2026-10 follow-up, A6).
 *   v1.2.0 — 2026-10-05 — A sale naming a node another buyer on this node holds is refused with
 *     NODE_HELD, and the payment is refunded; the first sale to a node records its buyer (secaudit
 *     2026-10, PKG-2).
 *   v1.1.0 — 2026-10-02 — Review on a selling node: a new sale waits until the operator reviewed what
 *     the version on sale can do (reviewSale; NEEDS_REVIEW), and the buyer's view says `needs_review`.
 *     A renewal goes on. Package sale design, phase 5.
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import { featureOff } from '../../feature-switch/switch.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { requireOneUnit, type SellableResolver } from '../../../commerce/sellable-resolvers.js';
import type { Sellable } from '../../../commerce/types.js';
import type { PaymentAccounts } from '../../../commerce/payment-accounts.js';
import { AccountGoneError } from '../../account/late-write.js';
import { CommerceError } from '../../../commerce/errors.js';
import { listPaymentHandlers } from '../../../commerce/payment-handlers.js';
import { saleOffer, saleGrant, saleClaim } from './package-sale-client.js';
import {
    catalogueEntry, subscriptionFor, putSubscription, changeSubscription, putRequest, readRequests, recordReview, claimNodeHolder, releaseNodeHolder, claimRequest, holdNodeUpdates,
    type CatalogueEntry, type Subscription, type SaleRequest,
} from './package-sale-catalogue.js';
import { notify } from '../../notify.js';
import { packageLink } from '../../notifications/links.js';
import { isValidGAII } from '../../../utils/gaii.js';
import { notePlacePayment } from './package-place-refund.js';
import { logger } from '../../../utils/logger.js';

export type Deps = { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> };

export interface OfferTermsView {
    id: string; grant: 'payment' | 'approval' | 'automatic';
    price: { amount: number; currency: string } | null;
    updates: { included_days: number; renewal: { amount: number; currency: string; period_days: number } | null };
    channel: 'stable' | 'beta';
}
export interface OfferView {
    group_id: string; author: string; state: 'on_sale' | 'paused' | 'ended'; terms: OfferTermsView | null; all_terms: OfferTermsView[];
    /** What the version on sale can do (package-offer.ts offerCapabilities), for the seller's review. */
    latest?: { version: string; name?: string; items: string[]; hash: string } | null;
}

/**
 * The name a buyer sees on the card page and the order: the title the operator gave the sale, else the
 * package's own name from the repository, else its group id (a repository older than the name).
 */
export const saleTitle = (entry: Pick<CatalogueEntry, 'title'>, offer: Pick<OfferView, 'latest'>, groupId: string): string =>
    entry.title || offer.latest?.name || groupId;

/** Whether the operator reviewed what the version on sale now can do. */
function reviewCurrent(entry: CatalogueEntry, offer: OfferView): boolean {
    return !!entry.reviewed && !!offer.latest && entry.reviewed.capabilities_hash === offer.latest.hash;
}

export interface PackageLineInput { node?: { node_id: string; url: string; public_key: string }; auto_renew?: boolean }

/** What a package line asks for, read from its offer_id. */
export function parsePackageLine(offerId: string | undefined): { act: 'buy' } | { act: 'renew'; nodeId: string } {
    if (offerId && offerId.startsWith('renew:') && offerId.length > 6) return { act: 'renew', nodeId: offerId.slice(6) };
    return { act: 'buy' };
}

/** The author's offer, as the repository answers this node as a seller. */
export async function readOfferAsSeller(deps: Deps, repository: string, groupId: string): Promise<OfferView> {
    const out = await saleOffer(deps, repository, groupId);
    if (!out.ok) throw new CommerceError(out.code, out.status, out.message);
    const body = out.body as { ok?: boolean; data?: OfferView; error?: { code?: string; message?: string } };
    if (out.status >= 300 || !body?.data) {
        throw new CommerceError(body?.error?.code ?? 'OFFER_UNAVAILABLE', out.status >= 400 ? out.status : 502, body?.error?.message ?? `${repository} did not answer the offer of ${groupId}.`);
    }
    return body.data;
}

/**
 * The author's offer when it sells `act` now, or a refusal: a paused offer still renews, an ended one does
 * neither. Asked before any money moves, by a sale (priceSale) and by the automatic renewal (package-renewals.ts).
 */
export async function offerSoldNow(deps: Deps, repository: string, groupId: string, act: 'buy' | 'renew'): Promise<OfferView> {
    const offer = await readOfferAsSeller(deps, repository, groupId);
    if (offer.state === 'ended' || (act === 'buy' && offer.state !== 'on_sale') || !offer.terms) {
        throw new CommerceError('NOT_FOR_SALE', 409, `The author of ${groupId} does not sell it now.`);
    }
    return offer;
}

const days = (n: number): number => n * 86_400_000;

/** What one package line costs here, and who sells it: the checks every sale of a package passes. */
export interface PricedSale {
    entry: CatalogueEntry; offer: OfferView; line: ReturnType<typeof parsePackageLine>;
    unitPrice: number; currency: string; sellerGhii: string; psp: unknown;
}

/**
 * Price a package line for `buyer`: this node sells it now, the author sells it now, the operator
 * reviewed the version on sale (a renewal goes on), and a renewal charges the price `buyer` accepted.
 * The checkout's resolver and a place's purchase (package-place-purchase.ts) both price here.
 */
export async function priceSale(
    deps: Deps, repository: string, groupId: string, line: ReturnType<typeof parsePackageLine>, buyer: string, askedCurrency?: string,
): Promise<PricedSale> {
    const { storage, config } = deps;
    if (!repository || !groupId) throw new CommerceError('INVALID_ITEM', 400, 'A package line names agent (the repository node id) and app (the package group id).');
    const entry = await catalogueEntry(storage, repository, groupId);
    if (!entry || entry.state === 'ended' || (line.act === 'buy' && entry.state !== 'on_sale')) {
        throw new CommerceError('NOT_FOR_SALE', 404, `This node does not sell ${groupId} now.`);
    }
    const offer = await offerSoldNow(deps, repository, groupId, line.act);
    // The seller of record answers for what it sells: a new sale waits until the operator has
    // reviewed what the version on sale can do. A renewal goes on, as the buyer already has it.
    if (line.act === 'buy' && !reviewCurrent(entry, offer)) {
        throw new CommerceError('NEEDS_REVIEW', 409, `This node's operator has not reviewed what the version of ${groupId} on sale can do, so it is not sold now. Ask again later.`);
    }
    let unitPrice = 0;
    let currency = entry.price?.currency ?? entry.renewal?.currency ?? 'EUR';
    if (line.act === 'renew') {
        const sub = await subscriptionFor(storage, buyer, repository, groupId, line.nodeId);
        if (!sub?.renewal) throw new CommerceError('NO_RENEWAL', 404, `There is no renewal of ${groupId} for ${line.nodeId} on your account here.`);
        unitPrice = sub.renewal.amount;
        currency = sub.renewal.currency;
    } else if (offer.terms!.grant === 'payment') {
        if (!entry.price) throw new CommerceError('NOT_FOR_SALE', 409, `This node has not priced ${groupId}.`);
        unitPrice = entry.price.amount;
        currency = entry.price.currency;
    }
    // No currency, or the 'morsel' a 3.x client may still send, means the package's own currency.
    const asked = askedCurrency && askedCurrency !== 'morsel' ? askedCurrency : currency;
    if (asked !== currency) throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, `${groupId} is sold in ${currency}; open the checkout with currency ${currency}.`);
    if (!listPaymentHandlers().some(h => h.currencies.includes(currency))) {
        throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, `No payment handler on this node settles ${currency}.`);
    }
    const sellerGhii = `${entry.seller_of_record}@${config.nodeId}`;
    const psp = (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined;
    return { entry, offer, line, unitPrice, currency, sellerGhii, psp };
}

/** The `package` sellable: a package of a repository this node sells, priced from its catalogue. */
export function packageSellableResolver(peers: Map<string, PeerInfo>): SellableResolver {
    return {
        kind: 'package',
        async resolve(storage, config, ref, buyerOwner): Promise<Sellable> {
            const deps: Deps = { storage, config, peers };
            const repository = ref.agent ?? '';
            const groupId = ref.app ?? '';
            requireOneUnit(ref, 'A package is sold one at a time: open one line for each node it is for.');
            const starts = parsePackageLine(ref.offer_id).act === 'buy' || (ref.input as PackageLineInput | undefined)?.auto_renew === true;
            const off = starts ? featureOff(config, 'packages') : null;
            if (off) throw new CommerceError(off.code, off.status, off.message, off.details);
            const { entry, offer, line, unitPrice, sellerGhii, psp } = await priceSale(deps, repository, groupId, parsePackageLine(ref.offer_id), buyerOwner, ref.currency);
            return {
                kind: 'package', agentGaii: repository, agentName: groupId, offerId: ref.offer_id ?? 'buy',
                title: line.act === 'renew' ? `${saleTitle(entry, offer, groupId)}: updates renewed` : saleTitle(entry, offer, groupId),
                sellerOwner: entry.seller_of_record, sellerGhii, unitPrice, tollMorsels: 0, psp,
                async fulfill(ctx, { session, item, payment }) {
                    const input = (item.input ?? {}) as PackageLineInput;
                    const result = await carryOutSale(deps, {
                        entry, offer, line, buyer: session.buyerOwner, order: session.id, input,
                        // This line's own price: the session's total counts every line of the cart.
                        paid: { amount: item.unitPrice * item.quantity, currency: session.currency }, payment,
                        buyerIdentity: session.buyerIdentity, accounts: ctx.accounts,
                    });
                    return { result };
                },
            };
        },
    };
}

/**
 * Note a payment that bought or renewed `nodeId`'s grant for `buyer`, so a full refund of it ends that
 * grant and its automatic renewal, for an account's purchase as for a place's (package-place-refund.ts;
 * secaudit portion 28, F-271c5e6c35). After the grant, so it never throws: a failure is logged.
 */
async function notePaid(storage: Storage, trackingCode: string | undefined, entry: CatalogueEntry, nodeId: string | null, buyer: string, order: string): Promise<void> {
    if (!trackingCode) return;
    try {
        // A claim code names no node yet, so the note names the order (package-claims.ts endOrder).
        await notePlacePayment(storage, trackingCode, {
            repository: entry.repository, group_id: entry.group_id, buyer, ...(nodeId ? { node_id: nodeId } : { node_id: '', order }),
        });
    } catch (err) {
        logger.error('package-sale-checkout: a package payment was not noted, so a refund of it will not end the grant', {
            group: entry.group_id, node: nodeId, buyer, trackingCode, error: String(err),
        });
    }
}

/**
 * Carry a sale out on the repository: grant the node, ask for a claim code, file an approval request,
 * or move a renewal's date. Throws on a refusal there, which refunds a paid checkout.
 */
export async function carryOutSale(
    deps: Deps,
    args: {
        entry: CatalogueEntry; offer: OfferView; line: ReturnType<typeof parsePackageLine>; buyer: string; order: string;
        input: PackageLineInput; paid: { amount: number; currency: string }; approved?: boolean;
        /** Who completed the checkout: an agent's GAII is named on a subscription it turns automatic renewal on for. */
        buyerIdentity?: string;
        /**
         * The handler that collected, the card it kept when the buyer turned automatic renewal on, and
         * the payment's PSP reference: a sale for a node notes it, so a full refund of it ends what it
         * paid for (package-place-refund.ts).
         */
        payment?: { handler: string; saved?: { customer?: string; payment_method?: string }; trackingCode?: string };
        /** On a place's purchase: the person who paid, as the place named them, kept as `renews_by` with the card. */
        payer?: string;
        /** The payment's accounts: a renewal is kept only while the seller's account stands. */
        accounts?: PaymentAccounts;
    },
): Promise<Record<string, unknown>> {
    const { entry, offer, line, buyer, order, input } = args;
    const terms = offer.terms!;
    const record = {
        seller_of_record: { node_id: deps.config.nodeId, account: entry.seller_of_record },
        supplier: { repository: entry.repository, author: offer.author, group_id: entry.group_id, terms_id: terms.id },
        supplier_cost: line.act === 'renew' ? terms.updates.renewal : terms.price,
        paid: args.paid,
    };
    const fromRepository = (out: Awaited<ReturnType<typeof saleGrant>>, what: string): Record<string, unknown> => {
        if (!out.ok) throw new CommerceError(out.code, out.status, out.message);
        const body = out.body as { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
        if (out.status >= 300 || !body?.data) throw new CommerceError(body?.error?.code ?? 'SALE_REFUSED', 502, body?.error?.message ?? `${entry.repository} refused the ${what}.`);
        return body.data;
    };

    if (line.act === 'renew') {
        // One renewal of a node's updates at a time: of two paid at the same moment, each adds its period.
        // Both read the same date without it, and the later write lost a paid period.
        const lock = await holdNodeUpdates({ buyer, repository: entry.repository, group_id: entry.group_id, node_id: line.nodeId });
        if (!lock) throw new CommerceError('RENEWAL_BUSY', 503, 'Another renewal of this package is being made now. Try again in a moment.');
        try {
            const sub = await subscriptionFor(deps.storage, buyer, entry.repository, entry.group_id, line.nodeId);
            if (!sub?.renewal) throw new CommerceError('NO_RENEWAL', 404, 'There is no renewal to move.');
            const from = Math.max(Date.now(), sub.updates_until ? Date.parse(sub.updates_until) : Date.now());
            const until = new Date(from + days(sub.renewal.period_days)).toISOString();
            const data = fromRepository(await saleGrant(deps, entry.repository, entry.group_id, line.nodeId, { updates_until: until, note: `renewed, order ${order}` }), 'renewal');
            // A renewal by hand with automatic renewal asked, paid on a handler that kept the card: the card
            // is kept now and renews the periods after this one, as setAutoRenew's refusal tells the buyer.
            const saved = input.auto_renew === true ? args.payment?.saved : undefined;
            // On the stored subscription, so automatic renewal turned off while the repository answered stays off.
            // The automatic renewal's claim, wait and unanswered charge named the period that is renewed now.
            const move = () => changeSubscription(deps.storage, sub, cur => {
                const next: Subscription = { ...cur, updates_until: until, last_order: order };
                delete next.renewing;
                delete next.renewal_waits;
                delete next.pending_renewal;
                if (saved && args.payment) {
                    next.auto_renew = true;
                    next.payment = { handler: args.payment.handler, ...saved };
                    delete next.auto_renew_by; delete next.auto_renew_at;
                    if (args.buyerIdentity && isValidGAII(args.buyerIdentity)) { next.auto_renew_by = args.buyerIdentity; next.auto_renew_at = new Date().toISOString(); }
                    if (args.payer) next.renews_by = args.payer; else delete next.renews_by;
                }
                return next;
            });
            const moved = await (args.accounts ? args.accounts.claim([`${entry.seller_of_record}@${deps.config.nodeId}`], move) : move());
            if (!moved || moved === 'gone') {
                // The buyer's or the seller's account was erased while the repository answered: the payment goes
                // back, and the date with it. A date that stays moved gives the node more updates and nobody pays for them.
                await saleGrant(deps, entry.repository, entry.group_id, line.nodeId, { updates_until: sub.updates_until, note: `order ${order} was not completed` })
                    .then(out => { if (!out.ok || out.status >= 300) logger.warn('package-sale-checkout: the date of a renewal that was not completed was not moved back', { group: entry.group_id, node: line.nodeId }); });
                if (moved === 'gone') throw new AccountGoneError();
                throw new CommerceError('NO_RENEWAL', 404, 'There is no renewal to move.');
            }
            await notePaid(deps.storage, args.payment?.trackingCode, entry, line.nodeId, buyer, order);
            return { ...record, renewed: true, updates_until: until, entitlement: data.entitlement, ...(saved ? { auto_renew: true } : {}) };
        } finally {
            await lock.release();
        }
    }

    if (terms.grant === 'approval' && !args.approved) {
        const req = await putRequest(deps.storage, {
            buyer, repository: entry.repository, group_id: entry.group_id, order, state: 'waiting',
            ...(input.node ? { node: input.node } : {}),
        });
        return { ...record, request_id: req.id, status: 'awaiting_seller', next_step: 'The seller approves or refuses this request; you are told when it is decided.' };
    }

    const until = new Date(Date.now() + days(terms.updates.included_days)).toISOString();
    let granted: Record<string, unknown>;
    let nodeId: string | null = null;
    if (input.node?.node_id) {
        nodeId = input.node.node_id;
        // A node another buyer on this node holds is theirs: the repository cannot tell our buyers
        // apart, so this is the one place that can refuse (secaudit 2026-10, PKG-2). A throw here
        // refunds the payment.
        // The holder is claimed before the grant, on the record's version, so of two sales naming one
        // node at the same moment only one reaches the repository.
        const held = await claimNodeHolder(deps.storage, entry.repository, entry.group_id, nodeId, buyer);
        if (held.holder !== buyer) {
            throw new CommerceError('NODE_HELD', 409, `${nodeId} already holds this package through another buyer. Buy for a node of your own, or without a node for a claim code.`);
        }
        let data: Record<string, unknown>;
        try {
            data = fromRepository(await saleGrant(deps, entry.repository, entry.group_id, nodeId, {
                node: { url: input.node.url, public_key: input.node.public_key },
                updates_until: until, channel: terms.channel, terms_id: terms.id, note: `order ${order}`,
            }), 'grant');
        } catch (err) {
            if (held.claimed) await releaseNodeHolder(deps.storage, entry.repository, entry.group_id, nodeId, buyer);
            throw err;
        }
        granted = { entitlement: data.entitlement, peer_registered: data.peer_registered, peer_pending: data.peer_pending };
    } else {
        const data = fromRepository(await saleClaim(deps, entry.repository, entry.group_id, {
            updates_until: until, channel: terms.channel, terms_id: terms.id, note: `order ${order}`,
        }), 'claim');
        granted = { claim_code: data.claim_code, claim_expires_at: data.expires_at, redeem_with: 'aimeat_package_claim on the node that is to receive the package' };
    }
    // The renewal the buyer accepts now: the seller's own renewal price, kept for every renewal after.
    // Automatic renewal holds only when the handler kept the card; otherwise the buyer renews by hand.
    let autoRenew: boolean | undefined;
    if (entry.renewal && nodeId) {
        const now = new Date().toISOString();
        const saved = args.payment?.saved;
        autoRenew = input.auto_renew === true && !!saved;
        const sub: Subscription = {
            repository: entry.repository, group_id: entry.group_id, node_id: nodeId, buyer,
            terms_id: terms.id, renewal: entry.renewal, updates_until: until, auto_renew: autoRenew,
            // An agent that bought with automatic renewal is named: each renewal is its purchase (A6).
            ...(autoRenew && args.buyerIdentity && isValidGAII(args.buyerIdentity) ? { auto_renew_by: args.buyerIdentity, auto_renew_at: now } : {}),
            ...(saved && args.payment ? { payment: { handler: args.payment.handler, ...saved } } : {}),
            ...(input.node?.public_key ? { node_key: input.node.public_key } : {}),
            ...(autoRenew && args.payer ? { renews_by: args.payer } : {}),
            last_order: order, createdAt: now, updatedAt: now,
        };
        await putSubscription(deps.storage, sub);
    }
    await notePaid(deps.storage, args.payment?.trackingCode, entry, nodeId, buyer, order);
    return {
        ...record, updates_until: until, ...granted,
        ...(autoRenew !== undefined ? { auto_renew: autoRenew } : {}),
        ...(input.auto_renew === true && autoRenew === false ? { auto_renew_note: 'This payment method cannot be kept for later charges, so you renew by hand.' } : {}),
    };
}

/**
 * What a buyer signed in on this node would buy: this node's price and renewal, the author's terms
 * read for the buyer node to node, and the checkout line to open. The buyer never fetches the offer
 * from the repository themselves (Jouni, 2026-10-01). GET /v1/package-sales/offer and
 * aimeat_package_buy action offer.
 */
export async function buyerOfferView(
    deps: Deps, repository: string, groupId: string,
): Promise<{ ok: true; view: Record<string, unknown> } | { ok: false; status: number; code: string; message: string }> {
    const entry = await catalogueEntry(deps.storage, repository, groupId);
    if (!entry || entry.state === 'ended') return { ok: false, status: 404, code: 'NOT_FOR_SALE', message: `This node does not sell ${groupId}.` };
    try {
        const offer = await readOfferAsSeller(deps, repository, groupId);
        const t = offer.terms as (OfferTermsView & { licence?: unknown; tax?: unknown; support?: unknown }) | null;
        return {
            ok: true,
            view: {
                repository, group_id: groupId, title: saleTitle(entry, offer, groupId),
                state: entry.state === 'on_sale' && offer.state === 'on_sale' ? (reviewCurrent(entry, offer) ? 'on_sale' : 'needs_review') : 'paused',
                grant: t?.grant ?? null, price: t?.grant === 'payment' ? entry.price : null, renewal: entry.renewal,
                updates_included_days: t?.updates.included_days ?? null, channel: t?.channel ?? null,
                licence: t?.licence ?? null, tax: t?.tax ?? null, support: t?.support ?? null, author: offer.author,
                seller_of_record: { node_id: deps.config.nodeId, account: entry.seller_of_record },
                buy: { kind: 'package', agent: repository, app: groupId, offer_id: 'buy', currency: entry.price?.currency ?? entry.renewal?.currency ?? 'EUR' },
            },
        };
    } catch (err) {
        const e = err as { code?: string; status?: number; message?: string };
        return { ok: false, status: e.status ?? 502, code: e.code ?? 'OFFER_UNAVAILABLE', message: e.message ?? String(err) };
    }
}

/**
 * The seller of record decides a sale the author's offer grants on approval: approving carries it out
 * as a paid order is carried out (a grant, or a claim code); refusing ends it. The buyer is told.
 */
export async function decideSaleRequest(
    deps: Deps, id: string, decision: unknown,
): Promise<{ ok: true; request: SaleRequest } | { ok: false; status: number; code: string; message: string }> {
    if (decision !== 'approve' && decision !== 'refuse') return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'decision is "approve" or "refuse".' };
    const req = (await readRequests(deps.storage)).find(r => r.id === id);
    if (!req) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such request waits here.' };
    if (req.state !== 'waiting') return { ok: false, status: 409, code: 'ALREADY_DECIDED', message: `This request was ${req.state} already.` };
    const buyerGhii = `${req.buyer}@${deps.config.nodeId}`;
    // The decision is claimed on the record's version before anything is granted: of two decisions
    // at the same moment, the second is ALREADY_DECIDED and grants nothing.
    const claimed = await claimRequest(deps.storage, id, decision === 'approve' ? 'approved' : 'refused');
    if (!claimed) return { ok: false, status: 409, code: 'ALREADY_DECIDED', message: 'This request was decided already.' };
    if (decision === 'refuse') {
        await notify(deps.storage, buyerGhii, {
            type: 'package_sale_request_decided', title: `Your request for ${req.group_id} was not approved`,
            body: 'The seller did not approve this request. Nothing was installed or charged.',
            link: packageLink(req.group_id), i18n: { key: 'package_sale_request_refused', vars: { name: req.group_id } },
        });
        return { ok: true, request: claimed };
    }
    const entry = await catalogueEntry(deps.storage, req.repository, req.group_id);
    if (!entry) {
        await putRequest(deps.storage, req);
        return { ok: false, status: 409, code: 'NOT_FOR_SALE', message: 'This node does not sell the package any more.' };
    }
    let outcome: Record<string, unknown>;
    try {
        const offer = await readOfferAsSeller(deps, req.repository, req.group_id);
        outcome = await carryOutSale(deps, {
            entry, offer, line: { act: 'buy' }, buyer: req.buyer, order: req.order,
            input: req.node ? { node: req.node } : {}, paid: { amount: 0, currency: entry.price?.currency ?? 'EUR' }, approved: true,
        });
    } catch (err) {
        await putRequest(deps.storage, req);
        const e = err as { code?: string; status?: number; message?: string };
        return { ok: false, status: e.status ?? 502, code: e.code ?? 'SALE_REFUSED', message: e.message ?? String(err) };
    }
    const done = await putRequest(deps.storage, { ...req, state: 'approved', outcome });
    await notify(deps.storage, buyerGhii, {
        type: 'package_sale_request_decided', title: `Your request for ${req.group_id} was approved`,
        body: outcome.claim_code ? 'The seller approved it. Your claim code is in the request: redeem it on the node that is to receive the package.' : 'The seller approved it, and your node can now take the package.',
        link: packageLink(req.group_id), i18n: { key: 'package_sale_request_approved', vars: { name: req.group_id } },
    });
    return { ok: true, request: done };
}

/**
 * The operator reviews what the version on sale can do, read from the repository with this node's
 * key, and records it: new sales open while the repository's capability hash stays the reviewed one.
 * The answer carries the capabilities, so the operator's AI can say what was approved.
 */
export async function reviewSale(
    deps: Deps, reviewer: string, repository: string, groupId: string,
): Promise<{ ok: true; entry: CatalogueEntry; latest: NonNullable<OfferView['latest']> } | { ok: false; status: number; code: string; message: string }> {
    let offer: OfferView;
    try {
        offer = await readOfferAsSeller(deps, repository, groupId);
    } catch (err) {
        const e = err as { code?: string; status?: number; message?: string };
        return { ok: false, status: e.status ?? 502, code: e.code ?? 'OFFER_UNAVAILABLE', message: e.message ?? String(err) };
    }
    if (!offer.latest) return { ok: false, status: 409, code: 'NOTHING_PUBLISHED', message: `${groupId} has no published version to review.` };
    const out = await recordReview(deps.storage, repository, groupId, {
        version: offer.latest.version, capabilities_hash: offer.latest.hash, at: new Date().toISOString(), by: reviewer,
    });
    return out.ok ? { ok: true, entry: out.entry, latest: offer.latest } : out;
}
