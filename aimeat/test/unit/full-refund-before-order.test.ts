/**
 * @file test/unit/full-refund-before-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment that goes back in full BEFORE its order is written still ends the order's tasks: a
 *   guest checkout the upkeep finishes, and an AI shopping agent's order whose report arrives after the
 *   refund's (Jouni, 2026-12-24). Without a refund both leave their task to do.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/full-refund-before-order.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
const PROFILE = 'https://platform.example/ucp.json';
let agentCheckout: Record<string, unknown> | null = null;
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    if (agentCheckout && url.startsWith('https://api.stripe.com/v1/checkout/sessions/')) return new Response(JSON.stringify(agentCheckout), { status: 200 });
    if (url.startsWith('https://api.stripe.com/')) return stripe.fetch(url, init);
    if (url === 'https://platform.example/hooks') return new Response('{}', { status: 200 });
    return new Response(JSON.stringify({ ucp: { version: '2026-08-25', capabilities: { 'dev.ucp.shopping.order': [{ config: { webhook_url: 'https://platform.example/hooks' } }] } }, keys: [] }), { status: 200 });
  },
}));
vi.mock('../../src/services/visibility/merchant-feed.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listOwnerProducts: async () => ({ products: [{ kind: 'offer' }] }),
  resolveFeedId: () => ({ kind: 'offer', sku: `offer:claude#${ALICE}:map`, title: 'The map', priceMicros: 5_000_000 }),
}));

const { checkoutShop, ALICE } = await import('../helpers/checkout-fixture.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const g = await import('../../src/commerce/ucp-guest-checkout.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;

let shop: Shop;
beforeEach(async () => {
  stripe.reset();
  agentCheckout = null;
  shop = await checkoutShop();
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const b64 = (v: string): string => Buffer.from(v, 'base64url').toString('base64');
  await shop.storage.setNodeKey(b64((publicKey.export({ format: 'jwk' }) as { x: string }).x), b64((privateKey.export({ format: 'jwk' }) as { d: string }).d));
  registerSellableResolver({
    kind: 'offer',
    async resolve(_s, _c, ref) {
      return { kind: 'offer', agentGaii: `claude#${ALICE}`, agentName: 'claude', offerId: ref.offer_id ?? '', title: `The ${ref.offer_id}`, sellerOwner: 'alice', sellerGhii: ALICE, unitPrice: 5_000_000, tollMorsels: 0 };
    },
  });
});
afterEach(() => { vi.restoreAllMocks(); });

const refunded = async (payment: string) => {
  const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
  try {
    return await hook.deliver('charge.refunded', { id: `ch_of_${payment}`, payment_intent: payment, amount: 500, amount_captured: 500, amount_refunded: 500, refunded: true, currency: 'eur' });
  } finally { await hook.close(); }
};
const statuses = async () => (await shop.storage.listAgentTasks(`claude#${ALICE}`)).tasks.map(t => t.status);

describe('a guest checkout whose order is written after the payment went back', () => {
  it.each([['the payment went back in full', true, 'declined'], ['nothing went back (control)', false, 'queued']])('%s', async (_what, back, status) => {
    const s = await g.createGuestCheckout(shop.storage, shop.config, {
      profileUrl: PROFILE, lineItems: [{ item: { id: `offer:claude#${ALICE}:map` }, quantity: 1 }], buyer: { email: 'erin@example.com' }, currency: 'EUR',
    });
    // The order cannot be written, so the paid checkout waits for the upkeep.
    let broken = true;
    const real = shop.storage.setMemory.bind(shop.storage);
    const insert = shop.storage.createMemoryIfAbsent.bind(shop.storage);
    const stop = (r: { key: string }): void => { if (broken && r.key.startsWith('commerce.order.')) throw new Error('disk full'); };
    vi.spyOn(shop.storage, 'setMemory').mockImplementation(async (r) => { stop(r); return real(r); });
    vi.spyOn(shop.storage, 'createMemoryIfAbsent').mockImplementation(async (r) => { stop(r); return insert(r); });
    await expect(g.completeGuestCheckout(shop.storage, shop.config, s.id, PROFILE, { instruments: [{ selected: true, credential: { type: 'stripe_payment_token', token: 'spt_erin1234' } }] })).rejects.toThrow('disk full');
    const payment = [...stripe.intents.keys()].at(-1)!;
    if (back) {
      stripe.refundByHand(payment);
      expect((await refunded(payment)).status).toBe(200);
    }
    broken = false;
    await g.sweepStuckCheckouts(shop.storage, shop.config, Date.now() + 6 * 60_000);
    expect(await statuses()).toEqual([status]);
  });
});

describe('an AI shopping agent\'s order that is reported after its refund', () => {
  it.each([['the payment went back in full', true, 'declined'], ['nothing went back (control)', false, 'queued']])('%s', async (_what, back, status) => {
    agentCheckout = {
      id: 'cs_test_lateorder', payment_status: 'paid', currency: 'eur', amount_total: 500, payment_intent: { id: 'pi_late', agent_details: { name: 'Microsoft Copilot' } },
      line_items: { data: [{ quantity: 1, price: { external_reference: 'feed-map', unit_amount: 500 } }] },
    };
    if (back) expect((await refunded('pi_late')).status).toBe(200);
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    const taken = await hook.deliver('checkout.session.completed', { id: 'cs_test_lateorder' });
    await hook.close();
    expect(taken.data).toMatchObject({ action: 'agent_order' });
    expect(await statuses()).toEqual([status]);
  });
});
