/**
 * @file test/unit/prover-fk-refund-part-held.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The author refunds a package that was bought with a line which was not delivered and whose own refund
 *   failed. The package's money went back, so its fee and its income leave the books.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk-refund-part-held.test.ts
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
const GROUP = 'kit::alice';

describe('the author refunds the delivered part of a checkout that had an undelivered line', () => {
  it.each([['went back at once', false], ['could not be returned', true]])('the undelivered line %s', async (_what, stays) => {
    (shop.storage as unknown as Record<string, unknown>).getLatestPublished = async () => ({ name: 'Kit', author: 'alice', groupId: GROUP });
    await shop.put(sale.NS_PACKAGE_ACCOUNT_SALES, sale.saleKey(GROUP), {
      groupId: GROUP, author: 'alice', state: 'on_sale', preview: [], purchases: [], updatedAt: '2026-12-23T00:00:00.000Z',
      prices: [{ id: 'p1', amount: 5 * EUR, currency: 'EUR', createdAt: new Date().toISOString() }],
    });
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
    const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'package-account', app: GROUP }, { kind: 'app-tool', app: 'news' }] as never });
    if (stays) stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 1 });
    const done = await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
    const payment = [...stripe.intents.keys()].at(-1)!;
    expect(done.undelivered).toMatchObject({ amount: 5 * EUR, refund: stays ? 'failed' : 'refunded' });
    expect(stripe.held()).toBe(stays ? 1000 : 500);

    const order = (await sale.readAccountSale(shop.storage, GROUP))!.purchases[0]!.order;
    expect(await refundPurchase({ storage: shop.storage, config: shop.config }, { owner: 'alice' }, GROUP, order)).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(stays ? 500 : 0);

    const books = (await shop.storage.listVouchers({ ownerGhii: ALICE })).map(v => [v.direction, v.amountMinor]);
    const fee = await shop.value<{ reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`);
    expect({ feeGone: !!fee?.reversedAt, books: books.sort() }).toEqual({ feeGone: true, books: [['expense', 500], ['income', 500]] });
  });
});
