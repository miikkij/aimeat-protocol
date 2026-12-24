/**
 * @file test/unit/prover-fk2-two-refunds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The author refunds two packages of one checkout whose third line was not delivered and could not be returned.
 *   Both refunds leave the books, one after the other and at the same moment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk2-two-refunds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { ALICE, BOB, CAROL } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { refundPurchase } = await import('../../src/services/packages/sale/package-account-sale.js');
const sale = await import('../../src/services/packages/sale/package-account-entitlement.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });

const EUR = 1_000_000;
const KIT = 'kit::alice';
const MAP = 'map::alice';

describe('two refunds of one payment while an undelivered line is still with the seller', () => {
  it.each([['one after the other (control)', false], ['at the same moment', true]])('%s', async (_what, together) => {
    (shop.storage as unknown as Record<string, unknown>).getLatestPublished = async (groupId: string) => ({ name: groupId.split('::')[0], author: 'alice', groupId });
    for (const g of [KIT, MAP]) {
      await shop.put(sale.NS_PACKAGE_ACCOUNT_SALES, sale.saleKey(g), {
        groupId: g, author: 'alice', state: 'on_sale', preview: [], purchases: [], updatedAt: '2026-12-23T00:00:00.000Z',
        prices: [{ id: 'p1', amount: 5 * EUR, currency: 'EUR', createdAt: new Date().toISOString() }],
      });
    }
    registerSellableResolver({
      kind: 'app-tool',
      async resolve() {
        return {
          kind: 'app-tool', agentGaii: ALICE, agentName: 'news', offerId: 'lookup', title: 'Lookup in news', sellerOwner: 'alice', sellerGhii: ALICE,
          unitPrice: 5 * EUR, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined,
          async fulfill() { throw new Error('the tool is down'); },
        };
      },
    });
    const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'package-account', app: KIT }, { kind: 'package-account', app: MAP }, { kind: 'app-tool', app: 'news' }] as never });
    stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 1 });
    expect((await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card')).undelivered).toMatchObject({ amount: 5 * EUR, refund: 'failed' });
    const payment = [...stripe.intents.keys()].at(-1)!;

    const refund = async (g: string) => refundPurchase({ storage: shop.storage, config: shop.config }, { owner: 'alice' }, g, (await sale.readAccountSale(shop.storage, g))!.purchases[0]!.order);
    const answers = together ? await Promise.all([refund(KIT), refund(MAP)]) : [await refund(KIT), await refund(MAP)];
    expect(answers).toMatchObject([{ ok: true }, { ok: true }]);
    expect(stripe.held()).toBe(500);   // the undelivered line's money

    const fee = await shop.value<{ reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`);
    const back = (await shop.storage.listVouchers({ ownerGhii: ALICE })).filter(v => v.direction === 'expense').reduce((n, v) => n + v.amountMinor, 0);
    expect({ feeGone: !!fee?.reversedAt, back }).toEqual({ feeGone: true, back: 1000 });
  });
});
