/**
 * @file test/unit/hold-receivable.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A captured hold is on the seller's list of receivables beside the other sales
 *   (commerce/payable-book.ts, read by GET /v1/exchange/earnings; Jouni, 2026-12-24): the net after the
 *   operator's fee, once per payment, and a refund takes its part off as it does for a checkout. A hold
 *   that is not captured is no sale. Real SQLite; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hold-receivable.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { ALICE, BOB } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { createHold, captureHold, releaseHold } = await import('../../src/commerce/hold-book.js');
const { listPayables } = await import('../../src/commerce/payable-book.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });

const EUR = 1_000_000;
const place = (more: object = {}) => createHold(shop.storage, shop.config, {
  buyerOwner: 'bob', buyerIdentity: BOB, sellerOwner: 'alice', amount: 80 * EUR, currency: 'EUR', purpose: 'bid', reference: 'map-1', instrument: 'pm_card', ...more,
});
const capture = (id: string, amount?: number) => captureHold(shop.storage, shop.config, 'alice', id, amount);
const receivables = () => listPayables(shop.storage, ALICE);

describe('a captured hold on the seller\'s receivables', () => {
  it('is listed with the net after the operator\'s fee, as paid, and names the payment and the hold', async () => {
    const hold = await place();
    expect(await receivables()).toEqual([]);
    await capture(hold.id, 60 * EUR);
    expect(await receivables()).toEqual([expect.objectContaining({
      trackingCode: hold.trackingCode, amount: 54 * EUR, currency: 'EUR', method: 'stripe', status: 'settled', reference: `hold:${hold.id}`, buyerGhii: BOB,
    })]);
  });

  it('two captures at once list it once, and so does one Stripe did not answer', async () => {
    const hold = await place();
    await Promise.allSettled([capture(hold.id), capture(hold.id)]);
    expect((await receivables()).map(e => e.amount)).toEqual([72 * EUR]);
    const second = await place({ reference: 'map-2' });
    stripe.failures.push({ match: /\/capture$/, how: 'lost', times: 1 }, { match: /^GET payment_intents\/pi_/, how: 'down', times: 1 });
    await capture(second.id, 50 * EUR).catch(() => undefined);
    expect(await receivables()).toHaveLength(1);
    await capture(second.id, 50 * EUR);
    expect((await receivables()).map(e => e.amount).sort((a, b) => a - b)).toEqual([45 * EUR, 72 * EUR]);
  });

  it('a refund takes its part off, and a full one takes the entry off', async () => {
    const hold = await place();
    await capture(hold.id, 60 * EUR);
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    const report = (minor: number) => ({
      id: 'ch_unit', payment_intent: hold.trackingCode, amount: 6000, amount_captured: 6000, amount_refunded: minor, refunded: minor >= 6000, currency: 'eur', description: 'AIMEAT hold map-1',
    });
    try {
      await hook.deliver('charge.refunded', report(1000));
      expect((await receivables()).map(e => e.amount)).toEqual([45 * EUR]);
      await hook.deliver('charge.refunded', report(6000));
      expect(await receivables()).toEqual([]);
    } finally { await hook.close(); }
  });

  it('a test card\'s hold is listed as a test, as a test checkout is, and is money in no sum', async () => {
    await shop.sellerKey('sk_test_stand_in');
    const hold = await place();
    await capture(hold.id);
    expect(await receivables()).toEqual([expect.objectContaining({ trackingCode: hold.trackingCode, test: true })]);
  });

  it('use kept: a hold that is open or released is no sale and is not listed', async () => {
    const open = await place();
    const released = await place({ reference: 'map-2' });
    await releaseHold(shop.storage, shop.config, 'bob', released.id);
    expect(open.status).toBe('held');
    expect(await receivables()).toEqual([]);
  });
});
