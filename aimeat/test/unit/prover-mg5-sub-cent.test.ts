/**
 * @file test/unit/prover-mg5-sub-cent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two packages of 1.2349 EUR in one checkout, both refunded by the seller: the books hold what the card
 *   provider returned.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg5-sub-cent.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { it, expect, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { ALICE, BOB } = await import('../helpers/checkout-fixture.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { refundPurchase } = await import('../../src/services/packages/sale/package-account-sale.js');
const sale = await import('../../src/services/packages/sale/package-account-entitlement.js');

it('two refunds of a price with a part of a cent book what Stripe returned', async () => {
  const shop = await membershipShop(stripe);
  (shop.storage as unknown as Record<string, unknown>).getLatestPublished = async (groupId: string) => ({ name: groupId.split('::')[0], author: 'alice', groupId });
  const groups = ['kit::alice', 'map::alice'];
  for (const g of groups) {
    await shop.put(sale.NS_PACKAGE_ACCOUNT_SALES, sale.saleKey(g), {
      groupId: g, author: 'alice', state: 'on_sale', preview: [], purchases: [], updatedAt: '2026-12-23T00:00:00.000Z',
      prices: [{ id: 'p1', amount: 1_234_900, currency: 'EUR', createdAt: new Date().toISOString() }],
    });
  }
  const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: groups.map(app => ({ kind: 'package-account', app })) as never });
  await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
  for (const g of groups) {
    expect(await refundPurchase({ storage: shop.storage, config: shop.config }, { owner: 'alice' }, g, (await sale.readAccountSale(shop.storage, g))!.purchases[0]!.order)).toMatchObject({ ok: true });
  }
  const vouchers = await shop.storage.listVouchers({ ownerGhii: ALICE });
  const sum = (d: string) => vouchers.filter(v => v.direction === d).reduce((n, v) => n + v.amountMinor, 0);
  expect(sum('income') - sum('expense')).toBe(stripe.held());
});
