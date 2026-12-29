/**
 * @file test/unit/refund-ends-every-package.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One payment that bought several packages from one author: a full refund and a lost
 *   chargeback end every one of them, through the route Stripe calls
 *   (services/packages/sale/package-account-sale.ts refundByTrackingCode). The buyer is told once of each,
 *   a repeated report does nothing, and other payments and other buyers keep what they bought.
 * @usage cd aimeat && pnpm exec vitest run test/unit/refund-ends-every-package.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import {
    NS_PACKAGE_ACCOUNT_SALES, saleKey, readAccountSale, purchaseRefusal, type AccountPurchase,
} from '../../src/services/packages/sale/package-account-entitlement.js';
import { stripeWebhook } from '../helpers/stripe-webhook.js';

const NODE = 'node-cart';
const KIT = 'kit::alice';
const PLANNER = 'planner::alice';
let storage: Storage;
let config: AimeatConfig;
let hook: Awaited<ReturnType<typeof stripeWebhook>>;

const EARLIER = '2026-10-01T00:00:00.000Z';
const bought = (buyer: string, order: string, trackingCode: string): AccountPurchase => ({
    buyer, order, priceId: 'p1', amount: 1_000_000, currency: 'EUR', handler: 'com.stripe.checkout', trackingCode,
    sellerGhii: `alice@${NODE}`, boughtAt: '2026-11-01T00:00:00.000Z', state: 'paid', confirmed: true, covers: 'line',
});
async function sold(groupId: string, purchases: AccountPurchase[]): Promise<void> {
    await storage.setMemory({
        ownerGaii: NS_PACKAGE_ACCOUNT_SALES, key: saleKey(groupId), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: EARLIER, updatedAt: EARLIER,
        value: { groupId, author: 'alice', state: 'on_sale', prices: [{ id: 'p1', amount: 1_000_000, currency: 'EUR', createdAt: EARLIER }], preview: [], purchases, updatedAt: EARLIER },
    });
}

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    for (const name of ['alice', 'bob', 'carol']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: EARLIER } as never);
    }
    // Bob paid for both packages in one checkout; carol bought the second one with her own payment.
    await sold(KIT, [bought('bob', 'cs_1', 'pi_1')]);
    await sold(PLANNER, [bought('carol', 'cs_2', 'pi_2'), bought('bob', 'cs_1', 'pi_1')]);
    hook = await stripeWebhook(storage, config, 'alice');
});
afterEach(() => hook.close());

const states = async (groupId: string) => (await readAccountSale(storage, groupId))!.purchases.map(p => `${p.buyer}:${p.state}`);
const refusedTo = async (account: string) => (await Promise.all([KIT, PLANNER].map(async g => ((await purchaseRefusal(storage, g, account)) ? g : null)))).filter(Boolean);
/** The packages the buyer was told of, one entry for each notice. */
const toldOf = async (buyer: string) => (await storage.listMemory(`${buyer}@${NODE}`, { prefix: 'notif.' }))
    .map(r => r.value as { type: string; title: string }).filter(v => v.type === 'package_purchase_refunded')
    .map(v => (v.title.includes('planner') ? 'planner' : 'kit')).sort();

const REPORTS: Array<[string, string, (payment: string) => Record<string, unknown>]> = [
    ['a lost chargeback', 'charge.dispute.closed', p => ({ object: 'dispute', id: `dp_${p}`, charge: `ch_${p}`, payment_intent: p, amount: 200, currency: 'eur', status: 'lost' })],
    ['a full refund', 'charge.refunded', p => ({ object: 'charge', id: `ch_${p}`, payment_intent: p, amount_refunded: 200, amount: 200, refunded: true, currency: 'eur' })],
];

describe.each(REPORTS)('%s of a checkout with two packages', (_name, type, report) => {
    it('ends both, and the buyer is told once of each', async () => {
        expect((await hook.deliver(type, report('pi_1'))).status).toBe(200);
        expect(await states(KIT)).toEqual(['bob:refunded']);
        expect(await states(PLANNER)).toEqual(['carol:paid', 'bob:refunded']);
        expect(await refusedTo('bob')).toEqual([KIT, PLANNER]);
        expect(await toldOf('bob')).toEqual(['kit', 'planner']);
        // Reported again, as Stripe does: nobody is told twice.
        expect((await hook.deliver(type, report('pi_1'))).status).toBe(200);
        expect(await toldOf('bob')).toEqual(['kit', 'planner']);
    });

    it('leaves what another payment bought', async () => {
        expect((await hook.deliver(type, report('pi_2'))).status).toBe(200);
        expect(await states(KIT)).toEqual(['bob:paid']);
        expect(await states(PLANNER)).toEqual(['carol:refunded', 'bob:paid']);
        expect(await refusedTo('bob')).toEqual([]);
        expect(await toldOf('carol')).toEqual(['planner']);
        expect(await toldOf('bob')).toEqual([]);
    });
});

describe('a part of the payment', () => {
    it('ends neither package', async () => {
        const part = { object: 'charge', id: 'ch_1', payment_intent: 'pi_1', amount_refunded: 50, amount: 200, refunded: false, currency: 'eur' };
        expect((await hook.deliver('charge.refunded', part)).status).toBe(200);
        expect(await refusedTo('bob')).toEqual([]);
        expect(await toldOf('bob')).toEqual([]);
    });
});
