/**
 * @file test/unit/pacing-pack-refund-and-ceiling.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Pacing capacity the operator sells (security review portion 34, F-1cfb949def): packs bought
 *   at the same moment never pass the day's ceiling together, a sale past it is refunded, and the refund of
 *   a pack's payment takes its morsels off the balance, once, as far as they are still there.
 *
 *   Real SQLite and the node's own commerce rails; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pacing-pack-refund-and-ceiling.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { ALICE, BOB, CAROL, SHOP_NODE } = await import('../helpers/checkout-fixture.js');
const { endMembershipsByCharge } = await import('../../src/commerce/membership-end.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

const PACK = { kind: 'pacing-pack' };
let shop: Shop;
beforeEach(async () => {
  stripe.reset();
  shop = await membershipShop(stripe);
  Object.assign(shop.config, { pacingPackMorsels: 100, pacingPackPrice: 1_000_000, pacingPackCurrency: 'EUR', maxOperatorMintPerDay: 250 });
  await shop.put(CAROL, 'commerce.psp', { provider: 'stripe', secretKey: 'sk_live_stand_in' });
});
const balance = async (ghii: string) => (await shop.storage.getGHII(ghii))!.morselBalance!;
const refund = (payment: string, seller = CAROL) => endMembershipsByCharge(shop.storage, shop.config, seller, [payment]);
const outcome = async (work: Promise<unknown>) => work.then(() => 'sold', (e: { code?: string }) => e.code ?? String(e));

describe('the day\'s ceiling of sold pacing capacity', () => {
  it('ATTACK: packs bought at the same moment do not pass it together, and the refused ones are refunded', async () => {
    // The sum of the day takes a moment to read, so every purchase has read it before one writes.
    const st = shop.storage as unknown as Record<string, any>;
    const sum = st.sumTransactionsSince.bind(shop.storage);
    st.sumTransactionsSince = async (...a: unknown[]) => { const v = await sum(...a); await new Promise(r => setTimeout(r, 40)); return v; };
    const start = await balance(BOB);
    const got = await Promise.all([1, 2, 3, 4].map(() => outcome(shop.buy('bob', PACK))));
    expect(got.filter(g => g === 'sold')).toHaveLength(2);
    expect(got.filter(g => g === 'PACING_PACK_CAP')).toHaveLength(2);
    expect(await balance(BOB)).toBe(start + 200);
    expect(stripe.held()).toBe(200);
  });
});

describe('the refund of a pack\'s payment', () => {
  it('ATTACK: takes its morsels off the balance, once', async () => {
    const start = await balance(BOB);
    const payment = await shop.buy('bob', PACK);
    expect(await balance(BOB)).toBe(start + 100);
    expect(await refund(payment)).toBe(1);
    expect(await balance(BOB)).toBe(start);
    await refund(payment);
    expect(await balance(BOB)).toBe(start);
    const [row] = (await shop.storage.getTransactions(BOB, 50)).filter(t => t.type === 'pacing_pack_refund');
    expect(row?.amount).toBe(-100);
  });

  it('what is used already stays used: the balance goes to zero and not below', async () => {
    const payment = await shop.buy('bob', PACK);
    await shop.storage.debitBalance(BOB, (await balance(BOB)) - 30);
    await refund(payment);
    expect(await balance(BOB)).toBe(0);
  });

  it('USE KEPT: another seller\'s refund and another payment leave the morsels', async () => {
    const payment = await shop.buy('bob', PACK);
    const now = await balance(BOB);
    expect(await refund(payment, ALICE)).toBe(0);
    expect(await refund('pi_other')).toBe(0);
    expect(await balance(BOB)).toBe(now);
    expect(BOB).toBe(`bob@${SHOP_NODE}`);
  });
});
