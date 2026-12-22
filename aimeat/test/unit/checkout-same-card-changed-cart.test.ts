/**
 * @file test/unit/checkout-same-card-changed-cart.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A buyer who changes the cart after a try and pays with the SAME card. Stripe compares the
 *   parameters of a repeated Idempotency-Key with those of the first request and answers 400
 *   idempotency_error when they differ, so a charge of another amount needs a key of its own.
 * @structure the faithful key check · after an unknown outcome · after a failed refund
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-same-card-changed-cart.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (change-prover, second run on security review portion 34).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
/** What each key was first sent with, as Stripe keeps it. */
const sent = new Map<string, string>();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    const key = (init.headers as Record<string, string>)['Idempotency-Key'];
    const params = String(init.body ?? '');
    if (key && sent.has(key) && sent.get(key) !== params) {
      return new Response(JSON.stringify({ error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters they were first used with.' } }), { status: 400 });
    }
    if (key) sent.set(key, params);
    return stripe.fetch(url, init);
  },
}));

const { checkoutShop } = await import('../helpers/checkout-fixture.js');
const { completeSession, updateSessionItems } = await import('../../src/commerce/session-service.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;

let shop: Shop;
beforeEach(async () => { stripe.reset(); sent.clear(); shop = await checkoutShop(); });
const pay = async (id: string) => completeSession(shop.storage, shop.config, await shop.read(id), 'com.stripe.spt', 'pm_card').then(
  () => ({ ok: true as const }), (e: { code?: string; message: string }) => ({ ok: false as const, code: e.code, message: e.message }));
const addPen = async (id: string) => updateSessionItems(shop.storage, shop.config, await shop.read(id), [{ kind: 'unit-thing', offer_id: 'book' }, { kind: 'unit-thing', offer_id: 'pen' }]);

describe('the same card for a changed cart', () => {
  it('after a charge whose outcome was not known: the first one goes back and the new total is charged', async () => {
    const s = await shop.open(['book']);
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 2 });
    expect(await pay(s.id)).toMatchObject({ ok: false, code: 'PAYMENT_OUTCOME_UNKNOWN' });
    await addPen(s.id);
    expect(await pay(s.id)).toEqual({ ok: true });
    expect(stripe.held()).toBe(1000);
  });

  it('after an order that could not be delivered and a refund that failed: the new total is charged', async () => {
    const s = await shop.open(['book']);
    shop.broken.set('book', 'the press stopped');
    stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 1 });
    expect(await pay(s.id)).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
    stripe.refundByHand([...stripe.intents.keys()][0]!);
    shop.broken.clear();
    await addPen(s.id);
    expect(await pay(s.id)).toEqual({ ok: true });
    expect(stripe.held()).toBe(1000);
  });
});
