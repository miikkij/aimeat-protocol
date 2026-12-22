/**
 * @file test/unit/checkout-held-payment-sent-back.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment the seller held for an order that was not delivered, and then sent back by hand,
 *   less the card fee: it does not pay for the order any more.
 * @structure sent back less the card fee
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-held-payment-sent-back.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (change-prover, fourth run on security review portion 34).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), safeFetch: (u: string, i: RequestInit) => stripe.fetch(u, i) }));

const { checkoutShop } = await import('../helpers/checkout-fixture.js');
const { completeSession } = await import('../../src/commerce/session-service.js');

let shop: Awaited<ReturnType<typeof checkoutShop>>;
beforeEach(async () => { stripe.reset(); shop = await checkoutShop(); });
const pay = async (id: string) => completeSession(shop.storage, shop.config, await shop.read(id), 'com.stripe.spt', 'pm_card').then(() => 'ok', (e: { code?: string }) => e.code);

describe('a held payment the seller sent back by hand', () => {
  it('less the card fee: the order is not delivered for the fee', async () => {
    const s = await shop.open(['book']);
    shop.broken.set('book', 'the press stopped');
    stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 1 });
    expect(await pay(s.id)).toBe('FULFILLMENT_FAILED');
    shop.broken.clear();
    // The seller returns 4.75 of 5 EUR in their own Stripe.
    stripe.refundByHand([...stripe.intents.keys()][0]!, 475);
    await pay(s.id);
    const kept = stripe.held();
    if (shop.delivered.length) expect(kept, 'cents the seller has for a delivered book of 5 EUR').toBeGreaterThanOrEqual(500);
  });
});
