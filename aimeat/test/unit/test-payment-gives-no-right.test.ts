/**
 * @file test/unit/test-payment-gives-no-right.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A purchase paid with a test payment gives no right while its seller takes real money
 *   (Jouni, 2026-12-22; security review portion 34, C4), for a membership bought on the checkout, one
 *   bought without an account, an extension's plan and a package an account buys. It opens again when the
 *   seller goes back to a test key, a purchase from before the mark keeps its right, and real money keeps
 *   what it bought. F-1784766a3b: the test money rail completes no purchase of a seller who takes cards.
 *
 *   Real SQLite and the node's own commerce rails; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/test-payment-gives-no-right.test.ts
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

const { membershipShop, CLUB, STUDIO, MONTHLY, DAY } = await import('../helpers/membership-shop.js');
const { noticesOf, BOB, ALICE, SHOP_NODE } = await import('../helpers/checkout-fixture.js');
const { runSubscriptionRenewals, activeSubscriptions, listSubscriptions } = await import('../../src/commerce/subscriptions.js');
const { completeGuestPurchase } = await import('../../src/commerce/membership-guest.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { sweepLapsedMemberships } = await import('../../src/services/app/member-sweep.js');
const { getMember } = await import('../../src/services/app-members/members.js');
const { listInvites, applyAppInvitesForVerifiedEmail } = await import('../../src/services/app/member-invites.js');
const { inviteEmailHash } = await import('../../src/services/invitations.js');
const sale = await import('../../src/services/packages/sale/package-account-entitlement.js');
const { purchasesOf } = await import('../../src/services/packages/sale/package-account-sale.js');
const { saleReadiness } = await import('../../src/services/app/internal/sale-readiness.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

const TEST = 'sk_test_stand_in';
const LIVE = 'sk_live_stand_in';
const ROLE = { kind: 'membership', app: CLUB, tool: 'member' };
const PLAN = { kind: 'subscription', app: STUDIO, tool: MONTHLY };
let shop: Shop;
beforeEach(async () => { stripe.reset(); shop = await membershipShop(stripe); });

const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const codeOf = async (work: Promise<unknown>): Promise<string> => work.then(() => 'done', (e: { code?: string }) => e.code ?? String(e));
const member = async () => (await getMember(shop.storage, CLUB, 'bob'))?.role ?? null;
const plan = async () => (await activeSubscriptions(shop.storage, BOB, STUDIO, Date.now(), 'alice')).length;

describe('a test purchase while the seller takes real money (C4)', () => {
  it('ATTACK: a membership bought on the checkout with a test key gives no role under a live key', async () => {
    await shop.sellerKey(TEST);
    await shop.buy('bob', ROLE);
    expect(await member()).toBe('member');
    await shop.sellerKey(LIVE);
    expect(await member()).toBeNull();
    // Who holds it reads why, and the row leaves with a notice that says so.
    expect((await listSubscriptions(shop.storage, BOB))[0]).toMatchObject({ test: true, active: false, reason: 'TEST_PURCHASE' });
    // USE KEPT: back on the test key it counts again, so an owner can try the sale out.
    await shop.sellerKey(TEST);
    expect(await member()).toBe('member');
    await shop.sellerKey(LIVE);
    await sweepLapsedMemberships(shop.storage, shop.config);
    expect(await shop.row('bob')).toBeNull();
    expect(await noticesOf(shop.storage, BOB)).toContain('app_member_test_ended');
  });

  it('the seller\'s sale check says it for each kind, and names the roles that sell without a mark', async () => {
    const says = async () => (await saleReadiness(shop.storage, shop.config, CLUB)).lines.find(l => l.id === 'test_purchases')!.says;
    for (const key of [TEST, LIVE]) {
      await shop.sellerKey(key);
      const line = await says();
      for (const kind of ['a product', 'a membership', 'a plan of an extension', 'a package']) expect(line).toContain(kind);
      expect(line).toMatch(/your own Stripe links has no mark either \(member, gold\)/);
    }
    expect(await says()).toContain('TEST_PURCHASE');
  });

  it('ATTACK: a membership bought without an account on a test card page gives no role either', async () => {
    await shop.sellerKey(TEST);
    stripe.testMode = true;
    await shop.guest('member', 'bob@example.com');
    await shop.guest('member', 'frank@example.com');
    expect(await member()).toBe('member');
    await shop.sellerKey(LIVE);
    expect(await member()).toBeNull();
    // Nor does the invitation somebody accepts later.
    await shop.storage.updateGHII(`dave@${SHOP_NODE}`, { emailHash: inviteEmailHash('frank@example.com'), emailVerifiedAt: new Date().toISOString() } as never);
    await applyAppInvitesForVerifiedEmail(shop.storage, SHOP_NODE, inviteEmailHash('frank@example.com'), `dave@${SHOP_NODE}`);
    expect(await getMember(shop.storage, CLUB, 'dave')).toBeNull();
  });

  it('ATTACK: a plan bought with a test key opens nothing and does not renew under a live key', async () => {
    await shop.sellerKey(TEST);
    await shop.buy('bob', { ...PLAN, input: { auto_renew: true } });
    expect(await plan()).toBe(1);
    await shop.sellerKey(LIVE);
    expect(await plan()).toBe(0);
    const key = `commerce.subscription.${STUDIO}.${MONTHLY}`;
    await shop.put(BOB, key, { ...(await shop.value(BOB, key))!, active_until: new Date(Date.now() + DAY).toISOString() });
    const before = stripe.intents.size;
    await runSubscriptionRenewals(shop.storage, shop.config);
    expect(stripe.intents.size).toBe(before);
  });

  it('ATTACK: a package an account bought with a test key is not entitled under a live key', async () => {
    const group = 'kit::alice';
    (shop.storage as unknown as Record<string, unknown>).getLatestPublished = async () => ({ name: 'Kit', author: 'alice', groupId: group });
    await shop.put(sale.NS_PACKAGE_ACCOUNT_SALES, sale.saleKey(group), {
      groupId: group, author: 'alice', state: 'on_sale', preview: [], purchases: [], updatedAt: '2026-12-01T00:00:00.000Z',
      prices: [{ id: 'p1', amount: 5_000_000, currency: 'EUR', createdAt: '2026-12-01T00:00:00.000Z' }],
    });
    await shop.sellerKey(TEST);
    await shop.buy('bob', { kind: 'package-account', app: group });
    expect(await sale.accountEntitled(shop.storage, group, 'bob')).toBe(true);
    await shop.sellerKey(LIVE);
    expect(await sale.accountEntitled(shop.storage, group, 'bob')).toBe(false);
    expect((await sale.purchaseRefusal(shop.storage, group, 'bob'))?.message).toContain('test payment');
    expect((await purchasesOf(shop.storage, 'bob'))[0]).toMatchObject({ state: 'test_ended', reason: 'TEST_PURCHASE', test: true });
    // It can be bought for real, and that counts.
    expect(await codeOf(shop.buy('bob', { kind: 'package-account', app: group }))).toBe('done');
    expect(await sale.accountEntitled(shop.storage, group, 'bob')).toBe(true);
  });
});

describe('what stays (C4)', () => {
  it('USE KEPT: a purchase from before the mark keeps its right', async () => {
    await shop.sellerKey(TEST);
    await shop.buy('bob', PLAN);
    const key = `commerce.subscription.${STUDIO}.${MONTHLY}`;
    const old = { ...(await shop.value(BOB, key))! };
    expect(old.test_from).toBeTruthy();
    delete old.test_from;
    await shop.put(BOB, key, old);
    await shop.sellerKey(LIVE);
    expect(await plan()).toBe(1);
  });

  it('USE KEPT: real money keeps its period, and a test payment after it takes nothing away', async () => {
    await shop.buy('bob', PLAN);
    await shop.sellerKey(TEST);
    await shop.buy('bob', PLAN);
    expect(daysTo((await shop.planSub('bob'))?.active_until)).toBe(60);
    await shop.sellerKey(LIVE);
    const [now] = await activeSubscriptions(shop.storage, BOB, STUDIO, Date.now(), 'alice');
    expect(daysTo(now?.active_until)).toBe(30);
    // A real payment goes on from the real end, not from the test one.
    await shop.buy('bob', PLAN);
    const rec = (await shop.planSub('bob'))!;
    expect(daysTo(rec.active_until)).toBe(60);
    expect((rec as { test_from?: string }).test_from).toBeUndefined();
  });
});

describe('the test money rail and a seller who takes cards (F-1784766a3b)', () => {
  it('ATTACK: it completes no purchase of a membership without an account', async () => {
    const g = await shop.openGuest('member', 'bob@example.com');
    expect(await codeOf(completeGuestPurchase(shop.storage, shop.config, g.purchase, 'testpm_1', { handler: 'test.money' }))).toBe('PAYMENT_MISMATCH');
    expect(await member()).toBeNull();
    // USE KEPT: the paid card page completes the same purchase.
    stripe.payPage(g.page);
    await completeGuestPurchase(shop.storage, shop.config, g.purchase, g.page);
    expect(await member()).toBe('member');
  });

  it('ATTACK: nor a signed-in purchase from a seller with a live key', async () => {
    for (const item of [ROLE, PLAN]) {
      const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [item] } as never);
      await codeOf(completeSession(shop.storage, shop.config, s, 'test.money', 'testpm_1'));
    }
    expect(await member()).toBeNull();
    expect(await plan()).toBe(0);
  });

  it('USE KEPT: a seller with no key sells with test money, as the switch is for', async () => {
    await shop.storage.deleteMemory(ALICE, 'commerce.psp');
    const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [ROLE] } as never);
    await completeSession(shop.storage, shop.config, s, 'test.money', 'testpm_1');
    expect(await member()).toBe('member');
    expect(await listInvites(shop.storage, CLUB)).toEqual([]);
  });
});
