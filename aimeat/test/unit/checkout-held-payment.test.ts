/**
 * @file test/unit/checkout-held-payment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment the seller holds for nothing (the delivery failed and the refund did not go
 *   through, or a card page's payment could not go back): while its checkout is open, it pays for the
 *   checkout or goes back before any new charge, on every path. And a charge an earlier version of the
 *   node made without an answer is found again under the key it was made with.
 *
 *   Real SQLite, the real session service and handlers; Stripe is test/helpers/fake-stripe.ts.
 * @structure another card · the changed cart · the card page · a free cart · another seller · the deploy
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-held-payment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, change-prover round 3).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), safeFetch: (u: string, i: RequestInit) => stripe.fetch(u, i) }));

const { checkoutShop, recordOf, ALICE, DAVE } = await import('../helpers/checkout-fixture.js');
const { completeSession, updateSessionItems } = await import('../../src/commerce/session-service.js');
const { settleBeforeCardPage } = await import('../../src/commerce/session-card-page.js');
const { stripeIdempotencyKey } = await import('../../src/commerce/stripe-handler.js');
const { registerPaymentHandler } = await import('../../src/commerce/payment-handlers.js');

const SPT = 'com.stripe.spt';
const PAGE = 'com.stripe.checkout';
const BACK = 'https://shop.test/back';
let shop: Awaited<ReturnType<typeof checkoutShop>>;
beforeEach(async () => { stripe.reset(); shop = await checkoutShop(); });

const pay = async (id: string, instrument = 'pm_card', handler = SPT) => completeSession(shop.storage, shop.config, await shop.read(id), handler, instrument).then(
  s => ({ ok: true as const, session: s }), (e: { code?: string; statusCode?: number; message: string }) => ({ ok: false as const, code: e.code, status: e.statusCode, message: e.message }));
const items = (...things: string[]) => things.map(t => ({ kind: 'unit-thing', offer_id: t }));
const change = async (id: string, ...things: string[]) => updateSessionItems(shop.storage, shop.config, await shop.read(id), items(...things) as never);
const beforePage = async (id: string) => settleBeforeCardPage({ config: shop.config, storage: shop.storage }, await shop.read(id), BACK);
const records = (seller = ALICE) => recordOf(shop.storage, seller, 'commerce.undelivered.');
const refuseRefunds = (times: number) => stripe.failures.push({ match: /POST refunds/, how: 'refuse', times });

/** A book for 5 EUR, paid, not delivered, and the refund refused `times` times: the seller holds 5 EUR. */
async function held(times = 1): Promise<string> {
  const s = await shop.open(['book']);
  shop.broken.set('book', 'the press stopped');
  refuseRefunds(times);
  const r = await pay(s.id);
  expect(r).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
  // What the buyer does next, and that it costs nothing more.
  expect((r as { message: string }).message).toMatch(/NOT returned.*complete it again: this payment then pays for it, and nothing more is charged/s);
  shop.broken.clear();
  return s.id;
}

describe('a payment the seller holds, and the next try of the same checkout', () => {
  it('with another card: the held payment pays, and the other card is not charged', async () => {
    const id = await held();
    expect(await pay(id, 'pm_other')).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size, shop.delivered.length]).toEqual([500, 1, 1]);
    expect(await records()).toMatchObject([{ status: 'delivered' }]);
    expect((await shop.read(id)).pendingPayments).toBeUndefined();
  });

  it('with another total: the held one goes back first, and its record says so', async () => {
    const id = await held();
    await change(id, 'book', 'pen');
    expect(await pay(id)).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(1000);
    expect(await records()).toMatchObject([{ status: 'returned' }]);
  });

  it('with another total, and the refund refused again: nothing is charged, and the first items can still be had for the payment', async () => {
    const id = await held(2);
    await change(id, 'book', 'pen');
    const r = await pay(id);
    expect(r).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD', status: 409 });
    expect((r as { message: string }).message).toMatch(/5\.00 EUR.*Nothing new was charged.*put them back/s);
    expect([stripe.held(), stripe.intents.size]).toEqual([500, 1]);
    await change(id, 'book');
    expect(await pay(id)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size]).toEqual([500, 1]);
  });

  it('while Stripe does not answer about it: nothing is charged, and the next try finds it', async () => {
    const id = await held();
    stripe.failures.push({ match: /GET payment_intents/, how: 'down', times: 1 });
    expect(await pay(id)).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD', status: 502 });
    expect(stripe.held()).toBe(500);
    expect(await pay(id)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size]).toEqual([500, 1]);
  });

  it('returned by the seller by hand: the buyer pays once', async () => {
    const id = await held();
    stripe.refundByHand([...stripe.intents.keys()][0]!);
    expect(await pay(id)).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(500);
    expect(await records()).toMatchObject([{ status: 'returned' }]);
  });

  it('a delivery that fails again: one payment, one record, and still no second charge', async () => {
    const id = await held(2);
    shop.broken.set('book', 'the press stopped again');
    expect(await pay(id, 'pm_other')).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
    expect([stripe.held(), stripe.intents.size]).toEqual([500, 1]);
    expect(await records()).toHaveLength(1);
    expect((await shop.read(id)).pendingPayments).toHaveLength(1);
  });
});

describe('a held payment, and a checkout that is changed in another way', () => {
  it('free now: the delivery is made and the payment goes back', async () => {
    const id = await held();
    shop.prices.set('gift', 0);
    await change(id, 'gift');
    expect(await pay(id)).toMatchObject({ ok: true });
    expect([stripe.held(), shop.delivered]).toEqual([0, ['gift']]);
    expect(await records()).toMatchObject([{ status: 'returned' }]);
  });

  it('with another seller now: the payment goes back at the seller who took it', async () => {
    const id = await held();
    shop.sellers.set('map', 'dave');
    await change(id, 'map');
    expect(await pay(id)).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(500);
    expect(await records()).toMatchObject([{ status: 'returned' }]);
    expect(await records(DAVE)).toEqual([]);
  });
});

describe('a held payment and the card page', () => {
  it('a new page is not opened: the answer is the address the buyer comes back to with the payment that is there', async () => {
    const id = await held();
    const { paid } = await beforePage(id);
    const code = [...stripe.intents.keys()][0]!;
    expect(paid).toEqual({ url: `${BACK}?aimeat_checkout=${id}&stripe_session=${code}`, stripeSession: code });
    expect((await shop.read(id)).status).toBe('open');
    expect(await pay(id, paid!.stripeSession, PAGE)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size]).toEqual([500, 1]);
  });

  it('a payment of another checkout named the same way completes nothing', async () => {
    const other = await held();
    const s = await shop.open(['book']);
    expect(await pay(s.id, [...stripe.intents.keys()][0]!, PAGE)).toMatchObject({ ok: false, code: 'PAYMENT_MISMATCH' });
    expect((await shop.read(other)).pendingPayments).toHaveLength(1);
  });

  it('with another total: the payment goes back before the page, and a refund refused again opens no page', async () => {
    const id = await held(2);
    await change(id, 'book', 'pen');
    await expect(beforePage(id)).rejects.toMatchObject({ code: 'EARLIER_PAYMENT_HELD', statusCode: 409 });
    expect((await shop.read(id))).toMatchObject({ status: 'open', pendingPayments: [{ amount: 5_000_000 }] });
    expect((await beforePage(id)).paid).toBeUndefined();
    expect(stripe.held()).toBe(0);
    expect((await shop.read(id)).pendingPayments).toBeUndefined();
  });

  it('a page paid for the earlier total whose refund is refused is not followed by a card charge', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    await change(s.id, 'book', 'pen');
    stripe.payPage(page);
    refuseRefunds(2);
    expect(await pay(s.id, page, PAGE)).toMatchObject({ ok: false, code: 'PAYMENT_MISMATCH' });
    expect(await pay(s.id)).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD' });
    expect(stripe.held()).toBe(500);
    await change(s.id, 'book');
    expect(await pay(s.id)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size]).toEqual([500, 1]);
  });
});

describe('a rail that cannot return a payment', () => {
  it('the payment that was made pays for the next try', async () => {
    let collected = 0;
    registerPaymentHandler({
      id: 'unit.coin', title: 'A coin that cannot come back', currencies: ['EUR'],
      collect: async () => ({ trackingCode: `coin_${++collected}` }),
      payout: async () => undefined, refund: async () => ({ outcome: 'not_possible' }),
    } as never);
    const s = await shop.open(['book']);
    shop.broken.set('book', 'the press stopped');
    expect(await pay(s.id, 'proof-1', 'unit.coin')).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
    shop.broken.clear();
    expect(await pay(s.id, 'proof-2', 'unit.coin')).toMatchObject({ ok: true });
    expect(collected).toBe(1);
  });
});

describe('a node that is updated while a charge has no answer', () => {
  it('a checkout from before the update finds the charge of the earlier version, and the card is charged once', async () => {
    const s = await shop.open(['book']);
    // What the earlier version stored and sent: no mark, no list, and a key of the checkout and the card.
    await shop.edit(s.id, ({ chargeTerms: _mark, ...cur }) => cur);
    const form = { amount: '500', currency: 'eur', payment_method: 'pm_card', confirm: 'true', 'automatic_payment_methods[enabled]': 'true', 'automatic_payment_methods[allow_redirects]': 'never', description: `AIMEAT checkout ${s.id}`, 'metadata[aimeat_reference]': s.id };
    const now = await stripeFormOf();
    stripe.reset();
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 1 });
    await stripe.fetch('https://api.stripe.com/v1/payment_intents', {
      method: 'POST', headers: { 'Idempotency-Key': stripeIdempotencyKey('checkout', s.id, 'pm_card') },
      body: new URLSearchParams(now(s.id) ?? form).toString(),
    }).catch(() => null);
    expect(stripe.held()).toBe(500);
    expect(await pay(s.id)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size]).toEqual([500, 1]);
  });

  /** The form the node sends for a charge, read from another checkout, so this test follows the handler. */
  async function stripeFormOf(): Promise<(id: string) => Record<string, string> | null> {
    const other = await shop.open(['book']);
    await pay(other.id);
    const call = stripe.calls.find(c => c.method === 'POST' && c.path === 'payment_intents');
    return id => (call ? Object.fromEntries(Object.entries(call.form).map(([k, v]) => [k, v.replaceAll(other.id, id)])) : null);
  }
});
