/**
 * @file test/unit/prover-fk-refund-again.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Stripe sends the report of one refund more than once. The second one ends nothing the buyer bought with a later payment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk-refund-again.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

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

/** Stripe reports to alice what has gone back of a payment in all, in cents. The same refund is the same event, sent again. */
async function reported(payment: string, back: number, of: number) {
  const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
  try {
    return await hook.deliver('charge.refunded', {
      id: `ch_of_${payment}`, payment_intent: payment, amount: of, amount_captured: of, amount_refunded: back, refunded: back >= of, currency: 'eur', description: 'AIMEAT checkout unit',
    }, `evt_refund_${payment}`);
  } finally { await hook.close(); }
}

describe('the report of a refund, sent again after the buyer bought again', () => {
  it('a plan: the new period stays', async () => {
    const item = { kind: 'subscription', app: 'studio', offer_id: 'monthly' };
    const first = await shop.buy('bob', item);
    await reported(first, 400, 400);
    expect((await shop.planSub('bob'))?.refunded_at).toEqual(expect.any(String));
    const second = await shop.buy('bob', item);
    expect(second).not.toBe(first);
    const paid = (await shop.planSub('bob'))!;
    expect(paid.refunded_at).toBeUndefined();
    expect(Date.parse(paid.active_until)).toBeGreaterThan(Date.now() + 29 * 86_400_000);

    await reported(first, 400, 400);
    const after = (await shop.planSub('bob'))!;
    expect({ refunded_at: after.refunded_at, active_until: after.active_until }).toEqual({ refunded_at: undefined, active_until: paid.active_until });
  });

  it('a membership: the new period stays', async () => {
    const item = { kind: 'membership', app: CLUB, tool: 'member' };
    const first = await shop.buy('bob', item);
    await reported(first, 500, 500);
    await shop.buy('bob', item);
    const paid = (await shop.row('bob'))!;
    expect(paid.role).toBe('member');

    await reported(first, 500, 500);
    const row = await shop.row('bob');
    expect({ role: row?.role, until: row?.expiresAt }).toEqual({ role: 'member', until: paid.expiresAt });
  });
});
