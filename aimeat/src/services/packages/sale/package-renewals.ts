/**
 * @file src/services/packages/sale/package-renewals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Automatic renewal of a package's update service, on the selling node
 *   (https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e, section 3, "Renewal: the date is the clock"; Jouni's ruling of
 *   2026-10-02 on open question 4).
 *
 *   THE DATE IS THE ONE CLOCK. The repository's `updates_until` ends the updates by itself; nothing
 *   here has to stop anything. This job only moves the date forward for a buyer who turned automatic
 *   renewal on: three days before it, it charges the card kept at the first payment (on the seller of
 *   record's own payment account; this node holds only the PSP's reference ids), at the renewal price
 *   the buyer accepted, and then grants the next period on the repository by the signed seller request.
 *
 *   ONCE PER PERIOD. The charge's reference names the buyer, the package, the node and the date being
 *   renewed, and the subscription records it as its last order, so a second run in the same period
 *   charges nothing.
 *
 *   WHEN IT FAILS. A declined card, or a bank that wants the buyer to confirm, is recorded and the owner
 *   is told once per period, with a link to renew by hand; the job tries again the next day until the
 *   date. When the date passes unpaid, the updates stop and the install keeps working. A charge that
 *   succeeds and a grant the repository then refuses is refunded.
 *
 *   AN AGENT'S RENEWAL IS ITS PURCHASE. When an agent turned automatic renewal on (`auto_renew_by`),
 *   each renewal is held to the daily purchase limit its owner set for it, reserved right before the
 *   charge and given back when the charge fails or the payment is refunded, as a checkout does
 *   (commerce/agent-purchase-limit.ts). Without this, an agent with a limit could commit its owner to
 *   charges past it (secaudit 2026-10 follow-up, A6).
 *
 *   NO STRIPE SUBSCRIPTION. With one, Stripe would keep a second clock that this node would have to
 *   follow through Stripe's events; the node decides when to charge.
 * @structure AUTO_RENEW_DAYS_BEFORE · runAutoRenewals()
 * @version-history
 *   2026-12-17 — A charged renewal the repository refused is refunded through refundCollected; one that did
 *     not go back is kept as an undelivered payment and its period is not charged again, and the agent's
 *     count comes back when the money did (F-d8e286ec4f). Every renewal's charge is noted, an account's too,
 *     so a full refund of it ends the grant and the renewal (F-271c5e6c35). A renewal reads the stored
 *     subscription again right before the charge, so automatic renewal turned off after the run read its
 *     list is not charged (coherence C3) (secaudit portion 28).
 *   2026-12-12 — A place's automatic renewal notes its charge (package-place-refund.ts), so a full refund of it
 *     ends the place's grant and its automatic renewal.
 *   2026-12-11 — A subscription a place holds (package-place-purchase.ts) renews the same and sends no
 *     notice: the place has no account here, and its own Get apps says when the updates end.
 *   2026-11-10 — The renewal notices open the package (packageLink) (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v1.1.0 — 2026-10-06 — A renewal an agent turned on is held to that agent's daily purchase limit
 *     (secaudit 2026-10 follow-up, A6).
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { getPaymentHandler } from '../../../commerce/payment-handlers.js';
import { bookSessionlessSale } from '../../../commerce/session-service.js';
import { allSubscriptions, catalogueEntry, putSubscription, subscriptionFor, type Subscription } from './package-sale-catalogue.js';
import { readOfferAsSeller, carryOutSale } from './package-sale-checkout.js';
import { notify } from '../../notify.js';
import { packageLink } from '../../notifications/links.js';
import { reserveAgentPurchase, releaseAgentPurchase } from '../../../commerce/agent-purchase-limit.js';
import { agentSessionCaller } from '../../caller-context.js';
import { CommerceError } from '../../../commerce/errors.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import { refundCollected, recordUndeliveredPayment } from '../../../commerce/undelivered-payment.js';
import type { CheckoutSessionRecord, PaymentHandler } from '../../../commerce/types.js';

/** How many days before the end of updates an automatic renewal is charged. */
export const AUTO_RENEW_DAYS_BEFORE = 3;

type Deps = { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> };

export interface RenewalOutcome { buyer: string; group_id: string; node_id: string; result: 'renewed' | 'failed' | 'skipped'; detail?: string }

/** A subscription a place holds (package-place-purchase.ts placeBuyer): no account here to notify. */
const placeBuyerOf = (s: Subscription): boolean => s.buyer.startsWith('place.');

const referenceOf = (s: Subscription): string => `renew:${s.buyer}:${s.group_id}:${s.node_id}:${s.updates_until}`;

/** Charge and renew every subscription whose automatic renewal is due. Never throws. */
export async function runAutoRenewals(deps: Deps, now = Date.now()): Promise<RenewalOutcome[]> {
    const out: RenewalOutcome[] = [];
    for (const sub of await allSubscriptions(deps.storage)) {
        if (!sub.auto_renew || !sub.renewal || !sub.payment?.payment_method || !sub.updates_until) continue;
        const until = Date.parse(sub.updates_until);
        // Past the date it has lapsed by itself; more than three days away it is not due.
        if (!Number.isFinite(until) || until <= now || until - now > AUTO_RENEW_DAYS_BEFORE * 86_400_000) continue;
        const base = { buyer: sub.buyer, group_id: sub.group_id, node_id: sub.node_id };
        const reference = referenceOf(sub);
        if (sub.last_order === reference) { out.push({ ...base, result: 'skipped', detail: 'already renewed for this period' }); continue; }
        try {
            out.push({ ...base, ...await renewOne(deps, sub, reference) });
        } catch (err) {
            logger.warn('package-renewals: one renewal failed, continuing', { ...base, error: String(err) });
            out.push({ ...base, result: 'failed', detail: String(err) });
        }
    }
    return out;
}

/**
 * A charged renewal the repository refused: the charge goes back through refundCollected, which never
 * throws, and the agent's count is given back when the money came back. A charge that did not go back
 * is kept as an undelivered payment under the seller, and the period is marked renewed-for so no later
 * run charges it again while the seller holds the money.
 */
async function refusedRenewal(
    ctx: { storage: Storage; config: AimeatConfig },
    r: {
        sub: Subscription; reference: string; trackingCode: string; handler: PaymentHandler; seller: { ghii: string; owner: string; psp: unknown };
        amount: number; currency: string; title: string;
        spend: Parameters<typeof releaseAgentPurchase>[1]; agent: Parameters<typeof releaseAgentPurchase>[2];
    },
    err: unknown,
): Promise<void> {
    const { storage, config } = ctx;
    const buyerGhii = `${r.sub.buyer}@${config.nodeId}`;
    const reason = err instanceof Error ? err.message : String(err);
    const refund = await refundCollected(ctx, r.handler, { buyerGhii, amount: r.amount, trackingCode: r.trackingCode, seller: r.seller });
    const returned = refund.outcome === 'refunded' || refund.outcome === 'nothing_captured';
    if (returned) {
        await releaseAgentPurchase(storage, r.spend, r.agent)
            .catch(e => logger.warn('package-renewals: could not give back an agent\'s purchase count', { reference: r.reference, error: String(e) }));
        return;
    }
    await recordUndeliveredPayment(ctx, {
        session: {
            id: r.reference, buyerGhii, sellerGhii: r.seller.ghii, total: r.amount, currency: r.currency,
            items: [{ title: `Renewal of ${r.title}` }],
        } as unknown as CheckoutSessionRecord,
        trackingCode: r.trackingCode, rail: r.handler.id, refund, reason: `The repository refused the renewed period: ${reason}`,
    });
    const at = new Date().toISOString();
    await putSubscription(storage, {
        ...r.sub, last_order: r.reference,
        last_failure: { at, reason: `[${r.sub.updates_until}] The renewal was charged, the repository refused the period, and the charge was not returned (${refund.outcome}).` },
        updatedAt: at,
    }).catch(e => logger.error('package-renewals: the refused renewal was not marked on its subscription', { reference: r.reference, error: String(e) }));
}

async function renewOne(deps: Deps, listed: Subscription, reference: string): Promise<Pick<RenewalOutcome, 'result' | 'detail'>> {
    const { storage, config } = deps;
    // The stored subscription, read again right before the charge: the run read its list at the start,
    // and a buyer who turned automatic renewal off, or renewed by hand, since then is not charged, as
    // the extension subscriptions' claim does (commerce/subscriptions.ts; secaudit portion 28, coherence C3).
    const sub = await subscriptionFor(storage, listed.buyer, listed.repository, listed.group_id, listed.node_id);
    if (!sub || !sub.auto_renew || !sub.renewal || !sub.payment?.payment_method || sub.updates_until !== listed.updates_until || sub.last_order === reference) {
        return { result: 'skipped', detail: 'automatic renewal was turned off, or the period renewed, after this run began' };
    }
    const buyerGhii = `${sub.buyer}@${config.nodeId}`;
    const entry = await catalogueEntry(storage, sub.repository, sub.group_id);
    if (!entry || entry.state === 'ended') return { result: 'skipped', detail: 'this server no longer sells it' };
    const handler = getPaymentHandler(sub.payment!.handler);
    if (!handler?.chargeSaved) return { result: 'skipped', detail: `handler ${sub.payment!.handler} cannot charge a kept card` };
    const sellerGhii = `${entry.seller_of_record}@${config.nodeId}`;
    const seller = { ghii: sellerGhii, owner: entry.seller_of_record, psp: (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined };
    const amount = sub.renewal!.amount;
    const currency = sub.renewal!.currency;
    // An agent turned automatic renewal on: each renewal is that agent's purchase, held to the daily
    // limit its owner set, checked and counted in one step right before the charge, as a checkout
    // does (commerce/agent-purchase-limit.ts; secaudit 2026-10 follow-up, A6).
    const spend = { buyerGhii, currency, total: amount };
    // The agent as a caller (services/caller-context.ts): no session is open, so it holds no scopes,
    // and the limit asks only who it is.
    const agent = sub.auto_renew_by ? agentSessionCaller(sub.auto_renew_by, '', [], config.nodeId, storage).auth : null;

    let trackingCode: string;
    try {
        const refusal = await reserveAgentPurchase(storage, config, spend, agent);
        if (refusal) throw refusal;
        try {
            trackingCode = (await handler.chargeSaved({ config, storage }, { amount, currency, reference, saved: sub.payment!, seller })).trackingCode;
        } catch (err) {
            await releaseAgentPurchase(storage, spend, agent);
            throw err;
        }
    } catch (err) {
        const reason = err instanceof CommerceError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err);
        const told = sub.last_failure && sub.last_failure.reason.startsWith(`[${sub.updates_until}]`);
        await putSubscription(storage, { ...sub, last_failure: { at: new Date().toISOString(), reason: `[${sub.updates_until}] ${reason}` }, updatedAt: new Date().toISOString() });
        // A place has no account here to tell (package-place-purchase.ts): its own Get apps says when the updates end.
        if (!told && !placeBuyerOf(sub)) {
            const overLimit = err instanceof CommerceError && err.code.startsWith('PURCHASE_LIMIT_');
            const date = sub.updates_until!.slice(0, 10);
            await notify(storage, buyerGhii, {
                type: 'package_renewal_failed',
                title: `The automatic renewal of ${entry.title ?? sub.group_id} did not go through`,
                body: overLimit
                    ? `The agent that turned automatic renewal on may not spend this today (${reason}). The card was not charged. The updates end on ${date} unless you renew by hand or raise the agent's limit; this server tries again each day until then.`
                    : `The card could not be charged (${reason}). The updates end on ${date} unless you renew by hand; this server tries again each day until then.`,
                link: packageLink(sub.group_id),
                i18n: { key: overLimit ? 'package_renewal_agent_limit' : 'package_renewal_failed', vars: { name: entry.title ?? sub.group_id, date } },
            });
            emitChange('notifications', buyerGhii);
        }
        return { result: 'failed', detail: reason };
    }

    try {
        const offer = await readOfferAsSeller(deps, sub.repository, sub.group_id);
        // The charge's reference goes with it, so a full refund of this charge ends the grant and the
        // automatic renewal, for an account as for a place (package-place-refund.ts).
        await carryOutSale(deps, {
            entry, offer, line: { act: 'renew', nodeId: sub.node_id }, buyer: sub.buyer, order: reference,
            input: {}, paid: { amount, currency }, payment: { handler: handler.id, trackingCode },
        });
    } catch (err) {
        // The money moved and the repository refused the period: give it back through the shared refund,
        // and the agent's count with it; a payment that did not go back is kept for the seller and the
        // operator, as every other sale here does (commerce/undelivered-payment.ts; secaudit portion 28,
        // F-d8e286ec4f).
        await refusedRenewal({ storage, config }, { sub, reference, trackingCode, handler, seller, amount, currency, spend, agent, title: entry.title ?? sub.group_id }, err);
        throw err;
    }
    await bookSessionlessSale(storage, config, {
        gross: amount, currency, sellerGhii, buyerRef: buyerGhii,
        ext: `package:${sub.group_id}`, action: 'renewal', trackingCode, handler: handler.id, reference,
    });
    if (placeBuyerOf(sub)) return { result: 'renewed' };
    await notify(storage, buyerGhii, {
        type: 'package_renewed',
        title: `${entry.title ?? sub.group_id} was renewed`,
        body: `Your card was charged ${(amount / 1_000_000).toFixed(2)} ${currency}, and the updates go on for another ${sub.renewal!.period_days} days.`,
        link: packageLink(sub.group_id),
        i18n: { key: 'package_renewed', vars: { name: entry.title ?? sub.group_id, amount: `${(amount / 1_000_000).toFixed(2)} ${currency}`, days: String(sub.renewal!.period_days) } },
    });
    emitChange('notifications', buyerGhii);
    return { result: 'renewed' };
}
