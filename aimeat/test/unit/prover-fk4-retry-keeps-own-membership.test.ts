/**
 * @file test/unit/prover-fk4-retry-keeps-own-membership.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bob pays for his own membership, and somebody else's payment adds a period to it. That second payment is
 *   refunded. Bob keeps the period he paid for, also when a write failed and Stripe reports the refund again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk4-retry-keeps-own-membership.test.ts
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

describe('a refund of a period somebody else paid for', () => {
  it.each([['no write fails (control)', false], ['the subscription cannot be written the first time', true]])('%s: the own membership goes on', async (_what, fails) => {
    await shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } });
    const gift = await shop.guest('member', 'bob@example.com');
    const payment = stripe.pages.get(gift.page)!.intent!.id;
    expect([daysTo((await shop.row('bob'))?.expiresAt), daysTo((await shop.sub('bob', 'member'))?.active_until)]).toEqual([60, 60]);

    let down = fails;
    const real = { set: shop.storage.setMemory.bind(shop.storage), ver: shop.storage.setMemoryIfVersion.bind(shop.storage) };
    const stop = (r: { key: string }): void => { if (down && r.key.startsWith('commerce.subscription.')) throw new Error('the disk is full'); };
    vi.spyOn(shop.storage, 'setMemory').mockImplementation(async (r) => { stop(r); return real.set(r); });
    vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => { stop(r); return real.ver(r, v); });

    stripe.refundByHand(payment);
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    const report = () => hook.deliver('charge.refunded', {
      id: `ch_of_${payment}`, payment_intent: payment, amount: 500, amount_captured: 500, amount_refunded: 500, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
    }, `evt_refund_${payment}`);
    try {
      expect((await report()).status).toBe(fails ? 500 : 200);
      down = false;
      if (fails) expect((await report()).status).toBe(200);   // Stripe sends the same report again.
    } finally { await hook.close(); }

    expect(stripe.held()).toBe(500);   // Bob's own payment is still with the seller.
    const row = await shop.row('bob');
    const sub = await shop.sub('bob', 'member');
    expect({ role: row?.role, days: daysTo(row?.expiresAt), renews: sub?.auto_renew, refunded: !!sub?.refunded_at, subDays: daysTo(sub?.active_until) })
      .toEqual({ role: 'member', days: 30, renews: true, refunded: false, subDays: 30 });
  });
});
