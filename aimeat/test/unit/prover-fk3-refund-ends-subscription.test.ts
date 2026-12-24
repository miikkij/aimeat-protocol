/**
 * @file test/unit/prover-fk3-refund-ends-subscription.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A checkout whose whole payment went back while it ran delivered a subscription, and the write that ends it fails.
 *   The hourly run ends it, as it ends a package.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk3-refund-ends-subscription.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
const { sweepStoppedCheckouts } = await import('../../src/commerce/session-close.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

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
        unitPrice: 6_000_000, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined,
        async fulfill(_ctx, { payment }) { await during(payment!.trackingCode!); return { result: { found: 1 } }; },
      };
    },
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('what a refunded checkout delivered later', () => {
  it.each([['no write fails (control)', false], ['the writes that end it fail until the checkout has answered', true]])('a subscription, %s', async (_what, fails) => {
    let down = fails;
    let refused = 0;
    const real = { set: shop.storage.setMemory.bind(shop.storage), ver: shop.storage.setMemoryIfVersion.bind(shop.storage) };
    const stop = (r: { key: string; value: unknown }): void => {
      if (down && r.key.startsWith('commerce.subscription.') && (r.value as { refunded_at?: string }).refunded_at) { refused++; throw new Error('the disk is full'); }
    };
    vi.spyOn(shop.storage, 'setMemory').mockImplementation(async (r) => { stop(r); return real.set(r); });
    vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => { stop(r); return real.ver(r, v); });
    during = async (payment) => {
      stripe.refundByHand(payment);
      const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
      try {
        expect(await hook.deliver('charge.refunded', {
          id: `ch_of_${payment}`, payment_intent: payment, amount: 1000, amount_captured: 1000, amount_refunded: 1000, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
        }, `evt_refund_${payment}`)).toMatchObject({ status: 200 });
      } finally { await hook.close(); }
    };
    const s = await createSession(shop.storage, shop.config, {
      buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'app-tool', app: 'news' }, { kind: 'subscription', app: 'studio', offer_id: 'monthly' }] as never,
    });
    expect((await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card')).status).toBe('completed');
    expect(refused > 0).toBe(fails);
    down = false;
    await sweepStoppedCheckouts(shop.storage, shop.config, Date.now() + 2 * 60 * 60_000);

    expect(stripe.held()).toBe(0);
    const sub = (await shop.planSub('bob'))!;
    expect({ refunded: !!sub.refunded_at, runs: Date.parse(sub.active_until) > Date.now() }).toEqual({ refunded: true, runs: false });
  });
});
