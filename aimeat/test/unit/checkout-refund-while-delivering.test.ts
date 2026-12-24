/**
 * @file test/unit/checkout-refund-while-delivering.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seller refunds a whole payment while the first line of its checkout still runs. The line
 *   delivered after that, a subscription, ends with the refund. Without the refund it runs (use kept).
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-refund-while-delivering.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43).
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
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

const EUR = 1_000_000;
let shop: Shop;
let during: (payment: string) => Promise<void>;
beforeEach(async () => {
  resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe);
  during = async () => {};
  registerSellableResolver({
    kind: 'app-tool',
    async resolve() {
      return {
        kind: 'app-tool', agentGaii: ALICE, agentName: 'news', offerId: 'lookup', title: 'Lookup in news', sellerOwner: 'alice', sellerGhii: ALICE,
        unitPrice: 6 * EUR, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined,
        async fulfill(_ctx, { payment }) { await during(payment!.trackingCode!); return { result: { found: 1 } }; },
      };
    },
  });
});

async function buyBoth(): Promise<void> {
  const s = await createSession(shop.storage, shop.config, {
    buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR',
    items: [{ kind: 'app-tool', app: 'news' }, { kind: 'subscription', app: 'studio', offer_id: 'monthly' }] as never,
  });
  expect((await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card')).status).toBe('completed');
}

describe('a refund while the checkout is delivering', () => {
  it('no refund: the subscription runs (use kept)', async () => {
    await buyBoth();
    expect(Date.parse((await shop.planSub('bob'))!.active_until)).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });

  it('the whole payment went back: the subscription delivered after that ends', async () => {
    during = async (payment) => {
      stripe.refundByHand(payment);
      const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
      try {
        expect(await hook.deliver('charge.refunded', {
          id: `ch_of_${payment}`, payment_intent: payment, amount: 1000, amount_captured: 1000, amount_refunded: 1000, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
        })).toMatchObject({ status: 200 });
      } finally { await hook.close(); }
    };
    await buyBoth();
    const sub = (await shop.planSub('bob'))!;
    expect(sub.refunded_at).toEqual(expect.any(String));
    expect(Date.parse(sub.active_until)).toBeLessThanOrEqual(Date.now());
  });
});
