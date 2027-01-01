/**
 * @file test/unit/product-sale-money.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One product of an app sold to a buyer without an account (security review portion 34):
 *   a deactivated seller sells none and returns a page paid later (F-c8c06bc260), a refund ends a
 *   purchase of an app that moved to another owner (F-6a0a95e1f2), a paid page is not dropped when
 *   Stripe does not answer while the purchase is refused (F-c03d392a61), and the seller's feed names the
 *   sale (coherence C10). Real SQLite and handlers; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/product-sale-money.test.ts
 * @version-history
 *   2027-01-02 — Removes the products record by its key; the unused deleteAppProducts is gone.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { checkoutShop, recordOf, ALICE } = await import('../helpers/checkout-fixture.js');
const { openProductPurchase, completeProductPurchase, readProductPurchase, endProductPurchasesByCharge } = await import('../../src/commerce/product-sale.js');
const { completeFromStripeCheckout } = await import('../../src/commerce/stripe-checkout-complete.js');
const { writeAppProducts, appProductsKey, NS_PRODUCT } = await import('../../src/services/app-record/products.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;

const APP = 'alice/cards.html';
let shop: Shop;
beforeEach(async () => {
  stripe.reset();
  shop = await checkoutShop();
  const data = Buffer.from('<html><body>cards</body></html>');
  await shop.storage.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: 'cards.html', versionNumber: 1,
    manifest: { name: 'cards', description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
  } as never);
  const written = await writeAppProducts(shop.storage, { appId: APP, open: true, by: ALICE, products: [{ id: 'card', title: 'Christmas card', amount: 5_000_000, currency: 'EUR' }] });
  expect(written).toHaveProperty('products');
});

const buy = async () => {
  const r = await openProductPurchase(shop.storage, shop.config, { appRef: APP, product: 'card', returnUrl: 'https://cards.test/' });
  return { id: r.purchase, page: r.url!.split('/').pop()! };
};
const complete = (id: string, page: string) => completeProductPurchase(shop.storage, shop.config, APP, id, page);
const webhook = (page: string) => completeFromStripeCheckout(shop.storage, shop.config, ALICE, { id: page, metadata: stripe.pages.get(page)!.metadata });
const read = (id: string) => readProductPurchase(shop.storage, shop.config, APP, id);
const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? String(e));

describe('one product of an app', () => {
  it('a paid page opens the product, and the seller\'s feed names the sale once', async () => {
    const { id, page } = await buy();
    stripe.payPage(page);
    expect((await complete(id, page)).view.paid).toBe(true);
    expect(await webhook(page)).toBe('checkout_already_closed');
    await vi.waitFor(async () => {
      const rows = (await shop.storage.listAccountEvents({ ownerGhii: ALICE, limit: 20 } as never)).filter(e => e.kind === 'payment_received');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ subject: id, data: { amount: '5.00 EUR' } });
    });
  });

  it('a deactivated seller opens no purchase, and a page paid after that goes back; what was bought before stays', async () => {
    const before = await buy();
    stripe.payPage(before.page);
    await complete(before.id, before.page);
    const { id, page } = await buy();
    await shop.closeSeller(true);
    const asked = stripe.calls.length;
    await expect(buy()).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED', statusCode: 403, message: expect.stringContaining('Nothing was charged') });
    expect(stripe.calls.length).toBe(asked);
    stripe.payPage(page);
    await expect(complete(id, page)).rejects.toMatchObject({ code: 'ACCOUNT_DISABLED', message: expect.stringContaining('was refunded') });
    expect(await read(id)).toMatchObject({ paid: false, reason: 'REFUNDED' });
    expect(stripe.held()).toBe(500);
    expect((await read(before.id)).paid).toBe(true);
  });

  it('while the purchase is refused and Stripe does not answer, the error is Stripe\'s, and the next try returns the money', async () => {
    const { id, page } = await buy();
    stripe.payPage(page);
    await shop.closeSeller(true);
    stripe.failures.push({ match: /GET checkout\/sessions/, how: 'down', times: 1 });
    await expect(webhook(page)).rejects.toThrow(/not settled yet/);
    expect(await read(id)).toMatchObject({ reason: 'OPEN' });
    await webhook(page);
    expect(stripe.held()).toBe(0);
    expect(await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).toEqual([]);
  });

  it('a refund ends the purchase after the app moved to another owner', async () => {
    const { id, page } = await buy();
    const paid = stripe.payPage(page);
    await complete(id, page);
    // The move takes the products record to the new owner and leaves the sales where they were made.
    expect(await shop.storage.deleteMemory(NS_PRODUCT, appProductsKey(APP))).toBe(true);
    expect(await endProductPurchasesByCharge(shop.storage, ALICE, ['pi_somebody_elses'])).toBe(0);
    expect((await read(id)).paid).toBe(true);
    expect(await endProductPurchasesByCharge(shop.storage, ALICE, [paid.intent!.id])).toBe(1);
    expect(await read(id)).toMatchObject({ paid: false, reason: 'REFUNDED' });
  });

  it('a payment the seller refunded before the buyer came back opens nothing', async () => {
    const { id, page } = await buy();
    stripe.refundByHand(stripe.payPage(page).intent!.id);
    expect(await codeOf(complete(id, page))).toBe('PAYMENT_REFUNDED');
    expect((await read(id)).paid).toBe(false);
  });
});
