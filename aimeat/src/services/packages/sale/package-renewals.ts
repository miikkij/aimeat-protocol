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
 *   charges nothing. The period is claimed on the stored subscription before the charge (`renewing`),
 *   so two runs at the same moment renew it once.
 *
 *   THE REPOSITORY IS ASKED FIRST. The card is charged only when the repository answers that the author still
 *   sells the renewal (offerSoldNow, the check a renewal by hand passes). When it does not, nothing is
 *   charged, the buyer is told once per period, and the job asks again the next day until the date. A charge
 *   an earlier run may have made is asked about first, whatever the repository answers.
 *
 *   WHEN IT FAILS. A declined card, or a bank that wants the buyer to confirm, is recorded and the owner
 *   is told once per period, with a link to renew by hand; the job tries again the next day until the
 *   date. When the date passes unpaid, the updates stop and the install keeps working. A charge that
 *   succeeds and a grant the repository then refuses is refunded.
 *
 *   WHEN IT CANNOT BE MADE NOW. A renewal waits while the seller's or the buyer's account is deactivated,
 *   and one the provider did not answer about is asked about again, both as an extension's subscription
 *   does (commerce/renewal-charge.ts). The updates run to their own date meanwhile.
 *
 *   AN AGENT'S RENEWAL IS ITS PURCHASE. When an agent turned automatic renewal on (`auto_renew_by`),
 *   each renewal is held to the daily purchase limit its owner set for it, reserved right before the
 *   charge and given back when the charge fails or the payment is refunded, as a checkout does
 *   (commerce/agent-purchase-limit.ts). Without this, an agent with a limit could commit its owner to
 *   charges past it (secaudit 2026-10 follow-up, A6).
 *
 *   NO STRIPE SUBSCRIPTION. With one, Stripe would keep a second clock that this node would have to
 *   follow through Stripe's events; the node decides when to charge.
 * @structure runAutoRenewals()
 * @version-history
 *   2026-12-27 — The repository is asked before the card is charged. One that had packages turned off was asked
 *     after it, so the card was charged and refunded each day until the date.
 *   2026-12-26 — The bookings of a renewal are written only while the seller's account stands (security review
 *     portion U3).
 *   2026-12-25 — A renewal charged while the seller's account was erased is not carried out: its charge goes
 *     back, or the operator is told, and nothing is booked under the erased name.
 *   2026-12-23 — A charge is noted before it is asked for (commerce/renewal-notes.ts), so one a stopped process left
 *     behind goes back when the renewal does not come any more, and the date at the repository with it
 *     (security review portion 36).
 *   2026-12-23 — A renewal a stopped process left behind is asked about after the date too; a purchase that ended,
 *     or an account that was erased, while the card was being charged has its charge returned and is told so,
 *     or named nowhere (security review portion 36).
 *   2026-12-22 — The charge and the agent's limit are the shared step of both renewal jobs
 *     (commerce/renewal-charge.ts): a renewal waits for a deactivated account, and one with an unknown
 *     outcome is asked about again. The period is claimed before the charge, a failure is written on the
 *     stored subscription, the buyer hears of a renewal that was refunded or not returned, and the seller of
 *     each renewal (security review portion 34, F-902f326320, F-c64d9ed2c1, coherence C10).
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
import { CommerceError } from '../../../commerce/errors.js';
import { bookSessionlessSale } from '../../../commerce/session-service.js';
import { takeBackEarlierRefund } from '../../../commerce/sale-refund-books.js';
import { allSubscriptions, catalogueEntry, changeSubscription, holdNodeUpdates, nodeHolder, subscriptionFor, type Subscription } from './package-sale-catalogue.js';
import { saleGrant } from './package-sale-client.js';
import { readOfferAsSeller, offerSoldNow, carryOutSale, type OfferView } from './package-sale-checkout.js';
import { notify, type NotifyInput } from '../../notify.js';
import { packageLink } from '../../notifications/links.js';
import { releaseAgentPurchase } from '../../../commerce/agent-purchase-limit.js';
import { buyerAccountOf, chargeRenewal, closedAccountOf, renewalDue, tellSellerOfRenewal, unnotedClaim, type RenewalClaim } from '../../../commerce/renewal-charge.js';
import { dropRenewalNote, readRenewalNote } from '../../../commerce/renewal-notes.js';
import { settleLeftRenewals, type LeftRenewalHooks } from '../../../commerce/renewal-left-charges.js';
import { placePaymentNoted } from './package-place-refund.js';
import { formatMoneyMajor } from '../../../commerce/money.js';
import { agentSessionCaller } from '../../caller-context.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import { UNCHANGED } from '../../record-cas.js';
import { refundCollected, recordUndeliveredPayment } from '../../../commerce/undelivered-payment.js';
import { paymentAccounts } from '../../../commerce/payment-accounts.js';
import { AccountGoneError } from '../../account/late-write.js';
import type { CheckoutSessionRecord, PaymentContext, PaymentHandler } from '../../../commerce/types.js';

type Deps = { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> };

export interface RenewalOutcome { buyer: string; group_id: string; node_id: string; result: 'renewed' | 'failed' | 'skipped'; detail?: string }

/** A subscription a place holds (package-place-purchase.ts placeBuyer): no account here to notify. */
const placeBuyerOf = (s: Subscription): boolean => s.buyer.startsWith('place.');

const referenceOf = (s: Subscription): string => `renew:${s.buyer}:${s.group_id}:${s.node_id}:${s.updates_until}`;

/**
 * How long a renewal's claim on its period holds, as an extension subscription's does
 * (commerce/subscriptions.ts): a run whose process ended during the charge leaves the claim behind, and
 * after this the same charge may be asked for again.
 */
const CLAIM_HOLD_MS = 60 * 60_000;

/** Charge and renew every subscription whose automatic renewal is due. Never throws. */
export async function runAutoRenewals(deps: Deps, now = Date.now()): Promise<RenewalOutcome[]> {
    const out: RenewalOutcome[] = [];
    const began = Date.now();
    for (const sub of await allSubscriptions(deps.storage)) {
        if (!renewalPossible(sub, now)) continue;
        const reference = referenceOf(sub);
        const base = { buyer: sub.buyer, group_id: sub.group_id, node_id: sub.node_id };
        if (sub.last_order === reference) { out.push({ ...base, result: 'skipped', detail: 'already renewed for this period' }); continue; }
        try {
            out.push({ ...base, ...await renewOne(deps, sub, reference, now + Date.now() - began) });
        } catch (err) {
            logger.warn('package-renewals: one renewal failed, continuing', { ...base, error: String(err) });
            out.push({ ...base, result: 'failed', detail: String(err) });
        }
    }
    // A charge a stopped run left behind, whose renewal does not come any more, goes back to the buyer.
    await settleLeftRenewals({ storage: deps.storage, config: deps.config }, 'package', leftRenewals(deps), now + Date.now() - began);
    return out;
}

/** Whether the automatic renewal is to be made at `now`: from three days before the date; past it only while a wait, an unanswered charge or a stopped run keeps it due. */
function renewalPossible(sub: Subscription, now: number): boolean {
    return sub.auto_renew && !!sub.renewal && !!sub.payment?.payment_method && !!sub.updates_until && renewalDue({
        until: Date.parse(sub.updates_until), now, period: sub.updates_until, reference: referenceOf(sub), wait: sub.renewal_waits, pending: sub.pending_renewal, claim: sub.renewing,
    });
}

/** What commerce/renewal-left-charges.ts asks this job about a charge that was left behind. */
function leftRenewals(deps: Deps): LeftRenewalHooks {
    const { storage } = deps;
    type Of = Pick<Subscription, 'buyer' | 'repository' | 'group_id' | 'node_id'>;
    const stored = (of: Of) => subscriptionFor(storage, of.buyer, of.repository, of.group_id, of.node_id);
    return {
        async stillDue(note, now) {
            const sub = await stored(note.of as unknown as Of);
            if (!sub || referenceOf(sub) !== note.reference || sub.last_order === note.reference || !renewalPossible(sub, now)) return false;
            const entry = await catalogueEntry(storage, sub.repository, sub.group_id);
            return !!entry && entry.state !== 'ended' && !(await closedAccountOf(storage, { ...(note.place ? {} : { buyer: note.buyer_ghii }), sellerGhii: note.seller_ghii }));
        },
        async given(note, trackingCode) {
            return (await stored(note.of as unknown as Of))?.last_order === note.reference || placePaymentNoted(storage, trackingCode);
        },
        async closed(note) {
            await changeSubscription(storage, note.of as unknown as Of, cur => {
                if (cur.pending_renewal?.reference !== note.reference && cur.renewing?.reference !== note.reference) return UNCHANGED;
                const next = withoutPending(cur);
                delete next.renewing;
                return next;
            });
        },
        async returned(note, erased) {
            // The repository may have moved the date before the server stopped. A date that stays moved gives
            // the node more updates and nobody pays for them. The date that is right is the one of whoever
            // holds the node now.
            const of = note.of as unknown as Of;
            const holderNow = () => nodeHolder(storage, of.repository, of.group_id, of.node_id);
            const sendDateOf = async (buyer: string, held: boolean): Promise<'sent' | 'none' | 'failed'> => {
                const lock = await holdNodeUpdates({ ...of, buyer });
                if (!lock) return 'failed';
                try {
                    let until = (await stored({ ...of, buyer }))?.updates_until ?? null;
                    // No subscription: a refund ended the purchase and its grant, or the account was erased. After an
                    // erasure the grant stays, until the date that was paid for.
                    const paid = `renew:${of.buyer}:${of.group_id}:${of.node_id}:`;
                    if (!until && !held && erased && note.reference.startsWith(paid) && !(await readRenewalNote(storage, 'package', note.reference))?.ended) until = note.reference.slice(paid.length);
                    if (!until) return 'none';
                    const out = await saleGrant(deps, of.repository, of.group_id, of.node_id, { updates_until: until, note: 'a renewal was not completed' });
                    if (out.ok && out.status < 300) return 'sent';
                    logger.warn('package-renewals: the date of a renewal that was not completed was not moved back', { group: of.group_id, node: of.node_id, status: out.status });
                    return 'failed';
                } finally {
                    await lock.release();
                }
            };
            const holder = await holderNow();
            const first = await sendDateOf(holder ?? of.buyer, !!holder);
            if (first !== 'sent' || holder) return first !== 'failed';
            // Nobody held the node: a buyer who took it while the date was on its way has it sent again.
            const next = await holderNow();
            return !next || await sendDateOf(next, true) === 'sent';
        },
        notReturned: (note, reference): NotifyInput => {
            const { key, ...n } = notReturnedNotice(note.title, reference);
            return { type: n.type, title: n.title, body: n.body, link: packageLink(note.of.group_id!), i18n: { key, vars: n.vars } };
        },
        link: note => packageLink(note.of.group_id!),
    };
}

/**
 * Claim the period of `listed` on the stored subscription before its card is charged. The run read its
 * list at the start: a buyer who turned automatic renewal off, or renewed by hand, since then is not
 * charged, as the extension subscriptions' claim does (commerce/subscriptions.ts; secaudit portion 28,
 * coherence C3). `again`: the claim of an earlier run on this same renewal, from before charges were noted,
 * that never said how it went (commerce/renewal-charge.ts unnotedClaim).
 */
async function claimPeriod(storage: Storage, listed: Subscription, reference: string, clock: number): Promise<{ sub: Subscription; again: RenewalClaim | null } | null> {
    const out: { claimed: boolean; again: RenewalClaim | null } = { claimed: false, again: null };
    const sub = await changeSubscription(storage, listed, cur => {
        out.again = unnotedClaim(cur.renewing, reference);
        const held = !!cur.renewing && clock - Date.parse(cur.renewing.at) < CLAIM_HOLD_MS;
        out.claimed = cur.auto_renew && !!cur.renewal && !!cur.payment?.payment_method
            && cur.updates_until === listed.updates_until && cur.last_order !== reference && !held;
        return out.claimed ? { ...cur, renewing: { reference, at: new Date(clock).toISOString(), noted: true } } : UNCHANGED;
    });
    return sub && out.claimed ? { sub, again: out.again } : null;
}

/** End the claim of a renewal that was not made, with what the run found out (`change`). */
async function endClaim(storage: Storage, sub: Subscription, change: (cur: Subscription) => Subscription): Promise<void> {
    await changeSubscription(storage, sub, cur => {
        const next = { ...cur };
        delete next.renewing;
        return change(next);
    });
}
const withoutPending = (sub: Subscription): Subscription => {
    const out = { ...sub };
    delete out.pending_renewal;
    return out;
};

type NoticeKey = 'package_renewal_failed' | 'package_renewal_agent_limit' | 'package_renewal_unknown' | 'package_renewal_refunded' | 'package_renewal_not_sold' | 'package_renewal_ended' | 'package_renewal_not_returned' | 'package_renewed';
type Account = Awaited<ReturnType<typeof buyerAccountOf>>;
interface Notice { type: string; key: NoticeKey; title: string; body: string; vars: Record<string, string> }

/** The notice of a renewal that was charged, was not made and could not be returned. */
const notReturnedNotice = (name: string, reference: string): Notice => ({
    type: 'package_renewal_failed', key: 'package_renewal_not_returned', vars: { name, reference },
    title: `The renewal of ${name} was charged and not made`,
    body: 'Your card was charged, and the renewal could not be made. The refund did not go through, so the money was not returned. '
        + `Contact the seller and give them the reference ${reference}: the seller has a record of this payment. This period is not charged again.`,
});

/**
 * Tell the buyer; a place has no account here to tell (package-place-purchase.ts): its own Get apps says when
 * the updates end. Nothing is stored for an account that was erased while the card was being charged.
 */
async function tellBuyer(deps: Deps, sub: Subscription, account: Account, n: Notice): Promise<void> {
    if (placeBuyerOf(sub) || await account.gone()) return;
    const buyerGhii = `${sub.buyer}@${deps.config.nodeId}`;
    await notify(deps.storage, buyerGhii, { type: n.type, title: n.title, body: n.body, link: packageLink(sub.group_id), i18n: { key: n.key, vars: n.vars } });
    emitChange('notifications', buyerGhii);
}

/**
 * A charged renewal the repository refused: the charge goes back through refundCollected, which never
 * throws, and the agent's count is given back when the money came back. A charge that did not go back
 * is kept as an undelivered payment under the seller, and the period is marked renewed-for so no later
 * run charges it again while the seller holds the money. The buyer is told of both, once per period.
 */
async function refusedRenewal(
    deps: Deps,
    r: {
        ctx: PaymentContext;
        sub: Subscription; reference: string; trackingCode: string; handler: PaymentHandler; seller: { ghii: string; owner: string; psp: unknown };
        amount: number; currency: string; title: string; account: Account;
        spend: Parameters<typeof releaseAgentPurchase>[1]; agent: Parameters<typeof releaseAgentPurchase>[2];
    },
    err: unknown,
): Promise<void> {
    const { storage, config } = deps;
    const { sub, ctx } = r;
    const buyerGhii = `${sub.buyer}@${config.nodeId}`;
    const sellerGone = err instanceof AccountGoneError;
    const reason = err instanceof Error ? err.message : String(err);
    const date = sub.updates_until!.slice(0, 10);
    const refund = await refundCollected(ctx, r.handler, { buyerGhii, amount: r.amount, trackingCode: r.trackingCode, seller: r.seller });
    const returned = refund.outcome === 'refunded' || refund.outcome === 'nothing_captured';
    if (returned) {
        await releaseAgentPurchase(storage, r.spend, r.agent)
            .catch(e => logger.warn('package-renewals: could not give back an agent\'s purchase count', { reference: r.reference, error: String(e) }));
    } else {
        const books = await r.account.forBooks();
        await recordUndeliveredPayment(ctx, {
            session: {
                id: books === buyerGhii ? r.reference : r.reference.replace(`renew:${sub.buyer}:`, `renew:${books}:`), buyerGhii: books, sellerGhii: r.seller.ghii, total: r.amount, currency: r.currency,
                items: [{ title: `Renewal of ${r.title}` }],
            } as unknown as CheckoutSessionRecord,
            trackingCode: r.trackingCode, rail: r.handler.id, refund,
            reason: sellerGone ? 'The seller\'s account was deleted while the renewal was charged.' : `The repository refused the renewed period: ${reason}`,
        });
    }
    const said = returned ? 'the charge was refunded' : `the charge was not returned (${refund.outcome})`;
    await endClaim(storage, sub, cur => ({
        ...withoutPending(cur), ...(returned ? {} : { last_order: r.reference }),
        last_failure: { at: new Date().toISOString(), reason: `[${sub.updates_until}] The renewal was charged, ${sellerGone ? 'the seller\'s account was deleted' : 'the repository refused the period'}, and ${said}.` },
    })).catch(e => logger.error('package-renewals: the refused renewal was not marked on its subscription', { reference: r.reference, error: String(e) }));
    await dropNote(storage, r.reference);
    // A refund of an earlier payment ended the purchase while the card was being charged: nothing renews any more.
    const ended = !(await subscriptionFor(storage, sub.buyer, sub.repository, sub.group_id, sub.node_id));
    if (returned && !ended && toldFor(sub)) return;
    await tellBuyer(deps, sub, r.account, returned && ended ? {
        type: 'package_renewal_failed', key: 'package_renewal_ended', vars: { name: r.title },
        title: `${r.title} was not renewed`,
        body: 'The purchase ended while your card was being charged for its renewal, because an earlier payment was refunded. The charge was refunded too. You do not need to do anything.',
    } : returned ? {
        type: 'package_renewal_failed', key: 'package_renewal_refunded', vars: { name: r.title, date },
        title: `The automatic renewal of ${r.title} did not go through`,
        body: `Your card was charged, and the renewal could not be made, so the charge was refunded. The updates end on ${date} unless a renewal goes through; this server tries again each day until then.`,
    } : notReturnedNotice(r.title, r.reference));
}

/** The charge is settled: its note goes. One that stays is read, and removed, by a later daily run. */
const dropNote = (storage: Storage, reference: string): Promise<void> => dropRenewalNote(storage, 'package', reference)
    .catch(e => { logger.warn('package-renewals: the note of a settled charge was not removed', { reference, error: String(e) }); });

/** Whether the buyer has heard already that this period's renewal failed. */
const toldFor = (sub: Subscription): boolean => !!sub.last_failure?.reason.startsWith(`[${sub.updates_until}]`);

/** The repository's offer when it sells the renewal now, or why it does not: a refusal, or no answer. */
async function askRepository(deps: Deps, sub: Subscription): Promise<{ offer: OfferView } | { offer: null; reason: string }> {
    try {
        return { offer: await offerSoldNow(deps, sub.repository, sub.group_id, 'renew') };
    } catch (err) {
        return { offer: null, reason: err instanceof CommerceError ? `${err.code}: ${err.message}` : String(err) };
    }
}

/** The repository does not sell the renewal now, so the card is not charged; the next day asks again. */
async function notSoldNow(deps: Deps, sub: Subscription, account: Account, title: string, reason: string): Promise<Pick<RenewalOutcome, 'result' | 'detail'>> {
    const date = sub.updates_until!.slice(0, 10);
    await endClaim(deps.storage, sub, cur => ({
        ...cur, last_failure: { at: new Date().toISOString(), reason: `[${sub.updates_until}] The card was not charged, because the repository did not confirm that it sells the renewal (${reason}).` },
    }));
    if (!toldFor(sub)) {
        await tellBuyer(deps, sub, account, {
            type: 'package_renewal_failed', key: 'package_renewal_not_sold', vars: { name: title, date },
            title: `The automatic renewal of ${title} did not go through`,
            body: `The server that provides ${title} did not confirm that its updates are still sold, so your card was not charged. The updates end on ${date} unless a renewal goes through; this server tries again each day until then.`,
        });
    }
    return { result: 'failed', detail: reason };
}

async function renewOne(deps: Deps, listed: Subscription, reference: string, clock: number): Promise<Pick<RenewalOutcome, 'result' | 'detail'>> {
    const { storage, config } = deps;
    const entry = await catalogueEntry(storage, listed.repository, listed.group_id);
    if (!entry || entry.state === 'ended') return { result: 'skipped', detail: 'this server no longer sells it' };
    const handler = getPaymentHandler(listed.payment!.handler);
    if (!handler?.chargeSaved) return { result: 'skipped', detail: `handler ${listed.payment!.handler} cannot charge a kept card` };
    const sellerGhii = `${entry.seller_of_record}@${config.nodeId}`;
    const buyerGhii = `${listed.buyer}@${config.nodeId}`;
    // Asked before the accounts and the claim are read, so the charge follows those two at once.
    const asked = await askRepository(deps, listed);
    // Nothing is sold for a deactivated seller, and a deactivated buyer's card is not charged: the renewal
    // waits, and the updates run to their own date (commerce/renewal-charge.ts).
    const closed = await closedAccountOf(storage, { ...(placeBuyerOf(listed) ? {} : { buyer: buyerGhii }), sellerGhii });
    if (closed) {
        await changeSubscription(storage, listed, cur => (cur.updates_until !== listed.updates_until
            || (cur.renewal_waits?.period === cur.updates_until && cur.renewal_waits?.who === closed.who)
            ? UNCHANGED : { ...cur, renewal_waits: { period: cur.updates_until!, ...closed, at: new Date().toISOString() } }));
        return { result: 'skipped', detail: `waits: the ${closed.who}'s account was deactivated on ${closed.since}` };
    }
    const account = await buyerAccountOf(storage, buyerGhii);
    const accounts = await paymentAccounts(storage, [sellerGhii, buyerGhii]);
    const ctx = { storage, config, accounts };
    const claim = await claimPeriod(storage, listed, reference, clock);
    if (!claim) {
        return { result: 'skipped', detail: 'automatic renewal was turned off, or the period renewed or being renewed, after this run began' };
    }
    const { sub, again } = claim;
    const seller = { ghii: sellerGhii, owner: entry.seller_of_record, psp: (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined };
    // A charge the provider did not answer about, or whose process stopped, is asked for again as it was.
    const pending = sub.pending_renewal?.reference === reference ? sub.pending_renewal : null;
    const noted = await readRenewalNote(storage, 'package', reference);
    const { amount, currency } = pending ?? noted ?? sub.renewal!;
    const title = entry.title ?? sub.group_id;
    if (!asked.offer && !pending && !noted && !again) return notSoldNow(deps, sub, account, title, asked.reason);
    const date = sub.updates_until!.slice(0, 10);
    // An agent turned automatic renewal on: each renewal is that agent's purchase, held to the daily
    // limit its owner set (secaudit 2026-10 follow-up, A6). The agent as a caller
    // (services/caller-context.ts): no session is open, so it holds no scopes, and the limit asks only
    // who it is.
    const paid = await chargeRenewal(ctx, {
        handler, reference, amount, currency, periodDays: sub.renewal!.period_days, saved: sub.payment!, seller, buyerGhii,
        agent: sub.auto_renew_by ? agentSessionCaller(sub.auto_renew_by, '', [], config.nodeId, storage).auth : null, boughtAt: sub.auto_renew_at ?? sub.createdAt, pending, noted, again,
        about: {
            by: 'package', buyer_in_reference: sub.buyer, title, ...(placeBuyerOf(sub) ? { place: true as const } : {}),
            of: { buyer: sub.buyer, repository: sub.repository, group_id: sub.group_id, node_id: sub.node_id },
        },
    });
    if (paid.outcome === 'unknown') {
        await endClaim(storage, sub, cur => ({ ...cur, pending_renewal: paid.pending }));
        if (!pending) {
            await tellBuyer(deps, sub, account, {
                type: 'package_renewal_unknown', key: 'package_renewal_unknown', vars: { name: title, date },
                title: `It is not known yet whether ${title} was renewed`,
                body: `The card payment provider did not say whether your card was charged for the renewal. This server asks about the same payment again each day, so the card is charged at most once. The updates you have paid for run until ${date}. You do not need to do anything.`,
            });
        }
        return { result: 'failed', detail: paid.reason };
    }
    if (paid.outcome === 'refused') {
        const { reason, overLimit } = paid;
        const told = toldFor(sub);
        await endClaim(storage, sub, cur => ({ ...withoutPending(cur), last_failure: { at: new Date().toISOString(), reason: `[${sub.updates_until}] ${reason}` } }));
        if (!told) {
            await tellBuyer(deps, sub, account, {
                type: 'package_renewal_failed', key: overLimit ? 'package_renewal_agent_limit' : 'package_renewal_failed', vars: { name: title, date },
                title: `The automatic renewal of ${title} did not go through`,
                body: overLimit
                    ? `The agent that turned automatic renewal on may not spend this today (${reason}). The card was not charged. The updates end on ${date} unless you renew by hand or raise the agent's limit; this server tries again each day until then.`
                    : `The card could not be charged (${reason}). The updates end on ${date} unless you renew by hand; this server tries again each day until then.`,
            });
        }
        return { result: 'failed', detail: reason };
    }

    const { trackingCode, countedFor } = paid;
    try {
        // Nothing is sold for a seller whose account was erased while the card was charged, and carryOutSale
        // asks again when the repository has answered.
        if (await accounts.gone(sellerGhii)) throw new AccountGoneError();
        // No offer: an earlier run's charge was asked about and turned out to be made, and the repository decides on it.
        const offer = asked.offer ?? await readOfferAsSeller(deps, sub.repository, sub.group_id);
        // The charge's reference goes with it, so a full refund of this charge ends the grant and the
        // automatic renewal, for an account as for a place (package-place-refund.ts).
        await carryOutSale(deps, {
            entry, offer, line: { act: 'renew', nodeId: sub.node_id }, buyer: sub.buyer, order: reference,
            input: {}, paid: { amount, currency }, payment: { handler: handler.id, trackingCode }, accounts,
        });
    } catch (err) {
        // The money moved and the repository refused the period: give it back through the shared refund,
        // and the agent's count with it; a payment that did not go back is kept for the seller and the
        // operator, as every other sale here does (commerce/undelivered-payment.ts; secaudit portion 28,
        // F-d8e286ec4f).
        await refusedRenewal(deps, { ctx, sub, reference, trackingCode, handler, seller, amount, currency, spend: { buyerGhii, currency, total: amount }, agent: countedFor, title, account }, err);
        throw err;
    }
    await dropNote(storage, reference);
    await bookSessionlessSale(storage, config, {
        gross: amount, currency, sellerGhii, buyerRef: buyerGhii,
        ext: `package:${sub.group_id}`, action: 'renewal', trackingCode, handler: handler.id, reference,
    }, accounts);
    if (pending || noted || again) await takeBackEarlierRefund({ storage, config }, { handler, seller, payment: trackingCode, amount });
    tellSellerOfRenewal(storage, config, {
        sellerGhii, buyerGhii, who: placeBuyerOf(sub) ? sub.node_id : sub.buyer, reference, amount, currency, what: `${title}: updates renewed`,
    });
    const charged = `${formatMoneyMajor(amount)} ${currency}`;
    await tellBuyer(deps, sub, account, {
        type: 'package_renewed', key: 'package_renewed', vars: { name: title, amount: charged, days: String(sub.renewal!.period_days) },
        title: `${title} was renewed`,
        body: `Your card was charged ${charged}, and the updates go on for another ${sub.renewal!.period_days} days.`,
    });
    return { result: 'renewed' };
}
