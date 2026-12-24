/**
 * @file test/unit/prover-mg3-dispute.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A lost chargeback takes the fee and the shares back by the disputed amount: on a captured hold,
 *   on a cart whose undelivered line was refunded, beside a refund at the same moment, and after a refund
 *   whose voucher a locked fiscal year refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-mg3-dispute.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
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
const { fiscalYearForDate } = await import('../../src/services/finance/fiscal-years.js');
const { putSplit } = await import('../../src/commerce/beneficiary-split.js');
const { listBeneficiaryEntries } = await import('../../src/commerce/beneficiary-book.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { createHold, captureHold } = await import('../../src/commerce/hold-book.js');
const { recordAuthorRefund } = await import('../../src/commerce/sale-refund-books.js');
const { getPaymentHandler } = await import('../../src/commerce/payment-handlers.js');

const EUR = 1_000_000;
let shop: Awaited<ReturnType<typeof membershipShop>>;
/** What runs while the first line is delivered. */
let during: (() => Promise<unknown>) | null = null;

beforeEach(async () => {
  resetVatSeedCache();
  stripe.reset();
  during = null;
  shop = await membershipShop(stripe);
  registerSellableResolver({
    kind: 'app-tool',
    async resolve(_storage, _config, ref) {
      return {
        kind: 'app-tool', agentGaii: ALICE, agentName: String(ref.app), offerId: 'lookup', title: `Lookup in ${String(ref.app)}`,
        sellerOwner: 'alice', sellerGhii: ALICE, unitPrice: 10 * EUR, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined,
        async fulfill() {
          if (ref.app === 'broken') throw new Error('the tool stopped');
          await during?.();
          return { result: {} };
        },
      };
    },
  });
  await putSplit(shop.storage, { providerGhii: ALICE, ext: 'apptool:alice/news', action: 'lookup', poolPercent: 20, beneficiaries: [{ ghii: DAVE, weight: 1, note: '' }], createdBy: ALICE });
  await putSplit(shop.storage, { providerGhii: ALICE, ext: 'hold', action: 'bid', poolPercent: 20, beneficiaries: [{ ghii: DAVE, weight: 1, note: '' }], createdBy: ALICE });
});

const lastPayment = () => [...stripe.intents.keys()].at(-1)!;
async function buy(...apps: string[]): Promise<string> {
  const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: apps.map(app => ({ kind: 'app-tool', app })) as never });
  await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
  return lastPayment();
}
type Hook = Awaited<ReturnType<typeof stripeWebhook>>;
async function withHook<T>(act: (h: Hook) => Promise<T>): Promise<T> {
  const h = await stripeWebhook(shop.storage, shop.config, 'alice');
  try { return await act(h); } finally { await h.close(); }
}
const lost = (h: Hook, payment: string, cents: number, id?: string) =>
  h.deliver('charge.dispute.closed', { object: 'dispute', id: 'dp_1', charge: 'ch_1', payment_intent: payment, amount: cents, currency: 'eur', status: 'lost' }, id);
const refunded = (h: Hook, payment: string, cents: number, of: number, id?: string, created?: number) =>
  h.deliver('charge.refunded', { id: 'ch_1', payment_intent: payment, amount: of, amount_captured: of, amount_refunded: cents, refunded: cents >= of, currency: 'eur', description: 'AIMEAT checkout cs_1' }, id, undefined, created);
const feeOf = (payment: string) => shop.value<{ fee: number; reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`);
const share = async () => (await listBeneficiaryEntries(shop.storage, DAVE)).map(e => [e.amount, e.status]);
const books = async () => (await shop.storage.listVouchers({ ownerGhii: ALICE })).map(v => [v.direction, v.amountMinor]).sort();

describe('a lost chargeback', () => {
  it('of a quarter of a captured hold takes a quarter of the fee and of the share', async () => {
    const hold = await createHold(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, sellerOwner: 'alice', amount: 80 * EUR, currency: 'EUR', purpose: 'bid', reference: 'map-1', instrument: 'pm_card' });
    await captureHold(shop.storage, shop.config, 'alice', hold.id);
    expect(await share()).toEqual([[14_400_000, 'accrued']]);
    await withHook(h => lost(h, hold.trackingCode, 2000));
    expect({ share: await share(), fee: (await feeOf(hold.trackingCode))?.fee, ended: (await feeOf(hold.trackingCode))?.reversedAt })
      .toEqual({ share: [[10_800_000, 'accrued']], fee: 6 * EUR, ended: undefined });
  });

  it('of a part of a cart whose undelivered line was refunded takes only the disputed part', async () => {
    await withHook(async h => {
      // Stripe reports the payment while the lines are being delivered: 20 EUR for two lines.
      during = () => h.deliver('payment_intent.succeeded', { id: lastPayment(), amount_received: 2000, currency: 'eur' });
      const payment = await buy('news', 'broken');
      await refunded(h, payment, 1000, 2000);
      expect(await books()).toEqual([['expense', 1000], ['income', 2000]]);
      expect((await feeOf(payment))?.fee).toBe(1 * EUR);
      expect(await share()).toEqual([[1_800_000, 'accrued']]);
      await lost(h, payment, 250);
      expect({ share: await share(), fee: (await feeOf(payment))?.fee, ended: (await feeOf(payment))?.reversedAt })
        .toEqual({ share: [[1_350_000, 'accrued']], fee: 750_000, ended: undefined });
    });
  });

  it.each(['chargeback', 'refund'])('or a refund of the whole payment leaves the books at zero when an undelivered line could not be refunded: %s', async (kind) => {
    stripe.failures.push({ match: /refunds/, how: 'refuse', times: 9 });
    const payment = await buy('news', 'broken');
    await withHook(async h => {
      expect((await h.deliver('payment_intent.succeeded', { id: payment, amount_received: 2000, currency: 'eur' })).data.action).toBe('charge_booked_before');
      // The seller got 20 EUR and lost 20 EUR.
      await (kind === 'chargeback' ? lost(h, payment, 2000) : refunded(h, payment, 2000, 2000));
    });
    const sum = async (d: string) => (await books()).filter(([x]) => x === d).reduce((n, [, v]) => n + (v as number), 0);
    expect(await sum('income') - await sum('expense')).toBe(0);
  });

  it('and a refund reported at the same moment are both counted and both booked', async () => {
    const payment = await buy('news');
    const real = shop.storage.listVouchers.bind(shop.storage);
    await withHook(async h => {
      // The chargeback is reported while the refund's request has read the books and has written nothing yet.
      let first = true;
      shop.storage.listVouchers = async (q) => {
        const read = await real(q);
        if (first && q.trackingCode === payment) { first = false; await lost(h, payment, 250); }
        return read;
      };
      await refunded(h, payment, 250, 1000);
    });
    expect({ books: await books(), fee: (await feeOf(payment))?.fee, share: await share() })
      .toEqual({ books: [['expense', 250], ['expense', 250], ['income', 1000]], fee: 500_000, share: [[900_000, 'accrued']] });
  });

  it.each(['chargeback', 'refund'])('and a refund the seller makes on this node are both counted, %s first', async (first) => {
    const payment = await buy('news');
    const psp = (await shop.value(ALICE, 'commerce.psp')) ?? undefined;
    const refund = async () => {
      stripe.refundByHand(payment, 250);
      await recordAuthorRefund(shop.storage, shop.config, {
        handler: getPaymentHandler('com.stripe.spt')!, seller: { ghii: ALICE, owner: 'alice', psp }, payment, amount: 2.5 * EUR, currency: 'EUR', what: 'Refund', test: false,
      });
    };
    await withHook(async h => {
      if (first === 'refund') await refund();
      await lost(h, payment, 250);
      if (first === 'chargeback') await refund();
      // Stripe reports the seller's refund too, and it changes nothing.
      await refunded(h, payment, 250, 1000);
    });
    expect({ books: await books(), fee: (await feeOf(payment))?.fee, share: await share() })
      .toEqual({ books: [['expense', 250], ['expense', 250], ['income', 1000]], fee: 500_000, share: [[900_000, 'accrued']] });
  });

  it('that a memory route writes into the seller\'s own namespace changes nothing', async () => {
    const payment = await buy('news');
    const at = new Date().toISOString();
    await shop.storage.setMemory({
      key: `commerce.went-back.${payment}`, ownerGaii: ALICE, value: { refunds: 1000, charged: 1000, lost: {} }, visibility: 'private', tags: [], ttlHours: null,
      version: 1, createdAt: at, updatedAt: at,
    });
    await withHook(h => lost(h, payment, 250));
    expect((await feeOf(payment))?.fee).toBe(750_000);
  });

  it('after a refund whose voucher a locked year refused is counted with that refund', async () => {
    const payment = await buy('news');
    const y = new Date().getUTCFullYear() - 1;
    const year = await fiscalYearForDate(shop.storage, ALICE, `${y}-12-30`, { companyId: null, organismId: null });
    await shop.storage.setFiscalYearLocked(year.id, true, new Date().toISOString());
    await withHook(async h => {
      expect((await refunded(h, payment, 250, 1000, 'evt_late', Date.UTC(y, 11, 30) / 1000)).data.action).toBe('rejected_locked_fiscal_year');
      expect((await feeOf(payment))?.fee).toBe(750_000);
      await lost(h, payment, 250);
    });
    expect((await feeOf(payment))?.fee).toBe(500_000);
  });
});
