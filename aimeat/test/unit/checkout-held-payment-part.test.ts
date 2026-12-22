/**
 * @file test/unit/checkout-held-payment-part.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment the seller holds for nothing, and what is left of it: a refund of a part, a
 *   dispute, and the seller's own record that says the money is back. It pays only when the whole price is
 *   still with the seller. In every other case the buyer pays the price once, or nothing new is charged
 *   and the answer says how the checkout goes on.
 *
 *   Real SQLite, the real session service, handlers and memory write; Stripe is test/helpers/fake-stripe.ts.
 * @structure a part went back · a dispute · the seller's record · the card page
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-held-payment-part.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — The provider decides over the seller's record, and the buyer is told before a new
 *     payment (round 5). "On a card" asserted a second charge before.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, change-prover round 4).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), safeFetch: (u: string, i: RequestInit) => stripe.fetch(u, i) }));

const { checkoutShop, recordOf, ALICE } = await import('../helpers/checkout-fixture.js');
const { completeSession, updateSessionItems } = await import('../../src/commerce/session-service.js');
const { settleBeforeCardPage } = await import('../../src/commerce/session-card-page.js');
const { registerPaymentHandler } = await import('../../src/commerce/payment-handlers.js');
const { writeMemoryRecord } = await import('../../src/services/memory/write.js');
const { appMayWriteKey } = await import('../../src/utils/reserved-keys.js');

const SPT = 'com.stripe.spt';
const PAGE = 'com.stripe.checkout';
let shop: Awaited<ReturnType<typeof checkoutShop>>;
beforeEach(async () => { stripe.reset(); shop = await checkoutShop(); });

const pay = async (id: string, instrument = 'pm_card', handler = SPT) => completeSession(shop.storage, shop.config, await shop.read(id), handler, instrument).then(
  s => ({ ok: true as const, session: s, message: '' }), (e: { code?: string; statusCode?: number; message: string }) => ({ ok: false as const, code: e.code, status: e.statusCode, message: e.message }));
const change = async (id: string, ...things: string[]) => updateSessionItems(shop.storage, shop.config, await shop.read(id), things.map(t => ({ kind: 'unit-thing', offer_id: t })) as never);
const records = () => recordOf(shop.storage, ALICE, 'commerce.undelivered.');
const refuseRefunds = (times: number) => stripe.failures.push({ match: /POST refunds/, how: 'refuse', times });
const first = () => [...stripe.intents.keys()][0]!;

/** A book for 5 EUR, paid, not delivered, and not returned: the seller holds 5 EUR. */
async function held(refusals = 1): Promise<string> {
  const s = await shop.open(['book']);
  shop.broken.set('book', 'the press stopped');
  refuseRefunds(refusals);
  expect(await pay(s.id)).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
  shop.broken.clear();
  return s.id;
}

/** What the seller does on the Memory page or over REST: change the status of their own record. */
async function say(id: string, status: string) {
  const key = `commerce.undelivered.${id}`;
  const value = (await shop.storage.getMemory(ALICE, key))!.value as Record<string, unknown>;
  return writeMemoryRecord({ storage: shop.storage, config: shop.config }, { principal: ALICE, targetGaii: ALICE, scopes: ['*'], roles: ['owner'] },
    { key, value: { ...value, status }, tags: ['commerce'], ttlHours: null, visibility: 'owner', pipeline: 'test' } as never);
}

describe('a held payment of which a part went back', () => {
  it('the rest goes back, and the price is paid once', async () => {
    const id = await held();
    stripe.refundByHand(first(), 475);
    expect(await pay(id)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size, shop.delivered]).toEqual([500, 2, ['book']]);
    expect(stripe.intents.get(first())!.charge.amount_refunded).toBe(500);
    expect(await records()).toMatchObject([{ status: 'returned' }]);
    expect((await shop.read(id)).pendingPayments).toBeUndefined();
  });

  it('the rest cannot go back: nothing is charged or delivered, the answer says how to go on, and a later try works', async () => {
    const id = await held(2);
    stripe.refundByHand(first(), 475);
    const r = await pay(id, 'pm_other');
    expect(r).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD', status: 409 });
    expect(r.message).toMatch(/went back to you in part, and 0\.25 EUR of it is still with the seller.*Nothing new was charged.*you pay the whole price once.*a new checkout/s);
    expect(r.message).not.toMatch(/put them back/);
    expect([stripe.held(), stripe.intents.size, shop.delivered]).toEqual([25, 1, []]);
    expect(await records()).toMatchObject([{ status: 'open', amount: 250_000 }]);
    expect(await pay(id, 'pm_other')).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size, shop.delivered]).toEqual([500, 2, ['book']]);
  });

  it('a checkout changed to cost what is left is paid with it, also after another failed delivery', async () => {
    const id = await held(2);
    stripe.refundByHand(first(), 200);
    shop.prices.set('pen', 3_000_000);
    await change(id, 'pen');
    shop.broken.set('pen', 'no ink');
    expect(await pay(id)).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
    shop.broken.clear();
    expect(await pay(id)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size, shop.delivered]).toEqual([300, 1, ['pen']]);
  });

  it('a charge whose answer was lost, and of which a part went back since, does not pay either', async () => {
    const s = await shop.open(['book']);
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 2 });
    expect(await pay(s.id)).toMatchObject({ ok: false });
    stripe.refundByHand(first(), 475);
    expect(await pay(s.id)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size, shop.delivered]).toEqual([500, 2, ['book']]);
  });
});

describe('a held payment the buyer\'s bank was asked to return', () => {
  it('lost by the seller: the money is back, so the buyer pays again', async () => {
    const id = await held();
    stripe.dispute(first(), 'lost');
    expect(await pay(id)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size]).toEqual([500, 2]);
    expect(await records()).toMatchObject([{ status: 'returned' }]);
  });

  it('not decided: nothing is charged or delivered. Won by the seller: it pays', async () => {
    const id = await held();
    stripe.dispute(first(), 'needs_response');
    const r = await pay(id, 'pm_other');
    expect(r).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD', status: 409 });
    expect(r.message).toMatch(/bank.*not decided.*after the decision/s);
    expect([stripe.intents.size, shop.delivered]).toEqual([1, []]);
    stripe.dispute(first(), 'won');
    expect(await pay(id, 'pm_other')).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size]).toEqual([500, 1]);
  });
});

describe('the seller\'s record says that the money went back', () => {
  let collected = 0;
  beforeEach(() => {
    collected = 0;
    registerPaymentHandler({
      id: 'unit.coin', title: 'A coin that cannot come back', currencies: ['EUR'],
      collect: async () => ({ trackingCode: `coin_${++collected}` }),
      payout: async () => undefined, refund: async () => ({ outcome: 'not_possible' }),
    } as never);
  });
  const coinHeld = async (): Promise<string> => {
    const s = await shop.open(['book']);
    shop.broken.set('book', 'the press stopped');
    expect(await pay(s.id, 'proof-1', 'unit.coin')).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
    shop.broken.clear();
    return s.id;
  };

  it('on a rail the node cannot ask: the buyer reads it once with nothing charged, and then pays again, once', async () => {
    const id = await coinHeld();
    expect(await say(id, 'returned')).toMatchObject({ ok: true });
    const r = await pay(id, 'proof-2', 'unit.coin');
    expect(r).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_RETURNED', status: 409 });
    expect(r.message).toMatch(/seller recorded that your earlier payment of 5\.00 EUR.*went back to you.*Nothing was charged now.*a new payment of the whole price/s);
    expect(r.message).toContain(id);
    expect([collected, shop.delivered]).toEqual([1, []]);
    expect(await pay(id, 'proof-2', 'unit.coin')).toMatchObject({ ok: true });
    expect([collected, shop.delivered]).toEqual([2, ['book']]);
  });

  it('on that rail, and the buyer goes to the card page: told once before a page opens', async () => {
    const id = await coinHeld();
    await say(id, 'returned');
    const open = async () => settleBeforeCardPage({ config: shop.config, storage: shop.storage }, await shop.read(id), 'https://shop.test/back');
    await expect(open()).rejects.toMatchObject({ code: 'EARLIER_PAYMENT_RETURNED', statusCode: 409 });
    expect((await open()).paid).toBeUndefined();
  });

  it('a word the seller takes back after the buyer was told: the held payment pays', async () => {
    const id = await coinHeld();
    await say(id, 'returned');
    expect(await pay(id, 'proof-2', 'unit.coin')).toMatchObject({ code: 'EARLIER_PAYMENT_RETURNED' });
    await say(id, 'open');
    expect(await pay(id, 'proof-2', 'unit.coin')).toMatchObject({ ok: true });
    expect(collected).toBe(1);
  });

  it('on a card whose seller has a new key: told once, and then the card is charged', async () => {
    const id = await held();
    const psp = (await shop.storage.getMemory(ALICE, 'commerce.psp'))!;
    await shop.storage.setMemory({ ...psp, value: { provider: 'stripe', secretKey: 'sk_test_another' }, version: psp.version + 1 });
    expect(await pay(id)).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD' });
    await say(id, 'returned');
    expect(await pay(id, 'pm_other')).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_RETURNED' });
    expect(stripe.intents.size).toBe(1);
    expect(await pay(id, 'pm_other')).toMatchObject({ ok: true });
    expect([stripe.intents.size, shop.delivered]).toEqual([2, ['book']]);
  });

  it('the answer to a changed checkout tells the seller where to say it', async () => {
    const id = await coinHeld();
    await change(id, 'book', 'pen');
    const r = await pay(id, 'proof-2', 'unit.coin');
    expect(r).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD' });
    expect(r.message).toContain(`the seller sets status to "returned" in their record commerce.undelivered.${id}`);
    expect(String((await records())[0]!.about)).toContain('"returned"');
    await say(id, 'returned');
    expect(await pay(id, 'proof-2', 'unit.coin')).toMatchObject({ code: 'EARLIER_PAYMENT_RETURNED' });
    expect(await pay(id, 'proof-2', 'unit.coin')).toMatchObject({ ok: true });
    expect(collected).toBe(2);
  });

  it('who may say it: the seller in person and an agent allowed to write reserved records, not an app or another agent', () => {
    const key = 'commerce.undelivered.cs_1';
    expect(appMayWriteKey(['owner'], key)).toBe(true);
    expect(appMayWriteKey(['agent'], key, true, true)).toBe(true);
    expect(appMayWriteKey(['agent'], key, true, false)).toBe(false);
    expect(appMayWriteKey(['app'], key)).toBe(false);
  });

  it('any other status leaves the held payment as it is, and it pays', async () => {
    const id = await coinHeld();
    await say(id, 'looking into it');
    expect(await pay(id, 'proof-2', 'unit.coin')).toMatchObject({ ok: true });
    expect(collected).toBe(1);
  });

  it.each(['pm_card', 'pm_other'])('on a card Stripe can be asked about (%s): nothing is charged or delivered, and the buyer reads both answers', async (card) => {
    const id = await held();
    expect(String((await records())[0]!.about)).toMatch(/Return it in the seller's account at the payment provider.*set here by hand does not settle it/s);
    await say(id, 'returned');
    for (let i = 0; i < 2; i++) {
      const r = await pay(id, card);
      expect(r).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD', status: 409 });
      expect(r.message).toMatch(/seller recorded that an earlier payment.*went back to you, but the payment provider says that the seller still has 5\.00 EUR of it.*Nothing new was charged.*returns it in their account at the payment provider \(Stripe\).*a new checkout/s);
      expect(r.message).not.toMatch(/sets status/);
    }
    expect([stripe.held(), stripe.intents.size, shop.delivered]).toEqual([500, 1, []]);
    stripe.refundByHand(first());
    expect(await pay(id, card)).toMatchObject({ ok: true });
    expect([stripe.held(), stripe.intents.size, shop.delivered]).toEqual([500, 2, ['book']]);
  });

  it('on a card whose payment is not on the checkout\'s list any more: a repeated charge is refused the same way', async () => {
    const id = await held();
    await shop.edit(id, cur => ({ ...cur, pendingPayments: undefined }));
    await say(id, 'returned');
    expect(await pay(id)).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD' });
    expect([stripe.intents.size, shop.delivered]).toEqual([1, []]);
    expect((await shop.read(id)).pendingPayments).toHaveLength(1);
  });

  it('on a paid card page: the same page delivers nothing, and no new page opens', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    stripe.payPage(page);
    shop.broken.set('book', 'the press stopped');
    refuseRefunds(1);
    await pay(s.id, page, PAGE);
    shop.broken.clear();
    await say(s.id, 'returned');
    expect(await pay(s.id, page, PAGE)).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD' });
    await expect(settleBeforeCardPage({ config: shop.config, storage: shop.storage }, await shop.read(s.id), 'https://shop.test/back')).rejects.toMatchObject({ code: 'EARLIER_PAYMENT_HELD' });
    expect([stripe.held(), stripe.intents.size, shop.delivered]).toEqual([500, 1, []]);
  });
});

describe('a held card page payment of which a part went back', () => {
  /** A paid page whose order was not delivered and whose refund was refused. */
  async function pageHeld(refusals = 1): Promise<{ id: string; page: string }> {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    stripe.payPage(page);
    shop.broken.set('book', 'the press stopped');
    refuseRefunds(refusals);
    expect(await pay(s.id, page, PAGE)).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
    shop.broken.clear();
    return { id: s.id, page };
  }

  it('the same page does not pay: the rest goes back, and a new page takes the price', async () => {
    const { id, page } = await pageHeld();
    stripe.refundByHand(first(), 475);
    expect(await pay(id, page, PAGE)).toMatchObject({ ok: false, code: 'PAYMENT_REFUNDED', status: 402 });
    expect([stripe.held(), shop.delivered]).toEqual([0, []]);
    const { session } = await settleBeforeCardPage({ config: shop.config, storage: shop.storage }, await shop.read(id), 'https://shop.test/back');
    const next = await shop.page(session);
    expect(next).not.toBe(page);
    stripe.payPage(next);
    expect(await pay(id, next, PAGE)).toMatchObject({ ok: true });
    expect([stripe.held(), shop.delivered]).toEqual([500, ['book']]);
  });

  it('the rest cannot go back: no new page and no delivery, until it does', async () => {
    const { id, page } = await pageHeld(3);
    stripe.refundByHand(first(), 475);
    expect(await pay(id, page, PAGE)).toMatchObject({ ok: false, code: 'EARLIER_PAYMENT_HELD', status: 409 });
    const open = async () => settleBeforeCardPage({ config: shop.config, storage: shop.storage }, await shop.read(id), 'https://shop.test/back');
    await expect(open()).rejects.toMatchObject({ code: 'EARLIER_PAYMENT_HELD' });
    expect([stripe.held(), shop.delivered]).toEqual([25, []]);
    expect((await open()).paid).toBeUndefined();
    expect(stripe.held()).toBe(0);
  });

  it('a page paid for an earlier total, refunded in part: what is left goes back', async () => {
    const s = await shop.open(['book']);
    const page = await shop.page(s);
    await change(s.id, 'book', 'pen');
    stripe.payPage(page);
    stripe.refundByHand(first(), 475);
    expect(await pay(s.id, page, PAGE)).toMatchObject({ ok: false, code: 'PAYMENT_MISMATCH' });
    expect(stripe.held()).toBe(0);
    expect(await records()).toEqual([]);
  });
});
