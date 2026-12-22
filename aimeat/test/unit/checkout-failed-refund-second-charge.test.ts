/**
 * @file test/unit/checkout-failed-refund-second-charge.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A paid order that could not be delivered, whose refund Stripe refused: the seller still holds
 *   the money. A later try with the same card must count that payment, also when the try differs in its
 *   total or in keeping the card, which are part of the charge's key (commerce/stripe-handler.ts).
 * @structure the renewal switched on · the cart changed
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-failed-refund-second-charge.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (change-prover, third run on security review portion 34).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), safeFetch: (u: string, i: RequestInit) => stripe.fetch(u, i) }));

const { checkoutShop } = await import('../helpers/checkout-fixture.js');
const { completeSession, updateSessionItems } = await import('../../src/commerce/session-service.js');

let shop: Awaited<ReturnType<typeof checkoutShop>>;
beforeEach(async () => { stripe.reset(); shop = await checkoutShop(); });
const pay = async (id: string) => completeSession(shop.storage, shop.config, await shop.read(id), 'com.stripe.spt', 'pm_card').then(() => 'ok', (e: { code?: string }) => e.code);
const change = async (id: string, items: unknown[]) => updateSessionItems(shop.storage, shop.config, await shop.read(id), items as never);
/** A book for 5 EUR, paid, not delivered, and the refund refused: the seller holds 5 EUR. */
async function heldBySeller(): Promise<string> {
  const s = await shop.open(['book']);
  shop.broken.set('book', 'the press stopped');
  stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 1 });
  expect(await pay(s.id)).toBe('FULFILLMENT_FAILED');
  expect(stripe.held()).toBe(500);
  shop.broken.clear();
  return s.id;
}

describe('a payment the seller still holds, and a second try with the same card', () => {
  it('the same book for the same price, with automatic renewal switched on, is not charged a second time', async () => {
    const id = await heldBySeller();
    await change(id, [{ kind: 'unit-thing', offer_id: 'book', input: { auto_renew: true } }]);
    await pay(id);
    expect(stripe.held(), 'cents the card paid for one book of 5 EUR').toBe(500);
  });

  it('a pen added: the card does not pay the book twice', async () => {
    const id = await heldBySeller();
    await change(id, [{ kind: 'unit-thing', offer_id: 'book' }, { kind: 'unit-thing', offer_id: 'pen' }]);
    await pay(id);
    expect(stripe.held(), 'cents the card paid for a book and a pen of 10 EUR').toBeLessThanOrEqual(1000);
  });
});
