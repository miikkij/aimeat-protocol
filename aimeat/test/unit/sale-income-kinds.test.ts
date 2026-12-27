/**
 * @file test/unit/sale-income-kinds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every kind of sale for money puts its income in the seller's books, once, also at a
 *   seller with no Stripe webhook: a membership at the checkout and one bought without an account, a
 *   renewal, one product of an app and a captured hold (security review portion 34, F-6169e0f1d7,
 *   coherence C5). Real SQLite and the node's own rails; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sale-income-kinds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, eventually, CLUB, STUDIO, MONTHLY, PRICES, DAY } = await import('../helpers/membership-shop.js');
const { ALICE, BOB } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { runSubscriptionRenewals } = await import('../../src/commerce/subscriptions.js');
const { openProductPurchase, completeProductPurchase } = await import('../../src/commerce/product-sale.js');
const { writeAppProducts } = await import('../../src/services/app-record/products.js');
const { createHold, captureHold } = await import('../../src/commerce/hold-book.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });

/** The income vouchers in alice's books: the payment and the amount in micros. */
const income = async () => (await shop.storage.listVouchers({ ownerGhii: ALICE, direction: 'income' })).map(v => [v.trackingCode, v.amountMinor * 10_000]);
const lastPayment = () => [...stripe.intents.keys()].at(-1)!;

describe('the income of a sale is in the books, once', () => {
  it('ATTACK: a membership bought without an account', async () => {
    await shop.guest('member', 'dave@example.com');
    expect(await eventually(async () => { const v = await income(); return v.length ? v : null; })).toEqual([[lastPayment(), PRICES.member]]);
  });

  it('a membership at the checkout, and ATTACK: its renewal', async () => {
    const first = await shop.buy('bob', { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: true } });
    expect(await income()).toEqual([[first, PRICES.plan]]);
    const out = await runSubscriptionRenewals(shop.storage, shop.config, Date.now() + 28 * DAY);
    expect(out).toEqual([expect.objectContaining({ result: 'renewed' })]);
    expect((await income()).sort()).toEqual([[first, PRICES.plan], [lastPayment(), PRICES.plan]].sort());
  });

  it('ATTACK: one product of an app, completed twice', async () => {
    const written = await writeAppProducts(shop.storage, { appId: CLUB, open: true, by: ALICE, products: [{ id: 'card', title: 'Card', amount: 3_000_000, currency: 'EUR' }] });
    expect(written).toHaveProperty('products');
    const opened = await openProductPurchase(shop.storage, shop.config, { appRef: CLUB, product: 'card', returnUrl: 'https://club.test/' });
    const page = opened.url!.split('/').pop()!;
    stripe.payPage(page);
    await completeProductPurchase(shop.storage, shop.config, CLUB, opened.purchase, page);
    await completeProductPurchase(shop.storage, shop.config, CLUB, opened.purchase, page);
    expect(await income()).toEqual([[lastPayment(), 3_000_000]]);
  });

  it('ATTACK: a captured hold, by the amount captured', async () => {
    const hold = await createHold(shop.storage, shop.config, {
      buyerOwner: 'bob', buyerIdentity: BOB, sellerOwner: 'alice', amount: 80_000_000, currency: 'EUR', purpose: 'bid', reference: 'map-1',
      handlerId: 'com.stripe.spt', instrument: 'pm_card',
    });
    expect(await income()).toEqual([]);
    await captureHold(shop.storage, shop.config, 'alice', hold.id, 60_000_000);
    expect(await income()).toEqual([[hold.trackingCode, 60_000_000]]);
  });
});
