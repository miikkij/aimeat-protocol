/**
 * @file test/unit/checkout-returned-payment-again.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A card payment that is not with the seller any more, or that another seller took, is not the
 *   payment of a checkout: a direct card charge repeated with its idempotency key is answered by Stripe as
 *   it was the first time, also after its money went back. The real session service and SQLite run; Stripe
 *   is a fake (test/helpers/fake-stripe.ts).
 * @structure a payment that went back · a charge at the seller the cart had before · a stop while asking
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-returned-payment-again.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (change-prover run on security review portion 34).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

/** Alice's Stripe account, and Dave's: a charge, its key and a card token belong to one account. */
const stripe = fakeStripe();
const daves = fakeStripe();
const DAVES_KEY = 'sk_test_dave_stand_in';
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => ((init.headers as Record<string, string>).Authorization === `Bearer ${DAVES_KEY}` ? daves : stripe).fetch(url, init),
}));

const { checkoutShop, recordOf, ALICE, DAVE } = await import('../helpers/checkout-fixture.js');
const { completeSession, updateSessionItems } = await import('../../src/commerce/session-service.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { sweepStoppedCheckouts } = await import('../../src/commerce/session-close.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;

const SPT = 'com.stripe.spt';
let shop: Shop;
beforeEach(async () => { stripe.reset(); daves.reset(); shop = await checkoutShop(); });
const pay = async (id: string, card = 'pm_card') => completeSession(shop.storage, shop.config, await shop.read(id), SPT, card).then(
  s => ({ ok: true as const, session: s }), (e: { code?: string; statusCode?: number; message: string }) => ({ ok: false as const, code: e.code, status: e.statusCode, message: e.message }));

describe('a payment that went back to the card', () => {
  it('by a refund Stripe made and did not answer about: the goods are not delivered for it', async () => {
    const s = await shop.open(['book']);
    shop.broken.set('book', 'the press stopped');
    stripe.failures.push({ match: /POST refunds/, how: 'lost', times: 2 });
    expect(await pay(s.id)).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
    expect(stripe.held()).toBe(0);
    shop.broken.clear();
    await pay(s.id);
    expect({ delivered: shop.delivered.length, held: stripe.held() }).toEqual({ delivered: shop.delivered.length, held: shop.delivered.length * 500 });
  });

  it('by the seller, whom the record told to return it: the goods are not delivered for it', async () => {
    const s = await shop.open(['book']);
    shop.broken.set('book', 'the press stopped');
    stripe.failures.push({ match: /POST refunds/, how: 'refuse', times: 1 });
    expect(await pay(s.id)).toMatchObject({ ok: false, code: 'FULFILLMENT_FAILED' });
    stripe.refundByHand([...stripe.intents.keys()][0]!);
    shop.broken.clear();
    await pay(s.id);
    expect({ delivered: shop.delivered.length, held: stripe.held() }).toEqual({ delivered: shop.delivered.length, held: shop.delivered.length * 500 });
    expect(await recordOf(shop.storage, ALICE, 'commerce.undelivered.')).not.toMatchObject([{ status: 'delivered' }]);
  });
});

describe('a charge whose outcome was not known', () => {
  it('at the seller the cart had before: that seller is asked, and the money goes back', async () => {
    registerSellableResolver({
      kind: 'unit-lamp',
      resolve: async () => ({
        kind: 'unit-lamp', agentGaii: DAVE, agentName: 'dave', offerId: 'lamp', title: 'The lamp', sellerOwner: 'dave', sellerGhii: DAVE,
        unitPrice: 5_000_000, tollMorsels: 0, psp: { secretKey: DAVES_KEY }, fulfill: async () => ({ result: { got: 'lamp' } }),
      }),
    });
    const s = await shop.open(['book']);
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 2 });
    expect(await pay(s.id, 'pm_first')).toMatchObject({ ok: false, code: 'PAYMENT_OUTCOME_UNKNOWN' });
    expect(stripe.held()).toBe(500);
    await updateSessionItems(shop.storage, shop.config, await shop.read(s.id), [{ kind: 'unit-lamp', offer_id: 'lamp' }]);
    // A card token of Alice's account is unknown on Dave's: Stripe refuses it there.
    daves.failures.push({ match: /POST payment_intents$/, how: 'refuse', times: 1, card: 'pm_first' });
    expect(await pay(s.id, 'pm_second')).toMatchObject({ ok: true });
    expect(daves.held()).toBe(500);
    expect(stripe.held(), 'what the buyer paid the seller they bought nothing from').toBe(0);
  });

  it('is still asked about after a completion that stopped while it asked', async () => {
    shop.config.commerceSessionTtlMinutes = 600;
    const s = await shop.open(['book']);
    stripe.failures.push({ match: /POST payment_intents$/, how: 'lost', times: 2 });
    expect(await pay(s.id, 'pm_first')).toMatchObject({ ok: false, code: 'PAYMENT_OUTCOME_UNKNOWN' });
    // The next completion, with another card, claimed the checkout and the process stopped before Stripe answered.
    await shop.edit(s.id, c => ({ ...c, status: 'completing', charging: { handler: SPT, instrument: 'pm_second' }, updatedAt: new Date(Date.now() - 61 * 60_000).toISOString() }));
    expect((await sweepStoppedCheckouts(shop.storage, shop.config)).reopened).toBe(1);
    expect(await pay(s.id, 'pm_second')).toMatchObject({ ok: true });
    expect(shop.delivered).toEqual(['book']);
    expect(stripe.held(), 'one book, one payment').toBe(500);
  });
});
