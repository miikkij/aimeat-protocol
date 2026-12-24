/**
 * @file test/unit/prover-fb4-seller-gone-after-refund.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A left renewal charge whose refund a run began (the note's `refunding` mark) and whose seller
 *   erased the account before the next run (src/commerce/renewal-left-charges.ts): what the buyer is told.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fb4-seller-gone-after-refund.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 36, prover round 4).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
let during: { on: 'charge' | 'refund'; work: () => Promise<void> } | null = null;
const kindOf = (url: string, init: RequestInit): string => {
  if (init.method === 'POST' && url.endsWith('/refunds')) return 'refund';
  return init.method === 'POST' && url.endsWith('/payment_intents') && String(init.body).includes('off_session') ? 'charge' : '';
};
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    const answer = await stripe.fetch(url, init);
    if (during && kindOf(url, init) === during.on) {
      const { work } = during;
      during = null;
      await work();
    }
    return answer;
  },
}));

const { membershipShop, STUDIO, MONTHLY, DAY } = await import('../helpers/membership-shop.js');
const { BOB, SHOP_NODE, recordOf } = await import('../helpers/checkout-fixture.js');
const { runSubscriptionRenewals, cancelSubscription } = await import('../../src/commerce/subscriptions.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');

let shop: Awaited<ReturnType<typeof membershipShop>>;
beforeEach(async () => { during = null; stripe.reset(); shop = await membershipShop(stripe); });

const KEY = `commerce.subscription.${STUDIO}.${MONTHLY}`;
const run = (days: number) => runSubscriptionRenewals(shop.storage, shop.config, Date.now() + days * DAY);
const bell = () => recordOf(shop.storage, BOB, 'notif.');

/** The server stops when Stripe did `on` and its answer has not arrived: `start` never ends. */
async function stopDuring(on: 'charge' | 'refund', start: () => unknown): Promise<void> {
  const there = new Promise<void>(arrived => { during = { on, work: () => { arrived(); return new Promise<never>(() => {}); } }; });
  void start();
  await there;
}

describe('the seller erased the account after the refund was made and before its notice', () => {
  it('the buyer is not told that the server cannot refund the charge it refunded', async () => {
    await shop.buy('bob', { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: true } });
    await shop.put(BOB, KEY, { ...(await shop.value(BOB, KEY))!, active_until: new Date(Date.now() + 2 * DAY).toISOString() });
    await stopDuring('charge', () => run(0));
    await cancelSubscription(shop.storage, BOB, STUDIO, MONTHLY);
    await stopDuring('refund', () => run(1));
    expect([...stripe.intents.values()].find(i => i.metadata.aimeat_renewal)!.charge.refunded).toBe(true);
    await eraseOwner(shop.storage, SHOP_NODE, 'alice', shop.config, { legalConsent: { confirmed: true } } as never);
    await run(2);
    const told = (await bell()).map(n => String(n.body ?? '')).filter(b => /card/i.test(b));
    expect(told.filter(b => /cannot see whether the charge was made, or refund it/.test(b))).toEqual([]);
  });
});
