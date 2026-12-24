/**
 * @file test/unit/sale-shares-and-refunds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The books of a sale whose revenue is split: which shares one sale books and how often, what
 *   a test payment books, and what a full, a partial and a repeated refund take out of the fee, the shares
 *   and the seller's vouchers (security review portion 43: F-4362b082f4, F-c091781bb4, F-52cac75f0b,
 *   coherence C1, C5 and C7). Real SQLite, the node's own checkout, rails and webhook route; Stripe is
 *   test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sale-shares-and-refunds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { ALICE, BOB, CAROL, DAVE, SHOP_NODE, noticesOf } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { putSplit } = await import('../../src/commerce/beneficiary-split.js');
const { listBeneficiaryEntries, bookBeneficiaryShares } = await import('../../src/commerce/beneficiary-book.js');
const { putApproval, releaseBeneficiaryShare } = await import('../../src/commerce/beneficiary-release.js');
const { listPayables } = await import('../../src/commerce/payable-book.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { refundPurchase } = await import('../../src/services/packages/sale/package-account-sale.js');
const { sumCheckoutSales, sumOperatorFees } = await import('../../src/commerce/money-totals.js');
const sale = await import('../../src/services/packages/sale/package-account-entitlement.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

const EUR = 1_000_000;
const ERIN = `erin@${SHOP_NODE}`;
let shop: Shop;

beforeEach(async () => {
  resetVatSeedCache();
  stripe.reset();
  shop = await membershipShop(stripe);
  // Alice sells the call `lookup` of several services, 10 EUR each: the metered coordinate a split is declared on.
  registerSellableResolver({
    kind: 'app-tool',
    async resolve(_storage, _config, ref) {
      const service = String(ref.app);
      return {
        kind: 'app-tool', agentGaii: ALICE, agentName: service, offerId: 'lookup', title: `Lookup in ${service}`,
        sellerOwner: 'alice', sellerGhii: ALICE, unitPrice: 10 * EUR, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined,
        async fulfill() { return { result: { from: service } }; },
      };
    },
  });
});

const line = (service: string) => ({ kind: 'app-tool', app: service });
/** Bob buys a lookup of each service in one checkout with his card. Answers the payment. */
const buy = async (...services: string[]): Promise<string> => {
  const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: services.map(line) as never });
  await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
  return [...stripe.intents.keys()].at(-1)!;
};
const pool = (service: string, percent = 20, ghii = DAVE) => putSplit(shop.storage, {
  providerGhii: ALICE, ext: `apptool:alice/${service}`, action: 'lookup', poolPercent: percent, beneficiaries: [{ ghii, weight: 1, note: '' }], createdBy: ALICE,
});
const entries = async (who = DAVE) => (await listBeneficiaryEntries(shop.storage, who)).sort((a, b) => (a.trackingCode < b.trackingCode ? -1 : 1));
const shares = async (who = DAVE) => (await entries(who)).map(e => [e.trackingCode, e.amount, e.status]);
const feeOf = (payment: string) => shop.value<{ fee: number; reversedAt?: string; test?: boolean }>(CAROL, `commerce.platform-fee.${payment}`);
const books = async () => (await shop.storage.listVouchers({ ownerGhii: ALICE })).map(v => [v.direction, v.trackingCode, v.amountMinor * 10_000]);
const verify = (ghii: string) => putApproval(shop.storage, { ghii, state: 'verified', method: 'contract-on-file', verifiedBy: CAROL });
const release = (trackingCode: string, to = DAVE) => releaseBeneficiaryShare(shop.storage, shop.config, { providerGhii: ALICE, beneficiaryGhii: to, trackingCode });
const charge = (payment: string, back: number, of: number) => ({
  id: `ch_of_${payment}`, payment_intent: payment, amount: of, amount_captured: of, amount_refunded: back, refunded: back >= of, currency: 'eur', description: 'unit',
});
/** Stripe reports to alice what has gone back of a payment in all, in cents. */
async function reported(payment: string, back: number, of: number, livemode?: boolean) {
  const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
  try { return await hook.deliver('charge.refunded', charge(payment, back, of), undefined, livemode); } finally { await hook.close(); }
}
const keptNotices = async () => (await noticesOf(shop.storage, ALICE)).filter(t => t === 'refund_shares_kept').length;

describe('one sale books each party once, and every party', () => {
  it('ATTACK: a person with two roles of the chain gets both percents of the sale', async () => {
    await putSplit(shop.storage, {
      providerGhii: ALICE, ext: 'apptool:alice/news', action: 'lookup', mode: 'roles', createdBy: ALICE,
      roles: [{ role: 'author', percent: 20, ghii: DAVE, note: '' }, { role: 'editor', percent: 10, ghii: DAVE, note: '' }, { role: 'label', percent: 5, ghii: ERIN, note: '' }],
    });
    const payment = await buy('news');
    // Alice gets 9 EUR after the fee: 30 percent of it is dave's and 5 percent erin's.
    expect(await shares()).toEqual([[`chk_${payment}_lookup`, 2_700_000, 'accrued']]);
    expect((await entries())[0]).toMatchObject({ roles: ['author', 'editor'], weight: 30 });
    expect(await shares(ERIN)).toEqual([[`chk_${payment}_lookup`, 450_000, 'accrued']]);
  });

  it('ATTACK: two lines with one action in one cart book two shares', async () => {
    await pool('news');
    await pool('maps', 50);
    const payment = await buy('news', 'maps');
    expect(await shares()).toEqual([[`chk_${payment}.1_lookup`, 4_500_000, 'accrued'], [`chk_${payment}_lookup`, 1_800_000, 'accrued']]);
  });

  it('USE KEPT: a line of its own keeps the code it always had, and booking it again adds nothing', async () => {
    await pool('news');
    const payment = await buy('news');
    const code = `chk_${payment}_lookup`;
    expect(await shares()).toEqual([[code, 1_800_000, 'accrued']]);
    const again = await bookBeneficiaryShares(shop.storage, {
      lines: [{ ghii: DAVE, amount: 1_800_000, weight: 1, kind: 'static', note: '' }], trackingCode: code, fromGhii: ALICE, currency: 'EUR', payment,
    });
    expect(again).toBe(0);
    expect(await shares()).toEqual([[code, 1_800_000, 'accrued']]);
  });
});

describe('a refund the payment provider reports', () => {
  it('ATTACK: a part takes its part of the fee and of the accrued share, the whole ends them, and each report counts once', async () => {
    await pool('news');
    const payment = await buy('news');
    const code = `chk_${payment}_lookup`;
    expect(await feeOf(payment)).toMatchObject({ fee: 1 * EUR });

    await reported(payment, 250, 1000);
    expect((await feeOf(payment))?.fee).toBe(750_000);
    expect(await shares()).toEqual([[code, 1_350_000, 'accrued']]);
    await reported(payment, 250, 1000);
    expect((await feeOf(payment))?.fee).toBe(750_000);
    expect(await shares()).toEqual([[code, 1_350_000, 'accrued']]);
    await reported(payment, 500, 1000);
    expect((await feeOf(payment))?.fee).toBe(500_000);
    expect(await shares()).toEqual([[code, 900_000, 'accrued']]);

    await reported(payment, 1000, 1000);
    expect((await feeOf(payment))?.reversedAt).toEqual(expect.any(String));
    expect(await shares()).toEqual([[code, 1_800_000, 'reversed']]);
    expect((await books()).filter(b => b[0] === 'expense').map(b => b[2]).sort()).toEqual([2_500_000, 2_500_000, 5_000_000]);
    expect(await keptNotices()).toBe(0);
  });

  it('a released share stays with the beneficiary, and the seller hears it once per refund, with the sum', async () => {
    await pool('news');
    await pool('maps', 50, ERIN);
    await verify(DAVE);
    const payment = await buy('news', 'maps');
    const code = `chk_${payment}_lookup`;
    expect(await release(code)).toMatchObject({ ok: true });

    await reported(payment, 1000, 2000);
    expect(await shares()).toEqual([[code, 1_800_000, 'released']]);
    expect(await shares(ERIN)).toEqual([[`chk_${payment}.1_lookup`, 2_250_000, 'accrued']]);
    await reported(payment, 1000, 2000);
    expect(await keptNotices()).toBe(1);
    const said = (await shop.storage.listMemory(ALICE, { prefix: 'notif.' })).map(r => r.value as { type: string; body: string }).find(n => n.type === 'refund_shares_kept');
    expect(said?.body).toContain(`${DAVE}: 0.90 EUR`);
    expect(said?.body).not.toContain(ERIN);
    // The share is still payable, and the next sale's share is whole.
    expect((await listPayables(shop.storage, DAVE)).map(p => [p.amount, p.status])).toEqual([[1_800_000, 'pending']]);
    const next = await buy('news');
    expect((await entries()).find(e => e.trackingCode === `chk_${next}_lookup`)?.amount).toBe(1_800_000);
  });

  it('a refund of another seller\'s payment takes nothing', async () => {
    await pool('news');
    const payment = await buy('news');
    const hook = await stripeWebhook(shop.storage, shop.config, 'dave');
    try { await hook.deliver('charge.refunded', charge(payment, 1000, 1000)); } finally { await hook.close(); }
    expect((await feeOf(payment))?.reversedAt).toBeUndefined();
    expect(await shares()).toEqual([[`chk_${payment}_lookup`, 1_800_000, 'accrued']]);
  });

  it('ATTACK: a plan\'s payment that was refunded gives its fee and share back', async () => {
    await putSplit(shop.storage, { providerGhii: ALICE, ext: 'studio', action: 'subscription', poolPercent: 50, beneficiaries: [{ ghii: DAVE, weight: 1, note: '' }], createdBy: ALICE });
    const payment = await shop.buy('bob', { kind: 'subscription', app: 'studio', offer_id: 'monthly' });
    expect((await shares()).map(s => [s[1], s[2]])).toEqual([[1_800_000, 'accrued']]);
    await reported(payment, 400, 400);
    expect((await shares()).map(s => s[2])).toEqual(['reversed']);
    expect((await feeOf(payment))?.reversedAt).toEqual(expect.any(String));
  });
});

describe('a refund the author made on this node', () => {
  const GROUP = 'kit::alice';
  /** Bob buys alice's package for 5 EUR. Answers the payment and the order. */
  async function boughtPackage(): Promise<{ payment: string; order: string }> {
    (shop.storage as unknown as Record<string, unknown>).getLatestPublished = async () => ({ name: 'Kit', author: 'alice', groupId: GROUP });
    await shop.put(sale.NS_PACKAGE_ACCOUNT_SALES, sale.saleKey(GROUP), {
      groupId: GROUP, author: 'alice', state: 'on_sale', preview: [], purchases: [], updatedAt: '2026-12-23T00:00:00.000Z',
      prices: [{ id: 'p1', amount: 5 * EUR, currency: 'EUR', createdAt: new Date().toISOString() }],
    });
    const payment = await shop.buy('bob', { kind: 'package-account', app: GROUP });
    return { payment, order: (await sale.readAccountSale(shop.storage, GROUP))!.purchases[0]!.order };
  }
  const refund = (order: string) => refundPurchase({ storage: shop.storage, config: shop.config }, { owner: 'alice' }, GROUP, order);

  it('ATTACK: with no webhook at all, the refund is in the seller\'s books and the operator\'s fee is given back', async () => {
    const { payment, order } = await boughtPackage();
    expect(await books()).toEqual([['income', payment, 5 * EUR]]);
    expect(await refund(order)).toMatchObject({ ok: true });
    expect(await books()).toEqual(expect.arrayContaining([['income', payment, 5 * EUR], ['expense', payment, 5 * EUR]]));
    expect(await books()).toHaveLength(2);
    expect((await feeOf(payment))?.reversedAt).toEqual(expect.any(String));
  });

  it('the webhook that reports the same refund books it no second time', async () => {
    const { payment, order } = await boughtPackage();
    await refund(order);
    const reversedAt = (await feeOf(payment))?.reversedAt;
    expect(await reported(payment, 500, 500)).toMatchObject({ status: 200 });
    expect((await books()).filter(b => b[0] === 'expense')).toEqual([['expense', payment, 5 * EUR]]);
    expect((await feeOf(payment))?.reversedAt).toBe(reversedAt);
  });
});

describe('a test payment', () => {
  it('ATTACK: its fee and share say so, and no sum of money counts it', async () => {
    await pool('news');
    await buy('news');
    await shop.sellerKey('sk_test_stand_in');
    const tested = await buy('news');
    expect(await feeOf(tested)).toMatchObject({ test: true, fee: 1 * EUR });
    expect((await entries()).map(e => [e.trackingCode === `chk_${tested}_lookup`, e.test === true])).toEqual(expect.arrayContaining([[true, true], [false, false]]));
    const sessions = (await shop.storage.listAllMemory({ prefix: 'commerce.session.', limit: 50 })).items;
    expect(sumCheckoutSales(sessions)).toEqual({ volume: { EUR: 10 * EUR }, refunds: {}, test: { EUR: 10 * EUR } });
    const fees = (await shop.storage.listAllMemory({ prefix: 'commerce.platform-fee.', limit: 50 })).items;
    expect(sumOperatorFees(fees)).toEqual({ EUR: 1 * EUR });
    expect((await books()).map(b => b[0])).toEqual(['income']);
  });

  it('ATTACK: a released test share is a test in the beneficiary\'s payable book too', async () => {
    await pool('news');
    await verify(DAVE);
    await shop.sellerKey('sk_test_stand_in');
    const payment = await buy('news');
    expect(await release(`chk_${payment}_lookup`)).toMatchObject({ ok: true });
    expect(await listPayables(shop.storage, DAVE)).toEqual([expect.objectContaining({ test: true, amount: 1_800_000 })]);
  });

  it('what went back is a sum of its own, and the sales sum keeps what was sold', async () => {
    const payment = await buy('news');
    await reported(payment, 400, 1000);
    const sessions = (await shop.storage.listAllMemory({ prefix: 'commerce.session.', limit: 50 })).items;
    expect(sumCheckoutSales(sessions)).toEqual({ volume: { EUR: 10 * EUR }, refunds: { EUR: 4 * EUR }, test: {} });
  });
});
