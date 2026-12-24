/**
 * @file test/unit/prover-fk5-two-reports-at-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bob pays for his own membership, and somebody else's payment adds a period to it. That second payment is refunded, and
 *   Stripe's report of it arrives twice. Bob keeps the period he paid for, also when the two reports run at the same moment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk5-two-reports-at-once.test.ts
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

describe('one refund that is reported twice', () => {
  it.each([['one after the other (control)', false], ['at the same moment', true]])('%s: the own membership goes on', async (_what, together) => {
    await shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } });
    const gift = await shop.guest('member', 'bob@example.com');
    const payment = stripe.pages.get(gift.page)!.intent!.id;
    expect([daysTo((await shop.row('bob'))?.expiresAt), daysTo((await shop.sub('bob', 'member'))?.active_until)]).toEqual([60, 60]);
    stripe.refundByHand(payment);
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    const report = () => hook.deliver('charge.refunded', refundOf(payment), `evt_refund_${payment}`);

    // The first report stops right after it read the subscription, until the second is through. The member row is
    // read in the transaction that writes both, so no other report comes between that read and the writes.
    let armed = together;
    let reached = (): void => undefined;
    let release = (): void => undefined;
    const atRow = new Promise<void>(r => { reached = r; });
    const gate = new Promise<void>(r => { release = r; });
    const get = shop.storage.getMemory.bind(shop.storage);
    vi.spyOn(shop.storage, 'getMemory').mockImplementation(async (owner, key) => {
      const rec = await get(owner, key);
      if (armed && key.startsWith('commerce.subscription.') && rec) { armed = false; reached(); await gate; }
      return rec;
    });
    try {
      const first = report();
      if (together) await atRow; else await first;
      expect((await report()).status).toBe(200);
      release();
      expect((await first).status).toBe(200);
    } finally { release(); await hook.close(); }

    expect(stripe.held()).toBe(500);   // Bob's own payment is still with the seller.
    const row = await shop.row('bob');
    const sub = await shop.sub('bob', 'member');
    expect({ role: row?.role, days: daysTo(row?.expiresAt), renews: sub?.auto_renew, refunded: !!sub?.refunded_at, subDays: daysTo(sub?.active_until) })
      .toEqual({ role: 'member', days: 30, renews: true, refunded: false, subDays: 30 });
  });
});
