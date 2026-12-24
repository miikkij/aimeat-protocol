/**
 * @file test/unit/prover-fk3-renewal-part-refund.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The payment provider did not answer about a renewal's charge. The seller returns half of it before the next
 *   daily run finds the charge and books it. The operator's fee is then on what the seller kept, as when the refund comes later.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk3-renewal-part-refund.test.ts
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

const { membershipShop, STUDIO, MONTHLY, DAY } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { BOB, CAROL } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { runSubscriptionRenewals } = await import('../../src/commerce/subscriptions.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });

const PLAN_KEY = `commerce.subscription.${STUDIO}.${MONTHLY}`;
const run = () => runSubscriptionRenewals(shop.storage, shop.config, Date.now());

describe('half of a renewal goes back', () => {
  it.each([['after it was booked (control)', false], ['before the next daily run books it', true]])('%s: half of the fee is left', async (_when, early) => {
    await shop.buy('bob', { kind: 'subscription', app: STUDIO, tool: MONTHLY, input: { auto_renew: true } });
    const rec = (await shop.value(BOB, PLAN_KEY))!;
    await shop.put(BOB, PLAN_KEY, { ...rec, active_until: new Date(Date.now() + DAY).toISOString() });
    if (early) {
      stripe.failures.push({ match: /^POST payment_intents$/, how: 'lost', times: 4 });
      expect(await run()).toEqual([expect.objectContaining({ result: 'failed' })]);
      stripe.failures.length = 0;
    } else {
      expect(await run()).toEqual([expect.objectContaining({ result: 'renewed' })]);
    }
    const payment = [...stripe.intents.values()].find(i => i.metadata.aimeat_renewal)!.id;
    stripe.refundByHand(payment, 200);
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    try {
      expect(await hook.deliver('charge.refunded', {
        id: `ch_of_${payment}`, payment_intent: payment, amount: 400, amount_captured: 400, amount_refunded: 200, refunded: false, currency: 'eur', description: 'AIMEAT renewal unit',
      }, `evt_refund_${payment}`)).toMatchObject({ status: 200 });
    } finally { await hook.close(); }
    if (early) expect(await run()).toEqual([expect.objectContaining({ result: 'renewed' })]);

    // The plan is 4 EUR and the operator's fee 10 %: 0.40 EUR on the whole renewal.
    const fee = await shop.value<{ fee: number; saleTotal: number }>(CAROL, `commerce.platform-fee.${payment}`);
    expect({ fee: fee?.fee, saleTotal: fee?.saleTotal }).toEqual({ fee: 200_000, saleTotal: 4_000_000 });
  });
});
