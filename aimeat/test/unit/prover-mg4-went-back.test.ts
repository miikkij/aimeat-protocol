/**
 * @file test/unit/prover-mg4-went-back.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What went back of one payment is counted once: a lost chargeback that the payment provider's
 *   answer about the payment holds too, money of an undelivered line that a chargeback took, an undelivered
 *   line the seller still owes, and an income voucher the seller reversed by hand to book its VAT.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg4-went-back.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
/** Cents a lost chargeback of a part of a payment took, by payment: what Stripe answers for its disputes. */
const lostAtStripe = new Map<string, number>();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => {
    const id = /\/disputes\?.*payment_intent=([^&]+)/.exec(url)?.[1];
    if (id && lostAtStripe.has(id)) {
      return Promise.resolve(new Response(JSON.stringify({ data: [{ id: 'dp_1', payment_intent: id, status: 'lost', amount: lostAtStripe.get(id) }] })));
    }
    return stripe.fetch(url, init);
  },
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { ALICE, BOB, CAROL, DAVE } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { bookVoucher, reverseVoucher } = await import('../../src/services/finance/vouchers.js');
const { putSplit } = await import('../../src/commerce/beneficiary-split.js');
const { listBeneficiaryEntries } = await import('../../src/commerce/beneficiary-book.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { recordAuthorRefund } = await import('../../src/commerce/sale-refund-books.js');
const { getPaymentHandler } = await import('../../src/commerce/payment-handlers.js');

const EUR = 1_000_000;
let shop: Awaited<ReturnType<typeof membershipShop>>;

beforeEach(async () => {
  resetVatSeedCache();
  stripe.reset();
  lostAtStripe.clear();
  shop = await membershipShop(stripe);
  registerSellableResolver({
    kind: 'app-tool',
    async resolve(_storage, _config, ref) {
      return {
        kind: 'app-tool', agentGaii: ALICE, agentName: String(ref.app), offerId: 'lookup', title: `Lookup in ${String(ref.app)}`,
        sellerOwner: 'alice', sellerGhii: ALICE, unitPrice: 10 * EUR, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined,
        async fulfill() {
          if (ref.app === 'broken') throw new Error('the tool stopped');
          return { result: {} };
        },
      };
    },
  });
  await putSplit(shop.storage, { providerGhii: ALICE, ext: 'apptool:alice/news', action: 'lookup', poolPercent: 20, beneficiaries: [{ ghii: DAVE, weight: 1, note: '' }], createdBy: ALICE });
});

async function buy(...apps: string[]): Promise<string> {
  const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: apps.map(app => ({ kind: 'app-tool', app })) as never });
  await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
  return [...stripe.intents.keys()].at(-1)!;
}
type Hook = Awaited<ReturnType<typeof stripeWebhook>>;
async function withHook<T>(act: (h: Hook) => Promise<T>): Promise<T> {
  const h = await stripeWebhook(shop.storage, shop.config, 'alice');
  try { return await act(h); } finally { await h.close(); }
}
/** The bank decides for the buyer: Stripe's own answers say so from now on. */
function loseAtStripe(payment: string, cents: number): void {
  stripe.intents.get(payment)!.charge.disputed = true;
  lostAtStripe.set(payment, cents);
}
const lost = (h: Hook, payment: string, cents: number, id?: string) =>
  h.deliver('charge.dispute.closed', { object: 'dispute', id: 'dp_1', charge: 'ch_1', payment_intent: payment, amount: cents, currency: 'eur', status: 'lost' }, id);
const refunded = (h: Hook, payment: string, cents: number, of: number, id?: string) =>
  h.deliver('charge.refunded', { id: 'ch_1', payment_intent: payment, amount: of, amount_captured: of, amount_refunded: cents, refunded: cents >= of, currency: 'eur', description: 'AIMEAT checkout cs_1' }, id);
const refundHere = async (payment: string, cents: number) => {
  stripe.refundByHand(payment, cents);
  await recordAuthorRefund(shop.storage, shop.config, {
    handler: getPaymentHandler('com.stripe.spt')!, seller: { ghii: ALICE, owner: 'alice', psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined },
    payment, amount: cents * 10_000, currency: 'EUR', what: 'Refund', test: false,
  });
};
const vouchers = () => shop.storage.listVouchers({ ownerGhii: ALICE });
const books = async () => (await vouchers()).map(v => [v.direction, v.amountMinor]).sort();
/** The fee and the share of the sale now; `null` when the whole sale is taken back. */
const state = async (payment: string) => {
  const fee = await shop.value<{ fee: number; reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`);
  const [share] = await listBeneficiaryEntries(shop.storage, DAVE);
  return { fee: fee?.reversedAt ? null : fee?.fee, share: share?.status === 'reversed' ? null : share?.amount };
};

describe('what went back of a payment is counted once', () => {
  it.each(['report', 'refund'])('A: a refund the seller makes here after a lost chargeback that Stripe holds: the %s first', async (first) => {
    const payment = await buy('news');
    loseAtStripe(payment, 250);
    await withHook(async h => {
      if (first === 'report') await lost(h, payment, 250);
      await refundHere(payment, 250);
      if (first === 'refund') await lost(h, payment, 250);
    });
    // 5 of 10 EUR went back.
    expect({ ...await state(payment), books: await books() })
      .toEqual({ fee: 500_000, share: 900_000, books: [['expense', 250], ['expense', 250], ['income', 1000]] });
  });

  it.each(['the same report again', 'one more refund'])('B: a chargeback took the money of an undelivered line, then the seller refunds a part: %s', async (next) => {
    stripe.failures.push({ match: /refunds/, how: 'refuse', times: 9 });
    const payment = await buy('news', 'broken');
    await withHook(async h => {
      await lost(h, payment, 1000);
      expect(await state(payment)).toEqual({ fee: 1 * EUR, share: 1_800_000 });
      await refunded(h, payment, 500, 2000, 'evt_r');
      expect(await state(payment)).toEqual({ fee: 500_000, share: 900_000 });
      if (next === 'one more refund') await refunded(h, payment, 600, 2000);
      else await refunded(h, payment, 500, 2000, 'evt_r');
    });
    expect(await state(payment)).toEqual(next === 'one more refund' ? { fee: 400_000, share: 720_000 } : { fee: 500_000, share: 900_000 });
  });

  it('C: the seller reversed the income voucher and booked it again with its VAT, then a quarter is refunded', async () => {
    const payment = await buy('news');
    const [income] = await vouchers();
    await reverseVoucher(shop.storage, ALICE, income!.id, 'VAT was missing');
    await bookVoucher(shop.storage, ALICE, {
      date: income!.date, description: 'Lookup', direction: 'income', source: 'manual', amountMinor: 1000, currency: 'EUR',
    } as never);
    await withHook(h => refunded(h, payment, 250, 1000));
    expect(await state(payment)).toEqual({ fee: 750_000, share: 1_350_000 });
  });

  it('a refund after the seller reversed the voucher of a chargeback by hand books the refund only', async () => {
    const payment = await buy('news');
    await withHook(async h => {
      await lost(h, payment, 250);
      const expense = (await vouchers()).find(v => v.direction === 'expense');
      await reverseVoucher(shop.storage, ALICE, expense!.id, 'booked in another system');
      await refunded(h, payment, 250, 1000);
    });
    expect({ ...await state(payment), books: await books() })
      .toEqual({ fee: 500_000, share: 900_000, books: [['expense', 250], ['expense', 250], ['income', 1000], ['income', 250]] });
  });

  it('D: the seller refunds a part of the delivered line and the buyer charges the undelivered one back', async () => {
    stripe.failures.push({ match: /refunds/, how: 'refuse', times: 9 });
    const payment = await buy('news', 'broken');
    stripe.failures.length = 0;
    await refundHere(payment, 250);
    expect({ ...await state(payment), books: await books() }).toEqual({ fee: 750_000, share: 1_350_000, books: [['expense', 250], ['income', 1000]] });
    loseAtStripe(payment, 1000);
    await withHook(h => lost(h, payment, 1000));
    // The buyer paid 20 and got 12.50: the undelivered 10 and 2.50 of the delivered line.
    expect({ ...await state(payment), books: await books() }).toEqual({ fee: 750_000, share: 1_350_000, books: [['expense', 250], ['income', 1000]] });
  });
});
