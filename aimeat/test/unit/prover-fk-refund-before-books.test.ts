/**
 * @file test/unit/prover-fk-refund-before-books.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment that goes back before its sale is booked leaves no fee owed to the operator and no share owed to a beneficiary.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk-refund-before-books.test.ts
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
const { ALICE, BOB, CAROL, DAVE } = await import('../helpers/checkout-fixture.js');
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
const { putSplit } = await import('../../src/commerce/beneficiary-split.js');
const { listBeneficiaryEntries } = await import('../../src/commerce/beneficiary-book.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { sweepStoppedCheckouts } = await import('../../src/commerce/session-close.js');

const EUR = 1_000_000;
/** What happens while the bought tool runs, with the payment's id. */
let during: (payment: string) => Promise<void> = async () => {};
beforeEach(async () => {
  during = async () => {};
  registerSellableResolver({
    kind: 'app-tool',
    async resolve() {
      return {
        kind: 'app-tool', agentGaii: ALICE, agentName: 'news', offerId: 'lookup', title: 'Lookup in news', sellerOwner: 'alice', sellerGhii: ALICE,
        unitPrice: 10 * EUR, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined,
        async fulfill(_ctx, { payment }) { await during(payment!.trackingCode!); return { result: { found: 1 } }; },
      };
    },
  });
  await putSplit(shop.storage, { providerGhii: ALICE, ext: 'apptool:alice/news', action: 'lookup', poolPercent: 20, beneficiaries: [{ ghii: DAVE, weight: 1, note: '' }], createdBy: ALICE });
});
const open = () => createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'app-tool', app: 'news' }] as never });
const complete = (s: Awaited<ReturnType<typeof open>>) => completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
const owed = async (payment: string) => ({
  fee: !(await shop.value<{ reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`))?.reversedAt,
  shares: (await listBeneficiaryEntries(shop.storage, DAVE)).map(e => e.status),
});

describe('a refund that comes before the bookings', () => {
  it('the seller refunds while the tool still runs', async () => {
    let payment = '';
    during = async (p) => { payment = p; stripe.refundByHand(p); expect(await reported(p, 1000, 1000)).toMatchObject({ status: 200 }); };
    await complete(await open());
    expect(await owed(payment)).toEqual({ fee: false, shares: ['reversed'] });
  });

  it('the last writes of a delivered checkout failed, the seller refunds, and the hourly run makes them', async () => {
    const s = await open();
    const real = shop.storage.setMemory.bind(shop.storage);
    let down = true;
    shop.storage.setMemory = async (rec) => { if (down && rec.key.startsWith('commerce.order.')) throw new Error('the disk is full'); return real(rec); };
    await expect(complete(s)).rejects.toThrow('the disk is full');
    down = false;
    const payment = [...stripe.intents.keys()].at(-1)!;
    stripe.refundByHand(payment);
    expect(await reported(payment, 1000, 1000)).toMatchObject({ status: 200 });
    expect(await sweepStoppedCheckouts(shop.storage, shop.config, Date.now() + 10 * 60_000)).toMatchObject({ closed: 1 });
    expect(await owed(payment)).toEqual({ fee: false, shares: ['reversed'] });
  });
});
