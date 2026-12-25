/**
 * @file test/unit/prover-fk3-guest-refund-crosses-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The report of a full refund looks for the order of a guest checkout, and the order is written right after
 *   that. The sale is booked later, and the refund leaves no fee owed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk3-guest-refund-crosses-order.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — Setup: the request waits before the hold the order is written in, not inside it.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
const PROFILE = 'https://platform.example/ucp.json';
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    if (url.startsWith('https://api.stripe.com/')) return stripe.fetch(url, init);
    if (url === 'https://platform.example/hooks') return new Response('{}', { status: 200 });
    return new Response(JSON.stringify({ ucp: { version: '2026-08-25', capabilities: { 'dev.ucp.shopping.order': [{ config: { webhook_url: 'https://platform.example/hooks' } }] } }, keys: [] }), { status: 200 });
  },
}));

const { checkoutShop, recordOf, ALICE, CAROL } = await import('../helpers/checkout-fixture.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { sumPlatformFees } = await import('../../src/commerce/platform-fee.js');
const g = await import('../../src/commerce/ucp-guest-checkout.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;

let shop: Shop;
beforeEach(async () => {
  stripe.reset();
  shop = await checkoutShop();
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const b64 = (v: string): string => Buffer.from(v, 'base64url').toString('base64');
  await shop.storage.setNodeKey(b64((publicKey.export({ format: 'jwk' }) as { x: string }).x), b64((privateKey.export({ format: 'jwk' }) as { d: string }).d));
  const at = new Date().toISOString();
  const had = await shop.storage.getMemory(ALICE, 'commerce.psp');
  await shop.storage.setMemory({ key: 'commerce.psp', ownerGaii: ALICE, value: { provider: 'stripe', secretKey: 'sk_live_stand_in' }, visibility: 'private', tags: [], ttlHours: null, version: (had?.version ?? 0) + 1, createdAt: at, updatedAt: at });
  registerSellableResolver({
    kind: 'offer',
    async resolve(_s, _c, ref) {
      const offerId = ref.offer_id ?? '';
      return { kind: 'offer', agentGaii: `claude#${ALICE}`, agentName: 'claude', offerId, title: `The ${offerId}`, sellerOwner: 'alice', sellerGhii: ALICE, unitPrice: 5_000_000, tollMorsels: 0 };
    },
  });
});
afterEach(() => { vi.restoreAllMocks(); });

/** A place one request waits at: `reached` when it is there, `open` lets it go on. */
function gate() {
  let open: () => void = () => {};
  let arrive: () => void = () => {};
  const opened = new Promise<void>(r => { open = r; });
  const reached = new Promise<void>(r => { arrive = r; });
  return { reached, open: () => open(), wait: async () => { arrive(); await opened; } };
}

describe('a refund report that crosses the write of a guest order', () => {
  it.each([['the report comes after the booking (control)', false], ['the order is written between two reads of the report', true]])('%s: no fee is owed', async (_what, crosses) => {
    const beforeOrder = gate();
    const beforeBooks = gate();
    const real = { ver: shop.storage.setMemoryIfVersion.bind(shop.storage), hold: shop.storage.withAccounts.bind(shop.storage), get: shop.storage.getMemory.bind(shop.storage), list: shop.storage.listAllMemoryByKeyShape.bind(shop.storage) };
    let paid = false;
    let ordered = false;
    let marked = false;
    if (crosses) {
      // The order is written in the hold that keeps the seller's account, so the request waits before that hold:
      // on SQLite a request that waits inside one keeps every other write waiting.
      vi.spyOn(shop.storage, 'withAccounts').mockImplementation(async (names, work) => {
        if (!ordered && paid) { ordered = true; await beforeOrder.wait(); }
        return real.hold(names, work);
      });
      vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => {
        const out = await real.ver(r, v);
        // What was paid is kept on the checkout (`closing`) right before the order is written.
        if (r.key.startsWith('commerce.ucp.session.') && (r.value as { closing?: unknown } | null)?.closing) paid = true;
        if ((r.value as { toBook?: string } | null)?.toBook === 'booking') marked = true;
        return out;
      });
      // The first read after the checkout is marked `booking`: nothing is booked yet.
      vi.spyOn(shop.storage, 'getMemory').mockImplementation(async (o, k) => {
        if (marked && k.startsWith('commerce.undelivered.')) await beforeBooks.wait();
        return real.get(o, k);
      });
    }
    const s = await g.createGuestCheckout(shop.storage, shop.config, {
      profileUrl: PROFILE, lineItems: [{ item: { id: `offer:claude#${ALICE}:map` }, quantity: 1 }], buyer: { email: 'erin@example.com' }, currency: 'EUR',
    });
    const paying = g.completeGuestCheckout(shop.storage, shop.config, s.id, PROFILE, { instruments: [{ selected: true, credential: { type: 'stripe_payment_token', token: 'spt_erin1234' } }] });
    if (crosses) await beforeOrder.reached; else await paying;
    const payment = [...stripe.intents.keys()].at(-1)!;
    stripe.refundByHand(payment);

    // The report has looked for the order and found none. Before it reads the checkouts, the order is written.
    let crossed = false;
    if (crosses) {
      vi.spyOn(shop.storage, 'listAllMemoryByKeyShape').mockImplementation(async (prefix, suffix, opts) => {
        if (!crossed && prefix === 'commerce.ucp.session.') { crossed = true; beforeOrder.open(); await beforeBooks.reached; }
        return real.list(prefix, suffix, opts);
      });
    }
    const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
    try {
      expect(await hook.deliver('charge.refunded', {
        id: `ch_of_${payment}`, payment_intent: payment, amount: 500, amount_captured: 500, amount_refunded: 500, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
      }, `evt_refund_${payment}`)).toMatchObject({ status: 200 });
    } finally { await hook.close(); }
    expect(crossed).toBe(crosses);
    beforeBooks.open();
    expect((await paying).status).toBe('completed');
    await g.sweepStuckCheckouts(shop.storage, shop.config, Date.now() + 6 * 60_000);

    expect(stripe.held()).toBe(0);
    const fees = await recordOf(shop.storage, CAROL, 'commerce.platform-fee.');
    expect(fees).toHaveLength(1);
    expect(sumPlatformFees(fees.map(value => ({ ownerGaii: CAROL, value })))).toEqual({});
  });
});
