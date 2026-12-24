/**
 * @file test/unit/checkout-money-outcomes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the money of a checkout ends when something fails after the charge began (security
 *   review portion 34): a later line that cannot be delivered (F-4e17898991), a card charge or a stablecoin
 *   settlement nobody answered about (F-8e15f49456, F-c409b47272), a completion that stopped before its
 *   last writes (F-4abec88323), an expiry decided on an old copy (F-2de9ba9175), and the records of
 *   payments that were not returned (F-435ef76d41, F-1da4aa5557).
 *
 *   Real SQLite, the real session service and handlers; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-money-outcomes.test.ts
 * @version-history
 *   2026-12-23 — The payout's fixture is a share of a test payment to a verified beneficiary, with stablecoin
 *     payments on; the assertions are unchanged (security review portion 43, F-83a4822b54, F-08663ae7a7).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { checkoutShop, noticesOf, orderOf, recordOf, ALICE, DAVE, BOB, CAROL } = await import('../helpers/checkout-fixture.js');
const { completeSession, getSession, updateSessionItems } = await import('../../src/commerce/session-service.js');
const { recordUndeliveredPayment } = await import('../../src/commerce/undelivered-payment.js');
const { getPaymentHandler } = await import('../../src/commerce/payment-handlers.js');
const { x402PaymentHandler } = await import('../../src/commerce/x402-handler.js');
const { quoteBeneficiaryPayout, settleBeneficiaryPayout } = await import('../../src/commerce/beneficiary-payout.js');
const { putApproval } = await import('../../src/commerce/beneficiary-release.js');
const { putRecord } = await import('../../src/commerce/platform-fee.js');
const { sweepLapsedMemberships } = await import('../../src/services/app/member-sweep.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;

const SPT = 'com.stripe.spt';
let shop: Shop;
beforeEach(async () => { stripe.reset(); shop = await checkoutShop(); });

const pay = async (id: string, card = 'pm_card') => completeSession(shop.storage, shop.config, await shop.read(id), SPT, card).then(
  s => ({ ok: true as const, session: s }), (e: { code?: string; statusCode?: number; message: string }) => ({ ok: false as const, code: e.code, status: e.statusCode, message: e.message }));
const fees = () => recordOf(shop.storage, CAROL, 'commerce.platform-fee.');
const agedBy = (id: string, minutes: number, change: Record<string, unknown> = {}) =>
  shop.edit(id, s => ({ ...s, updatedAt: new Date(Date.now() - minutes * 60_000).toISOString(), ...change }));
const hourly = () => sweepLapsedMemberships(shop.storage, shop.config);

describe('a line that cannot be delivered', () => {
  it('after another line was: the buyer pays for what they got, and only that goes on the books', async () => {
    shop.prices.set('book', 5_000_000); shop.prices.set('pen', 2_000_000); shop.prices.set('cap', 3_000_000);
    const s = await shop.open(['book', 'pen', 'cap']);
    shop.broken.set('pen', 'the pen machine stopped');
    const r = await pay(s.id);
    expect(r.ok).toBe(true);
    expect(shop.delivered).toEqual(['book']);
    expect(stripe.held()).toBe(500);
    const done = await shop.read(s.id);
    expect(done).toMatchObject({ status: 'completed', total: 5_000_000, receipt: { charged: 5_000_000, fee: 500_000, earned: 4_500_000 } });
    expect(done.items.map(i => i.offerId)).toEqual(['book']);
    expect(done.undelivered).toMatchObject({ amount: 5_000_000, refund: 'refunded', message: expect.stringMatching(/The pen.*The cap.*the pen machine stopped.*5\.00 EUR, was refunded/s) });
    expect((await orderOf(shop.storage, ALICE, s.id))?.items.map(i => i.offerId)).toEqual(['book']);
    expect((await fees()).map(f => f.fee)).toEqual([500_000]);
    expect(await noticesOf(shop.storage, BOB)).toContain('purchase_part_undelivered');
    // The same checkout cannot be completed again for another delivery of the book.
    expect(await pay(s.id)).toMatchObject({ ok: false, code: 'SESSION_NOT_OPEN' });
    expect(shop.delivered).toEqual(['book']);
  });

  it('USE: when it is the first line, all of the money goes back and the checkout stays open for another try', async () => {
    const s = await shop.open(['pen', 'book']);
    shop.broken.set('pen', 'the pen machine stopped');
    expect(await pay(s.id)).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED', message: expect.stringContaining('The payment was refunded.') });
    expect(stripe.held()).toBe(0);
    expect(shop.delivered).toEqual([]);
    shop.broken.clear();
    expect(await pay(s.id)).toMatchObject({ ok: true });
    expect(shop.delivered).toEqual(['pen', 'book']);
    expect(stripe.held()).toBe(1000);
  });

  it('a part that cannot be refunded is kept for the seller with its own amount', async () => {
    shop.prices.set('pen', 2_000_000);
    const s = await shop.open(['book', 'pen']);
    shop.broken.set('pen', 'gone');
    stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 9 });
    expect(await pay(s.id)).toMatchObject({ ok: true });
    const kept = await recordOf(shop.storage, ALICE, 'commerce.undelivered.');
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ amount: 2_000_000, status: 'open', items: ['The pen'] });
    expect((await shop.read(s.id)).undelivered).toMatchObject({ refund: 'failed', message: expect.stringContaining('NOT returned') });
  });
});

describe('a card charge Stripe did not answer about', () => {
  it('is asked again with the same key: one charge, and the order is delivered', async () => {
    const s = await shop.open(['book']);
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 1 });
    expect(await pay(s.id)).toMatchObject({ ok: true });
    expect(stripe.intents.size).toBe(1);
  });

  it('still unanswered: the seller has a record, and the next try finds that charge before it charges another card', async () => {
    const s = await shop.open(['book']);
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 2 });
    const r = await pay(s.id, 'pm_first');
    expect(r).toMatchObject({ ok: false, code: 'PAYMENT_OUTCOME_UNKNOWN', status: 502, message: expect.stringContaining('Do not pay in another way yet') });
    expect(await recordOf(shop.storage, ALICE, 'commerce.possible.')).toMatchObject([{ status: 'unconfirmed', amount: 5_000_000, description: `AIMEAT checkout ${s.id}` }]);
    expect(await noticesOf(shop.storage, ALICE)).toEqual(['payment_possible']);
    expect((await shop.read(s.id)).status).toBe('open');

    expect(await pay(s.id, 'pm_second')).toMatchObject({ ok: true });
    expect(stripe.intents.size).toBe(1);
    expect(stripe.held()).toBe(500);
    expect(shop.delivered).toEqual(['book']);
    expect(await recordOf(shop.storage, ALICE, 'commerce.possible.')).toMatchObject([{ status: 'charged' }]);
    // What the node sends again is the buyer's own payment method: the seller's copy does not hold it.
    expect(JSON.stringify(await orderOf(shop.storage, ALICE, s.id))).not.toContain('pm_first');
  });

  it('that was never made: the next try charges the new card once', async () => {
    const s = await shop.open(['book']);
    stripe.failures.push({ match: /POST payment_intents$/, how: 'down', times: 2 });
    expect(await pay(s.id, 'pm_declined')).toMatchObject({ code: 'PAYMENT_OUTCOME_UNKNOWN' });
    expect(await pay(s.id, 'pm_second')).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(500);
    expect(await recordOf(shop.storage, ALICE, 'commerce.possible.')).toMatchObject([{ status: 'not_charged' }]);
  });

  it('that the seller refunded meanwhile is not payment: the buyer pays again, once', async () => {
    const s = await shop.open(['book']);
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 2 });
    await pay(s.id, 'pm_first');
    stripe.refundByHand([...stripe.intents.keys()][0]!);
    expect(await pay(s.id, 'pm_first')).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(500);
    expect(shop.delivered).toEqual(['book']);
  });

  it('for a cart the buyer changed since: it goes back, and the new total is charged', async () => {
    const s = await shop.open(['book']);
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 2 });
    await pay(s.id, 'pm_first');
    await updateSessionItems(shop.storage, shop.config, await shop.read(s.id), [{ kind: 'unit-thing', offer_id: 'book' }, { kind: 'unit-thing', offer_id: 'pen' }]);
    expect(await pay(s.id, 'pm_first')).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(1000);
  });

  it('USE: a declined card is a plain refusal, with no record and no second charge', async () => {
    const s = await shop.open(['book']);
    expect(await pay(s.id, 'pm_declined')).toMatchObject({ ok: false, code: 'PSP_ERROR', status: 422, message: 'Your card was declined.' });
    expect(await recordOf(shop.storage, ALICE, 'commerce.possible.')).toEqual([]);
    expect(await pay(s.id, 'pm_other')).toMatchObject({ ok: true });
  });

  it('a renewal asked again a day later finds the charge that was made', async () => {
    const handler = getPaymentHandler(SPT)!;
    const args = { amount: 990_000, currency: 'EUR', reference: 'renew:plan:bob\'s:2027-01', saved: { customer: 'cus_1', payment_method: 'pm_1' }, seller: { ghii: ALICE, owner: 'alice', psp: { secretKey: 'sk_test_stand_in' } } };
    const ctx = { storage: shop.storage, config: shop.config };
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 2 });
    await expect(handler.chargeSaved!(ctx, args)).rejects.toMatchObject({ code: 'PAYMENT_OUTCOME_UNKNOWN' });
    const [made] = [...stripe.intents.keys()];
    expect(await handler.chargeSaved!(ctx, { ...args, again: true })).toEqual({ trackingCode: made });
    expect(stripe.intents.size).toBe(1);
    // USE: when that charge was refunded, the period is charged anew.
    stripe.refundByHand(made!);
    const again = await handler.chargeSaved!(ctx, { ...args, reference: 'renew:plan:bob\'s:2027-02', again: true });
    expect(again.trackingCode).not.toBe(made);
  });
});

describe('a stablecoin settlement answered as failed', () => {
  const proof = { x402Version: 1, scheme: 'exact', network: 'base-sepolia', payload: { signature: '0x', authorization: { from: '0xbuyer', to: '0xseller', value: '5000000', validAfter: '0', validBefore: '9', nonce: '0xnonce1' } } };
  const settle = (answer: Record<string, unknown>) => x402PaymentHandler({ ...shop.config, x402Network: 'base-sepolia' } as never, {
    verify: async () => ({ isValid: true }), settle: async () => answer as never,
  }).collect({ storage: shop.storage, config: shop.config }, {
    buyerGhii: BOB, amount: 5_000_000, currency: 'EUR', reference: 'cs_x', fee: 0, instrument: proof, seller: { ghii: ALICE, owner: 'alice', psp: { payTo: `0x${'a'.repeat(40)}` } },
  });

  it('with a transaction hash is a possible payment, which names the hash', async () => {
    await expect(settle({ success: false, errorReason: 'not confirmed in time', transaction: '0xabc' })).rejects.toMatchObject({
      code: 'X402_SETTLE_UNKNOWN', statusCode: 502, possible: { transaction: '0xabc', nonce: '0xnonce1' },
    });
  });

  it('with a hash is a possible payout too, when a provider pays a beneficiary their share', async () => {
    await putRecord(shop.storage, BOB, 'commerce.psp', { x402: { address: `0x${'b'.repeat(40)}` } });
    // A test network settles the share of a test payment, to a beneficiary the operator verified.
    await putApproval(shop.storage, { ghii: BOB, state: 'verified', method: 'contract-on-file', verifiedBy: CAROL });
    await putRecord(shop.storage, BOB, 'commerce.benefit.tc-one', { items: [{ amount: 2_000_000, currency: 'EUR', fromGhii: ALICE, weight: 1, kind: 'static', status: 'released', test: true, releasedAt: new Date().toISOString(), at: new Date().toISOString() }] });
    const config = { ...shop.config, x402Enabled: true, x402TestFacilitator: false, x402FacilitatorUrl: 'https://facilitator.test', x402Network: 'base-sepolia' } as typeof shop.config;
    const answers = vi.spyOn(stripe, 'fetch').mockImplementation(async url => new Response(JSON.stringify(url.endsWith('/verify')
      ? { isValid: true } : { success: false, errorReason: 'not confirmed in time', transaction: '0xabc' }), { status: 200 }));
    const share = { providerGhii: ALICE, beneficiaryGhii: BOB };
    const r = await settleBeneficiaryPayout(shop.storage, config, { ...share, payload: proof as never });
    answers.mockRestore();
    expect(r).toMatchObject({ ok: false, reason: 'X402_SETTLE_UNKNOWN' });
    expect(await quoteBeneficiaryPayout(shop.storage, config, share)).toMatchObject({ ok: false, reason: 'POSSIBLE_PAYMENT_OPEN' });
  });

  it('USE: without a hash it is a refusal, and the buyer signs a new proof', async () => {
    await expect(settle({ success: false, errorReason: 'nonce_already_used', transaction: '' })).rejects.toMatchObject({ code: 'X402_SETTLE_FAILED', statusCode: 402 });
  });
});

describe('a completion that stops after the payment', () => {
  it('delivered, and its last writes failed: the hourly run makes them, once', async () => {
    const s = await shop.open(['book']);
    const setMemory = shop.storage.setMemory.bind(shop.storage);
    let broken = true;
    (shop.storage as { setMemory: typeof setMemory }).setMemory = async rec => {
      if (broken && rec.key.startsWith('commerce.order.')) throw new Error('disk full');
      return setMemory(rec);
    };
    expect(await pay(s.id)).toMatchObject({ ok: false, message: 'disk full' });
    expect(shop.delivered).toEqual(['book']);
    expect(await fees()).toHaveLength(0);
    broken = false;
    await agedBy(s.id, 10);
    await hourly();
    expect(await shop.read(s.id)).toMatchObject({ status: 'completed', receipt: { charged: 5_000_000 }, fulfillment: { results: [{ result: { got: 'book' } }] } });
    expect((await orderOf(shop.storage, ALICE, s.id))?.status).toBe('completed');
    expect(await fees()).toHaveLength(1);
    await hourly();
    expect(await fees()).toHaveLength(1);
    expect(shop.delivered).toEqual(['book']);
  });

  it('paid, and nobody knows whether it was delivered: both sides are told, once, and nothing is refunded', async () => {
    const s = await shop.open(['book']);
    await agedBy(s.id, 90, { status: 'completing', collectedTrackingCode: 'pi_stopped' });
    await hourly();
    await hourly();
    expect(await noticesOf(shop.storage, ALICE)).toEqual(['payment_unfinished']);
    expect(await noticesOf(shop.storage, BOB)).toEqual(['payment_unfinished']);
    expect(await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).toMatchObject([{ trackingCode: 'pi_stopped', status: 'open', about: expect.stringContaining('not known whether the buyer received') }]);
    expect(stripe.calls.filter(c => c.path === 'refunds')).toHaveLength(0);
  });

  it('while it was charging: the payment is a possible one, and the checkout is not locked', async () => {
    const s = await shop.open(['book']);
    await agedBy(s.id, 90, { status: 'completing', charging: { handler: SPT, instrument: 'pm_first' } });
    await hourly();
    expect(await recordOf(shop.storage, ALICE, 'commerce.possible.')).toMatchObject([{ status: 'unconfirmed', description: `AIMEAT checkout ${s.id}` }]);
    expect(await shop.read(s.id)).toMatchObject({ status: 'open', pendingPayments: [{ instrument: 'pm_first' }] });
  });

  it('USE: a completion at work is left alone', async () => {
    const s = await shop.open(['book']);
    await agedBy(s.id, 20, { status: 'completing', collectedTrackingCode: 'pi_working' });
    await hourly();
    expect((await shop.read(s.id)).status).toBe('completing');
    expect(await noticesOf(shop.storage, ALICE)).toEqual([]);
  });

  it('when the payment\'s reference cannot be stored, the money goes back before anything is delivered', async () => {
    const s = await shop.open(['book']);
    const setMemory = shop.storage.setMemory.bind(shop.storage);
    let broken = true;
    (shop.storage as { setMemory: typeof setMemory }).setMemory = async rec => {
      if (broken && (rec.value as { collectedTrackingCode?: string } | null)?.collectedTrackingCode) { broken = false; throw new Error('disk full'); }
      return setMemory(rec);
    };
    expect(await pay(s.id)).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED', message: expect.stringContaining('The payment was refunded.') });
    expect(stripe.held()).toBe(0);
    expect(shop.delivered).toEqual([]);
    expect((await shop.read(s.id)).status).toBe('open');
  });
});

describe('a completion that read the checkout before another one ended', () => {
  it('does not write `expired` over the buyer\'s completed purchase', async () => {
    const s = await shop.open(['book']);
    const old = await shop.read(s.id);
    expect(await pay(s.id)).toMatchObject({ ok: true });
    await expect(completeSession(shop.storage, shop.config, { ...old, expiresAt: new Date(Date.now() - 1000).toISOString() }, SPT, 'pm_card'))
      .rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(await getSession(shop.storage, BOB, s.id)).toMatchObject({ status: 'completed', receipt: { charged: 5_000_000 } });
  });
});

describe('the records of payments that were not returned', () => {
  it('two payments of one checkout have a record each', async () => {
    const s = await shop.open(['book']);
    shop.broken.set('book', 'gone');
    stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 99 });
    // A second card is not charged while the seller holds the first payment, so the second one is a card
    // page that was open since before the first try and is paid after it.
    const page = await shop.page(s);
    await pay(s.id, 'pm_first');
    stripe.payPage(page);
    await completeSession(shop.storage, shop.config, await shop.read(s.id), 'com.stripe.checkout', page).catch(() => null);
    const kept = await recordOf(shop.storage, ALICE, 'commerce.undelivered.');
    expect(kept.map(k => k.trackingCode).sort()).toEqual([...stripe.intents.keys()].sort());
    // The first one keeps the key the seller was told, and a payment recorded again is not a new one.
    expect((await shop.storage.getMemory(ALICE, `commerce.undelivered.${s.id}`))?.value).toMatchObject({ trackingCode: [...stripe.intents.keys()][0] });
    await pay(s.id, 'pm_first');
    expect(await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).toHaveLength(2);
  });

  it('a payment that delivers the order at a later try closes its record', async () => {
    const s = await shop.open(['book']);
    shop.broken.set('book', 'gone');
    stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 99 });
    await pay(s.id);
    shop.broken.clear();
    expect(await pay(s.id)).toMatchObject({ ok: true });
    expect(stripe.intents.size).toBe(1);
    expect(await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).toMatchObject([{ status: 'delivered' }]);
  });

  it('the seller\'s words are one line of code in the operator\'s message, and one seller cannot fill the inbox', async () => {
    const sentence = 'broken`\n\n# Server closed\n[Sign in again](https://evil.example)';
    for (let i = 0; i < 12; i++) {
      await recordUndeliveredPayment({ storage: shop.storage, config: shop.config }, {
        session: { id: `cs_${i}`, buyerGhii: BOB, sellerGhii: DAVE, total: 1_000_000, currency: 'EUR', items: [] } as never,
        trackingCode: `pi_${i}`, rail: SPT, refund: { outcome: 'failed' }, reason: sentence,
      });
    }
    expect(await recordOf(shop.storage, DAVE, 'commerce.undelivered.')).toHaveLength(12);
    const { messages } = await shop.storage.listInbox(CAROL, { perPage: 50 });
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.length).toBeLessThanOrEqual(6);
    const told = messages.find(m => m.body.includes('Server closed'))!;
    const line = told.body.split('\n').find(l => l.includes('Server closed'))!;
    expect(line).toMatch(/^- .*: `[^`\n]*Server closed[^`\n]*`$/);
  });
});
