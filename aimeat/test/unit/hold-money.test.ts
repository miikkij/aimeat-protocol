/**
 * @file test/unit/hold-money.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The money of a hold: which rail reserves it (a seller with a live card key never gets test
 *   money), what the capture books (the operator's fee, the beneficiary shares and the income, once per
 *   payment), and what a full refund takes back. A test payment and an event of Stripe's test mode book
 *   nothing (security review portion 43, F-11da83ce7d, F-9bea51658d). Real SQLite, the node's own rails and
 *   webhook route; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hold-money.test.ts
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
const { putSplit } = await import('../../src/commerce/beneficiary-split.js');
const { listBeneficiaryEntries } = await import('../../src/commerce/beneficiary-book.js');
const { createHold, captureHold, getHold, listHolds, releaseHold } = await import('../../src/commerce/hold-book.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });

const EUR = 1_000_000;
const place = (more: object = {}) => createHold(shop.storage, shop.config, {
  buyerOwner: 'bob', buyerIdentity: BOB, sellerOwner: 'alice', amount: 80 * EUR, currency: 'EUR', purpose: 'bid', reference: 'map-1', instrument: 'pm_card', ...more,
});
const capture = (id: string, amount?: number) => captureHold(shop.storage, shop.config, 'alice', id, amount);
const noKey = () => shop.put(ALICE, 'commerce.psp', {});
/** The vouchers in alice's books: direction, payment and the amount in micros. */
const books = async () => (await shop.storage.listVouchers({ ownerGhii: ALICE })).map(v => [v.direction, v.trackingCode, v.amountMinor * 10_000]);
/** The operator's fee record of a payment, as the operator reads it. */
const feeOf = (payment: string) => shop.value<{ fee: number; reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`);
/** Every share booked to dave: the amount and the state. */
const shares = async () => (await listBeneficiaryEntries(shop.storage, DAVE)).map(e => [e.amount, e.status]);
/** Alice shares a fifth of what her bids bring with dave. */
const split = () => putSplit(shop.storage, {
  providerGhii: ALICE, ext: 'hold', action: 'bid', poolPercent: 20, beneficiaries: [{ ghii: DAVE, weight: 1, note: '' }], createdBy: ALICE,
});
const refusal = async (p: Promise<unknown>): Promise<unknown> => p.then(() => 'no refusal', (e: { code?: string; statusCode?: number }) => `${e.statusCode} ${e.code}`);

describe('which rail reserves the money', () => {
  it('ATTACK: a hold toward a seller with a live key, no rail named, is reserved on the card', async () => {
    const hold = await place();
    expect(hold).toMatchObject({ status: 'held', handler: 'com.stripe.spt' });
    expect(hold.test).toBeUndefined();
    expect(stripe.intents.get(hold.trackingCode)).toMatchObject({ status: 'requires_capture', amount: 8000 });
  });

  it('ATTACK: test money named toward a seller with a live key is refused, and no hold is left', async () => {
    expect(await refusal(place({ handlerId: 'test.money' }))).toBe('409 PAYMENT_MISMATCH');
    expect(await listHolds(shop.storage, shop.config, 'bob', 'buyer', 10)).toEqual([]);
    expect(await listHolds(shop.storage, shop.config, 'alice', 'seller', 10)).toEqual([]);
  });

  it('a seller without a key still takes a test hold, which both sides read as a test, and ATTACK: its capture books nothing', async () => {
    await noKey();
    await split();
    const hold = await place();
    expect(hold).toMatchObject({ status: 'held', handler: 'test.money', test: true });
    expect(await capture(hold.id, 60 * EUR)).toMatchObject({ status: 'captured', capturedAmount: 60 * EUR, test: true });
    expect((await getHold(shop.storage, shop.config, 'bob', hold.id)).test).toBe(true);
    expect((await listHolds(shop.storage, shop.config, 'alice', 'seller', 10))[0]?.test).toBe(true);
    expect(await books()).toEqual([]);
    expect(await feeOf(hold.trackingCode)).toBeNull();
    expect(await shares()).toEqual([]);
  });

  it('a seller with a test key: a named test rail works, and ATTACK: a card hold there is marked and books nothing', async () => {
    await shop.sellerKey('sk_test_stand_in');
    expect(await place({ handlerId: 'test.money' })).toMatchObject({ status: 'held', test: true });
    const card = await place({ reference: 'map-2' });
    expect(card).toMatchObject({ handler: 'com.stripe.spt', test: true });
    await capture(card.id);
    expect(await books()).toEqual([]);
    expect(await feeOf(card.trackingCode)).toBeNull();
  });
});

describe('what a captured hold books', () => {
  it('ATTACK: the operator\'s fee, the shares of the declared split and the income, on the amount captured', async () => {
    await split();
    const hold = await place();
    expect(await feeOf(hold.trackingCode)).toBeNull();
    const done = await capture(hold.id, 60 * EUR);
    // The operator's fee is a tenth of 60 EUR; dave has a fifth of the 54 EUR left.
    expect(done).toMatchObject({ status: 'captured', capturedAmount: 60 * EUR, fee: 6 * EUR });
    expect(await feeOf(hold.trackingCode)).toMatchObject({ fee: 6 * EUR, currency: 'EUR', sellerGhii: ALICE, buyerGhii: BOB, trackingCode: hold.trackingCode });
    expect(await shares()).toEqual([[10_800_000, 'accrued']]);
    expect(await books()).toEqual([['income', hold.trackingCode, 60 * EUR]]);
  });

  it('two captures at once book it once', async () => {
    await split();
    const hold = await place();
    const out = await Promise.allSettled([capture(hold.id), capture(hold.id)]);
    expect(out.filter(o => o.status === 'fulfilled')).toHaveLength(1);
    expect(await shares()).toEqual([[14_400_000, 'accrued']]);
    expect(await books()).toEqual([['income', hold.trackingCode, 80 * EUR]]);
  });

  it('a capture Stripe did not answer, asked again, books it once', async () => {
    await split();
    const hold = await place();
    stripe.failures.push({ match: /\/capture$/, how: 'lost', times: 1 }, { match: /^GET payment_intents\/pi_/, how: 'down', times: 1 });
    expect(await refusal(capture(hold.id, 50 * EUR))).toMatch(/^502 /);
    expect(await books()).toEqual([]);
    expect(await shares()).toEqual([]);
    // Asked again for another sum: what Stripe took the first time is what counts.
    expect(await capture(hold.id, 70 * EUR)).toMatchObject({ status: 'captured', capturedAmount: 50 * EUR, fee: 5 * EUR });
    expect(await shares()).toEqual([[9 * EUR, 'accrued']]);
    expect(await books()).toEqual([['income', hold.trackingCode, 50 * EUR]]);
  });

  it('a released hold books nothing', async () => {
    await split();
    const hold = await place();
    await releaseHold(shop.storage, shop.config, 'bob', hold.id);
    expect(stripe.intents.get(hold.trackingCode)?.status).toBe('canceled');
    expect(await books()).toEqual([]);
    expect(await feeOf(hold.trackingCode)).toBeNull();
    expect(await shares()).toEqual([]);
  });
});

describe('a captured hold whose payment went back', () => {
  /** Stripe's report of a refund of `minor` cents of what the hold captured. */
  const report = (payment: string, minor: number, of: number) => ({
    id: 'ch_unit', payment_intent: payment, amount: of, amount_captured: of, amount_refunded: minor, refunded: minor >= of, currency: 'eur', description: 'AIMEAT hold map-1',
  });

  it('ATTACK: a full refund takes back the fee and the shares and says so on the hold, once; a part takes its part, once', async () => {
    await split();
    const hold = await place();
    await capture(hold.id, 60 * EUR);
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    try {
      expect(await hook.deliver('charge.refunded', report(hold.trackingCode, 1000, 6000))).toMatchObject({ status: 200, data: { action: 'refund_booked' } });
      expect((await feeOf(hold.trackingCode))?.reversedAt).toBeUndefined();
      // A sixth of the sale went back, so a sixth of the fee and of the accrued share did too; the same report again takes no more.
      expect(await shares()).toEqual([[9 * EUR, 'accrued']]);
      expect((await feeOf(hold.trackingCode))?.fee).toBe(5 * EUR);
      await hook.deliver('charge.refunded', report(hold.trackingCode, 1000, 6000));
      expect(await shares()).toEqual([[9 * EUR, 'accrued']]);
      expect((await feeOf(hold.trackingCode))?.fee).toBe(5 * EUR);

      const full = await hook.deliver('charge.refunded', report(hold.trackingCode, 6000, 6000));
      expect(full).toMatchObject({ status: 200, data: { action: 'refund_booked' } });
      expect(full.data.detail).toContain(hold.id);
      const reversedAt = (await feeOf(hold.trackingCode))?.reversedAt;
      expect(reversedAt).toEqual(expect.any(String));
      expect(await shares()).toEqual([[10_800_000, 'reversed']]);
      const bobs = await getHold(shop.storage, shop.config, 'bob', hold.id);
      expect(bobs).toMatchObject({ status: 'captured', refundedAt: expect.any(String) });
      expect((await getHold(shop.storage, shop.config, 'alice', hold.id)).refundedAt).toBe(bobs.refundedAt);
      const after = await books();
      expect(after.map(v => [v[0], v[2]]).sort()).toEqual([['expense', 10 * EUR], ['expense', 50 * EUR], ['income', 60 * EUR]]);

      expect(await hook.deliver('charge.refunded', report(hold.trackingCode, 6000, 6000))).toMatchObject({ status: 200, data: { action: 'refund_booked_before' } });
      expect(await books()).toEqual(after);
      expect((await feeOf(hold.trackingCode))?.reversedAt).toBe(reversedAt);
    } finally { await hook.close(); }
  });

  it('another seller\'s refund with the same id changes nothing', async () => {
    const hold = await place();
    await capture(hold.id);
    const hook = await stripeWebhook(shop.storage, shop.config, 'dave');
    try {
      await hook.deliver('charge.refunded', report(hold.trackingCode, 8000, 8000));
      expect((await feeOf(hold.trackingCode))?.reversedAt).toBeUndefined();
      expect((await getHold(shop.storage, shop.config, 'bob', hold.id)).refundedAt).toBeUndefined();
    } finally { await hook.close(); }
  });
});

describe('an event of Stripe\'s test mode', () => {
  it('ATTACK: books no payment, no refund and no payout; a live event still does', async () => {
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    try {
      const paid = { id: 'pi_other', amount: 500, amount_received: 500, currency: 'eur' };
      const back = { id: 'ch_other', payment_intent: 'pi_other', amount: 500, amount_captured: 500, amount_refunded: 500, refunded: true, currency: 'eur' };
      for (const [type, object] of [['payment_intent.succeeded', paid], ['charge.refunded', back], ['payout.paid', { id: 'po_1', amount: 700, currency: 'eur' }]] as const) {
        expect(await hook.deliver(type, object, undefined, false)).toMatchObject({ status: 200, data: { action: 'test_event_not_booked' } });
      }
      expect(await books()).toEqual([]);
      expect(await hook.deliver('payment_intent.succeeded', paid, undefined, true)).toMatchObject({ status: 200, data: { action: 'charge_booked' } });
      expect(await books()).toEqual([['income', 'pi_other', 5 * EUR]]);
    } finally { await hook.close(); }
  });
});
