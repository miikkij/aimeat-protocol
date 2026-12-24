/**
 * @file test/unit/prover-fk5-bought-again-before-retry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bob's payment is refunded, and the end of his membership cannot be written. Nothing of it is written then, and the
 *   next report ends the member row and the subscription together. Bob buys again, and one more report of the first refund leaves
 *   what the new payment paid for.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk5-bought-again-before-retry.test.ts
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

const { membershipShop, CLUB, DAY } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });
afterEach(() => { vi.restoreAllMocks(); });
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const refundOf = (payment: string) => ({
  id: `ch_of_${payment}`, payment_intent: payment, amount: 500, amount_captured: 500, amount_refunded: 500, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
});

describe('a membership bought again between two reports of the first refund', () => {
  it.each([['the first report ended everything (control)', false], ['the subscription could not be written the first time', true]])('%s: the new membership stays', async (_what, fails) => {
    const line = { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } };
    const first = await shop.buy('bob', line);
    let down = fails;
    const real = { set: shop.storage.setMemory.bind(shop.storage), ver: shop.storage.setMemoryIfVersion.bind(shop.storage) };
    const stop = (r: { key: string }): void => { if (down && r.key.startsWith('commerce.subscription.')) throw new Error('the disk is full'); };
    vi.spyOn(shop.storage, 'setMemory').mockImplementation(async (r) => { stop(r); return real.set(r); });
    vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => { stop(r); return real.ver(r, v); });

    stripe.refundByHand(first);
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    const report = () => hook.deliver('charge.refunded', refundOf(first), `evt_refund_${first}`);
    try {
      expect((await report()).status).toBe(fails ? 500 : 200);
      down = false;
      if (fails) {
        // Nothing of the end was written, so Bob is still a member. Stripe's next report ends all of it.
        expect((await shop.row('bob'))?.role).toBe('member');
        expect((await report()).status).toBe(200);
      }
      expect(await shop.row('bob')).toBeNull();   // Bob sees that his membership ended, and buys a new one.
      const second = await shop.buy('bob', line);
      expect(second).not.toBe(first);
      expect((await shop.row('bob'))?.role).toBe('member');
      expect((await report()).status).toBe(200);   // Stripe sends the report of the first payment again.
    } finally { await hook.close(); }

    expect(stripe.held()).toBe(500);   // The second payment is still with the seller.
    const row = await shop.row('bob');
    const sub = await shop.sub('bob', 'member');
    expect({ role: row?.role, days: daysTo(row?.expiresAt), renews: sub?.auto_renew, refunded: !!sub?.refunded_at, subDays: daysTo(sub?.active_until) })
      .toEqual({ role: 'member', days: 30, renews: true, refunded: false, subDays: 30 });
  });
});
