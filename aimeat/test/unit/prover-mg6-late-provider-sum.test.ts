/**
 * @file test/unit/prover-mg6-late-provider-sum.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seller refunds two packages of one checkout and has no webhook; the card provider's answer after the
 *   second refund does not hold it yet. A chargeback the provider reports afterwards is counted beside both refunds.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg6-late-provider-sum.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-29 — The card provider answers again when it reports the chargeback.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { ALICE, BOB, CAROL } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { recordAuthorRefund } = await import('../../src/commerce/sale-refund-books.js');
const { getPaymentHandler } = await import('../../src/commerce/payment-handlers.js');

const EUR = 1_000_000;
let shop: Awaited<ReturnType<typeof membershipShop>>;
beforeEach(async () => {
  resetVatSeedCache(); stripe.reset();
  shop = await membershipShop(stripe);
  registerSellableResolver({
    kind: 'app-tool',
    async resolve(_s, _c, ref) {
      return {
        kind: 'app-tool', agentGaii: ALICE, agentName: String(ref.app), offerId: 'lookup', title: 'Lookup', sellerOwner: 'alice', sellerGhii: ALICE,
        unitPrice: 10 * EUR, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined, async fulfill() { return { result: {} }; },
      };
    },
  });
});

describe('two refunds of 2.50 here', () => {
  it.each([['holds both (control)', 'both'], ['holds the first only', 'first'], ['is missing', 'none']])('the provider\'s answer after the second %s', async (_what, says) => {
    const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'app-tool', app: 'news' }] as never });
    await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
    const payment = [...stripe.intents.keys()].at(-1)!;
    const refund = async () => recordAuthorRefund(shop.storage, shop.config, {
      handler: getPaymentHandler('com.stripe.spt')!, seller: { ghii: ALICE, owner: 'alice', psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined },
      payment, amount: 2.5 * EUR, currency: 'EUR', what: 'Refund', test: false,
    });
    const state = async () => ({
      fee: (await shop.value<{ fee: number }>(CAROL, `commerce.platform-fee.${payment}`))?.fee,
      back: (await shop.storage.listVouchers({ ownerGhii: ALICE })).filter(v => v.direction === 'expense').reduce((n, v) => n + v.amountMinor, 0),
    });
    stripe.refundByHand(payment, 250);
    await refund();
    expect(await state()).toEqual({ fee: 750_000, back: 250 });
    if (says === 'both') stripe.refundByHand(payment, 250);
    if (says === 'none') stripe.failures.push({ match: /GET payment_intents/, how: 'down', times: 9 });
    await refund();
    expect.soft(await state(), 'after the second refund').toEqual({ fee: 500_000, back: 500 });
    // Stripe answers again when it reports: the webhook asks it what went back.
    stripe.failures.length = 0;
    const h = await stripeWebhook(shop.storage, shop.config, 'alice');
    try {
      await h.deliver('charge.dispute.closed', { object: 'dispute', id: 'dp_1', charge: 'ch_1', payment_intent: payment, amount: 100, currency: 'eur', status: 'lost' });
    } finally { await h.close(); }
    expect(await state(), 'after the chargeback').toEqual({ fee: 400_000, back: 600 });
  });
});
