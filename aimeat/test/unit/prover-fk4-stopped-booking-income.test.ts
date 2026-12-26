/**
 * @file test/unit/prover-fk4-stopped-booking-income.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The process stops during the booking of a guest checkout, when the transaction that writes the fee
 *   is committed. The upkeep ends the booking, and the income is in the seller's books once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk4-stopped-booking-income.test.ts
 * @version-history
 *   2026-12-26 — The stop comes after the outermost transaction: the income is written in the fee's own one now,
 *     and a stop inside it held the storage open. The assertions are unchanged (security review portion U3).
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
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const g = await import('../../src/commerce/ucp-guest-checkout.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;

let shop: Shop;
beforeEach(async () => {
  resetVatSeedCache(); stripe.reset();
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

describe('a guest booking that a stop of the process cut off', () => {
  it.each([['nothing stops (control)', false], ['the process stops after the fee', true]])('%s: the income is booked once', async (_what, stops) => {
    const fees = () => recordOf(shop.storage, CAROL, 'commerce.platform-fee.');
    let stopped: () => void = () => {};
    const there = new Promise<void>(r => { stopped = r; });
    const real = shop.storage.transaction.bind(shop.storage);
    let armed = stops, depth = 0;
    // The transaction that wrote the fee is committed, and the request never goes on after it. A call inside
    // another one joins it and commits nothing, so only the outermost one stops.
    const spy = vi.spyOn(shop.storage, 'transaction').mockImplementation((async (work: () => Promise<unknown>) => {
      depth++;
      const out = await real(work).finally(() => { depth--; });
      if (armed && depth === 0 && (await fees()).length) { armed = false; stopped(); await new Promise<never>(() => {}); }
      return out;
    }) as never);
    const s = await g.createGuestCheckout(shop.storage, shop.config, {
      profileUrl: PROFILE, lineItems: [{ item: { id: `offer:claude#${ALICE}:map` }, quantity: 1 }], buyer: { email: 'erin@example.com' }, currency: 'EUR',
    });
    const paying = g.completeGuestCheckout(shop.storage, shop.config, s.id, PROFILE, { instruments: [{ selected: true, credential: { type: 'stripe_payment_token', token: 'spt_erin1234' } }] });
    if (stops) await there; else await paying;
    spy.mockRestore();
    const stored = async () => (await shop.storage.getMemory(ALICE, `commerce.ucp.session.${s.id}`))!.value as { toBook?: string };
    expect((await stored()).toBook).toBe(stops ? 'booking' : undefined);

    await g.sweepStuckCheckouts(shop.storage, shop.config, Date.now() + 6 * 60_000);
    expect((await stored()).toBook).toBeUndefined();
    expect(await fees()).toHaveLength(1);
    expect(stripe.held()).toBe(500);
    const income = (await shop.storage.listVouchers({ ownerGhii: ALICE })).filter(v => v.direction === 'income').map(v => v.amountMinor);
    expect(income).toEqual([500]);
  });
});
