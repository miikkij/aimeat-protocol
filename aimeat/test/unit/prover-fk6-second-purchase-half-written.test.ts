/**
 * @file test/unit/prover-fk6-second-purchase-half-written.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bob has a membership and buys one more period of it. The member row cannot be written, so the checkout gives his
 *   second payment back, and Stripe reports that refund. Bob keeps the period of his first payment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk6-second-purchase-half-written.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';
import { watchPurchase } from '../helpers/unfinished-purchase.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, CLUB, DAY } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { updateSubscription } = await import('../../src/commerce/subscriptions.js');
const { membershipExt } = await import('../../src/commerce/membership-sale.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });
afterEach(() => { vi.restoreAllMocks(); });
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const refundOf = (payment: string) => ({
  id: `ch_of_${payment}`, payment_intent: payment, amount: 500, amount_captured: 500, amount_refunded: 500, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
});

describe('one more period that could not be written', () => {
  it.each([
    ['the subscription write fails (control)', 'subscription'],
    ['the member row write fails after the subscription', 'row'],
    ['the database goes away after both were written', 'after'],
    ['the server stopped between the two writes before they were one transaction', 'half'],
  ])('%s: the first period stays', async (_what, where) => {
    const line = { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } };
    const first = await shop.buy('bob', line);
    expect([daysTo((await shop.row('bob'))?.expiresAt), stripe.held()]).toEqual([30, 500]);

    const watch = where === 'after' ? watchPurchase(shop.storage, { fails: true }) : null;
    const ver = shop.storage.setMemoryIfVersion.bind(shop.storage);
    const spy = watch ? null : vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => {
      const m = r.value as { appId?: string; owner?: string; role?: string; paid?: unknown } | null;
      const isRow = !!(m?.appId && m.owner && m.role === 'member' && m.paid);
      if (where === 'subscription' ? r.key.startsWith('commerce.subscription.') : isRow) throw new Error('the disk is full');
      return ver(r, v);
    });
    await expect(shop.buy('bob', line)).rejects.toThrow();
    spy?.mockRestore(); watch?.restore();
    const second = [...stripe.intents.keys()].at(-1)!;
    if (where === 'half') {
      // The record names both payments and the row only the first one.
      await updateSubscription(shop.storage, `bob@${shop.config.nodeId}`, membershipExt(CLUB), 'member',
        cur => ({ ...cur!, active_until: new Date(Date.now() + 60 * DAY).toISOString(), charges: [...cur!.charges!, second] }));
    }
    expect(second).not.toBe(first);
    expect(stripe.intents.get(second)!.charge.refunded).toBe(true);   // The checkout gave the second payment back itself.
    expect(stripe.held()).toBe(500);                                  // The first one is still with the seller.
    expect((await shop.row('bob'))?.role).toBe('member');

    // Stripe reports every refund, also the one the checkout made.
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    try {
      expect((await hook.deliver('charge.refunded', refundOf(second), `evt_refund_${second}`)).status).toBe(200);
    } finally { await hook.close(); }

    const row = await shop.row('bob');
    const sub = await shop.sub('bob', 'member');
    // A half-written subscription ends with the refund; the paid period stays and the row says it does not renew.
    const kept = where !== 'half';
    expect({ role: row?.role, days: daysTo(row?.expiresAt), rowRenews: row?.paid?.renews, renews: sub?.auto_renew, refunded: !!sub?.refunded_at, subDays: Math.abs(daysTo(sub?.active_until)) })
      .toEqual({ role: 'member', days: 30, rowRenews: kept, renews: kept, refunded: !kept, subDays: kept ? 30 : 0 });
  });
});
