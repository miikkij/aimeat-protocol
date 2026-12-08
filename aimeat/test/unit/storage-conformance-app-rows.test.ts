/**
 * @file test/unit/storage-conformance-app-rows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppRowRepository (storage/types/app-rows.ts) on both providers: rows appended and
 *   replaced on their row id with author and createdAt kept; a page in time order and in rank order,
 *   a row without a rank left out of the rank order, and the keyset cursor walking both without a
 *   skip or a repeat; a filter by an index column and by author; the per-person count since a time;
 *   the trim that keeps the newest; the stats per side and space; and the two deletes, by app and by
 *   author. Each case runs on every configured provider and, where both run, requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-app-rows.test.ts
 * @version-history
 *   2026-12-08 — Initial (app space phase 2: the new repository needs a two-provider case).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AppRowRecord } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-app-rows-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  console.info(`[conformance-app-rows] providers checked: ${provs.map(p => p.name).join(', ')}`);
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

const row = (appId: string, rowId: string, author: string, at: string, rank: number | null, k1 = ''): AppRowRecord => ({
  id: randomUUID(), appId, side: 'live', space: 'scores', rowId, author, writtenBy: author,
  k1, k2: '', k3: '', rank, occurredAt: at, createdAt: at, updatedAt: at, body: { rank, rowId }, bytes: 20,
});

describe('AppRowRepository on both providers', () => {
  it('appends, replaces on the row id keeping author and createdAt, and pages in time and rank order', async () => {
    const r = await onEach(async (s, p) => {
      const app = `app_${p}`;
      await s.appendAppRows([
        row(app, 'a', 'alice@n', '2026-12-08T10:00:00.000Z', 10, 'x'),
        row(app, 'b', 'bob@n', '2026-12-08T10:01:00.000Z', 30, 'y'),
        row(app, 'c', 'carol@n', '2026-12-08T10:02:00.000Z', null, 'x'),
        row(app, 'd', 'dan@n', '2026-12-08T10:03:00.000Z', 20, 'y'),
      ]);
      const replaced = { ...row(app, 'a', 'mallory@n', '2026-12-08T11:00:00.000Z', 40, 'x'), createdAt: '2026-12-08T11:00:00.000Z' };
      await s.appendAppRows([replaced]);
      const [a] = await s.getAppRowsByIds(app, 'live', 'scores', ['a', 'zzz']);
      const p1 = await s.listAppRows({ appId: app, side: 'live', space: 'scores', order: 'rank-desc', limit: 2 });
      const p2 = await s.listAppRows({ appId: app, side: 'live', space: 'scores', order: 'rank-desc', limit: 2, cursor: p1.cursor! });
      const t1 = await s.listAppRows({ appId: app, side: 'live', space: 'scores', limit: 3 });
      const t2 = await s.listAppRows({ appId: app, side: 'live', space: 'scores', limit: 3, cursor: t1.cursor! });
      const byK1 = await s.listAppRows({ appId: app, side: 'live', space: 'scores', k1: 'x', order: 'asc' });
      const byAuthor = await s.listAppRows({ appId: app, side: 'live', space: 'scores', author: 'bob@n' });
      return {
        a: { author: a!.author, createdAt: a!.createdAt, rank: a!.rank, writtenBy: a!.writtenBy, body: a!.body },
        rank: [...p1.rows, ...p2.rows].map(x => x.rowId), rankMore: p2.cursor,
        time: [...t1.rows, ...t2.rows].map(x => x.rowId), timeMore: t2.cursor,
        byK1: byK1.rows.map(x => x.rowId), byAuthor: byAuthor.rows.map(x => x.rowId),
      };
    });
    const v = same(r);
    expect(v.a).toEqual({ author: 'alice@n', createdAt: '2026-12-08T10:00:00.000Z', rank: 40, writtenBy: 'mallory@n', body: { rank: 40, rowId: 'a' } });
    expect(v.rank).toEqual(['a', 'b', 'd']);
    expect(v.rankMore).toBeNull();
    expect(v.time).toEqual(['a', 'd', 'c', 'b']);
    expect(v.timeMore).toBeNull();
    expect(v.byK1).toEqual(['c', 'a']);
    expect(v.byAuthor).toEqual(['b']);
  });

  it('counts a person\'s rows since a time, trims to the newest, answers stats, and deletes one row, by author and by app', async () => {
    const r = await onEach(async (s, p) => {
      const app = `app_${p}t`;
      await s.appendAppRows([1, 2, 3, 4, 5].map(i => row(app, `r${i}`, i % 2 ? 'alice@n' : `bob${p}@n`, `2026-12-08T10:0${i}:00.000Z`, i)));
      await s.appendAppRows([{ ...row(app, 'draft1', 'alice@n', '2026-12-08T10:09:00.000Z', 1), side: 'draft' }]);
      const counted = await s.countAppRows({ appId: app, side: 'live', space: 'scores', author: 'alice@n', since: '2026-12-08T10:02:00.000Z' });
      const all = await s.countAppRows({ appId: app, side: 'live', space: 'scores' });
      const trimmed = await s.trimAppRows(app, 'live', 'scores', 3);
      const left = (await s.listAppRows({ appId: app, side: 'live', space: 'scores', order: 'asc' })).rows.map(x => x.rowId);
      const stats = await s.appRowStats(app);
      const one = await s.deleteAppRow(app, 'live', 'scores', 'r5');
      const none = await s.deleteAppRow(app, 'live', 'scores', 'r5');
      // The author is this run's own, so rows of the first case and of another provider stay out of it.
      const byAuthor = await s.deleteAppRowsByAuthor(`bob${p}@n`);
      const byApp = await s.deleteAppRowsOfApp(app);
      return { counted, all, trimmed, left, stats, one, none, byAuthor, byApp };
    });
    const v = same(r);
    expect(v).toEqual({
      counted: 2, all: 5, trimmed: 2, left: ['r3', 'r4', 'r5'],
      stats: [
        { side: 'draft', space: 'scores', rows: 1, bytes: 20, lastWriteAt: '2026-12-08T10:09:00.000Z' },
        { side: 'live', space: 'scores', rows: 3, bytes: 60, lastWriteAt: '2026-12-08T10:05:00.000Z' },
      ],
      one: true, none: false, byAuthor: 1, byApp: 2,
    });
  });
});
