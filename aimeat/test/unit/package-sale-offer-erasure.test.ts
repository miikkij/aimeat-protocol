/**
 * @file test/unit/package-sale-offer-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 28, the package offer and the records keyed by a released name,
 *   against real SQLite (the package rows and the account are stubbed):
 *   - F-88fbe66a7a: the erasure gives the offer the pseudonym and drops the support addresses; an offer an
 *     earlier erasure left is nobody's to read and is scrubbed on the package column's evidence; a live
 *     author still reads their own offer;
 *   - F-01817b7f39: the data export leaves out the sales and purchases an earlier holder of the name made,
 *     and keeps the person's own;
 *   - F-7bf701ec34: two offer changes at the same moment both land, under ids of their own.
 * @usage pnpm exec vitest run test/unit/package-sale-offer-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit portion 28). On the code before the fix the offer kept the name
 *     and the addresses, the export carried the earlier person's sale, and one of the two terms was lost.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, PackageRecord, MemoryRecord } from '../../src/storage/interface.js';
import { setOffer, readOffer, isOfferAuthor, type PackageOffer } from '../../src/services/packages/sale/package-offer.js';
import { erasePackageRecordsOf, packageRecordsOf, scrubOffersOfErasedAuthors } from '../../src/services/packages/sale/package-erasure.js';
import { NS_PACKAGE_ENTITLEMENTS } from '../../src/services/package-grants/package-grant-shards.js';
import { NS_PACKAGE_ACCOUNT_SALES } from '../../src/services/packages/sale/package-account-entitlement.js';
import { notePlacePayment, NS_PLACE_PAYMENTS } from '../../src/services/packages/sale/package-place-refund.js';

const G = 'kit::alice';
const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

/** A store whose package G has `author` in its author column, and whose account alice was made at `aliceSince`. */
function store(author = 'alice', aliceSince = '2026-01-01T00:00:00.000Z'): SqliteStorage {
  const s = new SqliteStorage(':memory:');
  stores.push(s);
  const v = { packageGroupId: G, version: '1.0.0', status: 'published', visibility: 'private', author, createdAt: '2026-01-01T00:00:00.000Z', name: G, description: '', category: 'utility', components: [] };
  (s as unknown as { listVersions: Storage['listVersions'] }).listVersions = (async (groupId: string) =>
    (groupId === G ? { versions: [v as unknown as PackageRecord], total: 1 } : { versions: [], total: 0 })) as Storage['listVersions'];
  (s as unknown as { getOwner: Storage['getOwner'] }).getOwner = (async (name: string) =>
    (name === 'alice' ? { name, createdAt: aliceSince } : null)) as unknown as Storage['getOwner'];
  return s;
}
const TERMS = {
  grant: 'payment', price: { amount: 10_000_000, currency: 'EUR' }, updates: { included_days: 30 },
  support: { email: 'alice@example.com', security_email: 'security@example.com' },
};
const ALICE = { owner: 'alice', isOperator: false };

describe('F-88fbe66a7a: the offer of an erased author', () => {
  it('ATTACK: the erasure gives the offer the pseudonym and drops the support addresses; the terms stay', async () => {
    const s = store();
    expect((await setOffer(s, ALICE, G, { terms: TERMS })).ok).toBe(true);
    const out = await erasePackageRecordsOf(s, { name: 'alice', identities: ['alice@aimeat-test-001-repo'] }, 'erased:abc123');
    expect(out.offers).toBe(1);
    const offer = (await readOffer(s, G))!;
    expect(offer.author).toBe('erased:abc123');
    expect(offer.terms.map(t => t.support)).toEqual([{}]);
    expect(offer.terms[0]!.price).toEqual({ amount: 10_000_000, currency: 'EUR' });
    expect(await isOfferAuthor(s, offer, 'alice')).toBe(false);
  });

  it('ATTACK: an offer an earlier erasure left under the name is nobody\'s, and the daily scrub gives it the pseudonym', async () => {
    const s = store('erased:old999');
    const now = new Date().toISOString();
    const left: PackageOffer = { groupId: G, author: 'alice', state: 'on_sale', updatedAt: now,
      terms: [{ id: 't1', createdAt: now, grant: 'payment', price: { amount: 1, currency: 'EUR' }, updates: { included_days: 30, renewal: null }, channel: 'stable', licence: { subject: 'node', per: 'purchase' }, tax: { prices_include_tax: false }, support: { security_email: 'alice@example.com' } }] };
    await s.setMemory({ key: `offer.${G}`, ownerGaii: NS_PACKAGE_ENTITLEMENTS, value: left, visibility: 'private', tags: ['package-offer'], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    expect(await isOfferAuthor(s, (await readOffer(s, G))!, 'alice')).toBe(false);
    expect(await scrubOffersOfErasedAuthors(s)).toBe(1);
    const after = (await readOffer(s, G))!;
    expect(after.author).toBe('erased:old999');
    expect(after.terms[0]!.support).toEqual({});
    expect(await scrubOffersOfErasedAuthors(s)).toBe(0);
  });

  it('USE KEPT: a live author reads their own offer, and the scrub leaves it as it is', async () => {
    const s = store();
    expect((await setOffer(s, ALICE, G, { terms: TERMS })).ok).toBe(true);
    const offer = (await readOffer(s, G))!;
    expect(await isOfferAuthor(s, offer, 'alice')).toBe(true);
    expect(await isOfferAuthor(s, offer, 'bob')).toBe(false);
    expect(await scrubOffersOfErasedAuthors(s)).toBe(0);
    expect((await readOffer(s, G))!.terms[0]!.support).toEqual(TERMS.support);
  });
});

describe('F-271c5e6c35 with the erasure: a payment note names an account buyer', () => {
  it('ATTACK: the erased buyer\'s note takes the pseudonym, so its refund ends no purchase of the next holder of the name', async () => {
    const s = store();
    await notePlacePayment(s, 'pi_alice_buy', { repository: 'aimeat-repo-001', group_id: G, node_id: 'aimeat-alice-001-home', buyer: 'alice' });
    await notePlacePayment(s, 'pi_bob_buy', { repository: 'aimeat-repo-001', group_id: G, node_id: 'aimeat-bob-001-home', buyer: 'bob' });
    const out = await erasePackageRecordsOf(s, { name: 'alice', identities: ['alice@aimeat-test-001-repo'] }, 'erased:abc123');
    expect(out.payments).toBe(1);
    const rows = await s.listMemory(NS_PLACE_PAYMENTS, { prefix: 'paid.' });
    const payments = Object.assign({}, ...rows.map(r => (r.value as { payments: Record<string, { buyer?: string }> }).payments));
    expect(payments.pi_alice_buy.buyer).toBe('erased:abc123');
    expect(payments.pi_bob_buy.buyer).toBe('bob');
  });
});

describe('F-01817b7f39: the export of records keyed by a released name', () => {
  async function sale(s: Storage, at: string, buyerAt: string): Promise<void> {
    const now = new Date().toISOString();
    await s.setMemory({ key: `sale.${G}`, ownerGaii: NS_PACKAGE_ACCOUNT_SALES, visibility: 'private', tags: ['package-account-sale'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: { groupId: G, author: 'alice', state: 'on_sale', prices: [{ id: 'p1', amount: 1, currency: 'EUR', createdAt: at }], preview: [], updatedAt: now,
        purchases: [{ buyer: 'bob', order: 'cs_1', priceId: 'p1', amount: 1, currency: 'EUR', handler: 'test.money', sellerGhii: 'alice@aimeat-test-001-repo', boughtAt: buyerAt, state: 'paid', covers: 'line' }] } });
    await s.setMemory({ key: 'sale.other::carol', ownerGaii: NS_PACKAGE_ACCOUNT_SALES, visibility: 'private', tags: ['package-account-sale'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: { groupId: 'other::carol', author: 'carol', state: 'on_sale', prices: [{ id: 'p1', amount: 1, currency: 'EUR', createdAt: at }], preview: [], updatedAt: now,
        purchases: [{ buyer: 'alice', order: 'cs_2', priceId: 'p1', amount: 1, currency: 'EUR', handler: 'test.money', sellerGhii: 'carol@aimeat-test-001-repo', boughtAt: buyerAt, state: 'paid', covers: 'line' }] } });
  }

  it('ATTACK: a sale and a purchase made before the account that holds the name now are not in its export', async () => {
    const s = store('alice', '2026-06-01T00:00:00.000Z');
    await sale(s, '2026-02-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z');
    const out = await packageRecordsOf(s, { name: 'alice', identities: ['alice@aimeat-test-001-repo'] });
    expect(out.sales).toEqual([]);
    expect(out.purchases).toEqual([]);
  });

  it('USE KEPT: the person\'s own sales, purchases and offers are in it', async () => {
    const s = store('alice', '2026-01-01T00:00:00.000Z');
    await sale(s, '2026-02-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z');
    expect((await setOffer(s, ALICE, G, { terms: TERMS })).ok).toBe(true);
    const out = await packageRecordsOf(s, { name: 'alice', identities: ['alice@aimeat-test-001-repo'] });
    expect(out.sales.map(x => x.groupId)).toEqual([G]);
    expect(out.purchases.map(x => x.groupId)).toEqual(['other::carol']);
    expect(out.offers.map(x => x.groupId)).toEqual([G]);
  });
});

describe('F-7bf701ec34: two offer changes at the same moment', () => {
  it('ATTACK: both new terms land, each under an id of its own', async () => {
    const s = store();
    expect((await setOffer(s, ALICE, G, { terms: TERMS })).ok).toBe(true);
    // A second change lands right before the first one's write reaches the store.
    let armed = true;
    const hook = async (rec: MemoryRecord): Promise<void> => {
      if (armed && rec.key === `offer.${G}`) {
        armed = false;
        expect((await setOffer(s, ALICE, G, { terms: { ...TERMS, price: { amount: 30_000_000, currency: 'EUR' } } })).ok).toBe(true);
      }
    };
    const setMemory = s.setMemory.bind(s);
    const setIfVersion = s.setMemoryIfVersion.bind(s);
    s.setMemory = (async (rec: MemoryRecord) => { await hook(rec); return setMemory(rec); }) as typeof s.setMemory;
    s.setMemoryIfVersion = (async (rec: MemoryRecord, v: number) => { await hook(rec); return setIfVersion(rec, v); }) as typeof s.setMemoryIfVersion;
    expect((await setOffer(s, ALICE, G, { terms: { ...TERMS, price: { amount: 20_000_000, currency: 'EUR' } } })).ok).toBe(true);
    const offer = (await readOffer(s, G))!;
    expect(offer.terms.map(t => t.id)).toEqual(['t1', 't2', 't3']);
    expect(offer.terms.map(t => t.price?.amount).sort()).toEqual([10_000_000, 20_000_000, 30_000_000]);
  });
});
