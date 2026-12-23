/**
 * @file services/packages/sale/package-place-refund.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A full refund of a payment for a package sold for a node ends what it paid for: the
 *   node's grant on the repository is revoked and its automatic renewal stops, as a full refund of a
 *   sale of this node's own package to an account ends that purchase (package-account-sale.ts
 *   refundByTrackingCode). Decided by Jouni on 2026-12-12 for a place, after the real-node test of buying
 *   from Get apps (app catalogue task B5) refunded a renewal and the place kept the package and the
 *   renewal kept charging the card; an account's purchase and renewal for its node end the same since
 *   2026-12-17 (secaudit portion 28, F-271c5e6c35).
 *
 *   WHICH PAYMENT. Each payment for a node's package here, a place's purchase or renewal on Get apps, an
 *   account's checkout that names a node, a renewal by hand, or an automatic renewal, is noted by its PSP
 *   reference (Stripe's payment intent) with the package, the node and the buyer that holds the node
 *   (package-sale-checkout.ts carryOutSale), one record per month (`paid.<YYYY-MM>` in the system
 *   namespace `package-place-payments`), so a key does not grow per sale. A refund looks the reference
 *   up in the last 13 months, which covers the 180 days a card payment can be refunded in; older months
 *   are removed when a newer one is written. A note written before the buyer was recorded is a place's.
 *
 *   ONLY THE BUYER'S OWN PURCHASE. It ends only while the buyer that paid holds the node: a node another
 *   buyer here bought for since is that buyer's (secaudit 2026-10, PKG-2). When a purchase ends, every
 *   payment noted for it is forgotten, so refunding another of them later ends nothing of a newer purchase.
 *
 *   WHAT ENDS, IN ORDER. The automatic renewal first (the subscription and the node's holder here), so a
 *   repository that does not answer never leaves a card being charged; then the grant, by the seller's
 *   signed revoke. A revoke that fails is kept as a pending revoke (`revoke.pending`), the operator is
 *   told once, and the daily renewal job sends it again until the repository takes it, or until a new
 *   purchase holds the node, which the old revoke must not end (secaudit portion 28, F-bb31c4a63c). A
 *   partial refund ends nothing, as for an account. The installed copy on the node stays: the node gets
 *   no more versions, and Buy is offered again.
 * @structure notePlacePayment() · endPlaceSaleByCharge() · retryPendingRevokes()
 * @version-history
 *   2026-12-23 — A lost chargeback ends the purchase the same way (commerce/payment-reversal.ts).
 *   2026-12-17 — The note names the buyer that holds the node, and an account's purchase and renewal are
 *     noted too, so their full refund ends the grant and the renewal (F-271c5e6c35); a revoke that fails is
 *     kept, told to the operator and sent again daily (F-bb31c4a63c); a payment is found as an own entry of
 *     its month (secaudit portion 28).
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { PeerInfo } from '../../federation.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import { findOperatorGhii } from '../../operators.js';
import { sendDirectMessage } from '../../message/send.js';
import { catalogueEntry, nodeHolder, subscriptionFor, dropSubscription, releaseNodeHolder } from './package-sale-catalogue.js';
import { saleRevoke } from './package-sale-client.js';

export const NS_PLACE_PAYMENTS = 'package-place-payments';
const MONTHS_LOOKED_UP = 13;
const PENDING_KEY = 'revoke.pending';

/**
 * What one payment paid for: the package at a repository, for a node, and the buyer here that holds the
 * node through it (`place.<node id>` for a place; absent on a note from before buyers were recorded,
 * which is a place's).
 */
export interface PlacePayment { repository: string; group_id: string; node_id: string; buyer?: string; at: string }

type Month = { payments: Record<string, PlacePayment> };
const parseMonth = (v: unknown): Month => ({ payments: { ...((v as Partial<Month> | null | undefined)?.payments ?? {}) } });
/** `YYYY-MM` of `t`, `back` months earlier. */
function monthOf(t: number, back = 0): string {
    const d = new Date(t);
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1));
    return m.toISOString().slice(0, 7);
}
const keyOf = (month: string): string => `paid.${month}`;
const buyerOf = (p: Pick<PlacePayment, 'node_id' | 'buyer'>): string => p.buyer ?? `place.${p.node_id}`;

/** Note a payment for a node's package by its PSP reference, so a refund of it finds what it paid for. */
export async function notePlacePayment(storage: Storage, trackingCode: string, paid: Omit<PlacePayment, 'at'>, now = Date.now()): Promise<void> {
    if (!trackingCode) return;
    const row: PlacePayment = { ...paid, at: new Date(now).toISOString() };
    await updateRecord(storage, NS_PLACE_PAYMENTS, keyOf(monthOf(now)), parseMonth,
        cur => ({ payments: { ...cur.payments, [trackingCode]: row } }), { tag: 'package-place-payment' });
    // Every month past the refund window goes, however long ago the last payment was.
    const oldest = keyOf(monthOf(now, MONTHS_LOOKED_UP));
    for (const r of await storage.listMemory(NS_PLACE_PAYMENTS, { prefix: 'paid.' })) {
        if (r.key < oldest) await storage.deleteMemory(NS_PLACE_PAYMENTS, r.key);
    }
}

/**
 * Forget every noted payment for one package and node, when that purchase ends: a later refund of one
 * of them then ends nothing, and above all not a later purchase of the same node.
 */
async function forgetPayments(storage: Storage, paid: Omit<PlacePayment, 'at'>, now: number): Promise<void> {
    const same = (p: PlacePayment): boolean => p.repository === paid.repository && p.group_id === paid.group_id && p.node_id === paid.node_id;
    for (let back = 0; back <= MONTHS_LOOKED_UP; back++) {
        await updateRecord(storage, NS_PLACE_PAYMENTS, keyOf(monthOf(now, back)), parseMonth, cur => {
            const kept = Object.entries(cur.payments).filter(([, p]) => !same(p));
            return kept.length === Object.keys(cur.payments).length ? UNCHANGED : { payments: Object.fromEntries(kept) };
        }, { tag: 'package-place-payment' });
    }
}

async function findPayment(storage: Storage, trackingCode: string, now: number): Promise<PlacePayment | null> {
    for (let back = 0; back <= MONTHS_LOOKED_UP; back++) {
        const { payments } = parseMonth((await storage.getMemory(NS_PLACE_PAYMENTS, keyOf(monthOf(now, back))))?.value);
        if (Object.hasOwn(payments, trackingCode)) return payments[trackingCode]!;
    }
    return null;
}

/** A revoke the repository did not take: what a retry sends, and for whom. */
interface PendingRevoke { repository: string; group_id: string; node_id: string; seller: string; trackingCode: string; at: string; tries: number; last: string }
type Pending = { revokes: Record<string, PendingRevoke> };
const parsePending = (v: unknown): Pending => ({ revokes: { ...((v as Partial<Pending> | null | undefined)?.revokes ?? {}) } });
const pendingId = (r: Pick<PendingRevoke, 'repository' | 'group_id' | 'node_id'>): string => `${r.repository}|${r.group_id}|${r.node_id}`;
const byHand = (r: Pick<PendingRevoke, 'repository' | 'group_id' | 'node_id'>): string =>
    `DELETE /v1/package-sales/entitlements?repository=${encodeURIComponent(r.repository)}&group_id=${encodeURIComponent(r.group_id)}&node_id=${encodeURIComponent(r.node_id)}`;

async function changePending(storage: Storage, mutate: (cur: Pending) => Pending | typeof UNCHANGED): Promise<void> {
    await updateRecord(storage, NS_PLACE_PAYMENTS, PENDING_KEY, parsePending, mutate, { tag: 'package-revoke-pending' });
}

/** What the revoke answered, as one line: a refusal, or the repository's status. */
const answerOf = (out: Awaited<ReturnType<typeof saleRevoke>>): string => (out.ok ? `HTTP ${out.status}` : `${out.code}: ${out.message}`).slice(0, 300);
/** The repository took the revoke, or answers that the node holds no grant to revoke any more. */
const revokeDone = (out: Awaited<ReturnType<typeof saleRevoke>>): boolean => out.ok && (out.status < 300
    || (out.status === 404 && (out.body as { error?: { code?: unknown } } | null)?.error?.code === 'NOT_FOUND'));

/** Tell the operator once that a refunded purchase's grant was not revoked, and that the node retries it. */
async function tellOperator(deps: { storage: Storage; config: AimeatConfig }, r: PendingRevoke): Promise<void> {
    try {
        const operator = await findOperatorGhii(deps.storage, deps.config);
        if (!operator) return;
        await sendDirectMessage({ storage: deps.storage, config: deps.config, peers: new Map() }, {
            senderGhii: operator, recipientGhii: operator,
            subject: `A refunded package purchase was not revoked: ${r.group_id}`,
            body: [
                `A full refund or a lost chargeback ended the purchase of **${r.group_id}** for the node ${r.node_id}, and the repository ${r.repository} did not take the revoke (${r.last}).`,
                '',
                `- Payment reference: \`${r.trackingCode}\``,
                `- Seller: ${r.seller}`,
                '',
                `This node sends the revoke again every day until the repository takes it. To send it now: \`${byHand(r)}\`.`,
            ].join('\n'),
            kind: 'system-fault', skipContactGate: true, sendLimit: 'exempt',
        });
    } catch (err) {
        logger.warn('package-place-refund: the operator could not be told about a revoke that failed', { group: r.group_id, node: r.node_id, error: String(err) });
    }
}

/**
 * A payment `sellerGhii` took for a node's package was refunded in full: stop the node's automatic
 * renewal and revoke its grant. Answers the package's group id, or null when the payment was not a
 * payment for a node's package this seller sells.
 */
export async function endPlaceSaleByCharge(
    deps: { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> }, sellerGhii: string, trackingCode: string, now = Date.now(),
): Promise<string | null> {
    const { storage, config } = deps;
    if (!trackingCode) return null;
    const paid = await findPayment(storage, trackingCode, now);
    if (!paid) return null;
    const entry = await catalogueEntry(storage, paid.repository, paid.group_id);
    if (!entry || `${entry.seller_of_record}@${config.nodeId}` !== sellerGhii) return null;
    // Only the buyer's own purchase ends. A node another buyer here holds now is that buyer's (secaudit
    // 2026-10, PKG-2), and a purchase that ended already has nothing left to end.
    const buyer = buyerOf(paid);
    const holder = await nodeHolder(storage, paid.repository, paid.group_id, paid.node_id);
    if (holder !== buyer) {
        await forgetPayments(storage, paid, now);
        return null;
    }
    const sub = await subscriptionFor(storage, holder, paid.repository, paid.group_id, paid.node_id);
    if (sub) await dropSubscription(storage, sub);
    await releaseNodeHolder(storage, paid.repository, paid.group_id, paid.node_id, holder);
    // The purchase's other payments go with it, so refunding one later ends nothing of a new purchase.
    await forgetPayments(storage, paid, now);
    const revoked = await saleRevoke(deps, paid.repository, paid.group_id, paid.node_id);
    if (!revokeDone(revoked)) {
        const pending: PendingRevoke = {
            repository: paid.repository, group_id: paid.group_id, node_id: paid.node_id, seller: sellerGhii, trackingCode,
            at: new Date(now).toISOString(), tries: 1, last: answerOf(revoked),
        };
        // Kept before anything else, so the daily job sends it again even if the message below fails.
        await changePending(storage, cur => ({ revokes: { ...cur.revokes, [pendingId(pending)]: pending } }));
        logger.error('package-place-refund: a refunded purchase was not revoked at the repository; this node sends the revoke again daily', {
            seller: sellerGhii, repository: paid.repository, group: paid.group_id, node: paid.node_id, trackingCode, by_hand: byHand(paid), answer: pending.last,
        });
        await tellOperator(deps, pending);
    } else {
        logger.info('package-place-refund: a refunded purchase ended its grant and its automatic renewal', {
            seller: sellerGhii, group: paid.group_id, node: paid.node_id, trackingCode,
        });
    }
    return paid.group_id;
}

/**
 * Send every pending revoke again (the daily package-renewals job). A revoke the repository takes, or
 * one for a node a new purchase here holds now, is removed; the rest wait for the next day. Answers how
 * many were taken. Never throws.
 */
export async function retryPendingRevokes(deps: { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> }): Promise<number> {
    const { storage } = deps;
    let done = 0;
    try {
        const { revokes } = parsePending((await storage.getMemory(NS_PLACE_PAYMENTS, PENDING_KEY))?.value);
        for (const [id, r] of Object.entries(revokes)) {
            // A node bought again since holds a new grant, which the old refund must not end.
            const heldAgain = !!(await nodeHolder(storage, r.repository, r.group_id, r.node_id));
            const out = heldAgain ? null : await saleRevoke(deps, r.repository, r.group_id, r.node_id);
            const finished = heldAgain || (out !== null && revokeDone(out));
            await changePending(storage, cur => {
                if (!Object.hasOwn(cur.revokes, id)) return UNCHANGED;
                const revokesNow = { ...cur.revokes };
                if (finished) delete revokesNow[id];
                else revokesNow[id] = { ...cur.revokes[id]!, tries: cur.revokes[id]!.tries + 1, last: out ? answerOf(out) : '' };
                return { revokes: revokesNow };
            });
            if (finished && !heldAgain) done++;
            if (!finished) logger.warn('package-place-refund: a pending revoke was refused again', { group: r.group_id, node: r.node_id, tries: r.tries + 1, answer: out ? answerOf(out) : '' });
        }
    } catch (err) {
        logger.warn('package-place-refund: the pending revokes were not sent again', { error: String(err) });
    }
    return done;
}
