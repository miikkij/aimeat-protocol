/**
 * @file test/unit/prover-fk2-refund-crosses-closing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The report of a full refund crosses the end of the checkout it paid for. What the checkout delivered ends, whichever is first.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk2-refund-crosses-closing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { ALICE, BOB } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { sweepStoppedCheckouts } = await import('../../src/commerce/session-close.js');
const sale = await import('../../src/services/packages/sale/package-account-entitlement.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

const EUR = 1_000_000;
const GROUP = 'kit::alice';
let shop: Shop;
let during: (payment: string) => Promise<void>;
beforeEach(async () => {
  resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe);
  during = async () => {};
  registerSellableResolver({
    kind: 'app-tool',
    async resolve() {
      return {
        kind: 'app-tool', agentGaii: ALICE, agentName: 'news', offerId: 'lookup', title: 'Lookup in news', sellerOwner: 'alice', sellerGhii: ALICE,
        unitPrice: 6 * EUR, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined,
        async fulfill(_ctx, { payment }) { await during(payment!.trackingCode!); return { result: { found: 1 } }; },
      };
    },
  });
});
afterEach(() => { vi.restoreAllMocks(); });

async function reported(payment: string) {
  stripe.refundByHand(payment);
  const cents = stripe.intents.get(payment)!.amount;
  const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
  try {
    return await hook.deliver('charge.refunded', {
      id: `ch_of_${payment}`, payment_intent: payment, amount: cents, amount_captured: cents, amount_refunded: cents, refunded: true, currency: 'eur', description: 'AIMEAT checkout unit',
    }, `evt_refund_${payment}`);
  } finally { await hook.close(); }
}
async function buyToolAnd(item: Record<string, unknown>) {
  const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'app-tool', app: 'news' }, item] as never });
  return completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
}

describe('a full refund that crosses the end of its checkout', () => {
  it('the checkout ends between the two steps of the report: the subscription ends', async () => {
    let finish: () => void = () => {};
    const finishing = new Promise<void>(r => { finish = r; });
    let running: (payment: string) => void = () => {};
    const started = new Promise<string>(r => { running = r; });
    during = async (payment) => { running(payment); await finishing; };
    const buying = buyToolAnd({ kind: 'subscription', app: 'studio', offer_id: 'monthly' });
    const payment = await started;

    // The report has looked for what the payment bought and found nothing. Before it reads the running
    // checkouts, the tool answers, the subscription is delivered and the checkout is written.
    const real = shop.storage.listAllMemoryByKeyShape.bind(shop.storage);
    let crossed = false;
    vi.spyOn(shop.storage, 'listAllMemoryByKeyShape').mockImplementation(async (prefix, suffix, opts) => {
      if (!crossed && prefix === 'commerce.session.') { crossed = true; finish(); await buying; }
      return real(prefix, suffix, opts);
    });
    expect(await reported(payment)).toMatchObject({ status: 200 });
    expect(crossed).toBe(true);
    expect((await buying).status).toBe('completed');
    expect(stripe.held()).toBe(0);
    const sub = (await shop.planSub('bob'))!;
    expect({ refunded: !!sub.refunded_at, runs: Date.parse(sub.active_until) > Date.now() }).toEqual({ refunded: true, runs: false });
  });

  it.each([['no write fails (control)', 0], ['the write that ends the package fails once', 1]])('%s: the package ends', async (_what, times) => {
    (shop.storage as unknown as Record<string, unknown>).getLatestPublished = async () => ({ name: 'Kit', author: 'alice', groupId: GROUP });
    await shop.put(sale.NS_PACKAGE_ACCOUNT_SALES, sale.saleKey(GROUP), {
      groupId: GROUP, author: 'alice', state: 'on_sale', preview: [], purchases: [], updatedAt: '2026-12-23T00:00:00.000Z',
      prices: [{ id: 'p1', amount: 5 * EUR, currency: 'EUR', createdAt: new Date().toISOString() }],
    });
    let left = times;
    const real = { set: shop.storage.setMemory.bind(shop.storage), ver: shop.storage.setMemoryIfVersion.bind(shop.storage) };
    const stop = (r: { ownerGaii: string; value: unknown }): void => {
      if (left > 0 && r.ownerGaii === sale.NS_PACKAGE_ACCOUNT_SALES && JSON.stringify(r.value).includes('"state":"refunded"')) { left--; throw new Error('the disk is full'); }
    };
    vi.spyOn(shop.storage, 'setMemory').mockImplementation(async (r) => { stop(r); return real.set(r); });
    vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => { stop(r); return real.ver(r, v); });
    let answer: { status: number } | null = null;
    during = async (payment) => { answer = await reported(payment); };

    expect((await buyToolAnd({ kind: 'package-account', app: GROUP })).status).toBe('completed');
    expect(answer).toMatchObject({ status: 200 });   // Stripe has its answer, so it sends no second report.
    expect(left).toBe(0);
    await sweepStoppedCheckouts(shop.storage, shop.config, Date.now() + 2 * 60 * 60_000);
    expect(stripe.held()).toBe(0);
    expect((await sale.readAccountSale(shop.storage, GROUP))!.purchases.map(p => p.state)).toEqual(['refunded']);
  });
});
