/**
 * @file test/unit/prover-fk-fee-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A refund gives the operator's fee back also when the operator has named another fee account since the sale.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk-fee-account.test.ts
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

const { membershipShop } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { CAROL } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });

/** Stripe reports to alice what has gone back of a payment in all, in cents. */
async function reported(payment: string, back: number, of: number) {
  const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
  try {
    return await hook.deliver('charge.refunded', {
      id: `ch_of_${payment}`, payment_intent: payment, amount: of, amount_captured: of, amount_refunded: back, refunded: back >= of, currency: 'eur', description: 'AIMEAT checkout unit',
    });
  } finally { await hook.close(); }
}
const { sumOperatorFees } = await import('../../src/commerce/money-totals.js');

const PLAN = { kind: 'subscription', app: 'studio', offer_id: 'monthly' };
const fees = async () => sumOperatorFees((await shop.storage.listAllMemory({ prefix: 'commerce.platform-fee.', limit: 50 })).items);
const feeOf = (payment: string) => shop.value<{ fee: number; reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`);

describe('the fee of a refunded sale, after the operator changed the fee account', () => {
  it('the same account: a full refund takes the fee back (use kept)', async () => {
    const payment = await shop.buy('bob', PLAN);
    expect(await fees()).toEqual({ EUR: 400_000 });
    await reported(payment, 400, 400);
    expect(await fees()).toEqual({});
  });

  it('another account now: a full refund takes the fee back', async () => {
    const payment = await shop.buy('bob', PLAN);
    shop.config.operatorFeeAccount = 'dave';
    expect(await reported(payment, 400, 400)).toMatchObject({ status: 200 });
    expect((await feeOf(payment))?.reversedAt).toEqual(expect.any(String));
    expect(await fees()).toEqual({});
  });

  it('another account now: a half refund takes half of the fee back', async () => {
    const payment = await shop.buy('bob', PLAN);
    shop.config.operatorFeeAccount = 'dave';
    await reported(payment, 200, 400);
    expect((await feeOf(payment))?.fee).toBe(200_000);
  });
});
