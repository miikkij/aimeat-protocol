/**
 * @file test/unit/package-renewal-seller-asked.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily renewal of a package's update service asks the repository whether it still sells
 *   the package before the card is charged (services/packages/sale/package-renewals.ts). A repository that
 *   had packages turned off, had ended the offer or did not answer was asked after the charge, so the card
 *   was charged and refunded every day until the period ended.
 *
 *   KEPT: a renewal the repository sells is made as before, a paused offer renews, the renewal is tried
 *   again the next day, and a charge an earlier run may have made is asked about whatever the repository says.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-renewal-seller-asked.test.ts
 * @version-history
 *   2026-12-27 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const saleGrant = vi.fn();
const saleOffer = vi.fn();
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saleGrant: (...a: unknown[]) => saleGrant(...a), saleOffer: (...a: unknown[]) => saleOffer(...a),
}));
const card = { id: 'com.stripe.checkout', currencies: ['EUR'], collect: vi.fn(), chargeSaved: vi.fn(), refund: vi.fn() };
vi.mock('../../src/commerce/payment-handlers.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), getPaymentHandler: () => card, listPaymentHandlers: () => [card],
}));
vi.mock('../../src/commerce/session-service.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), bookSessionlessSale: vi.fn(async () => undefined),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { PossiblePaymentError } = await import('../../src/commerce/possible-payment.js');
const cat = await import('../../src/services/packages/sale/package-sale-catalogue.js');
const { runAutoRenewals } = await import('../../src/services/packages/sale/package-renewals.js');

const NODE = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const GROUP = 'kit::vendor';
const HOME = 'aimeat-bob-001-home';
const DAY = 86_400_000;
const RENEWAL = { amount: 500_000, currency: 'EUR', period_days: 30 };
const TERMS = { id: 't1', grant: 'payment', price: { amount: 1_000_000, currency: 'EUR' }, updates: { included_days: 30, renewal: RENEWAL }, channel: 'stable' };
const offer = (state: string, terms: unknown = TERMS) => ({
  ok: true, status: 200, body: { data: { group_id: GROUP, author: 'vendor', state, terms, all_terms: [], latest: null } },
});
const NOT_SOLD: Array<[string, unknown]> = [
  ['has packages turned off', { ok: true, status: 503, body: { ok: false, error: { code: 'FEATURE_DISABLED', message: 'packages are switched off' } } }],
  ['has ended the offer', offer('ended')],
  ['has no terms for it', offer('on_sale', null)],
  ['no longer takes this node as a seller', { ok: true, status: 403, body: { ok: false, error: { code: 'NOT_A_SELLER', message: 'no' } } }],
  ['does not answer', { ok: false, status: 502, code: 'REPOSITORY_UNREACHABLE', message: 'no answer' }],
];
let storage: Awaited<ReturnType<typeof createStorage>>;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  }
  await cat.setCatalogueEntry(storage, { owner: 'alice' }, {
    repository: REPO, group_id: GROUP, price: { amount: 1_000_000, currency: 'EUR' }, renewal: RENEWAL, seller_of_record: 'alice', state: 'on_sale',
  });
}, 60_000);
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const sub = async () => (await cat.subscriptionFor(storage, 'bob', REPO, GROUP, HOME))!;
const run = async (day = 0) => (await runAutoRenewals({ storage, config: { nodeId: NODE } as never, peers: new Map() }, Date.now() + day * DAY)).find(o => o.buyer === 'bob');
const notices = async () => (await storage.listMemory(`bob@${NODE}`, { prefix: 'notif.' } as never)).map(r => r.value as { type?: string; body?: string });

beforeEach(async () => {
  for (const f of [saleGrant, saleOffer, card.chargeSaved, card.refund]) f.mockReset();
  saleGrant.mockResolvedValue({ ok: true, status: 200, body: { data: { entitlement: { nodeId: HOME } } } });
  saleOffer.mockResolvedValue(offer('on_sale'));
  card.chargeSaved.mockImplementation(async () => ({ trackingCode: `pi_${Math.random().toString(36).slice(2)}` }));
  card.refund.mockResolvedValue({ outcome: 'refunded' });
  for (const r of await storage.listMemory(`bob@${NODE}`, { prefix: 'notif.' } as never)) await storage.deleteMemory(`bob@${NODE}`, r.key);
  const now = new Date().toISOString();
  await cat.claimNodeHolder(storage, REPO, GROUP, HOME, 'bob');
  await cat.putSubscription(storage, {
    repository: REPO, group_id: GROUP, node_id: HOME, buyer: 'bob', terms_id: 't1', renewal: RENEWAL,
    updates_until: new Date(Date.now() + 2.5 * DAY).toISOString(), auto_renew: true,
    payment: { handler: 'com.stripe.checkout', customer: 'cus', payment_method: 'pm' }, last_order: 'cs_bob', createdAt: now, updatedAt: now,
  });
});

describe('the card is not charged for a renewal the repository does not sell', () => {
  it.each(NOT_SOLD)('when it %s: no charge and no refund on any day, and the buyer is told once', async (_what, answer) => {
    saleOffer.mockResolvedValue(answer);
    const until = (await sub()).updates_until;
    expect((await run())?.result).toBe('failed');
    expect((await run(1))?.result).toBe('failed');
    expect({ charged: card.chargeSaved.mock.calls.length, refunded: card.refund.mock.calls.length, granted: saleGrant.mock.calls.length })
      .toEqual({ charged: 0, refunded: 0, granted: 0 });
    expect(await sub()).toMatchObject({ auto_renew: true, updates_until: until, last_failure: { reason: expect.stringContaining(`[${until}]`) } });
    expect((await sub()).renewing).toBeUndefined();
    const told = await notices();
    expect(told.map(n => n.type)).toEqual(['package_renewal_failed']);
    expect(told[0]!.body).toContain('was not charged');
  });

  it('KEPT: the next day, when the repository sells it again, the card is charged once and the date moves', async () => {
    saleOffer.mockResolvedValue(NOT_SOLD[0]![1]);
    const until = Date.parse((await sub()).updates_until!);
    await run();
    saleOffer.mockResolvedValue(offer('on_sale'));
    expect((await run(1))?.result).toBe('renewed');
    expect(card.chargeSaved).toHaveBeenCalledTimes(1);
    expect(Date.parse((await sub()).updates_until!) - until).toBe(30 * DAY);
  });
});

describe('KEPT: what renewed before renews', () => {
  it.each(['on_sale', 'paused'])('an offer that is %s', async (state) => {
    saleOffer.mockResolvedValue(offer(state));
    expect((await run())?.result).toBe('renewed');
    expect(card.chargeSaved).toHaveBeenCalledTimes(1);
  });

  it('a charge the provider did not answer about is asked about again while packages are off there, and goes back once', async () => {
    card.chargeSaved.mockRejectedValueOnce(new PossiblePaymentError('ref', { chargeKey: 'key_1', description: 'a renewal', amountMicros: RENEWAL.amount, currency: 'EUR', reason: 'timeout' } as never));
    await run();
    saleOffer.mockResolvedValue(NOT_SOLD[0]![1]);
    await run(1);
    expect(card.chargeSaved.mock.calls[1]![1]).toMatchObject({ again: true });
    expect(card.refund).toHaveBeenCalledTimes(1);
    await run(2);
    expect(card.chargeSaved, 'the day after, the repository is asked first').toHaveBeenCalledTimes(2);
  });
});
