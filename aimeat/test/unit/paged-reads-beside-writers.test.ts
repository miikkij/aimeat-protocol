/**
 * @file test/unit/paged-reads-beside-writers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The loops that read a whole keyspace or the deleted-memory bin page by page, while another
 *   writer removes or adds a record between two pages (security review portion 59, F-bc9dc1a667): a page
 *   that began at a row count left out the first record of the next page, so an erasure kept a record of
 *   the erased account and a check for a restorable copy answered that there was none. Each case has more
 *   records than one page. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/paged-reads-beside-writers.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — The purchases made without an account.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import type { RiskMarks } from '../../src/services/content-risk/risk-types.js';
import { eraseAppMembership } from '../../src/services/app/member-erasure.js';
import { NS_SEEN, forgetVisitsLastSeenBefore } from '../../src/services/app-members/members.js';
import { appKeySegment, listAppRecords } from '../../src/services/app-record/record-keys.js';
import { entitlementsOfAccount } from '../../src/services/entitlement/erasure.js';
import { NS_ENTITLEMENT } from '../../src/services/metered/entitlements.js';
import { liveOwnersUnder } from '../../src/services/archive/archive.js';
import { binnedDocumentsBefore, dropThreadsOfPurgedDocuments } from '../../src/services/place/document-purge.js';
import { binnedRowsBefore } from '../../src/services/content/risk-bin.js';
import { isInMemoryBin } from '../../src/services/content-risk/risk-keys.js';
import { filesSharedPlacesUse, keepPlaceFiles } from '../../src/services/workspace/operations/place-files.js';
import { bindOld } from '../../src/services/content-record/risk-holder.js';
import { hashText } from '../../src/services/content-record/risk-entry.js';
import { NS_PRODUCT_PURCHASE, endProductPurchasesByCharge, eraseProductPurchasesOf } from '../../src/commerce/product-sale.js';
import { NS_PURCHASE, sweepGuestPurchases } from '../../src/commerce/membership-guest.js';
import { NS_PLACE_PURCHASE, sweepPlacePurchases } from '../../src/services/packages/sale/package-place-purchase.js';

requirePostgresWhenAsked('paged-reads-beside-writers');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const now = (): string => new Date().toISOString();
const pad = (n: number): string => String(n).padStart(5, '0');
const rec = (ownerGaii: string, key: string, value: unknown): MemoryRecord =>
  ({ key, ownerGaii, value, visibility: 'private', tags: [], version: 1, createdAt: now(), updatedAt: now() }) as unknown as MemoryRecord;

let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; });
/** Run `change` after the first page of `method` (with `every`, after each) under the prefix `of`, before the next one is read. */
function betweenPages(
  s: TestStorage, method: 'listAllMemory' | 'listAllMemoryMeta' | 'listAllDeletedMemory', change: () => Promise<unknown>, when: { every?: boolean; of?: string } = {},
): () => number {
  const host = s as unknown as Record<string, (opts?: { prefix?: string }) => Promise<unknown>>;
  const read = host[method].bind(s);
  let pages = 0;
  host[method] = async opts => {
    const page = await read(opts);
    if ((when.of === undefined || opts?.prefix === when.of) && (pages++ === 0 || when.every)) await change();
    return page;
  };
  restore = () => { delete (s as unknown as Record<string, unknown>)[method]; };
  return () => pages;
}
/** `count` records with ascending keys, deleted together, so the bin gives them in key order. */
async function bin(s: TestStorage, records: MemoryRecord[]): Promise<void> {
  await s.bulkSetMemory(records);
  await s.bulkBinMemory(records.map(r => ({ ownerGaii: r.ownerGaii, key: r.key })));
}

describe.each(names)('a keyspace read in pages while another writer removes a record (%s)', which => {
  it('the erasure of an account\'s app visits takes the first record of the second page', async () => {
    const s = storageOf(which);
    const tag = randomUUID().slice(0, 8);
    // Before every other test's records, so that the first page holds these.
    const filler = Array.from({ length: 1000 }, (_, i) => rec(NS_SEEN, `appmemseen.0${pad(i)}.bob${tag}`, { appId: `erin/${tag}.html`, account: `bob${tag}` }));
    const mine = rec(NS_SEEN, `appmemseen.0${pad(1000)}.alice${tag}`, { appId: `erin/${tag}.html`, account: `alice${tag}` });
    await s.bulkSetMemory([...filler, mine]);
    // The erasure reads the invitations, the members and the requests first.
    betweenPages(s, 'listAllMemory', () => s.bulkDeleteMemory([{ ownerGaii: NS_SEEN, key: filler[0].key }]), { of: 'appmemseen.' });
    await eraseAppMembership(s, `alice${tag}`);
    restore!();
    expect(await s.getMemory(NS_SEEN, mine.key)).toBeNull();
    await s.bulkDeleteMemory(filler.map(r => ({ ownerGaii: NS_SEEN, key: r.key })));
  }, 60_000);

  it('the visits last seen before a day are all forgotten', async () => {
    const s = storageOf(which);
    const tag = randomUUID().slice(0, 8);
    const rows = Array.from({ length: 1001 }, (_, i) => rec(NS_SEEN, `appmemseen.0${pad(i)}.bob${tag}`, { appId: 'erin/x.html', account: `bob${tag}`, lastSeen: '2001-01-01' }));
    await s.bulkSetMemory(rows);
    betweenPages(s, 'listAllMemory', () => s.bulkDeleteMemory([{ ownerGaii: NS_SEEN, key: rows[0].key }]));
    expect(await forgetVisitsLastSeenBefore(s, '2001-02-01')).toBeGreaterThanOrEqual(1000);
    expect(await s.getMemory(NS_SEEN, rows[1000].key)).toBeNull();
  }, 60_000);

  it('the records of an app are all listed', async () => {
    const s = storageOf(which);
    const ns = `test-${randomUUID()}`, appId = 'erin/list.html';
    const rows = Array.from({ length: 1001 }, (_, i) => rec(ns, `thing.${appKeySegment(appId)}.${pad(i)}`, { appId }));
    await s.bulkSetMemory(rows);
    betweenPages(s, 'listAllMemory', () => s.bulkDeleteMemory([{ ownerGaii: ns, key: rows[0].key }]));
    const { items } = await listAppRecords(s, ns, 'thing.', appId);
    expect(items.some(r => r.key === rows[1000].key)).toBe(true);
  }, 60_000);

  it('an account\'s contracts are all found', async () => {
    const s = storageOf(which);
    const tag = randomUUID().slice(0, 8);
    const contract = (i: number, consumer: string) => rec(NS_ENTITLEMENT, `entitlement.0${pad(i)}${tag}`, { id: `${i}`, consumerGaii: `${consumer}${tag}@node`, providerGhii: `erin${tag}@node`, createdAt: now() });
    const rows = [...Array.from({ length: 1000 }, (_, i) => contract(i, 'bob')), contract(1000, 'alice')];
    await s.bulkSetMemory(rows);
    betweenPages(s, 'listAllMemory', () => s.bulkDeleteMemory([{ ownerGaii: NS_ENTITLEMENT, key: rows[0].key }]));
    expect(await entitlementsOfAccount(s, `alice${tag}`)).toHaveLength(1);
    restore!();
    await s.bulkDeleteMemory(rows.map(r => ({ ownerGaii: NS_ENTITLEMENT, key: r.key })));
  }, 60_000);

  it('every principal with rows under an archive target is named', async () => {
    const s = storageOf(which);
    const orgId = randomUUID();
    const rows = Array.from({ length: 1001 }, (_, i) => rec(i === 1000 ? 'alice@node' : 'bob@node', `organism.${orgId}.w.ws-1.${pad(i)}`, 1));
    await s.bulkSetMemory(rows);
    betweenPages(s, 'listAllMemoryMeta', () => s.bulkDeleteMemory([{ ownerGaii: 'bob@node', key: rows[0].key }]));
    expect((await liveOwnersUnder(s, { level: 'organism', orgId })).sort()).toEqual(['alice@node', 'bob@node']);
  }, 60_000);

  it('a file that a shared place shows is found, so a home move does not remove it', async () => {
    const s = storageOf(which);
    const orgId = randomUUID(), alice = `alice${orgId.slice(0, 8)}`, ghii = `${alice}@node`;
    const rows = Array.from({ length: 201 }, (_, i) => rec(i === 200 ? ghii : 'bob@node', `organism.${orgId}.w.ws-1.shared.notes.${pad(i)}`, i === 200 ? { picture: `/v1/pub/${ghii}/tulip.png` } : i));
    await s.bulkSetMemory(rows);
    betweenPages(s, 'listAllMemory', () => s.bulkDeleteMemory([{ ownerGaii: 'bob@node', key: rows[0].key }]));
    expect((await filesSharedPlacesUse(s, { name: alice, ghii, identities: [ghii] }))(ghii, 'tulip.png')).toBe(true);
  }, 60_000);

  it('the address of an erased person\'s file names the pseudonym in every record of the place', async () => {
    const s = storageOf(which);
    const orgId = randomUUID(), alice = `alice${orgId.slice(0, 8)}`, ghii = `${alice}@node`;
    const rows = Array.from({ length: 201 }, (_, i) => rec('bob@node', `organism.${orgId}.w.ws-1.shared.notes.${pad(i)}`, i === 200 ? { picture: `/v1/pub/${ghii}/tulip.png` } : i));
    await s.bulkSetMemory(rows);
    betweenPages(s, 'listAllMemory', () => s.bulkDeleteMemory([{ ownerGaii: 'bob@node', key: rows[0].key }]));
    await keepPlaceFiles({ storage: s, config: { nodeId: 'node' } as AimeatConfig }, { name: alice, ghii, identities: [ghii] }, orgId, { ownRowKeys: new Set(), pseudonym: 'erased:p1' });
    expect((await s.getMemory('bob@node', rows[200].key))?.value).toEqual({ picture: '/v1/pub/erased%3Ap1/tulip.png' });
  }, 60_000);
});

describe.each(names)('purchases without an account, read in pages while another writer removes one (%s)', which => {
  const paid = (appId: string, i: number, trackingCode?: string) => ({
    id: `p${i}`, appId, product: 'full', title: 'Full', amount: 1, currency: 'EUR', uses: 1, refs: [], status: 'paid', cardPages: [],
    createdAt: now(), expiresAt: now(), paidAt: now(), ...(trackingCode ? { trackingCode } : {}),
  });

  it('a refund ends the purchase it was made for', async () => {
    const s = storageOf(which);
    const seller = `erin${randomUUID().slice(0, 8)}`, appId = `${seller}/maps.html`;
    const rows = Array.from({ length: 1001 }, (_, i) => rec(NS_PRODUCT_PURCHASE, `appprodpur.${appKeySegment(appId)}.${pad(i)}`, paid(appId, i, i === 1000 ? 'pi_refunded' : 'pi_other')));
    await s.bulkSetMemory(rows);
    betweenPages(s, 'listAllMemory', () => s.bulkDeleteMemory([{ ownerGaii: NS_PRODUCT_PURCHASE, key: rows[0].key }]));
    expect(await endProductPurchasesByCharge(s, `${seller}@node`, ['pi_refunded'])).toBe(1);
    restore!();
    expect((await s.getMemory(NS_PRODUCT_PURCHASE, rows[1000].key))?.value).toMatchObject({ status: 'refunded' });
    await eraseProductPurchasesOf(s, seller);
  }, 60_000);

  it('the erasure of a seller deletes every purchase of their apps', async () => {
    const s = storageOf(which);
    const seller = `erin${randomUUID().slice(0, 8)}`, appId = `${seller}/maps.html`;
    const rows = Array.from({ length: 1001 }, (_, i) => rec(NS_PRODUCT_PURCHASE, `appprodpur.${appKeySegment(appId)}.${pad(i)}`, paid(appId, i)));
    await s.bulkSetMemory(rows);
    betweenPages(s, 'listAllMemory', () => s.bulkDeleteMemory([{ ownerGaii: NS_PRODUCT_PURCHASE, key: rows[0].key }]));
    await eraseProductPurchasesOf(s, seller);
    expect(await s.getMemory(NS_PRODUCT_PURCHASE, rows[1000].key)).toBeNull();
  }, 60_000);

  // A record that does not parse is an old one for both sweeps. The keys sort before a real purchase's.
  it.each([
    ['a node\'s package purchases', NS_PLACE_PURCHASE, 'pp.', sweepPlacePurchases],
    ['guest membership purchases', NS_PURCHASE, 'appmempur.', sweepGuestPurchases],
  ])('the hourly sweep of %s takes the first record of the second page', async (_what, ns, prefix, sweep) => {
    const s = storageOf(which);
    const rows = Array.from({ length: 1001 }, (_, i) => rec(ns, `${prefix}!${pad(i)}`, { old: i }));
    await s.bulkSetMemory(rows);
    betweenPages(s, 'listAllMemory', () => s.bulkDeleteMemory([{ ownerGaii: ns, key: rows[0].key }]));
    await sweep(s);
    expect(await s.getMemory(ns, rows[1000].key)).toBeNull();
  }, 60_000);
});

describe.each(names)('the deleted-memory bin read in pages while another writer restores or deletes (%s)', which => {
  it('a record in the bin is found when a newer one was restored meanwhile', async () => {
    const s = storageOf(which);
    const owner = `alice${randomUUID().slice(0, 8)}@node`;
    // `note` is a prefix of every key, and it was deleted first, so it is read last.
    await bin(s, [rec(owner, 'note', 1)]);
    await new Promise(r => setTimeout(r, 5));
    await bin(s, Array.from({ length: 100 }, (_, i) => rec(owner, `note-${pad(i)}`, 1)));
    betweenPages(s, 'listAllDeletedMemory', () => s.restoreMemory(owner, 'note-00000'));
    expect(await isInMemoryBin(s, 'note', owner)).toBe(true);
  }, 60_000);

  it('an entry from before is put under the record in the bin that it was made from', async () => {
    const s = storageOf(which);
    const key = `organism.${randomUUID()}.w.ws-1.shared.notes.plan`;
    await bin(s, [rec('alice@node', key, 'the words')]);
    await new Promise(r => setTimeout(r, 5));
    await bin(s, Array.from({ length: 100 }, (_, i) => rec('bob@node', `${key}-${pad(i)}`, 1)));
    betweenPages(s, 'listAllDeletedMemory', () => s.restoreMemory('bob@node', `${key}-00000`));
    const items: Record<string, RiskMarks> = { [`memory:${key}`]: { v: 1, contentHash: hashText('the words'), detect: 'rules', point: 'save', at: now(), marks: [], kinds: [], scan: 2, binned: true } as unknown as RiskMarks };
    await bindOld(s, items as never, [key]);
    expect(Object.keys(items)).toHaveLength(1);
    expect(Object.keys(items)[0]).toContain('alice@node');
  }, 60_000);

  it('the documents about to be purged are all named', async () => {
    const s = storageOf(which);
    const org = randomUUID();
    const keys = Array.from({ length: 501 }, (_, i) => `organism.${org}.w.ws-1.shared.notes.d${pad(i)}`);
    await bin(s, keys.map(k => rec('alice@node', k, 1)));
    const cutoff = new Date(Date.now() + 3600_000).toISOString();
    let n = 0;
    betweenPages(s, 'listAllDeletedMemory', () => s.restoreMemory('alice@node', keys[n++]), { every: true });
    const docs = (await binnedDocumentsBefore(s, cutoff)).filter(d => d.organismId === org).map(d => d.key);
    expect(docs).toContain(keys[500]);
  }, 60_000);

  it('the records about to be purged are all named while others are deleted', async () => {
    const s = storageOf(which);
    const cutoff = new Date(Date.now() + 3600_000).toISOString();
    const rows = Array.from({ length: 250 }, (_, i) => rec('alice@node', `organism.${randomUUID()}.w.ws-1.shared.notes.r${pad(i)}`, 1));
    await bin(s, rows);
    betweenPages(s, 'listAllDeletedMemory', () => bin(s, [rec('bob@node', `x.${randomUUID()}`, 1)]), { every: true });
    const found = new Set((await binnedRowsBefore(s, cutoff)).map(r => r.key));
    expect(rows.filter(r => !found.has(r.key)).map(r => r.key)).toEqual([]);
  }, 60_000);

  it('a document with a restorable copy keeps its comments', async () => {
    const s = storageOf(which);
    const org = randomUUID();
    const base = `organism.${org}.w.ws-1.shared.notes.plan`;
    await bin(s, [rec('alice@node', `${base}.draft`, 1)]);
    await new Promise(r => setTimeout(r, 5));
    await bin(s, Array.from({ length: 500 }, (_, i) => rec('alice@node', `${base}-${pad(i)}`, 1)));
    // The manifest is read only for a document no copy of which is left.
    let asked = 0;
    const host = s as unknown as { getMemoryByKeysAnyOwner: (keys: string[]) => Promise<unknown> };
    const pages = betweenPages(s, 'listAllDeletedMemory', () => s.restoreMemory('alice@node', `${base}-00000`));
    const read = host.getMemoryByKeysAnyOwner.bind(s);
    host.getMemoryByKeysAnyOwner = keys => { if (keys.some(k => k.endsWith('.meta.manifest'))) asked++; return read(keys); };
    const list = s.listAllMemory.bind(s);
    s.listAllMemory = opts => { if (opts?.prefix?.includes('.meta.manifest')) asked++; return list(opts); };
    try {
      await dropThreadsOfPurgedDocuments(s, { nodeId: 'node' } as AimeatConfig, [{ organismId: org, ws: 'ws-1', base, key: `${base}.latest` }]);
    } finally {
      delete (host as Record<string, unknown>).getMemoryByKeysAnyOwner;
      delete (s as { listAllMemory?: unknown }).listAllMemory;
    }
    expect(pages(), 'the bin was read past its first page').toBe(2);
    expect(asked, 'the draft in the bin was found').toBe(0);
  }, 60_000);
});
