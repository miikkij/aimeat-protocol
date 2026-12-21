/**
 * @file test/unit/place-purchase-stopped-sale.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 28, the rest of F-a8df76e4cb, against real SQLite with the
 *   repository's answer and the card rail stubbed: a place's card page paid in time and brought back
 *   after the node or the author stopped selling the package (NOT_FOR_SALE), or for a renewal with
 *   nothing to renew (NO_RENEWAL), is refunded and the purchase marked failed, and a second return
 *   charges nothing. Kept: a page not paid still answers NOT_FOR_SALE with the purchase open, a
 *   purchase waiting for the operator's review answers NEEDS_REVIEW as before, and a normal completion
 *   still delivers.
 * @usage pnpm exec vitest run test/unit/place-purchase-stopped-sale.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit portion 28, F-a8df76e4cb). On the code before the fix the three
 *     ATTACK cases answered their refusal with the purchase still open and no refund.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

const saleGrant = vi.fn();
const saleOffer = vi.fn();
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saleGrant: (...a: unknown[]) => saleGrant(...a), saleOffer: (...a: unknown[]) => saleOffer(...a),
}));
const card = { id: 'com.stripe.checkout', currencies: ['EUR'], collect: vi.fn(), refund: vi.fn() };
vi.mock('../../src/commerce/payment-handlers.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPaymentHandler: (id: string) => (id === 'com.stripe.checkout' ? card : undefined),
  listPaymentHandlers: () => [card],
}));
vi.mock('../../src/commerce/session-service.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), bookSessionlessSale: vi.fn(async () => undefined),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { PaymentError } = await import('../../src/commerce/payment-handlers.js');
const cat = await import('../../src/services/packages/sale/package-sale-catalogue.js');
const { completePlacePurchase, NS_PLACE_PURCHASE } = await import('../../src/services/packages/sale/package-place-purchase.js');
type Storage = Awaited<ReturnType<typeof createStorage>>;

const SQLITE_PATH = `./test/.place-stopped-sale-${process.pid}.db`;
const NODE = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const PRICE = 1_000_000;
const RENEWAL = { amount: 500_000, currency: 'EUR', period_days: 30 };
const offerOf = (group: string, state = 'on_sale') => ({
  group_id: group, author: 'vendor', state, all_terms: [], latest: { version: '1.0.0', items: [], hash: 'h1' },
  terms: { id: 't1', grant: 'payment', price: { amount: PRICE, currency: 'EUR' }, updates: { included_days: 30, renewal: RENEWAL }, channel: 'stable' },
});
let storage: Storage;
const config = { nodeId: NODE } as never;
let n = 0;

/** A package on this node's catalogue, reviewed unless `reviewed` is false. */
async function sell(group: string, state: 'on_sale' | 'paused' | 'ended' = 'on_sale', reviewed = true): Promise<void> {
  const out = await cat.setCatalogueEntry(storage, { owner: 'seller' }, {
    repository: REPO, group_id: group, price: { amount: PRICE, currency: 'EUR' }, renewal: RENEWAL, seller_of_record: 'seller', state,
  });
  expect('entry' in out).toBe(true);
  if (reviewed) await cat.recordReview(storage, REPO, group, { version: '1.0.0', capabilities_hash: 'h1', at: new Date().toISOString(), by: 'op' });
}

/** An open purchase of `group` by a place, with one card page `cs_<n>`. */
async function openPurchase(group: string, act: 'buy' | 'renew' = 'buy'): Promise<{ id: string; node: string; page: string }> {
  n++;
  const id = `pp_${String(n).padStart(24, 'b')}`;
  const node = `aimeat-place-00${n}-stop`;
  const created = Date.now() - 3_600_000;
  const p = {
    id, repository: REPO, groupId: group, act, node: { node_id: node, url: `https://${node}.example`, public_key: 'AAAA' }, buyer: `place.${node}`,
    by: 'erin', title: 'Kit', amount: act === 'renew' ? RENEWAL.amount : PRICE, currency: 'EUR', autoRenew: false, status: 'open', cardPages: [`cs_${n}`],
    createdAt: new Date(created).toISOString(), expiresAt: new Date(created + 23 * 3_600_000).toISOString(),
  };
  const now = new Date().toISOString();
  await storage.setMemory({ key: `pp.${id}`, ownerGaii: NS_PLACE_PURCHASE, value: p, visibility: 'private', tags: ['package-sale'], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
  return { id, node, page: `cs_${n}` };
}
const stored = async (id: string) => (await storage.getMemory(NS_PLACE_PURCHASE, `pp.${id}`))?.value as { status: string; failure?: string; trackingCode?: string };

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

beforeEach(() => {
  for (const f of [saleGrant, saleOffer, card.collect, card.refund]) f.mockReset();
  saleGrant.mockResolvedValue({ ok: true, status: 200, body: { data: { entitlement: { nodeId: 'x' } } } });
  card.refund.mockResolvedValue({ outcome: 'refunded' });
});

describe('F-a8df76e4cb: a paid place page for a package that is no longer sold', () => {
  it('ATTACK: the node stopped selling it: the payment is refunded, the purchase failed, a second return charges nothing', async () => {
    const group = 'paused::vendor';
    await sell(group, 'paused');
    saleOffer.mockResolvedValue({ ok: true, status: 200, body: { data: offerOf(group) } });
    const { id, page } = await openPurchase(group);
    card.collect.mockResolvedValue({ trackingCode: `pi_stop_${n}` });
    await expect(completePlacePurchase(storage, config, id, page, { peers: new Map() })).rejects.toMatchObject({ code: 'NOT_FOR_SALE', statusCode: 404 });
    expect(card.refund).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ trackingCode: `pi_stop_${n}` }));
    const after = await stored(id);
    expect(after.status).toBe('failed');
    expect(after.trackingCode).toBe(`pi_stop_${n}`);
    expect(after.failure).toContain('refunded');
    // The second return reads the failed purchase: no collect, no refund again.
    await expect(completePlacePurchase(storage, config, id, page, { peers: new Map() })).rejects.toMatchObject({ code: 'FULFILLMENT_FAILED' });
    expect(card.collect).toHaveBeenCalledTimes(1);
    expect(card.refund).toHaveBeenCalledTimes(1);
  });

  it('ATTACK: the author stopped selling it: the payment is refunded and the purchase failed', async () => {
    const group = 'authorended::vendor';
    await sell(group);
    saleOffer.mockResolvedValue({ ok: true, status: 200, body: { data: offerOf(group, 'ended') } });
    const { id, page } = await openPurchase(group);
    card.collect.mockResolvedValue({ trackingCode: `pi_author_${n}` });
    await expect(completePlacePurchase(storage, config, id, page, { peers: new Map() })).rejects.toMatchObject({ code: 'NOT_FOR_SALE', statusCode: 409 });
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect((await stored(id)).status).toBe('failed');
  });

  it('ATTACK: a renewal with nothing to renew: the payment is not refunded by the provider, so it is kept as undelivered for the seller', async () => {
    const group = 'norenew::vendor';
    await sell(group);
    saleOffer.mockResolvedValue({ ok: true, status: 200, body: { data: offerOf(group) } });
    const { id, page } = await openPurchase(group, 'renew');
    card.collect.mockResolvedValue({ trackingCode: `pi_renew_${n}` });
    card.refund.mockRejectedValue(new Error('the provider did not answer'));
    await expect(completePlacePurchase(storage, config, id, page, { peers: new Map() })).rejects.toMatchObject({ code: 'NO_RENEWAL' });
    const after = await stored(id);
    expect(after.status).toBe('failed');
    expect(after.failure).toContain('the seller was told to refund it');
    const kept = await storage.getMemory(`seller@${NODE}`, `commerce.undelivered.${id}`);
    expect((kept?.value as { trackingCode?: string } | undefined)?.trackingCode).toBe(`pi_renew_${n}`);
  });

  it('ATTACK: the seller\'s webhook for another seller is refused and nothing is charged or marked', async () => {
    const group = 'paused2::vendor';
    await sell(group, 'paused');
    saleOffer.mockResolvedValue({ ok: true, status: 200, body: { data: offerOf(group) } });
    const { id, page } = await openPurchase(group);
    await expect(completePlacePurchase(storage, config, id, page, { sellerGhii: `mallory@${NODE}`, peers: new Map() })).rejects.toMatchObject({ code: 'NOT_FOR_SALE' });
    expect(card.collect).not.toHaveBeenCalled();
    expect((await stored(id)).status).toBe('open');
  });

  it('USE KEPT: a page not paid still answers NOT_FOR_SALE and the purchase stays open', async () => {
    const group = 'paused3::vendor';
    await sell(group, 'paused');
    saleOffer.mockResolvedValue({ ok: true, status: 200, body: { data: offerOf(group) } });
    const { id, page } = await openPurchase(group);
    card.collect.mockRejectedValue(new PaymentError('PAYMENT_NOT_CAPTURED', 402, 'not paid'));
    await expect(completePlacePurchase(storage, config, id, page, { peers: new Map() })).rejects.toMatchObject({ code: 'NOT_FOR_SALE', statusCode: 404 });
    expect(card.refund).not.toHaveBeenCalled();
    expect((await stored(id)).status).toBe('open');
  });

  it('USE KEPT: a sale waiting for the operator\'s review answers NEEDS_REVIEW with nothing charged', async () => {
    const group = 'unreviewed::vendor';
    await sell(group, 'on_sale', false);
    saleOffer.mockResolvedValue({ ok: true, status: 200, body: { data: offerOf(group) } });
    const { id, page } = await openPurchase(group);
    card.collect.mockResolvedValue({ trackingCode: `pi_review_${n}` });
    await expect(completePlacePurchase(storage, config, id, page, { peers: new Map() })).rejects.toMatchObject({ code: 'NEEDS_REVIEW' });
    expect(card.collect).not.toHaveBeenCalled();
    expect((await stored(id)).status).toBe('open');
  });

  it('USE KEPT: a package on sale is delivered and its node held by the place', async () => {
    const group = 'onsale::vendor';
    await sell(group);
    saleOffer.mockResolvedValue({ ok: true, status: 200, body: { data: offerOf(group) } });
    const { id, node, page } = await openPurchase(group);
    card.collect.mockResolvedValue({ trackingCode: `pi_ok_${n}` });
    const out = await completePlacePurchase(storage, config, id, page, { peers: new Map() });
    expect(out.status).toBe('delivered');
    expect((await stored(id)).status).toBe('delivered');
    expect(await cat.nodeHolder(storage, REPO, group, node)).toBe(`place.${node}`);
    expect(card.refund).not.toHaveBeenCalled();
  });
});
