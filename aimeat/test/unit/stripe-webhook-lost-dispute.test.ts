/**
 * @file test/unit/stripe-webhook-lost-dispute.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A chargeback the seller loses ends what the payment bought, through the route Stripe calls
 *   (routes/commerce-webhooks.ts, commerce/payment-reversal.ts): a package sold to an account, and a
 *   node's package purchase with its grant and its renewal. An open dispute, a won one and an inquiry end
 *   nothing, and neither does another seller's delivery. A locked fiscal year refuses the voucher of a
 *   refund or a chargeback, and the rights end all the same. The membership is in
 *   e2e-app-membership-sale 4b and the voucher in e2e-finance 26b.
 * @usage cd aimeat && pnpm exec vitest run test/unit/stripe-webhook-lost-dispute.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-a-lost-chargeback-ends-the-right-the-payment-bought).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { Storage } from '../../src/storage/interface.js';
import { FinanceError } from '../../src/services/finance/errors.js';

const saleRevoke = vi.fn();
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()), saleRevoke: (...a: unknown[]) => saleRevoke(...a),
}));
/** Set by a test that books into a locked year. */
let yearLocked = false;
vi.mock('../../src/services/finance/vouchers.js', async (orig) => {
    const real = await orig<typeof import('../../src/services/finance/vouchers.js')>();
    return { ...real, bookVoucher: (...a: Parameters<typeof real.bookVoucher>) => {
        if (yearLocked) throw new FinanceError('FISCAL_YEAR_LOCKED', 409, 'locked');
        return real.bookVoucher(...a);
    } };
});

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { commerceWebhooksRouter } = await import('../../src/routes/commerce-webhooks.js');
const { notePlacePayment } = await import('../../src/services/packages/sale/package-place-refund.js');
const { NS_PACKAGE_ACCOUNT_SALES, saleKey, readAccountSale } = await import('../../src/services/packages/sale/package-account-entitlement.js');
const cat = await import('../../src/services/packages/sale/package-sale-catalogue.js');

const NODE = 'node-dispute';
const REPO = 'node-repository';
const PLACE = 'node-place';
const GROUP = 'kit::seller';
const SECRET: Record<string, string> = { seller: 'whsec_seller', other: 'whsec_other' };
let storage: Storage;
let server: Server;
let base: string;

async function put(ownerGaii: string, key: string, value: unknown): Promise<void> {
    const now = new Date().toISOString();
    await storage.setMemory({ ownerGaii, key, value, visibility: 'private', tags: [], createdAt: now, updatedAt: now, version: 1 } as never);
}

beforeAll(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const config = { ...loadConfig().config, nodeId: NODE };
    for (const [name, webhookSecret] of Object.entries(SECRET)) await put(`${name}@${NODE}`, 'commerce.psp', { webhookSecret });
    const app = express();
    app.use('/v1/commerce/webhooks', express.raw({ type: '*/*' }));
    app.use(commerceWebhooksRouter(config, storage, new Map()));
    await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const out = await cat.setCatalogueEntry(storage, { owner: 'seller' }, {
        repository: REPO, group_id: GROUP, price: { amount: 1_000_000, currency: 'EUR' },
        renewal: { amount: 1_000_000, currency: 'EUR', period_days: 30 }, seller_of_record: 'seller', state: 'on_sale',
    });
    expect('entry' in out).toBe(true);
}, 60_000);
afterAll(() => { server.close(); });

let n = 0;
async function deliver(seller: string, type: string, object: Record<string, unknown>): Promise<{ status: number; data: { action: string; detail?: string } }> {
    const raw = JSON.stringify({ id: `evt_${++n}`, type, created: Math.floor(Date.now() / 1000), data: { object } });
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', SECRET[seller]!).update(`${t}.${raw}`).digest('hex');
    const res = await fetch(`${base}/v1/commerce/webhooks/stripe/${seller}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${t},v1=${v1}` }, body: raw,
    });
    return { status: res.status, data: ((await res.json()) as { data: { action: string; detail?: string } }).data };
}
const dispute = (status: string) => ({ object: 'dispute', id: 'dp_1', charge: 'ch_1', payment_intent: 'pi_1', amount: 100, currency: 'eur', status });

/** Alice bought the seller's package for her account, and the node PLACE bought it too, with the same payment reference. */
async function bothBought(): Promise<void> {
    const now = new Date().toISOString();
    await storage.deleteMemory(NS_PACKAGE_ACCOUNT_SALES, saleKey(GROUP));
    await put(NS_PACKAGE_ACCOUNT_SALES, saleKey(GROUP), {
        groupId: GROUP, author: 'seller', state: 'on_sale', prices: [{ id: 'p1', amount: 1_000_000, currency: 'EUR', createdAt: now }], preview: [], updatedAt: now,
        purchases: [{ buyer: 'alice', order: 'cs_1', priceId: 'p1', amount: 1_000_000, currency: 'EUR', handler: 'com.stripe.checkout', trackingCode: 'pi_1', sellerGhii: `seller@${NODE}`, boughtAt: now, state: 'paid', confirmed: true, covers: 'line' }],
    });
    await cat.claimNodeHolder(storage, REPO, GROUP, PLACE, `place.${PLACE}`);
    await cat.putSubscription(storage, {
        repository: REPO, group_id: GROUP, node_id: PLACE, buyer: `place.${PLACE}`, terms_id: null,
        renewal: { amount: 1_000_000, currency: 'EUR', period_days: 30 }, updates_until: '2027-02-10T00:00:00.000Z', auto_renew: true,
        payment: { handler: 'com.stripe.checkout', customer: 'cus_1', payment_method: 'pm_1' }, last_order: 'pp_x', createdAt: now, updatedAt: now,
    });
    await notePlacePayment(storage, 'pi_1', { repository: REPO, group_id: GROUP, node_id: PLACE });
}
const accountState = async () => (await readAccountSale(storage, GROUP))!.purchases[0]!.state;
const placeRenews = async () => !!(await cat.subscriptionFor(storage, `place.${PLACE}`, REPO, GROUP, PLACE));

beforeEach(async () => {
    yearLocked = false;
    saleRevoke.mockReset();
    saleRevoke.mockResolvedValue({ ok: true, status: 200, body: { data: { revoked: true } } });
    await bothBought();
});

describe('a dispute on a payment that bought something', () => {
    it('ends the account\'s purchase, the node\'s grant and its renewal when the seller loses it', async () => {
        const r = await deliver('seller', 'charge.dispute.closed', dispute('lost'));
        expect(r).toMatchObject({ status: 200, data: { action: 'dispute_lost', detail: `place purchase ended: ${GROUP}` } });
        expect(await accountState()).toBe('refunded');
        expect(await placeRenews()).toBe(false);
        expect(saleRevoke).toHaveBeenCalledTimes(1);
        // Stripe sends an event again: nothing more happens.
        expect((await deliver('seller', 'charge.dispute.closed', dispute('lost'))).data.detail).toBeUndefined();
        expect(saleRevoke).toHaveBeenCalledTimes(1);
    });

    it.each([['charge.dispute.created', 'needs_response'], ['charge.dispute.closed', 'won'], ['charge.dispute.closed', 'warning_closed']])(
        'ends nothing on %s with status %s', async (type, status) => {
            expect((await deliver('seller', type, dispute(status))).data.action).toBe('ignored');
            expect(await accountState()).toBe('paid');
            expect(await placeRenews()).toBe(true);
        });

    it('ends nothing of this seller\'s when another seller\'s webhook names the payment', async () => {
        expect((await deliver('other', 'charge.dispute.closed', dispute('lost'))).status).toBe(200);
        expect(await accountState()).toBe('paid');
        expect(await placeRenews()).toBe(true);
    });

    it.each([
        ['a lost chargeback', 'charge.dispute.closed', dispute('lost')],
        ['a full refund', 'charge.refunded', { object: 'charge', id: 'ch_1', payment_intent: 'pi_1', amount_refunded: 100, refunded: true, currency: 'eur' }],
    ])('ends the rights on %s when the fiscal year is locked and the voucher is refused', async (_what, type, object) => {
        yearLocked = true;
        expect((await deliver('seller', type, object)).data.action).toBe('rejected_locked_fiscal_year');
        expect(await accountState()).toBe('refunded');
        expect(await placeRenews()).toBe(false);
    });
});
