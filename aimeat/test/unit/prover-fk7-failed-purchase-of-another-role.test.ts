/**
 * @file test/unit/prover-fk7-failed-purchase-of-another-role.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner gave Bob a role with no end, and Bob buys a higher role. The purchase fails while it is written, and the
 *   checkout gives the payment back. Bob keeps the role he had.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk7-failed-purchase-of-another-role.test.ts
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

const { membershipShop, CLUB } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });
afterEach(() => { vi.restoreAllMocks(); });
const refundOf = (payment: string) => ({
  id: `ch_of_${payment}`, payment_intent: payment, amount: 500, amount_captured: 500, amount_refunded: 500, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
});

const { putMember } = await import('../../src/services/app-members/members.js');

describe('a purchase of a higher role that fails while it is written', () => {
  it.each([
    ['the member row write fails (control)', 'row', true],
    ['the database goes away after the row was written', 'after', true],
    ['the database goes away after the row of a new member was written', 'after', false],
  ])('%s: what was held before stays', async (_what, where, member) => {
    if (member) await putMember(shop.storage, { appId: CLUB, account: 'bob', role: 'member', approvedBy: 'alice', expiresAt: null });
    let failed = false;
    const watch = where === 'after' ? watchPurchase(shop.storage, { fails: true }) : null;
    const ver = shop.storage.setMemoryIfVersion.bind(shop.storage);
    const spy = where === 'row' ? vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => {
      const m = r.value as { appId?: string; owner?: string; role?: string; paid?: unknown } | null;
      if (m?.appId && m.owner && m.role === 'gold' && m.paid) { failed = true; throw new Error('the disk is full'); }
      return ver(r, v);
    }) : null;
    await expect(shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'gold', input: { auto_renew: true } })).rejects.toThrow();
    spy?.mockRestore(); watch?.restore();
    expect([failed || watch?.reached(), stripe.held()]).toEqual([true, 0]);   // The checkout gave the payment back.
    const payment = [...stripe.intents.keys()].at(-1)!;
    const before = await shop.row('bob');   // Undone at once, without waiting for Stripe's report.
    expect([before?.role, await shop.sub('bob', 'gold')]).toEqual([member ? 'member' : undefined, null]);

    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    try {
      expect((await hook.deliver('charge.refunded', { ...refundOf(payment), amount: 2000, amount_captured: 2000, amount_refunded: 2000 }, `evt_refund_${payment}`)).status).toBe(200);
    } finally { await hook.close(); }

    const row = await shop.row('bob');
    expect({ role: row?.role, expiresAt: row?.expiresAt }).toEqual(member ? { role: 'member', expiresAt: null } : { role: undefined, expiresAt: undefined });
  });
});
