/**
 * @file test/unit/prover-fb4-package-date-back.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Moving a package's date back when a left renewal charge is refunded (the `returned` hook of
 *   src/services/packages/sale/package-renewals.ts), for a buyer whose account is erased: a purchase that a
 *   refund ended stays ended, and another buyer's purchase at the same moment keeps its date.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fb4-package-date-back.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 36, prover round 4).
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

const ok = { ok: true, status: 200, body: { data: { entitlement: { nodeId: 'x' } } } };
/** The node's grant at the repository: its date, or null when it holds none. */
let atRepository: string | null = null;
/** Runs once after the repository stored a grant and before its answer arrives. */
let afterGrant: (() => Promise<void>) | null = null;
/** Runs once when a grant is on its way and the repository has not stored it yet. */
let beforeGrant: (() => Promise<void>) | null = null;
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saleOffer: async () => ({ ok: true, status: 200, body: { data: OFFER } }),
  saleGrant: async (_d: unknown, _r: string, _g: string, _n: string, f: { updates_until?: string | null }) => {
    const before = beforeGrant;
    beforeGrant = null;
    await before?.();
    atRepository = f.updates_until ?? null;
    const after = afterGrant;
    afterGrant = null;
    await after?.();
    return ok;
  },
  saleRevoke: async () => { atRepository = null; return ok; },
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
const { carryOutSale } = await import('../../src/services/packages/sale/package-sale-checkout.js');
const { runAutoRenewals } = await import('../../src/services/packages/sale/package-renewals.js');
const { notePlacePayment, endPlaceSaleByCharge } = await import('../../src/services/packages/sale/package-place-refund.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');

const NODE = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const GROUP = 'kit::vendor';
const HOME = 'aimeat-own-001-home';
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
  afterGrant = null;
  beforeGrant = null;
  card.chargeSaved.mockReset().mockResolvedValue({ trackingCode: 'pi_renewal' });
  card.findSaved.mockReset().mockResolvedValue({ trackingCode: 'pi_renewal' });
  card.refund.mockReset().mockResolvedValue({ outcome: 'refunded' });
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob', 'carol']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
  await cat.setCatalogueEntry(storage, { owner: 'alice' }, {
    repository: REPO, group_id: GROUP, price: { amount: 1_000_000, currency: 'EUR' }, renewal: RENEWAL, seller_of_record: 'alice', state: 'on_sale',
  });
  await cat.claimNodeHolder(storage, REPO, GROUP, HOME, 'bob');
  const paidUntil = new Date(Date.now() + DAY).toISOString();
  atRepository = paidUntil;
  await cat.putSubscription(storage, {
    repository: REPO, group_id: GROUP, node_id: HOME, buyer: 'bob', terms_id: 't1', renewal: RENEWAL,
    updates_until: paidUntil, auto_renew: true,
    payment: { handler: 'com.stripe.checkout', customer: 'cus_bob', payment_method: 'pm_bob' }, last_order: 'cs_bob', createdAt: at, updatedAt: at,
  });
  await notePlacePayment(storage, 'pi_first', { repository: REPO, group_id: GROUP, node_id: HOME, buyer: 'bob' });
});
afterEach(() => { vi.restoreAllMocks(); });

const run = (at = Date.now()) => runAutoRenewals(deps(), at);

/** The server stops when the repository stored the new date and its answer has not arrived. */
async function stoppedAfterGrant(): Promise<void> {
  const there = new Promise<void>(arrived => { afterGrant = () => { arrived(); return new Promise<never>(() => {}); }; });
  void run();
  await there;
  // The stopped server's lock on the node stands for a minute.
  const real = Date.now;
  vi.spyOn(Date, 'now').mockImplementation(() => real() + 2 * 60_000);
}

describe('the buyer\'s account is erased before the left charge goes back', () => {
  it('the purchase had been refunded and ended: the node gets no grant again', async () => {
    await stoppedAfterGrant();
    expect(await endPlaceSaleByCharge(deps(), `alice@${NODE}`, 'pi_first')).toBe(GROUP);
    expect(atRepository, 'the refund ended the grant').toBeNull();
    await eraseOwner(storage, NODE, 'bob', config);
    await run(Date.now() + DAY);
    expect(card.refund).toHaveBeenCalledTimes(1);
    expect(atRepository).toBeNull();
  });

  it('another buyer buys for the same node at that moment: their date stays', async () => {
    await stoppedAfterGrant();
    await eraseOwner(storage, NODE, 'bob', config);
    let theirs: string | null = null;
    beforeGrant = async () => {
      const out = await carryOutSale(deps(), {
        entry: (await cat.catalogueEntry(storage, REPO, GROUP))!, offer: OFFER as never, line: { act: 'buy' } as never, buyer: 'carol', order: 'cs_carol',
        input: { node: { node_id: HOME, url: 'https://home.test', public_key: 'pk' } } as never, paid: { amount: 1_000_000, currency: 'EUR' },
        payment: { handler: 'com.stripe.checkout', trackingCode: 'pi_carol' },
      });
      expect(out.entitlement ?? out).toBeTruthy();
      theirs = atRepository;
    };
    await run(Date.now() + DAY);
    expect(await cat.nodeHolder(storage, REPO, GROUP, HOME)).toBe('carol');
    expect((await cat.subscriptionFor(storage, 'carol', REPO, GROUP, HOME))!.updates_until).toBe(theirs);
    expect(atRepository).toBe(theirs);
  });
});
