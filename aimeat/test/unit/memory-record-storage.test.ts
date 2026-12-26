/**
 * @file test/unit/memory-record-storage.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the storage of memory records holds to, on every provider (security review portion
 *   59): each write has a version of its own, a create over a deleted or expired record starts a new
 *   one with a history of its own, a hard delete and an expiry take the kept versions with the row, a
 *   record written over a deleted, archived one is not archived, and a listing read page by page gives
 *   each record once while others change. SQLite always, PostgreSQL when DATABASE_URL is set; the
 *   cases with two writers at the same moment are proven on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-record-storage.test.ts
 * @version-history
 *   2026-12-26 — bulkDeleteMemory with the version that was read (security review portion 77).
 *   v1.0.0 — 2026-12-25 — Initial (F-3002f45591, F-a49a7a1ec5, F-84321fcdfc, F-dcd75c545e, F-20a94978d1,
 *     F-410155ff1f, F-bc9dc1a667, and the coherence review's C2 and C8).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, holdFirst, settledOrWaiting, type TestStorage } from './erasure-test-kit.js';
import { listAllMemoryPages } from '../../src/storage/memory-pages.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('memory-record-storage');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const postgres = names.filter(n => n !== 'sqlite');

const HOUR = 3_600_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const someone = (name = 'alice'): string => `${name}${randomUUID().slice(0, 8)}@node`;
const rec = (ownerGaii: string, key: string, value: unknown, more: Partial<MemoryRecord> = {}): MemoryRecord => ({
  key, ownerGaii, value, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: ago(0), updatedAt: ago(0), ...more,
});
/** A record two hours old that was given one hour to live. */
const expired = (ownerGaii: string, key: string, value: unknown, more: Partial<MemoryRecord> = {}): MemoryRecord =>
  rec(ownerGaii, key, value, { ttlHours: 1, createdAt: ago(2 * HOUR), updatedAt: ago(2 * HOUR), ...more });
const versions = async (s: TestStorage, owner: string, key: string): Promise<Array<[number, unknown]>> =>
  (await s.listMemoryHistory(owner, key)).map((h): [number, unknown] => [h.version, h.value]).sort((a, b) => a[0] - b[0]);
/** Three values of a key that keeps its history: the record is at version 3, versions 1 and 2 are kept. */
const three = async (s: TestStorage, owner: string, key: string, make: typeof rec = rec): Promise<void> => {
  for (const n of [1, 2, 3]) await s.setMemory(make(owner, key, `old${n}`, { trackable: true }));
};

describe.each(postgres)('two writers at the same moment: %s', which => {
  it('a write that another one overtook has a version of its own, and a versioned writer is refused', async () => {
    const s = storageOf(which);
    const owner = someone();
    await s.setMemory(rec(owner, 'note', 'first'));
    const held = holdFirst(s, '_rawMemory' as never, 'after');
    const slow = s.setMemory(rec(owner, 'note', 'slow'));
    await held.began;
    expect((await s.setMemory(rec(owner, 'note', 'quick'))).version).toBe(2);
    const read = (await s.getMemory(owner, 'note'))!;
    held.release();
    const stored = await slow;
    held.restore();
    expect(stored.version).toBe(3);
    expect(await s.setMemoryIfVersion(rec(owner, 'note', 'patched'), read.version), 'it read version 2').toBeNull();
    expect(await s.getMemory(owner, 'note')).toMatchObject({ value: 'slow', version: 3 });
  });

  it('a record removed between the read and the write is stored again, not only reported', async () => {
    const s = storageOf(which);
    const owner = someone();
    for (const more of [{}, { trackable: true }]) {
      await s.setMemory(rec(owner, 'note', 'first', more));
      const held = holdFirst(s, '_rawMemory' as never, 'after');
      const slow = s.setMemory(rec(owner, 'note', 'slow', more));
      await held.began;
      await s.bulkDeleteMemory([{ ownerGaii: owner, key: 'note' }]);
      held.release();
      const stored = await slow;
      held.restore();
      expect(await s.getMemory(owner, 'note')).toMatchObject({ value: 'slow', version: stored.version });
      await s.bulkDeleteMemory([{ ownerGaii: owner, key: 'note' }]);
    }
  });

  it('two first writes of a key that keeps its history: the first value is in the history', async () => {
    const s = storageOf(which);
    const owner = someone();
    const held = holdFirst(s, '_rawMemory' as never, 'after');
    const slow = s.setMemory(rec(owner, 'context.garden', 'second', { trackable: true }));
    await held.began;
    await s.setMemory(rec(owner, 'context.garden', 'first', { trackable: true }));
    held.release();
    expect((await slow).version).toBe(2);
    held.restore();
    expect(await s.getMemory(owner, 'context.garden')).toMatchObject({ value: 'second', version: 2 });
    expect(await versions(s, owner, 'context.garden')).toEqual([[1, 'first']]);
  });

  it('a stored empty group counts as none: the record can still be written', async () => {
    const s = storageOf(which);
    const owner = someone();
    await s.setMemory(rec(owner, 'note', 'first', { visibility: 'group' }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (s as any).db.updateTable('Memory').set({ groupId: '' }).where('ownerGaii', '=', owner).execute();
    expect((await s.setMemory(rec(owner, 'note', 'second', { visibility: 'group' }))).version).toBe(2);
    expect(await s.getMemory(owner, 'note')).toMatchObject({ value: 'second', version: 2 });
  });

  it('twenty writers of one record have twenty versions', async () => {
    const s = storageOf(which);
    const owner = someone();
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => s.setMemory(rec(owner, 'note', i))));
    expect(all.map(r => r.version).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect((await s.getMemory(owner, 'note'))!.version).toBe(20);
  });

  it('a bulk write stores a record that another writer inserted after its read', async () => {
    const s = storageOf(which);
    const owner = someone();
    let release!: () => void;
    const released = new Promise<void>(r => { release = r; });
    let wrote!: () => void;
    const written = new Promise<void>(r => { wrote = r; });
    const first = s.transaction(async () => { await s.setMemory(rec(owner, 'task.latest', 'first')); wrote(); await released; });
    await written;
    const bulk = s.bulkSetMemory([rec(owner, 'task.latest', 'second'), rec(owner, 'other.latest', 'other')]);
    await settledOrWaiting(bulk);
    release();
    await first;
    const answered = await bulk;
    expect(await s.getMemory(owner, 'task.latest')).toMatchObject({ value: 'second', version: 2 });
    expect(answered.map(r => [r.key, r.version])).toEqual([['task.latest', 2], ['other.latest', 1]]);
  });

  it('a hard delete takes the version that a write kept while the delete waited for it', async () => {
    const s = storageOf(which);
    const owner = someone();
    await s.setMemory(rec(owner, 'context.garden', 'first', { trackable: true }));
    let release!: () => void;
    const released = new Promise<void>(r => { release = r; });
    let wrote!: () => void;
    const written = new Promise<void>(r => { wrote = r; });
    const write = s.transaction(async () => { await s.setMemory(rec(owner, 'context.garden', 'second')); wrote(); await released; });
    await written;
    const removing = s.deleteMemorySubtree(owner, 'context.garden');
    await settledOrWaiting(removing);
    release();
    await write;
    expect(await removing).toBe(1);
    expect(await versions(s, owner, 'context.garden')).toEqual([]);
  });

  it('two creates over a deleted record: one makes it, the other is told', async () => {
    const s = storageOf(which);
    const owner = someone();
    await three(s, owner, 'context.garden');
    await s.deleteMemory(owner, 'context.garden');
    const both = await Promise.all(['a', 'b'].map(v => s.createMemoryIfAbsent(rec(owner, 'context.garden', v, { trackable: true }))));
    expect(both.filter(Boolean)).toHaveLength(1);
    expect((await s.getMemory(owner, 'context.garden'))!.value).toBe(both.find(Boolean)!.value);
  });
});

describe.each(names)('memory records: %s', which => {
  it('a create over a deleted record starts a new one, and each later version of it is kept', async () => {
    const s = storageOf(which);
    const owner = someone();
    await three(s, owner, 'context.garden');
    await s.deleteMemory(owner, 'context.garden');
    expect((await s.createMemoryIfAbsent(rec(owner, 'context.garden', 'new1', { trackable: true })))!.version).toBe(1);
    for (const v of ['new2', 'new3', 'new4']) await s.setMemory(rec(owner, 'context.garden', v));
    expect(await s.getMemory(owner, 'context.garden')).toMatchObject({ value: 'new4', version: 4 });
    expect(await versions(s, owner, 'context.garden')).toEqual([[1, 'new1'], [2, 'new2'], [3, 'new3']]);
  });

  it('use kept: a deleted record comes back from the bin with its history, and a live one refuses a create', async () => {
    const s = storageOf(which);
    const owner = someone();
    await three(s, owner, 'context.garden');
    await s.deleteMemory(owner, 'context.garden');
    expect(await s.restoreMemory(owner, 'context.garden')).toBe(true);
    expect(await s.createMemoryIfAbsent(rec(owner, 'context.garden', 'other'))).toBeNull();
    expect(await s.getMemory(owner, 'context.garden')).toMatchObject({ value: 'old3', version: 3 });
    expect(await versions(s, owner, 'context.garden')).toEqual([[1, 'old1'], [2, 'old2']]);
  });

  it('a create and a plain write over an expired record both start a new one', async () => {
    const s = storageOf(which);
    const owner = someone();
    for (const write of ['createMemoryIfAbsent', 'setMemory'] as const) {
      await three(s, owner, 'context.garden', expired);
      const made = await s[write](rec(owner, 'context.garden', 'new', { trackable: true }));
      expect(made, write).toMatchObject({ version: 1 });
      expect(await s.getMemory(owner, 'context.garden'), write).toMatchObject({ value: 'new', version: 1, ttlHours: null });
      expect(await versions(s, owner, 'context.garden'), write).toEqual([]);
      await s.bulkDeleteMemory([{ ownerGaii: owner, key: 'context.garden' }]);
    }
  });

  const removals: Array<[string, (s: TestStorage, owner: string, root: string) => Promise<unknown>]> = [
    ['bulkDeleteMemory', (s, ownerGaii, root) => s.bulkDeleteMemory([{ ownerGaii, key: `${root}.gone` }])],
    ['deleteMemorySubtree', (s, owner, root) => s.deleteMemorySubtree(owner, `${root}.gone`)],
    ['deleteMemorySubtree up to a time', (s, owner, root) => s.deleteMemorySubtree(owner, `${root}.gone`, ago(-HOUR))],
    ['deleteMemoryByPrefix', (s, _owner, root) => s.deleteMemoryByPrefix(`${root}.g`)],
  ];
  it.each(removals)('%s takes the kept versions of the record, and no others', async (_name, remove) => {
    const s = storageOf(which);
    const owner = someone();
    const root = `context.${randomUUID().slice(0, 8)}`;
    await three(s, owner, `${root}.gone`);
    await three(s, owner, `${root}.stays`);
    expect(await remove(s, owner, root)).toBe(1);
    expect(await versions(s, owner, `${root}.gone`)).toEqual([]);
    expect(await versions(s, owner, `${root}.stays`)).toHaveLength(2);
    // Written again, the key has a history of its own.
    await s.setMemory(rec(owner, `${root}.gone`, 'new1', { trackable: true }));
    await s.setMemory(rec(owner, `${root}.gone`, 'new2'));
    expect(await versions(s, owner, `${root}.gone`)).toEqual([[1, 'new1']]);
  });

  it('a bulk delete that names the version it read leaves a record written since, live or in the bin', async () => {
    const s = storageOf(which);
    const owner = someone();
    for (const key of ['context.same', 'context.written', 'context.binned', 'context.back']) await three(s, owner, key);
    for (const key of ['context.binned', 'context.back']) await s.deleteMemory(owner, key);
    const read = [...await s.listMemory(owner), ...await s.listDeletedMemory(owner)].map(r => ({ ownerGaii: owner, key: r.key, version: r.version }));
    expect(read).toHaveLength(4);
    for (const key of ['context.written', 'context.back']) await s.setMemory(rec(owner, key, 'new', { trackable: true }));
    expect(await s.bulkDeleteMemory(read)).toBe(2);
    expect((await s.listMemory(owner)).map(r => [r.key, r.value]).sort()).toEqual([['context.back', 'new'], ['context.written', 'new']]);
    expect(await s.listDeletedMemory(owner)).toEqual([]);
    expect(await versions(s, owner, 'context.same')).toEqual([]);
    expect((await versions(s, owner, 'context.written')).length, 'its history stays with it').toBeGreaterThan(0);
  });

  it('deleteAllMemory takes the kept versions, and up to a time only those of the rows it removes', async () => {
    const s = storageOf(which);
    const owner = someone();
    await three(s, owner, 'context.old', (o, k, v, m) => rec(o, k, v, { ...m, updatedAt: ago(HOUR) }));
    await three(s, owner, 'context.new');
    expect(await s.deleteAllMemory(owner, ago(HOUR / 2))).toBe(1);
    expect(await versions(s, owner, 'context.old')).toEqual([]);
    expect(await versions(s, owner, 'context.new')).toHaveLength(2);
    expect(await s.deleteAllMemory(owner)).toBe(1);
    expect(await versions(s, owner, 'context.new')).toEqual([]);
  });

  it('the expiry takes the kept versions: the sweep, and a read that finds the record expired', async () => {
    const s = storageOf(which);
    const owner = someone();
    await three(s, owner, 'context.swept', expired);
    await three(s, owner, 'context.stays');
    await s.deleteExpiredMemory(ago(0));
    expect(await versions(s, owner, 'context.swept')).toEqual([]);
    expect(await versions(s, owner, 'context.stays')).toHaveLength(2);
    const reads: Array<() => Promise<unknown>> = [
      () => s.getMemory(owner, 'context.read'), () => s.getMemoryByKeys(owner, ['context.read']),
      () => s.listMemory(owner), () => s.listMemoryMeta(owner), () => s.listMemoryForOwners([owner]),
      () => s.listMemoryMetaForOwners([owner]), () => s.getMemoryForOwners([owner], 'context.read'),
      () => s.searchText('readable', { ownerGaiis: [owner] }),
    ];
    for (const read of reads) {
      await three(s, owner, 'context.read', (o, k, v, m) => expired(o, k, `readable ${String(v)}`, m));
      await read();
      if (which !== 'sqlite') await s.deleteExpiredMemory(ago(0)); // PostgreSQL deletes in the sweep only
      expect(await versions(s, owner, 'context.read'), read.toString()).toEqual([]);
    }
  });

  it('a record written over a deleted, archived one is not archived', async () => {
    const s = storageOf(which);
    const archive = (key: string) => s.archiveMemoryByKey(key, { archivedRoot: `rec:${key}`, archivedBy: 'alice', archivedAt: ago(0), match: 'exact' });
    const writes: Array<[string, (owner: string, key: string) => Promise<unknown>]> = [
      ['setMemory', (o, k) => s.setMemory(rec(o, k, 'new'))],
      ['createMemoryIfAbsent', (o, k) => s.createMemoryIfAbsent(rec(o, k, 'new'))],
      ['restoreMemory with unarchive, then setMemory', async (o, k) => {
        expect(await s.restoreMemory(o, k, undefined, { unarchive: true })).toBe(true);
        await s.setMemory(rec(o, k, 'new'));
      }],
    ];
    for (const [name, write] of writes) {
      const owner = someone();
      const key = `task.${randomUUID()}`;
      await s.setMemory(rec(owner, key, 'old'));
      await archive(key);
      await s.deleteMemory(owner, key);
      await write(owner, key);
      expect((await s.getMemory(owner, key))!.archived ?? false, name).toBe(false);
      expect((await s.listMemory(owner)).map(r => [r.key, r.value]), name).toEqual([[key, 'new']]);
      expect((await s.getMemoryTotals(owner)), name).toEqual({ keys: 1, bytes: 5 });
      expect(await s.unarchiveMemoryByRoot(`rec:${key}`), `${name}: no archive mark is left`).toBe(0);
    }
  });

  it('use kept: a live archived record stays archived under a write, and comes back archived from the bin', async () => {
    const s = storageOf(which);
    const owner = someone();
    const key = `task.${randomUUID()}`;
    await s.setMemory(rec(owner, key, 'old'));
    await s.archiveMemoryByKey(key, { archivedRoot: `rec:${key}`, archivedBy: owner, archivedAt: ago(0), match: 'exact' });
    await s.setMemory(rec(owner, key, 'status change'));
    expect(await s.getMemory(owner, key)).toMatchObject({ archived: true, archivedRoot: `rec:${key}`, archivedBy: owner });
    await s.deleteMemory(owner, key);
    expect(await s.restoreMemory(owner, key)).toBe(true);
    expect(await s.getMemory(owner, key)).toMatchObject({ archived: true, archivedRoot: `rec:${key}`, value: 'status change' });
  });

  it('a key named twice in one bulk write ends at its last value', async () => {
    const s = storageOf(which);
    const owner = someone();
    await s.bulkSetMemory([rec(owner, 'note', 'one'), rec(owner, 'note', 'two')]);
    expect(await s.getMemory(owner, 'note')).toMatchObject({ value: 'two', version: 2 });
  });

  it('the bin read page by page gives each record once, in one order', async () => {
    const s = storageOf(which);
    const prefix = `bin.${randomUUID().slice(0, 8)}.`;
    const [a, b] = [`a-${someone()}`, `b-${someone()}`];
    const refs = [b, a].flatMap(ownerGaii => [5, 3, 1, 4, 2].map(n => ({ ownerGaii, key: `${prefix}${n}` })));
    await s.bulkSetMemory(refs.map(r => rec(r.ownerGaii, r.key, 'x')));
    await s.bulkBinMemory(refs);
    const read: string[] = [];
    for (let offset = 0; offset < 10; offset += 3) {
      read.push(...(await s.listAllDeletedMemory({ prefix, limit: 3, offset })).items.map(r => `${r.ownerGaii} ${r.key}`));
    }
    expect(read).toEqual([a, b].flatMap(o => [1, 2, 3, 4, 5].map(n => `${o} ${prefix}${n}`)));
  });

  it('listAllMemoryPages gives each record once while others are deleted and written', async () => {
    const s = storageOf(which);
    const prefix = `pages.${randomUUID().slice(0, 8)}.`;
    const [a, b] = [`a-${someone()}`, `b-${someone()}`];
    const keys = ['a', 'B', 'c', 'D-1', 'd_1', 'e.e', 'f'].map(k => `${prefix}${k}`);
    await s.bulkSetMemory([a, b].flatMap(o => keys.map(k => rec(o, k, 'x'))));
    const whole = (await s.listAllMemory({ prefix })).items.map(r => `${r.key} ${r.ownerGaii}`);
    expect(whole).toHaveLength(14);
    const paged = async (): Promise<string[]> => (await listAllMemoryPages(s, { prefix }, 3)).items.map(r => `${r.key} ${r.ownerGaii}`);
    expect(await paged(), 'the order is the one listAllMemory gives').toEqual(whole);

    // The first record goes after the first page was read: every other one is still read.
    const list = s.listAllMemory.bind(s);
    const afterFirstPage = async (change: () => Promise<unknown>): Promise<string[]> => {
      let pages = 0;
      s.listAllMemory = async opts => { const page = await list(opts); if (pages++ === 0) await change(); return page; };
      try { return await paged(); } finally { delete (s as { listAllMemory?: unknown }).listAllMemory; }
    };
    const [key, ownerGaii] = whole[0].split(' ');
    expect(await afterFirstPage(() => s.bulkDeleteMemory([{ ownerGaii, key }]))).toEqual(whole);
    // A record written before the place that was read adds no second copy of another.
    expect(await afterFirstPage(() => s.setMemory(rec(ownerGaii, key, 'again')))).toEqual(whole.slice(1));
  });
});
