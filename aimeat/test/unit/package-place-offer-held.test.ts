/**
 * @file test/unit/package-place-offer-held.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a selling node tells about a place's purchase when it answers its offers (security
 *   review portion 73, F-394740ed43), on real SQLite with the author's offer stubbed: the date, the
 *   renewal, the kept card and who renews go only to a request signed by the key the package was
 *   granted to. Another key learns that the package is held, which the purchase endpoint answers too.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-place-offer-held.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 73).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saleOffer: async () => ({ ok: true, status: 200, body: { data: OFFER } }),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { loadConfig } = await import('../../src/config.js');
const cat = await import('../../src/services/packages/sale/package-sale-catalogue.js');
const { placeOffers, placeBuyer } = await import('../../src/services/packages/sale/package-place-purchase.js');

const NODE = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const GROUP = 'kit::vendor';
const HOME = 'aimeat-own-001-home';
const RENEWAL = { amount: 500_000, currency: 'EUR', period_days: 30 };
const OFFER = {
  group_id: GROUP, author: 'vendor', state: 'on_sale', all_terms: [], latest: { version: '1.0.0', items: [], hash: 'h1' },
  terms: { id: 't1', grant: 'payment', price: { amount: 1_000_000, currency: 'EUR' }, updates: { included_days: 30, renewal: RENEWAL }, channel: 'stable' },
};
const UNTIL = '2027-01-20T00:00:00.000Z';
const FULL = { updates_until: UNTIL, auto_renew: true, renewable: true, card_kept: true, renews_by: 'bob' };
let storage: Awaited<ReturnType<typeof createStorage>>;
let config: never;

beforeAll(async () => {
  config = { ...loadConfig().config, nodeId: NODE } as never;
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ ghii: `alice@${NODE}`, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'Alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  await cat.setCatalogueEntry(storage, { owner: 'alice' }, {
    repository: REPO, group_id: GROUP, price: { amount: 1_000_000, currency: 'EUR' }, renewal: RENEWAL, seller_of_record: 'alice', state: 'on_sale',
  });
  const buyer = placeBuyer(HOME);
  await cat.claimNodeHolder(storage, REPO, GROUP, HOME, buyer);
  await cat.putSubscription(storage, {
    repository: REPO, group_id: GROUP, node_id: HOME, buyer, terms_id: 't1', renewal: RENEWAL, updates_until: UNTIL, auto_renew: true, node_key: 'key-home', renews_by: 'bob',
    payment: { handler: 'com.stripe.checkout', customer: 'cus_home', payment_method: 'pm_home' }, last_order: 'pp_home', createdAt: at, updatedAt: at,
  });
});
afterAll(async () => { await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

const offer = async (nodeId: string, key: string) =>
  (await placeOffers({ storage, config, peers: new Map() }, { node_id: nodeId, url: 'https://home.test', public_key: key }, REPO, [GROUP]))[0]!;

describe('the offers of a selling node and the purchase of a place', () => {
  it('a request signed with another key gets no date, renewal, card or name from the purchase', async () => {
    const row = await offer(HOME, 'key-other');
    expect(row.held).toEqual({ updates_until: null, auto_renew: false, renewable: true, card_kept: false, renews_by: null });
    expect(JSON.stringify(row)).not.toContain('bob');
    expect(JSON.stringify(row)).not.toContain(UNTIL);
    // The price and the terms are for anyone, as before.
    expect(row).toMatchObject({ state: 'on_sale', price: { amount: 1_000_000, currency: 'EUR' }, updates_included_days: 30 });
  });

  it('a purchase whose key was not kept shows no details to any key', async () => {
    const other = 'aimeat-own-002-home';
    const sub = (await cat.subscriptionFor(storage, placeBuyer(HOME), REPO, GROUP, HOME))!;
    await cat.claimNodeHolder(storage, REPO, GROUP, other, 'carol');
    await cat.putSubscription(storage, { ...sub, node_key: undefined, node_id: other, buyer: 'carol' });
    expect((await offer(other, 'key-any')).held).toEqual({ updates_until: null, auto_renew: false, renewable: true, card_kept: false, renews_by: null });
  });

  it('USE KEPT: the place itself reads its date, renewal and card, and a place that holds nothing has no `held`', async () => {
    expect((await offer(HOME, 'key-home')).held).toEqual(FULL);
    expect(await offer('aimeat-own-003-new', 'key-new')).not.toHaveProperty('held');
  });
});
