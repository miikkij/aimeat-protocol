/**
 * @file test/unit/package-place-refund-old-payment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover: a full refund of a place's payment for a purchase that has already ended
 *   must end nothing of a later purchase of the same node, neither another buyer's nor the place's own
 *   (services/packages/sale/package-place-refund.ts "ends what it paid for"; package-sale-catalogue.ts
 *   node holders, secaudit 2026-10 PKG-2: a node another buyer holds is theirs).
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (change-prover run on the place refund change).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

const saleRevoke = vi.fn();
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()), saleRevoke: (...a: unknown[]) => saleRevoke(...a),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { notePlacePayment, endPlaceSaleByCharge } = await import('../../src/services/packages/sale/package-place-refund.js');
const cat = await import('../../src/services/packages/sale/package-sale-catalogue.js');
type Storage = Awaited<ReturnType<typeof createStorage>>;

const SQLITE_PATH = `./test/.place-refund-old-${process.pid}.db`;
const NODE = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const GROUP = 'kit::vendor';
const PLACE = 'aimeat-test-001-place';
const PLACE_BUYER = `place.${PLACE}`;
let storage: Storage;
const config = { nodeId: NODE } as never;
const deps = () => ({ storage, config, peers: new Map() });

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    const out = await cat.setCatalogueEntry(storage, { owner: 'seller' }, {
        repository: REPO, group_id: GROUP, price: { amount: 1_000_000, currency: 'EUR' },
        renewal: { amount: 1_000_000, currency: 'EUR', period_days: 30 }, seller_of_record: 'seller', state: 'on_sale',
    });
    expect('entry' in out).toBe(true);
}, 60_000);

afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

async function holds(buyer: string): Promise<void> {
    const now = new Date().toISOString();
    const held = await cat.claimNodeHolder(storage, REPO, GROUP, PLACE, buyer);
    expect(held.holder).toBe(buyer);
    await cat.putSubscription(storage, {
        repository: REPO, group_id: GROUP, node_id: PLACE, buyer, terms_id: null,
        renewal: { amount: 1_000_000, currency: 'EUR', period_days: 30 }, updates_until: '2027-02-10T00:00:00.000Z', auto_renew: true,
        payment: { handler: 'com.stripe.checkout', customer: 'cus_1', payment_method: 'pm_1' }, last_order: 'o', createdAt: now, updatedAt: now,
    });
}

beforeEach(() => { saleRevoke.mockReset(); saleRevoke.mockResolvedValue({ ok: true, status: 200, body: { data: { revoked: true } } }); });

describe('a full refund of a payment for a purchase that already ended', () => {
    it('leaves another buyer who holds the node now untouched', async () => {
        // The place buys (pi_buy) and is renewed (pi_renew). The seller refunds the renewal: the purchase ends.
        await holds(PLACE_BUYER);
        await notePlacePayment(storage, 'pi_buy_a', { repository: REPO, group_id: GROUP, node_id: PLACE });
        await notePlacePayment(storage, 'pi_renew_a', { repository: REPO, group_id: GROUP, node_id: PLACE });
        expect(await endPlaceSaleByCharge(deps(), `seller@${NODE}`, 'pi_renew_a')).toBe(GROUP);
        expect(await cat.nodeHolder(storage, REPO, GROUP, PLACE)).toBeNull();
        // An account on this node then buys the package for that node.
        await holds('alice');
        saleRevoke.mockClear();
        // The seller also refunds the place's first payment.
        await endPlaceSaleByCharge(deps(), `seller@${NODE}`, 'pi_buy_a');
        expect(await cat.nodeHolder(storage, REPO, GROUP, PLACE)).toBe('alice');
        expect(await cat.subscriptionFor(storage, 'alice', REPO, GROUP, PLACE)).not.toBeNull();
        expect(saleRevoke).not.toHaveBeenCalled();
    });

    it('leaves the place\'s own later purchase untouched', async () => {
        await cat.dropSubscription(storage, { buyer: 'alice', repository: REPO, group_id: GROUP, node_id: PLACE });
        await cat.releaseNodeHolder(storage, REPO, GROUP, PLACE, 'alice');
        await holds(PLACE_BUYER);
        await notePlacePayment(storage, 'pi_buy_b', { repository: REPO, group_id: GROUP, node_id: PLACE });
        await notePlacePayment(storage, 'pi_renew_b', { repository: REPO, group_id: GROUP, node_id: PLACE });
        expect(await endPlaceSaleByCharge(deps(), `seller@${NODE}`, 'pi_renew_b')).toBe(GROUP);
        // The place buys again, a new purchase paid by pi_buy_c.
        await holds(PLACE_BUYER);
        await notePlacePayment(storage, 'pi_buy_c', { repository: REPO, group_id: GROUP, node_id: PLACE });
        saleRevoke.mockClear();
        // A refund of the first purchase's payment.
        await endPlaceSaleByCharge(deps(), `seller@${NODE}`, 'pi_buy_b');
        expect(await cat.subscriptionFor(storage, PLACE_BUYER, REPO, GROUP, PLACE)).not.toBeNull();
        expect(saleRevoke).not.toHaveBeenCalled();
    });
});
