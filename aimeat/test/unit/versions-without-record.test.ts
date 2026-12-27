/**
 * @file test/unit/versions-without-record.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step for the earlier versions that final deletes before 2026-12-25 left behind
 *   (services/memory-versions/left-versions-once.ts, security review portion 59, decision D6). Versions
 *   with no record under the same holder and key go. Versions of a record that is live, archived, in the
 *   bin or expired stay, another person's record of the same key keeps nothing, and a record made between
 *   the read and the delete keeps its versions. The layouts of the node's pages and of apps can be put
 *   back without a record, so their versions stay and the restore still works. SQLite always, PostgreSQL
 *   when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/versions-without-record.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { SITE_OWNER_GAII } from '../../src/services/site-record/site-owner.js';
import { layoutKey } from '../../src/services/surface-layout/keys.js';
import { SurfaceLayoutService } from '../../src/services/surface-layout/service.js';
import { mosaicKey } from '../../src/services/app-ui/keys.js';
import { AppUiService } from '../../src/services/app-ui-service/ui-service.js';
import { LEFT_VERSIONS_KEY, removeLeftVersionsOnce } from '../../src/services/memory-versions/left-versions-once.js';

requirePostgresWhenAsked('versions-without-record');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const HOUR = 3_600_000;
const base = loadConfig({}).config;
const at = (ms = 0): string => new Date(Date.now() - ms).toISOString();
/** A node id of its own per test: the step's record is kept per node, and the PostgreSQL database is shared. */
const node = (): AimeatConfig => ({ ...base, nodeId: `left-versions-${randomUUID().slice(0, 8)}` });
const someone = (name: string): string => `${name}${randomUUID().slice(0, 8)}@node`;
const rec = (ownerGaii: string, key: string, value: unknown, more: Partial<MemoryRecord> = {}): MemoryRecord => ({
  key, ownerGaii, value, visibility: 'owner', tags: [], ttlHours: null, trackable: true, version: 1, createdAt: at(), updatedAt: at(), ...more,
});
/** A record at version 3, so versions 1 and 2 are kept. */
const three = async (s: TestStorage, owner: string, key: string, more: Partial<MemoryRecord> = {}): Promise<void> => {
  for (const n of [1, 2, 3]) await s.setMemory(rec(owner, key, `old${n}`, more));
};
/** What a final delete before portion 59 did: the record's row goes, its versions stay. */
const dropRow = async (s: TestStorage, owner: string, key: string): Promise<void> => {
  const db = (s as any).db;
  if (typeof db.prepare === 'function') db.prepare('DELETE FROM memory WHERE ownerGaii = ? AND key = ?').run(owner, key);
  else await db.deleteFrom('Memory').where('ownerGaii', '=', owner).where('key', '=', key).execute();
};
const left = async (s: TestStorage, owner: string, key: string): Promise<void> => { await three(s, owner, key); await dropRow(s, owner, key); };
const versions = async (s: TestStorage, owner: string, key: string): Promise<number[]> =>
  (await s.listMemoryHistory(owner, key)).map(v => v.version).sort((a, b) => a - b);

describe.each(names)('versions whose record is gone: %s', which => {
  it('they go, and a new record of the key has no history of the old one', async () => {
    const s = storageOf(which);
    const alice = someone('alice');
    await left(s, alice, 'notes.garden');
    expect(await versions(s, alice, 'notes.garden'), 'what the old delete left').toEqual([1, 2]);
    const done = await removeLeftVersionsOnce(s, node());
    expect(done!.removed).toBeGreaterThanOrEqual(2);
    expect(await versions(s, alice, 'notes.garden')).toEqual([]);
    await s.setMemory(rec(alice, 'notes.garden', 'new'));
    expect(await versions(s, alice, 'notes.garden')).toEqual([]);
  });

  it('the versions of a live, archived, binned, public, shared or expired record stay', async () => {
    const s = storageOf(which);
    const alice = someone('alice');
    const keys = ['live', 'public', 'group', 'archived', 'binned', 'expired'];
    for (const key of keys) {
      await three(s, alice, key, {
        ...(key === 'public' ? { visibility: 'public' as const } : {}),
        ...(key === 'group' ? { visibility: 'group' as const, groupId: 'choir' } : {}),
      });
    }
    await s.archiveMemoryByKey('archived', { archivedRoot: 'archived', archivedBy: alice, archivedAt: at() });
    await s.deleteMemory(alice, 'binned');
    // Written last with a past start, so the row is expired and not swept yet.
    const db = (s as any).db;
    if (typeof db.prepare === 'function') db.prepare('UPDATE memory SET ttlHours = 1, createdAt = ? WHERE ownerGaii = ? AND key = ?').run(at(2 * HOUR), alice, 'expired');
    else await db.updateTable('Memory').set({ ttlHours: 1, createdAt: new Date(Date.now() - 2 * HOUR) }).where('ownerGaii', '=', alice).where('key', '=', 'expired').execute();
    expect(await s.getMemory(alice, 'binned')).toBeNull();
    await removeLeftVersionsOnce(s, node());
    for (const key of keys) expect(await versions(s, alice, key), key).toEqual([1, 2]);
    await s.restoreMemory(alice, 'binned');
    expect((await s.getMemory(alice, 'binned'))!.value).toBe('old3');
  });

  it('another person\'s record of the same key keeps nothing of alice, and loses nothing itself', async () => {
    const s = storageOf(which);
    const alice = someone('alice'), bob = someone('bob');
    await left(s, alice, 'diary');
    await three(s, bob, 'diary');
    await removeLeftVersionsOnce(s, node());
    expect(await versions(s, alice, 'diary')).toEqual([]);
    expect(await versions(s, bob, 'diary')).toEqual([1, 2]);
  });

  it('a record that moved to another holder has its versions there, and they stay', async () => {
    const s = storageOf(which);
    const alice = someone('alice'), choir = `organism:${randomUUID()}`;
    await three(s, alice, 'plan');
    expect(await s.reassignMemoryOwner(alice, choir, ['plan'])).toEqual(['plan']);
    expect(await versions(s, alice, 'plan'), 'nothing stays under the former holder').toEqual([]);
    await removeLeftVersionsOnce(s, node());
    expect(await versions(s, choir, 'plan')).toEqual([1, 2]);
  });

  it('a record made between the read and the delete keeps its versions', async () => {
    const s = storageOf(which);
    const alice = someone('alice');
    await left(s, alice, 'late');
    await left(s, alice, 'late.gone');
    const real = s.deleteVersionsWithoutRecord.bind(s);
    s.deleteVersionsWithoutRecord = async keys => {
      if (keys.some(k => k.ownerGaii === alice)) await s.createMemoryIfAbsent(rec(alice, 'late', 'made meanwhile'));
      return real(keys);
    };
    try { await removeLeftVersionsOnce(s, node()); } finally { s.deleteVersionsWithoutRecord = real; }
    expect(await versions(s, alice, 'late'), 'its record is there again').toEqual([1, 2]);
    expect(await versions(s, alice, 'late.gone')).toEqual([]);
  });

  it('the read goes on from the last key, and answers only keys without a record', async () => {
    const s = storageOf(which);
    // A holder that sorts after every other one on both databases, so the pages below are its own.
    const zoe = `zzzz${randomUUID().slice(0, 8)}@node`;
    for (const key of ['a', 'b', 'c', 'd']) await left(s, zoe, key);
    await s.setMemory(rec(zoe, 'b', 'here again'));
    const seen: string[] = [];
    for (let after = { ownerGaii: zoe, key: '' }; ;) {
      const page = await s.listVersionKeysWithoutRecord({ after, limit: 2 });
      seen.push(...page.keys.filter(k => k.ownerGaii === zoe).map(k => k.key));
      if (!page.next) break;
      after = page.next;
    }
    expect(seen).toEqual(['a', 'c', 'd']);
  });
});

describe.each(names)('a layout can be put back without its record, so its versions stay: %s', which => {
  it('the layout of a page of the node', async () => {
    const s = storageOf(which);
    const alice = someone('alice');
    const svc = new SurfaceLayoutService({ ...node(), commerceEnabled: true }, s);
    const layout = (note: string) => ({ v: 1 as const, blocks: [{ id: 'common.band', key: 'band' }], meta: { note } });
    await svc.write('home-onboarding', layout('first'), alice, 'admin');
    await svc.write('home-onboarding', layout('second'), alice, 'admin');
    const before = (await svc.versions('home-onboarding')).map(v => v.version);
    await svc.remove('home-onboarding', alice);
    await dropRow(s, SITE_OWNER_GAII, layoutKey('home-onboarding'));
    // Keys of the same beginning that no layout has: one under the node's pages, one of alice's own.
    const other = `${layoutKey('home-onboarding')}.${randomUUID().slice(0, 8)}`;
    await left(s, SITE_OWNER_GAII, other);
    await left(s, alice, layoutKey('home-onboarding'));

    await removeLeftVersionsOnce(s, node());
    expect(before.length).toBeGreaterThan(0);
    expect((await svc.versions('home-onboarding')).map(v => v.version)).toEqual(before);
    expect(await versions(s, SITE_OWNER_GAII, other)).toEqual([]);
    expect(await versions(s, alice, layoutKey('home-onboarding'))).toEqual([]);
    const back = await svc.restore('home-onboarding', before[before.length - 1], alice);
    expect(back.source).toBe('stored');
    expect(back.layout.blocks).toHaveLength(1);
    expect((await svc.resolve('home-onboarding')).source).toBe('stored');
  });

  it('the layout of an app', async () => {
    const s = storageOf(which);
    const config = node();
    const name = `alice${randomUUID().slice(0, 8)}`, alice = `${name}@${config.nodeId}`, filename = 'choir.html';
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at() });
    await s.createApp({
      ownerGaii: alice, ownerName: name, filename, versionNumber: 1,
      manifest: { name: 'Choir', description: 'd', version: '1', category: 'tool', tags: [], authorDisplay: name, usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: at(),
    } as never);
    const svc = new AppUiService(s, config);
    const layout = (title: string) => ({ v: 1, blocks: [{ id: 'top', component: 'hero', props: { title } }] });
    await svc.write(alice, filename, layout('First'));
    await svc.write(alice, filename, layout('Second'));
    await svc.remove(alice, filename);
    await dropRow(s, alice, mosaicKey(filename));
    // A key of the same beginning that no app file can have.
    await left(s, alice, mosaicKey('my own/notes'));

    await removeLeftVersionsOnce(s, node());
    expect((await svc.read(alice, filename)).layout, 'the layout is still removed').toBeNull();
    expect((await svc.versions(alice, filename)).map(v => v.version)).toEqual([1]);
    expect(await versions(s, alice, mosaicKey('my own/notes'))).toEqual([]);
    await svc.restore(alice, filename, 1);
    expect((await svc.read(alice, filename)).layout!.blocks[0]).toMatchObject({ props: { title: 'First' } });
  });
});

describe.each(names)('once per node: %s', which => {
  it('a second start does nothing, and of two that start together one does the work', async () => {
    const s = storageOf(which);
    const config = node(), alice = someone('alice');
    await left(s, alice, 'one');
    const both = await Promise.all([removeLeftVersionsOnce(s, config), removeLeftVersionsOnce(s, config)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await versions(s, alice, 'one')).toEqual([]);
    expect((await s.getMemory(`system@${config.nodeId}`, LEFT_VERSIONS_KEY))!.value).toMatchObject({ state: 'done' });
    await left(s, alice, 'two');
    expect(await removeLeftVersionsOnce(s, config)).toBeNull();
    expect(await versions(s, alice, 'two'), 'the step has run').toEqual([1, 2]);
    // Nothing of this file's own stays for the other files.
    await s.deleteVersionsWithoutRecord([{ ownerGaii: alice, key: 'two' }]);
  });

  it('a failure stops no start and leaves the work for the next one', async () => {
    const s = storageOf(which);
    const config = node(), alice = someone('alice');
    await left(s, alice, 'one');
    const real = s.deleteVersionsWithoutRecord.bind(s);
    s.deleteVersionsWithoutRecord = vi.fn(async () => { throw new Error('the database is away'); });
    try { expect(await removeLeftVersionsOnce(s, config)).toBeNull(); } finally { s.deleteVersionsWithoutRecord = real; }
    expect(await versions(s, alice, 'one')).toEqual([1, 2]);
    expect(await removeLeftVersionsOnce(s, config)).not.toBeNull();
    expect(await versions(s, alice, 'one')).toEqual([]);
  });
});
