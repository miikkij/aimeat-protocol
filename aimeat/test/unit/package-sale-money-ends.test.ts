/**
 * @file test/unit/package-sale-money-ends.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 28, how money ends or keeps a right, against real SQLite with the
 *   repository's answers and the card rail stubbed:
 *   - F-271c5e6c35: a full refund of an account's purchase or renewal for its node ends the grant and the
 *     automatic renewal, as a place's does; a node another buyer holds since keeps its grant;
 *   - F-bb31c4a63c: a revoke the repository did not take is kept and sent again by the daily job, and
 *     dropped without a send when the node was bought again;
 *   - F-d8e286ec4f: a charged renewal the repository refused and that was not refunded is kept as an
 *     undelivered payment and not charged again; one refunded is tried again the next day;
 *   - F-a8df76e4cb and coherence C1: a card page paid in time and brought back after the purchase's day
 *     is carried out; a late page not paid and a late test-money purchase answer PURCHASE_EXPIRED; a paid
 *     page brought back after the price changed is refunded;
 *   - coherence C2 and Q3: a full refund ends an extension plan's subscription and a membership bought
 *     without an account that does not renew; another charge ends neither.
 * @usage pnpm exec vitest run test/unit/package-sale-money-ends.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit portion 28). On the code before the fix: the account purchase's
 *     and the renewal's refunds answered null, retryPendingRevokes did not exist, the refused renewal left
 *     no record and was charged again, the late paid page answered PURCHASE_EXPIRED, the price-changed page
 *     kept the money, and the plan subscription and the guest membership survived their refunds.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

const saleRevoke = vi.fn();
const saleGrant = vi.fn();
const saleOffer = vi.fn();
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saleRevoke: (...a: unknown[]) => saleRevoke(...a), saleGrant: (...a: unknown[]) => saleGrant(...a), saleOffer: (...a: unknown[]) => saleOffer(...a),
}));
const card = { id: 'com.stripe.checkout', currencies: ['EUR'], collect: vi.fn(), chargeSaved: vi.fn(), refund: vi.fn() };
const testMoney = { id: 'test.money', currencies: ['EUR'], collect: vi.fn(), refund: vi.fn() };
vi.mock('../../src/commerce/payment-handlers.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPaymentHandler: (id: string) => (id === 'test.money' ? testMoney : id === 'com.stripe.checkout' ? card : undefined),
  listPaymentHandlers: () => [card],
}));
vi.mock('../../src/commerce/session-service.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), bookSessionlessSale: vi.fn(async () => undefined),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { PaymentError } = await import('../../src/commerce/payment-handlers.js');
const refunds = await import('../../src/services/packages/sale/package-place-refund.js');
const cat = await import('../../src/services/packages/sale/package-sale-catalogue.js');
const { carryOutSale } = await import('../../src/services/packages/sale/package-sale-checkout.js');
const { runAutoRenewals } = await import('../../src/services/packages/sale/package-renewals.js');
const { completePlacePurchase, NS_PLACE_PURCHASE } = await import('../../src/services/packages/sale/package-place-purchase.js');
const { endMembershipsByCharge } = await import('../../src/commerce/membership-end.js');
const { putCarryPlan, putMember, getMember } = await import('../../src/services/app-members/members.js');
const { latePurchase, expiredAfterCollect, openPurchaseStale, LATE_CARD_PAGE_MS } = await import('../../src/commerce/late-card-page.js');
type Storage = Awaited<ReturnType<typeof createStorage>>;

const SQLITE_PATH = `./test/.money-ends-${process.pid}.db`;
const NODE = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const GROUP = 'kit::vendor';
const SELLER = `seller@${NODE}`;
const PRICE = 1_000_000;
const RENEWAL = { amount: 500_000, currency: 'EUR', period_days: 30 };
const OFFER = {
  group_id: GROUP, author: 'vendor', state: 'on_sale', all_terms: [], latest: { version: '1.0.0', items: [], hash: 'h1' },
  terms: { id: 't1', grant: 'payment', price: { amount: PRICE, currency: 'EUR' }, updates: { included_days: 30, renewal: RENEWAL }, channel: 'stable' },
};
let storage: Storage;
const config = { nodeId: NODE } as never;
const deps = () => ({ storage, config, peers: new Map() });
const nodeOf = (id: string) => ({ node_id: id, url: `https://${id}.example`, public_key: 'AAAA' });

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const out = await cat.setCatalogueEntry(storage, { owner: 'seller' }, {
    repository: REPO, group_id: GROUP, price: { amount: PRICE, currency: 'EUR' }, renewal: RENEWAL, seller_of_record: 'seller', state: 'on_sale',
  });
  expect('entry' in out).toBe(true);
  await cat.recordReview(storage, REPO, GROUP, { version: '1.0.0', capabilities_hash: 'h1', at: new Date().toISOString(), by: 'op' });
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

beforeEach(() => {
  for (const f of [saleRevoke, saleGrant, saleOffer, card.collect, card.chargeSaved, card.refund, testMoney.collect]) f.mockReset();
  saleRevoke.mockResolvedValue({ ok: true, status: 200, body: { data: { revoked: true } } });
  saleGrant.mockResolvedValue({ ok: true, status: 200, body: { data: { entitlement: { nodeId: 'x' } } } });
  saleOffer.mockResolvedValue({ ok: true, status: 200, body: { data: OFFER } });
  card.refund.mockResolvedValue({ outcome: 'refunded' });
});

describe('F-271c5e6c35: a full refund of an account\'s payment for its node', () => {
  it('ATTACK: the refund of an account\'s purchase ends the grant, the holder and the renewal', async () => {
    const entry = (await cat.catalogueEntry(storage, REPO, GROUP))!;
    const node = nodeOf('aimeat-bob-001-home');
    await carryOutSale(deps(), {
      entry, offer: OFFER as never, line: { act: 'buy' }, buyer: 'bob', order: 'cs_bob_1', input: { node },
      paid: { amount: PRICE, currency: 'EUR' }, payment: { handler: 'com.stripe.checkout', trackingCode: 'pi_bob_buy' },
    });
    expect(await cat.nodeHolder(storage, REPO, GROUP, node.node_id)).toBe('bob');
    expect(await cat.subscriptionFor(storage, 'bob', REPO, GROUP, node.node_id)).not.toBeNull();
    expect(await refunds.endPlaceSaleByCharge(deps(), SELLER, 'pi_bob_buy')).toBe(GROUP);
    expect(await cat.subscriptionFor(storage, 'bob', REPO, GROUP, node.node_id)).toBeNull();
    expect(await cat.nodeHolder(storage, REPO, GROUP, node.node_id)).toBeNull();
    expect(saleRevoke).toHaveBeenCalledWith(expect.anything(), REPO, GROUP, node.node_id);
  });

  it('ATTACK: the refund of an account\'s automatic renewal ends the grant and the renewal', async () => {
    const node = 'aimeat-carol-001-home';
    const now = new Date().toISOString();
    await cat.claimNodeHolder(storage, REPO, GROUP, node, 'carol');
    await cat.putSubscription(storage, {
      repository: REPO, group_id: GROUP, node_id: node, buyer: 'carol', terms_id: 't1', renewal: RENEWAL,
      updates_until: new Date(Date.now() + 2 * 86_400_000).toISOString(), auto_renew: true,
      payment: { handler: 'com.stripe.checkout', customer: 'cus_c', payment_method: 'pm_c' }, last_order: 'cs_c', createdAt: now, updatedAt: now,
    });
    card.chargeSaved.mockResolvedValue({ trackingCode: 'pi_carol_renew' });
    const out = await runAutoRenewals(deps());
    expect(out.find(o => o.buyer === 'carol')?.result).toBe('renewed');
    expect(await refunds.endPlaceSaleByCharge(deps(), SELLER, 'pi_carol_renew')).toBe(GROUP);
    expect(await cat.subscriptionFor(storage, 'carol', REPO, GROUP, node)).toBeNull();
    expect(await cat.nodeHolder(storage, REPO, GROUP, node)).toBeNull();
  });

  it('USE KEPT: a node another buyer holds since keeps its grant when the earlier payment is refunded', async () => {
    const node = 'aimeat-dave-001-home';
    await refunds.notePlacePayment(storage, 'pi_dave_old', { repository: REPO, group_id: GROUP, node_id: node, buyer: 'dave' });
    await cat.claimNodeHolder(storage, REPO, GROUP, node, 'erin');
    expect(await refunds.endPlaceSaleByCharge(deps(), SELLER, 'pi_dave_old')).toBeNull();
    expect(await cat.nodeHolder(storage, REPO, GROUP, node)).toBe('erin');
    expect(saleRevoke).not.toHaveBeenCalled();
  });
});

describe('F-bb31c4a63c: a revoke the repository did not take', () => {
  const place = 'aimeat-place-001-a';
  const holds = async (n = place) => {
    await cat.claimNodeHolder(storage, REPO, GROUP, n, `place.${n}`);
    await refunds.notePlacePayment(storage, `pi_${n}`, { repository: REPO, group_id: GROUP, node_id: n });
  };
  const pending = async () => ((await storage.getMemory(refunds.NS_PLACE_PAYMENTS, 'revoke.pending'))?.value as { revokes?: Record<string, unknown> } | undefined)?.revokes ?? {};

  it('ATTACK: is kept, and the daily job sends it again until the repository takes it', async () => {
    await holds();
    saleRevoke.mockResolvedValue({ ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: 'did not answer' });
    expect(await refunds.endPlaceSaleByCharge(deps(), SELLER, `pi_${place}`)).toBe(GROUP);
    expect(Object.keys(await pending())).toEqual([`${REPO}|${GROUP}|${place}`]);
    expect(await refunds.retryPendingRevokes(deps())).toBe(0);
    expect(Object.keys(await pending())).toHaveLength(1);
    saleRevoke.mockResolvedValue({ ok: true, status: 200, body: { data: { revoked: true } } });
    expect(await refunds.retryPendingRevokes(deps())).toBe(1);
    expect(saleRevoke).toHaveBeenCalledTimes(3);
    expect(await pending()).toEqual({});
  });

  it('USE KEPT: a node bought again since is not revoked by the old refund', async () => {
    const again = 'aimeat-place-001-b';
    await holds(again);
    saleRevoke.mockResolvedValue({ ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: 'did not answer' });
    await refunds.endPlaceSaleByCharge(deps(), SELLER, `pi_${again}`);
    await cat.claimNodeHolder(storage, REPO, GROUP, again, `place.${again}`);
    saleRevoke.mockClear();
    await refunds.retryPendingRevokes(deps());
    expect(saleRevoke).not.toHaveBeenCalled();
    expect(await pending()).toEqual({});
  });
});

describe('F-d8e286ec4f: a charged renewal the repository refused', () => {
  const subFor = async (buyer: string, node: string) => {
    const now = new Date().toISOString();
    await cat.claimNodeHolder(storage, REPO, GROUP, node, buyer);
    await cat.putSubscription(storage, {
      repository: REPO, group_id: GROUP, node_id: node, buyer, terms_id: 't1', renewal: RENEWAL,
      updates_until: new Date(Date.now() + 2 * 86_400_000).toISOString(), auto_renew: true,
      payment: { handler: 'com.stripe.checkout', customer: 'cus', payment_method: 'pm' }, last_order: 'cs_x', createdAt: now, updatedAt: now,
    });
    return (await cat.subscriptionFor(storage, buyer, REPO, GROUP, node))!;
  };
  const refusedGrant = { ok: true, status: 409, body: { error: { code: 'NOT_YOUR_GRANT', message: 'no' } } };

  it('ATTACK: not refunded, it is kept for the seller and the period is not charged again', async () => {
    const sub = await subFor('frank', 'aimeat-frank-001-home');
    const reference = `renew:frank:${GROUP}:aimeat-frank-001-home:${sub.updates_until}`;
    card.chargeSaved.mockResolvedValue({ trackingCode: 'pi_frank' });
    saleGrant.mockResolvedValue(refusedGrant);
    card.refund.mockRejectedValue(new Error('the provider did not answer'));
    const first = await runAutoRenewals(deps());
    expect(first.find(o => o.buyer === 'frank')?.result).toBe('failed');
    const kept = await storage.getMemory(SELLER, `commerce.undelivered.${reference}`);
    expect((kept?.value as { trackingCode?: string } | undefined)?.trackingCode).toBe('pi_frank');
    expect((await cat.subscriptionFor(storage, 'frank', REPO, GROUP, 'aimeat-frank-001-home'))?.last_order).toBe(reference);
    await runAutoRenewals(deps());
    expect(card.chargeSaved.mock.calls.filter(c => (c[1] as { reference: string }).reference === reference)).toHaveLength(1);
  });

  it('USE KEPT: refunded, nothing is kept and the next day tries again', async () => {
    const sub = await subFor('gina', 'aimeat-gina-001-home');
    const reference = `renew:gina:${GROUP}:aimeat-gina-001-home:${sub.updates_until}`;
    card.chargeSaved.mockResolvedValue({ trackingCode: 'pi_gina' });
    saleGrant.mockResolvedValue(refusedGrant);
    await runAutoRenewals(deps());
    expect(await storage.getMemory(SELLER, `commerce.undelivered.${reference}`)).toBeNull();
    expect(card.refund).toHaveBeenCalled();
    await runAutoRenewals(deps());
    expect(card.chargeSaved.mock.calls.filter(c => (c[1] as { reference: string }).reference === reference)).toHaveLength(2);
  });
});

describe('C3: an automatic renewal reads the stored subscription right before the charge', () => {
  it('ATTACK: automatic renewal turned off while the daily run is under way is not charged', async () => {
    const now = new Date().toISOString();
    const until = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const pair = ['kate', 'liam'];
    for (const b of pair) {
      await cat.claimNodeHolder(storage, REPO, GROUP, `aimeat-${b}-001-home`, b);
      await cat.putSubscription(storage, {
        repository: REPO, group_id: GROUP, node_id: `aimeat-${b}-001-home`, buyer: b, terms_id: 't1', renewal: RENEWAL, updates_until: until, auto_renew: true,
        payment: { handler: 'com.stripe.checkout', customer: 'cus', payment_method: 'pm' }, last_order: 'cs_x', createdAt: now, updatedAt: now,
      });
    }
    const charged: string[] = [];
    card.chargeSaved.mockImplementation(async (_ctx: unknown, a: { reference: string }) => {
      const who = pair.find(b => a.reference.startsWith(`renew:${b}:`));
      if (who) {
        charged.push(who);
        // The other buyer turns automatic renewal off while this run is charging.
        const other = pair.find(b => b !== who)!;
        if (charged.length === 1) await cat.setAutoRenew(storage, other, { repository: REPO, group_id: GROUP, node_id: `aimeat-${other}-001-home`, auto_renew: false });
      }
      return { trackingCode: `pi_${a.reference.length}_${charged.length}` };
    });
    await runAutoRenewals(deps());
    expect(charged).toHaveLength(1);
  });
});

describe('F-a8df76e4cb and C1: a place\'s card page brought back after the purchase\'s day', () => {
  let n = 0;
  async function openPurchase(opts: { late: boolean; amount?: number }): Promise<{ id: string; node: string }> {
    n++;
    const id = `pp_${String(n).padStart(24, 'a')}`;
    const node = `aimeat-place-00${n}-late`;
    const created = Date.now() - (opts.late ? 24 : 1) * 3_600_000;
    const p = {
      id, repository: REPO, groupId: GROUP, act: 'buy', node: nodeOf(node), buyer: `place.${node}`, by: 'erin', title: 'Kit',
      amount: opts.amount ?? PRICE, currency: 'EUR', autoRenew: false, status: 'open', cardPages: [`cs_${n}`],
      createdAt: new Date(created).toISOString(), expiresAt: new Date(created + 23 * 3_600_000).toISOString(),
    };
    const now = new Date().toISOString();
    await storage.setMemory({ key: `pp.${id}`, ownerGaii: NS_PLACE_PURCHASE, value: p, visibility: 'private', tags: ['package-sale'], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    return { id, node };
  }
  const stored = async (id: string) => (await storage.getMemory(NS_PLACE_PURCHASE, `pp.${id}`))?.value as { status: string; failure?: string };

  it('ATTACK: paid while the page was open, it is carried out and its payment noted', async () => {
    const { id, node } = await openPurchase({ late: true });
    card.collect.mockResolvedValue({ trackingCode: `pi_late_${n}` });
    const out = await completePlacePurchase(storage, config, id, `cs_${n}`, { peers: new Map() });
    expect(out.status).toBe('delivered');
    expect((await stored(id)).status).toBe('delivered');
    expect(await cat.nodeHolder(storage, REPO, GROUP, node)).toBe(`place.${node}`);
    expect(await refunds.endPlaceSaleByCharge(deps(), SELLER, `pi_late_${n}`)).toBe(GROUP);
  });

  it('FAILURE: a late page that was not paid, and a late test-money purchase, answer PURCHASE_EXPIRED and stay open', async () => {
    const { id } = await openPurchase({ late: true });
    card.collect.mockRejectedValue(new PaymentError('PAYMENT_NOT_CAPTURED', 402, 'not paid'));
    await expect(completePlacePurchase(storage, config, id, `cs_${n}`, { peers: new Map() })).rejects.toMatchObject({ code: 'PURCHASE_EXPIRED' });
    expect((await stored(id)).status).toBe('open');
    const t = await openPurchase({ late: true });
    await expect(completePlacePurchase(storage, config, t.id, 'testpm', { handler: 'test.money', peers: new Map() })).rejects.toMatchObject({ code: 'PURCHASE_EXPIRED' });
    expect(testMoney.collect).not.toHaveBeenCalled();
  });

  it('ATTACK: a paid page brought back after the price changed is refunded and the purchase marked failed', async () => {
    const { id } = await openPurchase({ late: false, amount: PRICE + 1 });
    card.collect.mockResolvedValue({ trackingCode: `pi_price_${n}` });
    await expect(completePlacePurchase(storage, config, id, `cs_${n}`, { peers: new Map() })).rejects.toMatchObject({ code: 'PRICE_CHANGED' });
    expect(card.refund).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ trackingCode: `pi_price_${n}` }));
    const after = await stored(id);
    expect(after.status).toBe('failed');
    expect(after.failure).toContain('refunded');
  });

  it('the shared rule: a card page is let through past its day, another rail is not, and a provider failure keeps its answer', () => {
    const past = new Date(Date.now() - 1000).toISOString();
    expect(latePurchase(past, 'com.stripe.checkout')).toEqual({ late: true, refuse: false });
    expect(latePurchase(past, 'test.money')).toEqual({ late: true, refuse: true });
    expect(latePurchase(new Date(Date.now() + 60_000).toISOString(), 'test.money')).toEqual({ late: false, refuse: false });
    expect(expiredAfterCollect({ late: true, refuse: false }, new PaymentError('PAYMENT_NOT_CAPTURED', 402, 'x'))).toBe(true);
    expect(expiredAfterCollect({ late: true, refuse: false }, new PaymentError('PSP_ERROR', 502, 'x'))).toBe(false);
    expect(expiredAfterCollect({ late: false, refuse: false }, new PaymentError('PAYMENT_NOT_CAPTURED', 402, 'x'))).toBe(false);
    expect(openPurchaseStale(past, ['cs_1'])).toBe(false);
    expect(openPurchaseStale(new Date(Date.now() - LATE_CARD_PAGE_MS - 1000).toISOString(), ['cs_1'])).toBe(true);
    expect(openPurchaseStale(past, [])).toBe(true);
  });
});

describe('C2 and Q3: a full refund ends the subscription or membership it paid for', () => {
  const APP = 'seller/club.html';
  const plan = async (sellerOwner = 'seller') => putCarryPlan(storage, {
    appId: APP.replace('seller', sellerOwner), roles: { member: [] }, terms: { member: { days: 30 } }, setBy: sellerOwner,
    sale: { member: { amount: PRICE, currency: 'EUR', renews: false, stripePrices: [] } },
  });
  const paid = (charge: string) => ({ via: 'checkout' as const, until: new Date(Date.now() + 30 * 86_400_000).toISOString(), renews: false, charges: [charge], at: new Date().toISOString() });

  it('ATTACK: a membership bought without an account that does not renew ends with its refund', async () => {
    await plan();
    await putMember(storage, { appId: APP, account: 'hana', role: 'member', approvedBy: 'checkout', expiresAt: paid('x').until, paid: paid('pi_guest_hana') });
    expect(await getMember(storage, APP, 'hana')).not.toBeNull();
    expect(await endMembershipsByCharge(storage, config, SELLER, ['pi_guest_hana'])).toBe(1);
    expect(await getMember(storage, APP, 'hana')).toBeNull();
  });

  it('ATTACK: an extension plan\'s subscription bought on the checkout ends with its refund', async () => {
    const buyer = `ivan@${NODE}`;
    const until = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const now = new Date().toISOString();
    await storage.setMemory({
      key: 'commerce.subscription.comics.monthly', ownerGaii: buyer, visibility: 'private', tags: ['subscription'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: { ext: 'comics', plan: 'monthly', title: 'Monthly', seller_ghii: SELLER, buyer_ghii: buyer, amount: PRICE, currency: 'EUR', period_days: 30,
        started_at: now, active_until: until, auto_renew: true, charges: ['pi_plan_ivan'], updated_at: now },
    });
    expect(await endMembershipsByCharge(storage, config, SELLER, ['pi_plan_ivan'])).toBe(1);
    const sub = (await storage.getMemory(buyer, 'commerce.subscription.comics.monthly'))?.value as { auto_renew: boolean; active_until: string; refunded_at?: string };
    expect(sub.auto_renew).toBe(false);
    expect(Date.parse(sub.active_until)).toBeLessThanOrEqual(Date.now());
    expect(sub.refunded_at).toBeTruthy();
  });

  it('USE KEPT: a refund of another charge, or by another seller, ends neither', async () => {
    await plan();
    await putMember(storage, { appId: APP, account: 'jack', role: 'member', approvedBy: 'checkout', expiresAt: paid('x').until, paid: paid('pi_guest_jack') });
    expect(await endMembershipsByCharge(storage, config, SELLER, ['pi_someone_else'])).toBe(0);
    expect(await endMembershipsByCharge(storage, config, `other@${NODE}`, ['pi_guest_jack'])).toBe(0);
    expect(await getMember(storage, APP, 'jack')).not.toBeNull();
  });
});
