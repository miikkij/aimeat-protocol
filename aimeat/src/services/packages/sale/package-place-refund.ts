/**
 * @file services/packages/sale/package-place-refund.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A full refund of a payment for a place's package ends what it paid for: the place's
 *   grant on the repository is revoked and its automatic renewal stops, as a full refund of a sale to
 *   an account ends that purchase (package-account-sale.ts refundByTrackingCode). Decided by Jouni on
 *   2026-12-12, after the real-node test of buying from Get apps (app catalogue task B5) refunded a
 *   renewal and the place kept the package and the renewal kept charging the card.
 *
 *   WHICH PAYMENT. Each payment a place makes here, a purchase or a renewal on Get apps or an automatic
 *   renewal, is noted by its PSP reference (Stripe's payment intent) with the package and the place it
 *   paid for, one record per month (`paid.<YYYY-MM>` in the system namespace `package-place-payments`),
 *   so a key does not grow per sale. A refund looks the reference up in the last 13 months, which covers
 *   the 180 days a card payment can be refunded in; older months are removed when a newer one is written.
 *
 *   ONLY THE PLACE'S OWN PURCHASE. It ends only while the place holds the node: a node an account here
 *   bought for since is that buyer's (secaudit 2026-10, PKG-2). When a purchase ends, every payment noted
 *   for it is forgotten, so refunding another of them later ends nothing of a newer purchase.
 *
 *   WHAT ENDS, IN ORDER. The automatic renewal first (the subscription and the node's holder here), so a
 *   repository that does not answer never leaves a card being charged; then the grant, by the seller's
 *   signed revoke. A revoke that fails is logged with the request the operator sends by hand. A partial
 *   refund ends nothing, as for an account. The installed copy on the place stays: the place gets no
 *   more versions, and Buy is offered again.
 * @structure notePlacePayment() · endPlaceSaleByCharge()
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { PeerInfo } from '../../federation.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import { catalogueEntry, nodeHolder, subscriptionFor, dropSubscription, releaseNodeHolder } from './package-sale-catalogue.js';
import { saleRevoke } from './package-sale-client.js';

export const NS_PLACE_PAYMENTS = 'package-place-payments';
const MONTHS_LOOKED_UP = 13;

/** What one payment paid for: the package at a repository, for a place's node. */
export interface PlacePayment { repository: string; group_id: string; node_id: string; at: string }

type Month = { payments: Record<string, PlacePayment> };
const parseMonth = (v: unknown): Month => ({ payments: { ...((v as Partial<Month> | null | undefined)?.payments ?? {}) } });
/** `YYYY-MM` of `t`, `back` months earlier. */
function monthOf(t: number, back = 0): string {
    const d = new Date(t);
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1));
    return m.toISOString().slice(0, 7);
}
const keyOf = (month: string): string => `paid.${month}`;

/** Note a place's payment by its PSP reference, so a refund of it finds what it paid for. */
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
 * Forget every noted payment for one package and place, when that purchase ends: a later refund of one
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
        const v = (await storage.getMemory(NS_PLACE_PAYMENTS, keyOf(monthOf(now, back))))?.value;
        const hit = parseMonth(v).payments[trackingCode];
        if (hit) return hit;
    }
    return null;
}

/**
 * A payment `sellerGhii` took for a place's package was refunded in full: stop the place's automatic
 * renewal and revoke its grant. Answers the package's group id, or null when the payment was not a
 * place's payment for a package this seller sells.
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
    // Only the place's own purchase ends. A node an account here holds now is that buyer's (secaudit
    // 2026-10, PKG-2), and a purchase that ended already has nothing left to end.
    const placeHolder = `place.${paid.node_id}`;
    const holder = await nodeHolder(storage, paid.repository, paid.group_id, paid.node_id);
    if (holder !== placeHolder) {
        await forgetPayments(storage, paid, now);
        return null;
    }
    const sub = await subscriptionFor(storage, holder, paid.repository, paid.group_id, paid.node_id);
    if (sub) await dropSubscription(storage, sub);
    await releaseNodeHolder(storage, paid.repository, paid.group_id, paid.node_id, holder);
    // The purchase's other payments go with it, so refunding one later ends nothing of a new purchase.
    await forgetPayments(storage, paid, now);
    const revoked = await saleRevoke(deps, paid.repository, paid.group_id, paid.node_id);
    if (!revoked.ok || revoked.status >= 300) {
        logger.error('package-place-refund: a refunded place purchase was not revoked at the repository; revoke it by hand', {
            seller: sellerGhii, repository: paid.repository, group: paid.group_id, node: paid.node_id, trackingCode,
            by_hand: `DELETE /v1/package-sales/entitlements?repository=${encodeURIComponent(paid.repository)}&group_id=${encodeURIComponent(paid.group_id)}&node_id=${encodeURIComponent(paid.node_id)}`,
            answer: revoked.ok ? revoked.status : `${revoked.code}: ${revoked.message}`,
        });
    } else {
        logger.info('package-place-refund: a refunded place purchase ended its grant and its automatic renewal', {
            seller: sellerGhii, group: paid.group_id, node: paid.node_id, trackingCode,
        });
    }
    return paid.group_id;
}
