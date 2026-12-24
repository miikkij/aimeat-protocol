/**
 * @file test/unit/package-renewal-waits-and-lines.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 34, the package side, against real SQLite with the repository's
 *   answers and the card rail stubbed:
 *   - a package's automatic renewal waits while the seller's or the buyer's account is deactivated, the
 *     updates run to their own date, and it is made when the account is active again (the lead of
 *     F-902f326320 and F-c64d9ed2c1 on package-renewals.ts);
 *   - a renewal charge the provider did not answer about is asked for again as it was, and never after
 *     automatic renewal was turned off; the buyer and the seller are told of a renewal (coherence C10);
 *   - two renewals of one package paid at the same moment add two periods (F-f00197d594);
 *   - a package line with a quantity above 1 is refused before it is charged (coherence C6), and an order
 *     line names its own price and never the cart's total (remark 15).
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-renewal-waits-and-lines.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

const saleGrant = vi.fn();
const saleOffer = vi.fn();
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saleGrant: (...a: unknown[]) => saleGrant(...a), saleOffer: (...a: unknown[]) => saleOffer(...a),
}));
const card = { id: 'com.stripe.checkout', currencies: ['EUR'], collect: vi.fn(), chargeSaved: vi.fn(), refund: vi.fn() };
vi.mock('../../src/commerce/payment-handlers.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPaymentHandler: (id: string) => (id === 'com.stripe.checkout' ? card : undefined),
  listPaymentHandlers: () => [card],
}));
vi.mock('../../src/commerce/session-service.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), bookSessionlessSale: vi.fn(async () => undefined),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { PossiblePaymentError } = await import('../../src/commerce/possible-payment.js');
const cat = await import('../../src/services/packages/sale/package-sale-catalogue.js');
const { carryOutSale, packageSellableResolver } = await import('../../src/services/packages/sale/package-sale-checkout.js');
const { runAutoRenewals } = await import('../../src/services/packages/sale/package-renewals.js');
const { eventually } = await import('../helpers/membership-shop.js');
type Storage = Awaited<ReturnType<typeof createStorage>>;

const SQLITE_PATH = `./test/.package-waits-${process.pid}.db`;
const NODE = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const GROUP = 'kit::vendor';
const SELLER = `alice@${NODE}`;
const PRICE = 1_000_000;
const RENEWAL = { amount: 500_000, currency: 'EUR', period_days: 30 };
const OFFER = {
  group_id: GROUP, author: 'vendor', state: 'on_sale', all_terms: [], latest: { version: '1.0.0', items: [], hash: 'h1' },
  terms: { id: 't1', grant: 'payment', price: { amount: PRICE, currency: 'EUR' }, updates: { included_days: 30, renewal: RENEWAL }, channel: 'stable' },
};
const DAY = 86_400_000;
let storage: Storage;
const config = { nodeId: NODE } as never;
const deps = () => ({ storage, config, peers: new Map() });

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin', 'frank']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  }
  await cat.setCatalogueEntry(storage, { owner: 'alice' }, {
    repository: REPO, group_id: GROUP, price: { amount: PRICE, currency: 'EUR' }, renewal: RENEWAL, seller_of_record: 'alice', state: 'on_sale',
  });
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
  for (const f of [saleGrant, saleOffer, card.collect, card.chargeSaved, card.refund]) f.mockReset();
  saleGrant.mockResolvedValue({ ok: true, status: 200, body: { data: { entitlement: { nodeId: 'x' } } } });
  saleOffer.mockResolvedValue({ ok: true, status: 200, body: { data: OFFER } });
  card.chargeSaved.mockImplementation(async () => ({ trackingCode: `pi_${Math.random().toString(36).slice(2)}` }));
  card.refund.mockResolvedValue({ outcome: 'refunded' });
});

const nodeOf = (buyer: string): string => `aimeat-${buyer}-001-home`;
const subOf = (buyer: string) => cat.subscriptionFor(storage, buyer, REPO, GROUP, nodeOf(buyer));
/** `buyer` holds the package on their node, its updates end in `days`, and automatic renewal is on. */
async function holds(buyer: string, days: number): Promise<void> {
  const now = new Date().toISOString();
  await cat.claimNodeHolder(storage, REPO, GROUP, nodeOf(buyer), buyer);
  await cat.putSubscription(storage, {
    repository: REPO, group_id: GROUP, node_id: nodeOf(buyer), buyer, terms_id: 't1', renewal: RENEWAL,
    updates_until: new Date(Date.now() + days * DAY).toISOString(), auto_renew: true,
    payment: { handler: 'com.stripe.checkout', customer: `cus_${buyer}`, payment_method: `pm_${buyer}` }, last_order: `cs_${buyer}`, createdAt: now, updatedAt: now,
  });
}
const close = (account: string, closed: boolean) => storage.updateOwner(account, { disabledAt: closed ? '2026-12-20T08:00:00.000Z' : null } as never);
/** What the run at `day` days from now did for `buyer`. */
const run = async (buyer: string, day = 0) => (await runAutoRenewals(deps(), Date.now() + day * DAY)).find(o => o.buyer === buyer);
const charged = (buyer: string) => card.chargeSaved.mock.calls.filter(c => (c[1] as { reference: string }).reference.startsWith(`renew:${buyer}:`));
const daysTo = (iso: string | null | undefined) => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const notices = async (owner: string): Promise<string[]> => (await storage.listMemory(`${owner}@${NODE}`, { prefix: 'notif.' } as never))
  .map(r => String((r.value as { type?: string }).type));

describe('a renewal waits for a deactivated account', () => {
  it('ATTACK: the card of a deactivated buyer is not charged, and the renewal is made when the account is active again', async () => {
    await holds('bob', 1);
    await close('bob', true);
    expect((await run('bob'))?.result).toBe('skipped');
    expect(charged('bob')).toHaveLength(0);
    expect((await subOf('bob'))?.auto_renew).toBe(true);
    expect(daysTo((await subOf('bob'))?.updates_until)).toBe(1);
    await close('bob', false);
    // Four days after the first run the paid period is over; the wait keeps the renewal due.
    expect((await run('bob', 4))?.result).toBe('renewed');
    expect(charged('bob')).toHaveLength(1);
    expect(daysTo((await subOf('bob'))?.updates_until)).toBeGreaterThanOrEqual(30);
  });

  it('ATTACK: nothing is renewed for a deactivated seller, and the renewal is made when the account is active again', async () => {
    await holds('carol', 2);
    await close('alice', true);
    expect((await run('carol'))?.result).toBe('skipped');
    expect(charged('carol')).toHaveLength(0);
    await close('alice', false);
    expect((await run('carol'))?.result).toBe('renewed');
    expect(charged('carol')).toHaveLength(1);
  });

  it('USE KEPT: a renewal nobody closed is made once, and one nobody waited for is not made after its date', async () => {
    await holds('dave', 2);
    expect((await run('dave'))?.result).toBe('renewed');
    expect(daysTo((await subOf('dave'))?.updates_until)).toBe(32);
    expect(await run('dave')).toBeUndefined();
    expect(charged('dave')).toHaveLength(1);
    await holds('dave', -1);
    expect(await run('dave')).toBeUndefined();
    expect(charged('dave')).toHaveLength(1);
  });
});

describe('a renewal charge the provider did not answer about', () => {
  const noAnswer = () => new PossiblePaymentError('ref', { chargeKey: 'key_1', description: 'a renewal', amountMicros: RENEWAL.amount, currency: 'EUR', reason: 'timeout' });

  it('ATTACK: is asked about again after the period ended, for the same amount, and the buyer is told', async () => {
    await holds('erin', 1);
    card.chargeSaved.mockRejectedValueOnce(noAnswer());
    expect((await run('erin'))?.result).toBe('failed');
    expect(await notices('erin')).toContain('package_renewal_unknown');
    expect((await run('erin', 2))?.result).toBe('renewed');
    const [first, second] = charged('erin').map(c => c[1] as { reference: string; amount: number; again?: boolean });
    expect(second).toMatchObject({ reference: first.reference, amount: first.amount, again: true });
    expect(daysTo((await subOf('erin'))?.updates_until)).toBe(31);
  });

  it('USE KEPT: automatic renewal turned off meanwhile is not charged', async () => {
    await holds('frank', 1);
    card.chargeSaved.mockRejectedValueOnce(noAnswer());
    await run('frank');
    await cat.putSubscription(storage, { ...(await subOf('frank'))!, auto_renew: false });
    expect(await run('frank', 1)).toBeUndefined();
    expect(charged('frank')).toHaveLength(1);
  });
});

describe('who hears of a renewal (C10)', () => {
  it('ATTACK: the buyer gets a notice and the seller an event', async () => {
    await holds('bob', 1);
    expect((await run('bob'))?.result).toBe('renewed');
    expect(await notices('bob')).toContain('package_renewed');
    await eventually(async () => (await storage.listAccountEvents({ ownerGhii: SELLER, kind: 'payment_received', limit: 50 }))
      .some(e => e.subject?.startsWith('renew:bob:')));
  });

  it('ATTACK: a renewal the repository refused tells the buyer that the money went back', async () => {
    await holds('carol', 1);
    saleGrant.mockResolvedValue({ ok: true, status: 409, body: { error: { code: 'NOT_YOUR_GRANT', message: 'no' } } });
    expect((await run('carol'))?.result).toBe('failed');
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect(await notices('carol')).toContain('package_renewal_failed');
  });
});

describe('two renewals of one package paid at the same moment (F-f00197d594)', () => {
  it('ATTACK: each adds its period', async () => {
    await holds('dave', 5);
    saleGrant.mockImplementation(async () => {
      await new Promise(r => setTimeout(r, 40));
      return { ok: true, status: 200, body: { data: { entitlement: { nodeId: 'x' } } } };
    });
    const entry = (await cat.catalogueEntry(storage, REPO, GROUP))!;
    await Promise.all(['cs_1', 'cs_2'].map(order => carryOutSale(deps(), {
      entry, offer: OFFER as never, line: { act: 'renew', nodeId: nodeOf('dave') }, buyer: 'dave', order, input: {},
      paid: { amount: RENEWAL.amount, currency: 'EUR' }, payment: { handler: 'com.stripe.checkout', trackingCode: `pi_${order}` },
    })));
    expect(daysTo((await subOf('dave'))?.updates_until)).toBe(65);
  });
});

describe('a package line in a cart', () => {
  const resolve = (quantity: number) => packageSellableResolver(new Map())
    .resolve(storage, config, { kind: 'package', agent: REPO, app: GROUP, quantity } as never, 'erin');

  it('ATTACK (C6): a quantity of 3 is refused, for it is charged three times and grants once', async () => {
    await expect(resolve(3)).rejects.toMatchObject({ code: 'INVALID_ITEM', statusCode: 400 });
  });

  it('USE KEPT: one package is priced, and ATTACK (remark 15): its order line names its own price in a cart of two', async () => {
    const sellable = await resolve(1);
    expect(sellable).toMatchObject({ unitPrice: PRICE, sellerGhii: SELLER });
    const node = { node_id: 'aimeat-erin-002-shop', url: 'https://erin.example', public_key: 'AAAA' };
    const item = { kind: 'package', agent: REPO, app: GROUP, quantity: 1, unitPrice: PRICE, title: 'kit', input: { node } };
    const { result } = await sellable.fulfill!({ storage, config } as never, {
      session: { id: 'cs_two', buyerOwner: 'erin', buyerIdentity: 'erin', total: 2 * PRICE, currency: 'EUR', items: [item, item] },
      item, payment: { handler: 'com.stripe.checkout', trackingCode: 'pi_two' },
    } as never);
    expect((result as { paid: unknown }).paid).toEqual({ amount: PRICE, currency: 'EUR' });
    expect(await cat.nodeHolder(storage, REPO, GROUP, node.node_id)).toBe('erin');
  });
});
