/**
 * @file test/unit/package-renewal-crossed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package's purchase ends while its renewal is being made, against real SQLite with the
 *   repository's answers and the card rail stubbed:
 *   - the earlier payment is refunded while the card is being charged: the renewal's charge goes back, and
 *     the node gets no more updates;
 *   - the earlier payment is refunded while the repository answers the renewal: the revoke comes after the
 *     renewal's grant, so the node does not keep a grant nobody paid for;
 *   - the buyer's account is erased while the repository answers: the date and the charge go back, and
 *     nothing about the buyer is written again;
 *   - the process stops during the charge on the last day: the next run asks about the same charge.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-renewal-crossed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 36).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

const ok = { ok: true, status: 200, body: { data: { entitlement: { nodeId: 'x' } } } };
/** What the repository was asked, in order: a grant with its date, or a revoke. */
let asked: Array<{ what: 'grant'; until: string | null } | { what: 'revoke' }> = [];
/** Runs once, inside the first grant of a renewal or the first charge, before its answer arrives. */
let duringGrant: (() => Promise<void> | void) | null = null;
let duringCharge: (() => Promise<void>) | null = null;
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saleOffer: async () => ({ ok: true, status: 200, body: { data: OFFER } }),
  saleGrant: async (_d: unknown, _r: string, _g: string, _n: string, f: { updates_until?: string | null }) => {
    const work = duringGrant;
    duringGrant = null;
    await work?.();
    asked.push({ what: 'grant', until: f.updates_until ?? null });
    return ok;
  },
  saleRevoke: async () => { asked.push({ what: 'revoke' }); return ok; },
}));
const card = { id: 'com.stripe.checkout', currencies: ['EUR'], collect: vi.fn(), chargeSaved: vi.fn(), findSaved: vi.fn(), refund: vi.fn() };
vi.mock('../../src/commerce/payment-handlers.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getPaymentHandler: (id: string) => (id === 'com.stripe.checkout' ? card : undefined),
  listPaymentHandlers: () => [card],
}));
vi.mock('../../src/commerce/session-service.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), bookSessionlessSale: vi.fn(async () => undefined),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { loadConfig } = await import('../../src/config.js');
const cat = await import('../../src/services/packages/sale/package-sale-catalogue.js');
const { runAutoRenewals } = await import('../../src/services/packages/sale/package-renewals.js');
const { notePlacePayment, endPlaceSaleByCharge } = await import('../../src/services/packages/sale/package-place-refund.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');

const NODE = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const GROUP = 'kit::vendor';
const HOME = 'aimeat-own-001-home';
const SELLER = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const RENEWAL = { amount: 500_000, currency: 'EUR', period_days: 30 };
const OFFER = {
  group_id: GROUP, author: 'vendor', state: 'on_sale', all_terms: [], latest: { version: '1.0.0', items: [], hash: 'h1' },
  terms: { id: 't1', grant: 'payment', price: { amount: 1_000_000, currency: 'EUR' }, updates: { included_days: 30, renewal: RENEWAL }, channel: 'stable' },
};
const DAY = 86_400_000;
let config: never;
let storage: Awaited<ReturnType<typeof createStorage>>;
const deps = () => ({ storage, config, peers: new Map() });

beforeAll(() => { config = { ...loadConfig().config, nodeId: NODE } as never; });
beforeEach(async () => {
  asked = [];
  duringGrant = null;
  duringCharge = null;
  let n = 0;
  card.chargeSaved.mockReset().mockImplementation(async () => {
    const work = duringCharge;
    duringCharge = null;
    await work?.();
    n++;
    return { trackingCode: `pi_renewal_${n}` };
  });
  card.findSaved.mockReset().mockResolvedValue(null);
  card.refund.mockReset().mockResolvedValue({ outcome: 'refunded' });
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
  await cat.setCatalogueEntry(storage, { owner: 'alice' }, {
    repository: REPO, group_id: GROUP, price: { amount: 1_000_000, currency: 'EUR' }, renewal: RENEWAL, seller_of_record: 'alice', state: 'on_sale',
  });
  await cat.claimNodeHolder(storage, REPO, GROUP, HOME, 'bob');
  await cat.putSubscription(storage, {
    repository: REPO, group_id: GROUP, node_id: HOME, buyer: 'bob', terms_id: 't1', renewal: RENEWAL,
    updates_until: new Date(Date.now() + DAY).toISOString(), auto_renew: true,
    payment: { handler: 'com.stripe.checkout', customer: 'cus_bob', payment_method: 'pm_bob' }, last_order: 'cs_bob', createdAt: at, updatedAt: at,
  });
  await notePlacePayment(storage, 'pi_first', { repository: REPO, group_id: GROUP, node_id: HOME, buyer: 'bob' });
});

const run = async (at = Date.now()) => (await runAutoRenewals(deps(), at)).find(o => o.buyer === 'bob');
const refundFirst = () => endPlaceSaleByCharge(deps(), SELLER, 'pi_first');
const sub = () => cat.subscriptionFor(storage, 'bob', REPO, GROUP, HOME);
const bell = async () => (await storage.listMemory(BOB, { prefix: 'notif.' } as never)).map(r => r.value as { i18n?: { key?: string } });
const undelivered = async () => (await storage.listMemory(SELLER, { prefix: 'commerce.undelivered.' } as never)).length;

describe('the earlier payment is refunded while the renewal runs', () => {
  it('ATTACK: refunded during the charge, the renewal gives the charge back and the node gets nothing more', async () => {
    duringCharge = async () => { expect(await refundFirst()).toBe(GROUP); };
    expect((await run())?.result).toBe('failed');
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([{ what: 'revoke' }]);
    expect(await sub()).toBeNull();
    expect(await undelivered()).toBe(0);
    expect((await bell()).map(n => n.i18n?.key)).toEqual(['package_renewal_ended']);
  });

  it('ATTACK: refunded while the repository answers, the revoke comes after the grant', async () => {
    let refund: Promise<string | null> | null = null;
    duringGrant = () => { refund = refundFirst(); return new Promise<void>(r => setTimeout(r, 150)); };
    await run();
    expect(await refund).toBe(GROUP);
    expect(asked.map(a => a.what)).toEqual(['grant', 'revoke']);
    expect(await sub()).toBeNull();
    expect(await cat.nodeHolder(storage, REPO, GROUP, HOME)).toBeNull();
  });
});

describe('the buyer\'s account is erased while the repository answers', () => {
  it('ATTACK: the date and the charge go back, and nothing about the buyer is written again', async () => {
    const before = (await sub())!.updates_until;
    duringGrant = async () => { await eraseOwner(storage, NODE, 'bob', config); };
    expect((await run())?.result).toBe('failed');
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect(asked.at(-1)).toEqual({ what: 'grant', until: before });
    expect(await sub()).toBeNull();
    expect(await bell()).toEqual([]);
  });

  it('ATTACK: a charge that did not go back is kept for the seller without the buyer\'s name', async () => {
    card.refund.mockResolvedValue({ outcome: 'failed', reason: 'no answer' });
    duringGrant = async () => { await eraseOwner(storage, NODE, 'bob', config); };
    await run();
    const rows = await storage.listMemory(SELLER, { prefix: 'commerce.undelivered.' } as never);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows.map(r => [r.key, r.value]))).not.toMatch(/\bbob\b/);
  });
});

describe('the process stops during the charge on the last day', () => {
  it('ATTACK: the next run asks about the same charge, and the period it paid for is given', async () => {
    await cat.changeSubscription(storage, (await sub())!, cur => ({ ...cur, updates_until: new Date(Date.now() + DAY / 2).toISOString() }));
    const there = new Promise<void>(arrived => { duringCharge = () => { arrived(); return new Promise<never>(() => {}); }; });
    void run();
    await there;
    expect((await run(Date.now() + DAY))?.result).toBe('renewed');
    const [first, second] = card.chargeSaved.mock.calls.map(c => c[1] as { reference: string; again?: boolean });
    expect(second).toMatchObject({ reference: first!.reference, again: true });
  });

  it('ATTACK: automatic renewal turned off before the next run, the charge goes back once and the buyer is told', async () => {
    const there = new Promise<void>(arrived => { duringCharge = () => { arrived(); return new Promise<never>(() => {}); }; });
    void run();
    await there;
    await cat.changeSubscription(storage, (await sub())!, cur => ({ ...cur, auto_renew: false }));
    card.findSaved.mockResolvedValue({ trackingCode: 'pi_left' });
    await run(Date.now() + DAY);
    await run(Date.now() + 2 * DAY);
    expect(card.chargeSaved).toHaveBeenCalledTimes(1);
    expect(card.refund.mock.calls.map(c => (c[1] as { trackingCode: string }).trackingCode)).toEqual(['pi_left']);
    expect((await bell()).map(n => n.i18n?.key)).toEqual(['renewal_charge_returned']);
  });

  it('USE KEPT: a renewal nothing crosses is charged once and moves the date', async () => {
    expect((await run())?.result).toBe('renewed');
    expect(card.chargeSaved).toHaveBeenCalledTimes(1);
    expect(card.refund).not.toHaveBeenCalled();
    expect(Math.round((Date.parse((await sub())!.updates_until!) - Date.now()) / DAY)).toBe(31);
    expect((await bell()).map(n => n.i18n?.key)).toEqual(['package_renewed']);
  });
});
