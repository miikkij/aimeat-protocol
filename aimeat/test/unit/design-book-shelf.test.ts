/**
 * @file test/unit/design-book-shelf.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shelf of the Design Book, over the real service and SQLite:
 *   - one account holds a bounded number and size of parts, the refusal says both limits, an update, a
 *     deletion and another account's proposal go on, and the node's own parts have no ceiling;
 *   - the listing takes no more rows than its limit when the limit is not a number;
 *   - the public discovery shows each reader the parts the Book's own list shows that reader.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/design-book-shelf.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-27 — The one-page map keeps the node's own parts whatever accounts publish, and names
 *     the account behind every other part (security review portion 84).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-b6e0e6c5a2 and L1). Red on the code before:
 *     no count, 260 rows for a limit that is not a number, and proposed parts and narrow kits in the
 *     discovery of a reader with no session.
 */
import { describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { DesignBookService, partKey } from '../../src/services/design-book/service.js';
import { createDesignbookSource } from '../../src/services/discovery/internal/sources/designbook-source.js';
import type { DiscoveryContext } from '../../src/services/discovery/types.js';

const config = { nodeId: 'aimeat-unit-shelf-001', baseUrl: 'http://localhost', aiProvenance: false } as unknown as AimeatConfig;
const SYSTEM = `system@${config.nodeId}`;
const ALICE = `alice@${config.nodeId}`;
const BOB = `bob@${config.nodeId}`;

const LAYOUT = { v: 1, look: 'terminal', blocks: [] };
const FAILING = { prefix: 'wkgrid', html: '<div class="wkgrid"></div>', css: '.wkgrid ~ p { color: var(--ak-accent); }', use: 'One grid per page, nothing to wire.' };
const KIT = (reach: string) => ({ reach, name: 'A brand', judgement: { reach: 'general', why: 'x' } });

/** A part as the store holds it, whatever body it carries. */
async function plant(storage: Storage, id: string, over: Record<string, unknown> = {}, minute = 0): Promise<void> {
  const at = new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();
  const part = {
    spec: 'aimeat.designbook.part/v1', id, kind: 'layout', title: `Part ${id}`, summary: 'A page of text.', body: LAYOUT, tags: [],
    status: 'published', proposed_by: ALICE, proposed_by_owner: ALICE, bench: { checks: [], passed_at: at }, created_at: at, updated_at: at, ...over,
  };
  await storage.setMemory({
    key: partKey(id), ownerGaii: SYSTEM, value: JSON.stringify(part), visibility: 'public', tags: ['designbook'], ttlHours: null,
    version: 1, createdAt: at, updatedAt: at, trackable: true,
  });
}
const fresh = () => new SqliteStorage(':memory:') as unknown as Storage;
const propose = (book: DesignBookService, as: string, id: string) =>
  book.propose(as, { id, kind: 'layout', title: 'A page', summary: 'A page that says hello to its reader.', body: LAYOUT }, { principal: as });

describe('how many parts one account holds', () => {
  it('refuses a new part past the ceiling and says the limit; an update, a deletion and another account go on', async () => {
    const storage = fresh();
    const book = new DesignBookService(storage, config);
    await propose(book, ALICE, 'alices-own');
    for (let i = 0; i < 499; i++) await plant(storage, `alice-${i}`, i % 2 ? { status: 'retired' } : {});
    const refused = await propose(book, ALICE, 'one-more').catch((e: unknown) => e as { code: string; status: number; message: string });
    expect(refused).toMatchObject({ code: 'QUOTA_EXCEEDED', status: 413 });
    expect((refused as { message: string }).message).toContain('500 parts');
    expect(await book.getRecordVersion('one-more')).toBeNull();
    expect((await propose(book, ALICE, 'alices-own')).version).toBe(2);
    expect((await propose(book, BOB, 'bobs-own')).version).toBe(1);
    await book.delete(ALICE, false, 'alice-0');
    expect((await propose(book, ALICE, 'one-more')).version).toBe(1);
  }, 60_000);

  it('refuses a part that takes the account past the size it may hold, and takes one that does not grow', async () => {
    const storage = fresh();
    const book = new DesignBookService(storage, config);
    for (let i = 0; i < 4; i++) await plant(storage, `big-${i}`, { summary: 'x'.repeat(8 * 1024 * 1024) });
    const refused = await propose(book, ALICE, 'one-more').catch((e: unknown) => e as { code: string; message: string });
    expect(refused).toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect((refused as { message: string }).message).toContain('32 MB');
    expect((await propose(book, ALICE, 'big-0')).version).toBe(2);
    expect((await propose(book, BOB, 'bobs-own')).version).toBe(1);
  }, 60_000);

  it('has no ceiling for the parts the node ships', async () => {
    const storage = fresh();
    for (let i = 0; i < 500; i++) await plant(storage, `shipped-${i}`, { proposed_by_owner: SYSTEM });
    expect((await propose(new DesignBookService(storage, config), SYSTEM, 'shipped-new')).version).toBe(1);
  }, 60_000);
});

it('a limit that is not a number gives the default page', async () => {
  const storage = fresh();
  for (let i = 0; i < 260; i++) await plant(storage, `part-${i}`);
  const book = new DesignBookService(storage, config);
  expect((await book.list({ limit: Number.NaN })).length).toBe(50);
  expect((await book.list({ limit: 1000 })).length).toBe(200);
  expect((await book.list({ limit: 7 })).length).toBe(7);
}, 60_000);

describe('the one-page map', () => {
  const NODES = { proposed_by: SYSTEM, proposed_by_owner: SYSTEM };

  it('holds every part of the node, however many newer parts the accounts publish', async () => {
    const storage = fresh();
    for (let i = 0; i < 5; i++) await plant(storage, `shipped-${i}`, NODES, i);
    for (let i = 0; i < 210; i++) await plant(storage, `alice-${i}`, {}, 10 + i);
    const { map } = await new DesignBookService(storage, config).map();
    expect(map.match(/^- `shipped-\d`/gm)).toHaveLength(5);
    // The rest of the 200 rows are the newest parts of the accounts.
    expect(map.match(/^- `alice-\d+`/gm)).toHaveLength(195);
    expect(map).toContain('- `alice-209`');
    expect(map).not.toContain('- `alice-0`');
  }, 60_000);

  it('names the account behind a part, also when its agent proposed it, and nobody on a part of the node', async () => {
    const storage = fresh();
    await plant(storage, 'shipped-page', NODES);
    await plant(storage, 'bobs-page', { proposed_by: `helper#bob@${config.nodeId}`, proposed_by_owner: BOB });
    const { map } = await new DesignBookService(storage, config).map();
    expect(map).toContain('- `shipped-page`: A page of text.\n');
    expect(map).toContain('- `bobs-page` (by bob): A page of text.\n');
  });

  it('names the account behind a genre that grew out of its app', async () => {
    const storage = fresh();
    const at = '2026-12-01T00:00:00.000Z';
    await storage.createApp({
      ownerGaii: ALICE, ownerName: 'alice', filename: 'ledger.html', versionNumber: 1, manifest: { name: 'Ledger', description: 'An app.' }, mimeType: 'text/html', size: 4,
      data: Buffer.from('<!DOCTYPE html><html><head><meta name="aimeat-register" content="custom:ledgerline"></head><body>v</body></html>'), createdAt: at, forkable: true,
    } as never);
    await storage.setMemory({
      key: 'atelier.buildnotes.ledger.html', ownerGaii: ALICE, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      value: { spec: 'aimeat.buildnotes/v1', app: 'alice/ledger.html', kept_version: 1, kept_at: at, versions: [{ version: 1, at, level: 'fine', register: null, took: [], passed: [], made: [] }] },
    });
    await plant(storage, 'genre-ledgerline', { kind: 'genre', body: { app: { owner: 'alice', filename: 'ledger.html' }, judgement: { reach: 'general', why: 'x' } } });
    const { map } = await new DesignBookService(storage, config).map();
    expect(map).toContain('- `genre-ledgerline` (by alice) [fixed colours]: A page of text.\n');
  });
});

describe('the list of the Design Book', () => {
  it('still gives the newest parts first, whoever proposed them', async () => {
    const storage = fresh();
    await plant(storage, 'shipped-page', { proposed_by: SYSTEM, proposed_by_owner: SYSTEM }, 1);
    await plant(storage, 'alices-page', {}, 2);
    expect((await new DesignBookService(storage, config).list()).map(r => r.id)).toEqual(['alices-page', 'shipped-page']);
  });
});

describe('the discovery of the Design Book', () => {
  const READERS: Array<[string, string]> = [['no session', ''], ['the shared anonymous principal', `shared#anonymous@${config.nodeId}`], ['bob', BOB], ['alice', ALICE]];
  const ctx = (gaii: string, scope: 'public' | 'own' = 'public', filters: DiscoveryContext['filters'] = {}): DiscoveryContext => ({
    caller: { ownerName: gaii.split('@')[0]!, sub: gaii.split('@')[0]!, gaii, isOwnerSession: !!gaii, isApp: false, isEcosystem: false, scopes: [] },
    scope, filters, nodeId: config.nodeId,
  } as unknown as DiscoveryContext);

  async function shelf() {
    const storage = fresh();
    await plant(storage, 'on-the-shelf', {}, 1);
    await plant(storage, 'ageing-one', { status: 'aging' }, 2);
    await plant(storage, 'in-proposal', { status: 'proposed' }, 3);
    await plant(storage, 'retired-one', { status: 'retired' }, 4);
    await plant(storage, 'own-kit', { kind: 'kit', body: KIT('own') }, 5);
    await plant(storage, 'node-kit', { kind: 'kit', body: KIT('node') }, 6);
    await plant(storage, 'failing-one', { kind: 'component', body: FAILING }, 7);
    const source = createDesignbookSource(storage, config);
    const found = async (c: DiscoveryContext) => (await source.enumerate(c)).map(h => source.toEntry(h, c).id);
    return { storage, found, book: new DesignBookService(storage, config) };
  }

  it.each(READERS)('shows %s what the list of the Book shows', async (name, gaii) => {
    const { found, book } = await shelf();
    const signedIn = name === 'bob' || name === 'alice';
    const listed = (await book.list(signedIn ? {} : { status: 'published' }, { reader: signedIn ? gaii : null })).map(r => r.id);
    expect(await found(ctx(gaii))).toEqual(listed);
    expect(listed).toEqual({
      bob: ['node-kit', 'in-proposal', 'ageing-one', 'on-the-shelf'],
      alice: ['node-kit', 'own-kit', 'in-proposal', 'ageing-one', 'on-the-shelf'],
    }[name] ?? ['node-kit', 'on-the-shelf']);
  });

  it('fills the page with parts the reader may see, and a query ranks as before', async () => {
    const { storage, found } = await shelf();
    for (let i = 0; i < 20; i++) await plant(storage, `newer-${i}`, { status: 'proposed' }, 30 + i);
    expect(await found(ctx('', 'public', { limit: 2 }))).toEqual(['node-kit', 'on-the-shelf']);
    expect(await found(ctx('', 'public', { q: 'on-the-shelf' }))).toEqual(['on-the-shelf']);
    expect(await found(ctx('', 'public', { q: 'proposal' }))).toEqual([]);
  });

  it('the own scope keeps every part of the caller, whatever its status', async () => {
    const { found } = await shelf();
    expect(await found(ctx(ALICE, 'own'))).toEqual(['node-kit', 'own-kit', 'retired-one', 'in-proposal', 'ageing-one', 'on-the-shelf']);
    expect(await found(ctx(BOB, 'own'))).toEqual([]);
  });
});
