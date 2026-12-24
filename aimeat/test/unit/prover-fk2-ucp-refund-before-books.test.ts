/**
 * @file test/unit/prover-fk2-ucp-refund-before-books.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A guest checkout whose order the upkeep writes after the seller gave the money back leaves no fee owed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk2-ucp-refund-before-books.test.ts
 * @version-history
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
  // A stand-in for a live key, so the fee is one the operator counts. Nothing leaves the process.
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

/** Fail every write of a key that starts with `prefix`, until it is released. */
function writesFail(prefix: string): { end: () => void } {
  let on = true;
  const real = { set: shop.storage.setMemory.bind(shop.storage), ver: shop.storage.setMemoryIfVersion.bind(shop.storage), abs: shop.storage.createMemoryIfAbsent.bind(shop.storage) };
  const stop = (r: { key: string }): void => { if (on && r.key.startsWith(prefix)) throw new Error('disk full'); };
  vi.spyOn(shop.storage, 'setMemory').mockImplementation(async (r) => { stop(r); return real.set(r); });
  vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => { stop(r); return real.ver(r, v); });
  vi.spyOn(shop.storage, 'createMemoryIfAbsent').mockImplementation(async (r) => { stop(r); return real.abs(r); });
  return { end: () => { on = false; } };
}

const reported = async (payment: string) => {
  const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
  try {
    return await hook.deliver('charge.refunded', {
      id: `ch_of_${payment}`, payment_intent: payment, amount: 500, amount_captured: 500, amount_refunded: 500, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
    }, `evt_refund_${payment}`);
  } finally { await hook.close(); }
};

describe('a guest order that is written after its payment went back', () => {
  it.each([['after the order (control)', false], ['before the order', true]])('the seller refunds %s: no fee is owed', async (_when, early) => {
    const s = await g.createGuestCheckout(shop.storage, shop.config, {
      profileUrl: PROFILE, lineItems: [{ item: { id: `offer:claude#${ALICE}:map` }, quantity: 1 }], buyer: { email: 'erin@example.com' }, currency: 'EUR',
    });
    const broken = early ? writesFail('commerce.order.') : null;
    const pay = g.completeGuestCheckout(shop.storage, shop.config, s.id, PROFILE, { instruments: [{ selected: true, credential: { type: 'stripe_payment_token', token: 'spt_erin1234' } }] });
    if (early) await expect(pay).rejects.toThrow('disk full'); else await pay;
    const payment = [...stripe.intents.keys()].at(-1)!;
    stripe.refundByHand(payment);
    expect(await reported(payment)).toMatchObject({ status: 200 });
    broken?.end();
    await g.sweepStuckCheckouts(shop.storage, shop.config, Date.now() + 6 * 60_000);

    expect(stripe.held()).toBe(0);
    const fees = await recordOf(shop.storage, CAROL, 'commerce.platform-fee.');
    expect(fees).toHaveLength(1);
    expect(sumPlatformFees(fees.map(value => ({ ownerGaii: CAROL, value })))).toEqual({});
  });
});

describe('a booking that a stop of the server cut off', () => {
  it.each([['nothing went back', false, 500_000], ['the payment went back meanwhile', true, 0]])('is made by the upkeep, once: %s', async (_what, refunded, owed) => {
    const s = await g.createGuestCheckout(shop.storage, shop.config, {
      profileUrl: PROFILE, lineItems: [{ item: { id: `offer:claude#${ALICE}:map` }, quantity: 1 }], buyer: { email: 'erin@example.com' }, currency: 'EUR',
    });
    await g.completeGuestCheckout(shop.storage, shop.config, s.id, PROFILE, { instruments: [{ selected: true, credential: { type: 'stripe_payment_token', token: 'spt_erin1234' } }] });
    const payment = [...stripe.intents.keys()].at(-1)!;
    // As the stop left it: the checkout is marked, and no fee and no income is written.
    const rec = (await shop.storage.getMemory(ALICE, `commerce.ucp.session.${s.id}`))!;
    await shop.storage.setMemory({ ...rec, value: { ...(rec.value as object), toBook: 'booking' }, version: rec.version + 1 });
    await shop.storage.deleteMemory(CAROL, `commerce.platform-fee.${payment}`);
    if (refunded) {
      stripe.refundByHand(payment);
      expect(await reported(payment)).toMatchObject({ status: 200 });
    }
    for (let round = 0; round < 2; round++) await g.sweepStuckCheckouts(shop.storage, shop.config, Date.now() + 6 * 60_000);

    const fees = await recordOf(shop.storage, CAROL, 'commerce.platform-fee.');
    expect(fees).toHaveLength(1);
    expect(sumPlatformFees(fees.map(value => ({ ownerGaii: CAROL, value })))).toEqual(owed ? { EUR: owed } : {});
    expect(((await shop.storage.getMemory(ALICE, `commerce.ucp.session.${s.id}`))!.value as { toBook?: string }).toBook).toBeUndefined();
    expect((await shop.storage.listVouchers({ ownerGhii: ALICE, trackingCode: payment })).filter(v => v.direction === 'income')).toHaveLength(1);
  });
});
