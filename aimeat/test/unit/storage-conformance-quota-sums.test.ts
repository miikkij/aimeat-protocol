/**
 * @file test/unit/storage-conformance-quota-sums.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sums a storage quota reads, on both providers (security review portion 30; Jouni,
 *   2026-12-22). A write past a quota is refused, so what counts must be what the holder can make room
 *   in: a deleted record keeps its bytes in the kept total until the purge, binnedMemoryBytes names
 *   them, and an app space's sum leaves a deleted key out. memoryTotalsOver and fileTotalsOver answer
 *   the operator's question "who is over the limit", the fullest first.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-quota-sums.test.ts
 * @version-history
 *   2026-12-27 — rewriteBinnedMemory (security review portion 80).
 *   2026-12-22 — listBinnedMemory and purgeBinnedMemory (security review portion 34).
 *   2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { sameJson } from '../helpers/same-json.js';

const SQLITE_PATH = `./test/.conformance-quota-sums-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

const provs: { name: string; storage: Storage }[] = [];
const RUN = randomUUID().slice(0, 8);
const AT = '2026-12-22T10:00:00.000Z';

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

async function onEach<T>(fn: (s: Storage, p: string) => Promise<T>): Promise<T> {
  const out: T[] = [];
  for (const { name, storage } of provs) out.push(await fn(storage, `${RUN}${name.slice(0, 2)}`));
  for (const v of out.slice(1)) expect(v).toEqual(out[0]);
  return out[0]!;
}

const put = (s: Storage, owner: string, key: string, size: number, archived = false) => s.setMemory({
  key, ownerGaii: owner, value: { x: 'y'.repeat(size) }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
  ...(archived ? { archived: true, archivedAt: AT } : {}),
} as never);

const file = (s: Storage, owner: string, key: string, size: number, blobRef?: string) => s.createStorageFile({
  key, ownerGaii: owner, visibility: 'private', mimeType: 'text/plain', size, data: Buffer.alloc(blobRef ? 0 : size, 97), tags: [], createdAt: AT,
  ...(blobRef ? { blobRef } : {}),
} as never);

describe('the sums a quota reads, on both providers', () => {
  it('binnedMemoryBytes is what the kept total counts of deleted records, an archived one included', async () => {
    const r = await onEach(async (s, p) => {
      const [full, plain] = [`alice${p}@n`, `bob${p}@n`];
      await put(s, plain, 'keep', 100);
      await put(s, full, 'keep', 100);
      const none = await s.binnedMemoryBytes(full);
      await put(s, full, 'gone', 5000);
      await put(s, full, 'old', 3000, true);
      await s.deleteMemory(full, 'gone');
      await s.deleteMemory(full, 'old');
      const kept = (await s.getMemoryTotals(plain)).bytes;
      const left = (await s.getMemoryTotals(full)).bytes - await s.binnedMemoryBytes(full);
      await s.purgeDeletedMemory('2099-01-01T00:00:00.000Z');
      return { none, same: left === kept, afterPurge: await s.binnedMemoryBytes(full), nobody: await s.binnedMemoryBytes(`nobody${p}@n`) };
    });
    expect(r).toEqual({ none: 0, same: true, afterPurge: 0, nobody: 0 });
  });

  it('listBinnedMemory reads the oldest delete first, and purgeBinnedMemory ends only what is in the bin, with its history', async () => {
    const r = await onEach(async (s, p) => {
      const who = `alice${p}@n`;
      for (const key of ['a.one', 'b.two', 'a.three', 'live']) await put(s, who, key, 100);
      await s.setMemory({ ...(await s.getMemory(who, 'a.one'))!, trackable: true, value: { x: 'z' }, version: 2 } as never);
      await s.setMemory({ ...(await s.getMemory(who, 'a.one'))!, trackable: true, value: { x: 'zz' }, version: 3 } as never);
      const pause = () => new Promise(resolve => { setTimeout(resolve, 5); });
      for (const key of ['b.two', 'a.one', 'a.three']) { await s.deleteMemory(who, key); await pause(); }
      const names = (rows: { key: string }[]) => rows.map(x => x.key);
      const all = await s.listBinnedMemory(who, { limit: 10 });
      const counted = all.reduce((sum, x) => sum + x.byteSize, 0) === await s.binnedMemoryBytes(who);
      const before = { all: names(all), two: names(await s.listBinnedMemory(who, { limit: 2 })), skipped: names(await s.listBinnedMemory(who, { limit: 1, skip: 1 })), prefix: names(await s.listBinnedMemory(who, { limit: 10, prefix: 'a.' })) };
      await s.restoreMemory(who, 'a.three');
      const gone = await s.purgeBinnedMemory(who, ['a.one', 'a.three', 'live', 'never']);
      return {
        ...before, counted, created: all.every(x => x.createdAt === AT && x.deletedAt > AT), gone,
        left: names(await s.listBinnedMemory(who, { limit: 10 })), live: [!!(await s.getMemory(who, 'a.three')), !!(await s.getMemory(who, 'live'))],
        history: (await s.listMemoryHistory(who, 'a.one')).length, none: await s.purgeBinnedMemory(who, []),
      };
    });
    expect(r).toEqual({
      all: ['b.two', 'a.one', 'a.three'], two: ['b.two', 'a.one'], skipped: ['a.one'], prefix: ['a.one', 'a.three'], counted: true, created: true,
      gone: 1, left: ['b.two'], live: [true, true], history: 0, none: 0,
    });
  });

  it('rewriteBinnedMemory changes the value of a record that stays in the bin, on the version that was read', async () => {
    const r = await onEach(async (s, p) => {
      const who = `frank${p}@n`;
      await put(s, who, 'gone', 100); await put(s, who, 'live', 100);
      await s.deleteMemory(who, 'gone', who);
      const was = (await s.listDeletedMemory(who))[0]!;
      const next = { ...was, value: { x: `harbour${p}` }, tags: ['kept'] };
      const wrong = await s.rewriteBinnedMemory({ ...next, version: was.version + 1 });
      const done = await s.rewriteBinnedMemory(next);
      const again = await s.rewriteBinnedMemory(next);
      const live = await s.rewriteBinnedMemory({ ...(await s.getMemory(who, 'live'))!, value: { x: 'z' } });
      const now = (await s.listDeletedMemory(who))[0]!;
      const same = sameJson({ ...now, value: 0, tags: 0, version: 0 }, { ...was, value: 0, tags: 0, version: 0 });
      const bytes = await s.binnedMemoryBytes(who) === Buffer.byteLength(JSON.stringify(next.value));
      const inBin = (await s.searchText(`harbour${p}`, { ownerGaiis: [who] })).length;
      await s.restoreMemory(who, 'gone');
      return {
        wrong, done, again, live, same, bytes, inBin, version: now.version, tags: now.tags, stored: sameJson(now.value, next.value),
        found: (await s.searchText(`harbour${p}`, { ownerGaiis: [who] })).map(h => h.record.key), untouched: JSON.stringify((await s.getMemory(who, 'live'))!.value).length,
      };
    });
    expect(r).toEqual({ wrong: false, done: true, again: false, live: false, same: true, bytes: true, inBin: 0, version: 2, tags: ['kept'], stored: true, found: ['gone'], untouched: 108 });
  });

  it('memoryTotalsOver and fileTotalsOver name who holds more, the fullest first, with a limit', async () => {
    const r = await onEach(async (s, p) => {
      const who = (n: string) => `${n}${p}@n`;
      const ours = (rows: { ownerGaii: string }[]) => rows.map(x => x.ownerGaii).filter(o => o.endsWith(`${p}@n`)).map(o => o.replace(`${p}@n`, ''));
      await put(s, who('carol'), 'a', 40_000); await put(s, who('carol'), 'b', 40_000);
      await put(s, who('dave'), 'a', 60_000);
      await put(s, who('erin'), 'a', 1000);
      await file(s, who('carol'), 'f1', 30_000); await file(s, who('carol'), 'f2', 30_000);
      await file(s, who('dave'), 'f', 90_000);
      await file(s, who('erin'), 'f', 50_000);
      // A file in the storage its owner connected takes no room on the node.
      await file(s, who('erin'), 'mine', 500_000, `owner:${who('erin')}/mine`);
      const memory = await s.memoryTotalsOver(50_000, 500);
      const files = await s.fileTotalsOver(50_000, 500);
      return {
        memory: ours(memory), files: ours(files),
        fileBytes: files.filter(f => f.ownerGaii === who('carol')).map(f => f.bytes),
        numbers: [...memory, ...files].every(x => typeof x.bytes === 'number'),
        one: [(await s.memoryTotalsOver(0, 1)).length, (await s.fileTotalsOver(0, 1)).length],
        none: ours(await s.memoryTotalsOver(1_000_000_000, 500)),
      };
    });
    expect(r).toEqual({ memory: ['carol', 'dave'], files: ['dave', 'carol'], fileBytes: [60_000], numbers: true, one: [1, 1], none: [] });
  });

  it('a deleted key of an app space takes no room, in the app\'s sum and in its owner\'s', async () => {
    const r = await onEach(async (s, p) => {
      const appId = `app_01a0${p.slice(0, 4)}-0000-7000-8000-${`${p}q`.padEnd(12, '0').slice(-12)}`;
      await s.ensureAppIdentity({ appId, ownerGhii: `alice${p}@n`, ownerName: `alice${p}`, filename: 'game.html', createdAt: AT });
      await put(s, `app:${appId}`, 'appspace.one', 200);
      const bytes = async () => [(await s.appSpaceTotalsFor([appId]))[0]?.keyBytes, (await s.sumAppSpaceUsageOfOwner(`alice${p}@n`)).bytes];
      const before = await bytes();
      await put(s, `app:${appId}`, 'appspace.two', 4000);
      const both = await bytes();
      await s.deleteMemory(`app:${appId}`, 'appspace.two');
      expect(await bytes()).toEqual(before);
      return { grew: both[0]! > before[0]! + 4000 && both[1]! > before[1]! + 4000 };
    });
    expect(r).toEqual({ grew: true });
  });
});
