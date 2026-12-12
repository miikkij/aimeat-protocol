/**
 * @file test/unit/package-place-refund.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A full refund of a place's payment for a package ends what it paid for
 *   (services/packages/sale/package-place-refund.ts): the automatic renewal stops (the subscription and
 *   the node's holder go) and the grant is revoked at the repository by the seller's signed request. A
 *   payment that was not a place's, or a refund by another seller, ends nothing. Decided by Jouni on
 *   2026-12-12 after the real-node test of Get apps.
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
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

const SQLITE_PATH = `./test/.place-refund-${process.pid}.db`;
const NODE = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const GROUP = 'kit::vendor';
const PLACE = 'aimeat-test-001-place';
const BUYER = `place.${PLACE}`;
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

async function placeHolds(): Promise<void> {
    const now = new Date().toISOString();
    await cat.claimNodeHolder(storage, REPO, GROUP, PLACE, BUYER);
    await cat.putSubscription(storage, {
        repository: REPO, group_id: GROUP, node_id: PLACE, buyer: BUYER, terms_id: null,
        renewal: { amount: 1_000_000, currency: 'EUR', period_days: 30 }, updates_until: '2027-02-10T00:00:00.000Z', auto_renew: true,
        payment: { handler: 'com.stripe.checkout', customer: 'cus_1', payment_method: 'pm_1' }, last_order: 'pp_x', createdAt: now, updatedAt: now,
    });
}

beforeEach(() => { saleRevoke.mockReset(); saleRevoke.mockResolvedValue({ ok: true, status: 200, body: { data: { revoked: true } } }); });

describe('a full refund of a place\'s payment for a package', () => {
    it('stops the automatic renewal, frees the node and revokes the grant', async () => {
        await placeHolds();
        await notePlacePayment(storage, 'pi_paid_1', { repository: REPO, group_id: GROUP, node_id: PLACE });
        const out = await endPlaceSaleByCharge(deps(), `seller@${NODE}`, 'pi_paid_1');
        expect(out).toBe(GROUP);
        expect(await cat.subscriptionFor(storage, BUYER, REPO, GROUP, PLACE)).toBeNull();
        expect(await cat.nodeHolder(storage, REPO, GROUP, PLACE)).toBeNull();
        expect(saleRevoke).toHaveBeenCalledWith(expect.anything(), REPO, GROUP, PLACE);
    });

    it('finds a payment noted in an earlier month', async () => {
        await placeHolds();
        const march = Date.UTC(2026, 2, 15);
        await notePlacePayment(storage, 'pi_march', { repository: REPO, group_id: GROUP, node_id: PLACE }, march);
        expect(await endPlaceSaleByCharge(deps(), `seller@${NODE}`, 'pi_march', Date.UTC(2026, 7, 1))).toBe(GROUP);
        expect(await cat.subscriptionFor(storage, BUYER, REPO, GROUP, PLACE)).toBeNull();
    });

    it('ends nothing for a payment that was not a place\'s, or for another seller', async () => {
        await placeHolds();
        await notePlacePayment(storage, 'pi_paid_2', { repository: REPO, group_id: GROUP, node_id: PLACE });
        expect(await endPlaceSaleByCharge(deps(), `seller@${NODE}`, 'pi_unknown')).toBeNull();
        expect(await endPlaceSaleByCharge(deps(), `someone-else@${NODE}`, 'pi_paid_2')).toBeNull();
        expect(await cat.subscriptionFor(storage, BUYER, REPO, GROUP, PLACE)).not.toBeNull();
        expect(await cat.nodeHolder(storage, REPO, GROUP, PLACE)).toBe(BUYER);
        expect(saleRevoke).not.toHaveBeenCalled();
    });

    it('stops the renewal even when the repository does not answer the revoke', async () => {
        await placeHolds();
        await notePlacePayment(storage, 'pi_paid_3', { repository: REPO, group_id: GROUP, node_id: PLACE });
        saleRevoke.mockResolvedValue({ ok: false, status: 502, code: 'PEER_UNREACHABLE', message: 'did not answer' });
        expect(await endPlaceSaleByCharge(deps(), `seller@${NODE}`, 'pi_paid_3')).toBe(GROUP);
        expect(await cat.subscriptionFor(storage, BUYER, REPO, GROUP, PLACE)).toBeNull();
    });
});
