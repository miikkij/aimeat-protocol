/**
 * @file test/unit/prover-fb3-package-stopped-after-grant.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package renewal whose server stopped after the repository moved the date and before the
 *   subscription said so (src/services/packages/sale/package-renewals.ts): when the charge goes back, the
 *   date goes back too, as in a renewal that ends while the repository answers.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fb3-package-stopped-after-grant.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 36, prover round 3).
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

const ok = { ok: true, status: 200, body: { data: { entitlement: { nodeId: 'x' } } } };
/** The date until which the repository gives the node its updates. */
let atRepository: string | null = null;
/** How many of the next grants find the repository down. */
let down = 0;
/** Runs once after the repository stored a grant and before its answer arrives. */
let afterGrant: (() => Promise<void>) | null = null;
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saleOffer: async () => ({ ok: true, status: 200, body: { data: OFFER } }),
  saleGrant: async (_d: unknown, _r: string, _g: string, _n: string, f: { updates_until?: string | null }) => {
    if (down > 0) { down--; return { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: 'down' }; }
    atRepository = f.updates_until ?? null;
    const work = afterGrant;
    afterGrant = null;
    await work?.();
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
const { runAutoRenewals } = await import('../../src/services/packages/sale/package-renewals.js');
const { notePlacePayment } = await import('../../src/services/packages/sale/package-place-refund.js');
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
let paidUntil: string;

beforeAll(() => { config = { ...loadConfig().config, nodeId: NODE } as never; });
beforeEach(async () => {
  afterGrant = null;
  card.chargeSaved.mockReset().mockResolvedValue({ trackingCode: 'pi_renewal' });
  card.findSaved.mockReset().mockResolvedValue({ trackingCode: 'pi_renewal' });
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
  paidUntil = new Date(Date.now() + DAY).toISOString();
  atRepository = paidUntil;
  await cat.putSubscription(storage, {
    repository: REPO, group_id: GROUP, node_id: HOME, buyer: 'bob', terms_id: 't1', renewal: RENEWAL,
    updates_until: paidUntil, auto_renew: true,
    payment: { handler: 'com.stripe.checkout', customer: 'cus_bob', payment_method: 'pm_bob' }, last_order: 'cs_bob', createdAt: at, updatedAt: at,
  });
  await notePlacePayment(storage, 'pi_first', { repository: REPO, group_id: GROUP, node_id: HOME, buyer: 'bob' });
});

const run = (at = Date.now()) => runAutoRenewals({ storage, config, peers: new Map() }, at);
const sub = () => cat.subscriptionFor(storage, 'bob', REPO, GROUP, HOME);

/** The server stops when the repository stored the new date and its answer has not arrived. */
async function stoppedAfterGrant(): Promise<void> {
  const there = new Promise<void>(arrived => { afterGrant = () => { arrived(); return new Promise<never>(() => {}); }; });
  void run();
  await there;
  // The stopped server's lock on the node stands for a minute, and the next run is a day away.
  const real = Date.now;
  vi.spyOn(Date, 'now').mockImplementation(() => real() + 2 * 60_000);
}
afterEach(() => { vi.restoreAllMocks(); });

describe('the server stopped after the repository moved the date', () => {
  it('automatic renewal turned off before the next run: the money and the date agree', async () => {
    await stoppedAfterGrant();
    expect(atRepository).not.toBe(paidUntil);
    await cat.putSubscription(storage, { ...(await sub())!, auto_renew: false });
    await run(Date.now() + DAY);
    await run(Date.now() + 2 * DAY);
    const refunded = card.refund.mock.calls.length > 0;
    expect({ refunded, until: atRepository }).toEqual(refunded ? { refunded, until: paidUntil } : { refunded, until: atRepository });
  });

  it('the repository is down when the charge goes back: the date is sent again the next day, and the buyer is told once', async () => {
    await stoppedAfterGrant();
    await cat.putSubscription(storage, { ...(await sub())!, auto_renew: false });
    down = 2;
    for (const d of [1, 2, 3, 4]) await run(Date.now() + d * DAY);
    expect({ refunds: card.refund.mock.calls.length, until: atRepository, down }).toEqual({ refunds: 1, until: paidUntil, down: 0 });
    const bell = (await storage.listMemory(`bob@${NODE}`, { prefix: 'notif.' })).map(r => (r.value as { i18n?: { key?: string } }).i18n?.key);
    expect(bell).toEqual(['renewal_charge_returned']);
  });

  it('the buyer erased the account before the next run: the date goes back to the one that was paid for', async () => {
    await stoppedAfterGrant();
    await eraseOwner(storage, NODE, 'bob', config);
    await run(Date.now() + DAY);
    expect({ refunds: card.refund.mock.calls.length, until: atRepository }).toEqual({ refunds: 1, until: paidUntil });
  });

  it('another buyer bought the updates for the node after the erasure: their date stays', async () => {
    await stoppedAfterGrant();
    await eraseOwner(storage, NODE, 'bob', config);
    await cat.claimNodeHolder(storage, REPO, GROUP, HOME, 'alice');
    const theirs = new Date(Date.now() + 90 * DAY).toISOString();
    atRepository = theirs;
    await run(Date.now() + DAY);
    expect({ refunds: card.refund.mock.calls.length, until: atRepository }).toEqual({ refunds: 1, until: theirs });
  });
});
