/**
 * @file test/unit/storage-conformance-app-space-stats.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppSpaceStatsRepository (storage/types/app-space-stats.ts) on both providers: the keys of
 *   one space owner grouped by their first segment after the prefix, the files by their first folder,
 *   another owner's keys and keys outside the prefix left out; the totals of many apps, an empty app
 *   left out; the identities of many owners in one read; the last read and write, a read clearing the
 *   unused mark; the spaces unread since a moment, in id order and without the marked ones. Each case
 *   runs on every configured provider and, where both run, requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-app-space-stats.test.ts
 * @version-history
 *   2026-12-29 — sumBinnedAppSpaces and listBinnedAppSpaces (security review portion 92, N-1).
 *   2026-12-22 — lockAppSpaceWrites holds two writes of one scope apart (security review portion 30).
 *   2026-12-09 — The totals and sumAppSpaceUsageOfOwner count only the keys under `appspace.` and the
 *     files under `appspace/`: a key and a file outside them, `_` included, count nowhere (app space phase 5).
 *   2026-12-08 — Initial (app space phase 4).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-app-space-stats-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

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

async function onEach<T>(fn: (s: Storage, p: string) => Promise<T>): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  for (const { name, storage } of provs) out[name] = await fn(storage, `${RUN}${name.slice(0, 2)}`);
  return out;
}

function same<T>(results: Record<string, T>): T {
  const values = Object.values(results);
  for (const v of values.slice(1)) expect(v).toEqual(values[0]);
  return values[0]!;
}

const idOf = (p: string, n: string) => `app_01a0${p.padEnd(4, '0').slice(0, 4)}-0000-7000-8000-${(p + n).padEnd(12, '0').slice(-12)}`;

async function key(s: Storage, owner: string, k: string, size: number, at: string) {
  await s.setMemory({ key: k, ownerGaii: owner, value: { x: 'y'.repeat(size) }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
}

async function file(s: Storage, owner: string, k: string, size: number, at: string) {
  await s.createStorageFile({ key: k, ownerGaii: owner, visibility: 'private', mimeType: 'text/plain', size, data: Buffer.alloc(size, 97), tags: [], createdAt: at } as never);
}

describe('AppSpaceStatsRepository on both providers', () => {
  it('groups the keys by first segment and the files by first folder, and sums many apps', async () => {
    const r = await onEach(async (s, p) => {
      const appId = idOf(p, 'a');
      const empty = idOf(p, 'e');
      const owner = `app:${appId}`;
      for (const [id, f] of [[appId, 'game.html'], [empty, 'none.html']] as const) {
        await s.ensureAppIdentity({ appId: id, ownerGhii: `alice${p}@n`, ownerName: `alice${p}`, filename: f, createdAt: '2026-12-08T10:00:00.000Z' });
      }
      await key(s, owner, 'appspace.levels.one', 50, '2026-12-01T10:00:00.000Z');
      await key(s, owner, 'appspace.levels.two', 50, '2026-12-03T10:00:00.000Z');
      await key(s, owner, 'appspace.config', 10, '2026-12-02T10:00:00.000Z');
      await key(s, owner, 'outside.prefix', 10, '2026-12-02T10:00:00.000Z');
      await key(s, `app:${appId}~draft`, 'appspace.levels.draft', 10, '2026-12-02T10:00:00.000Z');
      await file(s, owner, 'appspace/art/ship.png', 64, '2026-12-04T10:00:00.000Z');
      await file(s, owner, 'appspace/art/sea.png', 36, '2026-12-05T10:00:00.000Z');
      await file(s, owner, 'appspace/readme.txt', 5, '2026-12-05T10:00:00.000Z');
      // Outside the prefixes: a key and a file the space owner holds that are not the space's own.
      // An `_` in a prefix-like name, which LIKE would read as any character.
      await file(s, owner, 'other/thing.txt', 7, '2026-12-05T10:00:00.000Z');
      await key(s, owner, 'appspace_x', 10, '2026-12-02T10:00:00.000Z');
      await file(s, owner, 'appspace_x/y.txt', 9, '2026-12-05T10:00:00.000Z');
      const keyGroups = await s.appSpaceKeyGroups(owner, 'appspace.');
      const draftGroups = await s.appSpaceKeyGroups(`app:${appId}~draft`, 'appspace.');
      const keyBytes = [...keyGroups, ...draftGroups].reduce((n, g) => n + g.bytes, 0);
      const keys = keyGroups.map(g => [g.name, g.count, g.bytes > 0, g.changedAt?.slice(0, 10)]);
      const files = (await s.appSpaceFileGroups(owner, 'appspace/')).map(g => [g.name, g.count, g.bytes, g.changedAt?.slice(0, 10)]);
      const all = await s.appSpaceTotalsFor([appId, empty]);
      const totals = all.map(t => [t.appId === appId, t.keys, t.files, t.rows, t.bytes === keyBytes + 105]);
      const parts = all.map(t => [t.keyBytes === keyBytes, t.fileBytes, t.rowBytes]);
      const ownerSum = await s.sumAppSpaceUsageOfOwner(`alice${p}@n`);
      const owners = (await s.listAppIdentitiesOfOwners([`alice${p}@n`, `nobody${p}@n`], 10)).map(a => a.filename).sort();
      return { keys, files, totals, parts, ownerSum: [ownerSum.keys, ownerSum.bytes === keyBytes + 105], owners };
    });
    expect(same(r)).toEqual({
      keys: [['levels', 2, true, '2026-12-03'], ['config', 1, true, '2026-12-02']],
      files: [['art', 2, 100, '2026-12-05'], ['', 1, 5, '2026-12-05']],
      // The totals count only the space's own keys (`appspace.`) and files (`appspace/`), both sides:
      // a key or a file the space owner holds outside the prefix is not the space's, and counts nowhere.
      totals: [[true, 4, 3, 0, true]],
      parts: [[true, 105, 0]],
      ownerSum: [4, true],
      owners: ['game.html', 'none.html'],
    });
  });

  it('sums and lists the deleted keys of the apps under one ceiling, the oldest delete first', async () => {
    const r = await onEach(async (s, p) => {
      const ids = { one: idOf(p, 'b1'), two: idOf(p, 'b2'), org: idOf(p, 'b3'), other: idOf(p, 'b4') };
      const own = `carol${p}@n`, org = `org-${p}`;
      for (const [n, id] of Object.entries(ids)) {
        await s.ensureAppIdentity({ appId: id, ownerGhii: n === 'other' ? `dave${p}@n` : own, ownerName: 'x', filename: `${n}.html`, createdAt: '2026-12-08T10:00:00.000Z' });
      }
      await s.setAppOrganism(ids.org, org);
      const at = '2026-12-01T10:00:00.000Z';
      const gone = async (owner: string, k: string) => {
        await key(s, owner, k, 50, at);
        await s.deleteMemory(owner, k, own);
        await new Promise(done => { setTimeout(done, 5); });
      };
      await gone(`app:${ids.two}`, 'appspace.a');
      await gone(`app:${ids.one}~draft`, 'appspace.b');
      await gone(`app:${ids.one}`, 'appspace.c');
      await gone(`app:${ids.one}`, 'outside.prefix');
      await gone(`app:${ids.org}`, 'appspace.d');
      await gone(`app:${ids.other}`, 'appspace.e');
      await key(s, `app:${ids.one}`, 'appspace.live', 50, at);
      const name = (o: string) => Object.entries(ids).find(([, id]) => o.startsWith(`app:${id}`))![0] + (o.endsWith('~draft') ? '~draft' : '');
      const mine = await s.listBinnedAppSpaces({ ownerGhii: own }, { limit: 10 });
      const sum = await s.sumBinnedAppSpaces({ ownerGhii: own });
      return {
        mine: mine.map(x => [name(x.ownerGaii), x.key]),
        sums: [sum > 0, sum === mine.reduce((n, x) => n + x.byteSize, 0)],
        page: (await s.listBinnedAppSpaces({ ownerGhii: own }, { limit: 1, skip: 1 })).map(x => x.key),
        organism: (await s.listBinnedAppSpaces({ organismId: org }, { limit: 10 })).map(x => x.key),
        none: [await s.sumBinnedAppSpaces({ ownerGhii: `nobody${p}@n` }), (await s.listBinnedAppSpaces({ organismId: 'none' }, { limit: 10 })).length],
      };
    });
    expect(same(r)).toEqual({
      mine: [['two', 'appspace.a'], ['one~draft', 'appspace.b'], ['one', 'appspace.c']],
      sums: [true, true], page: ['appspace.b'], organism: ['appspace.d'], none: [0, 0],
    });
  });

  it('records the last read and write, lists the spaces unread since a moment, and a read clears the unused mark', async () => {
    const r = await onEach(async (s, p) => {
      const old = idOf(p, 'o');
      const read = idOf(p, 'r');
      for (const [id, f] of [[old, 'old.html'], [read, 'read.html']] as const) {
        await s.ensureAppIdentity({ appId: id, ownerGhii: `bob${p}@n`, ownerName: `bob${p}`, filename: f, createdAt: '2026-01-01T00:00:00.000Z' });
      }
      await s.touchAppSpace(read, 'read', '2026-11-01T00:00:00.000Z');
      await s.touchAppSpace(read, 'write', '2026-11-02T00:00:00.000Z');
      const ours = (rows: { appId: string }[]) => rows.filter(a => a.appId === old || a.appId === read).map(a => a.appId === old ? 'old' : 'read');
      const unread = ours(await s.listAppSpacesUnreadSince('2026-06-01T00:00:00.000Z', { limit: 200 }));
      const both = ours(await s.listAppSpacesUnreadSince('2026-12-01T00:00:00.000Z', { limit: 200 }));
      const marked = await s.markAppSpaceUnused(old, '2026-12-08T00:00:00.000Z');
      const missing = await s.markAppSpaceUnused(idOf(p, 'z'), '2026-12-08T00:00:00.000Z');
      const afterMark = ours(await s.listAppSpacesUnreadSince('2026-12-01T00:00:00.000Z', { limit: 200 }));
      const markedRow = await s.getAppIdentity(old);
      await s.touchAppSpace(old, 'read', '2026-12-09T00:00:00.000Z');
      const cleared = await s.getAppIdentity(old);
      const readRow = await s.getAppIdentity(read);
      return {
        unread, both, marked, missing, afterMark,
        mark: markedRow?.unusedAt?.slice(0, 10) ?? null, cleared: cleared?.unusedAt ?? null, lastRead: cleared?.lastReadAt?.slice(0, 10) ?? null,
        readRow: [readRow?.lastReadAt?.slice(0, 10), readRow?.lastWriteAt?.slice(0, 10)],
      };
    });
    expect(same(r)).toEqual({
      unread: ['old'], both: ['old', 'read'], marked: true, missing: false, afterMark: ['read'],
      mark: '2026-12-08', cleared: null, lastRead: '2026-12-09', readRow: ['2026-11-01', '2026-11-02'],
    });
  });

  it('holds two writes of one scope apart, so the second counts what the first wrote', async () => {
    const r = await onEach(async (s, p) => {
      const appId = idOf(p, 'l');
      const add = (scope: string, space: string) => s.transaction(async () => {
        await s.lockAppSpaceWrites(scope);
        const held = await s.countAppRows({ appId, side: 'live', space });
        if (held > 0) return 'full';
        const at = '2026-12-22T10:00:00.000Z';
        await s.appendAppRows([{
          id: randomUUID(), appId, side: 'live', space, rowId: randomUUID(), author: `alice${p}@n`, writtenBy: `alice${p}@n`,
          k1: '', k2: '', k3: '', rank: null, occurredAt: at, createdAt: at, updatedAt: at, body: {}, bytes: 2,
        }]);
        return 'written';
      });
      const one = await Promise.all(Array.from({ length: 6 }, () => add(`owner:alice${p}@n`, 'one')));
      // Another scope is not held up by this one: both finish while the other's transaction is open.
      const two = await Promise.all([add(`owner:alice${p}@n`, 'a'), add(`organism:o${p}`, 'b')]);
      const stored = await s.countAppRows({ appId, side: 'live', space: 'one' });
      await s.deleteAppRowsOfApp(appId);
      return { one: [...one].sort(), two, stored };
    });
    expect(same(r)).toEqual({ one: ['full', 'full', 'full', 'full', 'full', 'written'], two: ['written', 'written'], stored: 1 });
  });
});
