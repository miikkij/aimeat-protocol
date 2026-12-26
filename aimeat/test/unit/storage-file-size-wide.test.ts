/**
 * @file test/unit/storage-file-size-wide.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The recorded size of a stored file of 2 GiB and more, on both providers. Such a file has
 *   its bytes in an object store and only its record in the database, so these cases record a size and
 *   never hold the bytes. PostgreSQL kept the size in an INTEGER, which refuses 2 147 483 648 and up.
 *
 *   The PostgreSQL cases also write the row as the previous release does, which knows the `size` column
 *   alone: a deploy without a gap runs both releases on one database (migration 0204,
 *   providers/postgres-kysely/stored-file-size.ts).
 * @structure provs · onEach / same · wide() · the cases of both providers · the cases of PostgreSQL alone
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx scripts/test-unit-postgres.ts test/unit/storage-file-size-wide.test.ts
 * @version-history
 *   2026-12-26 — Initial (migration 0204).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import pg from 'pg';
import { writePgBackup } from '../../src/storage/backup/pg-backup.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, StorageFileRecord } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('storage-file-size-wide');
const PG_URL = process.env.DATABASE_URL ?? '';
const SQLITE_PATH = `./test/.file-size-wide-${process.pid}.db`;

const GIB = 1024 ** 3;
/** The largest value an INTEGER column of PostgreSQL holds, and the first one it refuses. */
const INT4_MAX = 2 ** 31 - 1;
const AT = '2026-12-26T10:00:00.000Z';
const RUN = randomUUID().slice(0, 8);
const STORE = `node:wide-${RUN}`;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(SQLITE_PATH + suffix)) rmSync(SQLITE_PATH + suffix, { force: true });
  }
});

async function onEach<T>(fn: (s: Storage) => Promise<T>): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  for (const { name, storage } of provs) out[name] = await fn(storage);
  return out;
}

/** The one answer every provider gave. */
function same<T>(results: Record<string, T>): T {
  const values = Object.values(results);
  for (const v of values.slice(1)) expect(v).toEqual(values[0]);
  return values[0]!;
}

/** The record of a file whose bytes are an object in a store. */
const wide = (ownerGaii: string, key: string, size: number): StorageFileRecord => ({
  key, ownerGaii, visibility: 'private', mimeType: 'video/mp4', size, data: Buffer.alloc(0), tags: [],
  blobRef: `${STORE}|${ownerGaii}/${key}`, createdAt: AT,
});

const sizes = (files: StorageFileRecord[]) => files.map(f => [f.key, f.size]).sort();

describe('the recorded size of a file of 2 GiB and more', () => {
  it('is stored and read back as a number, on every read of a file', async () => {
    const owner = `alice-${RUN}@n`;
    const r = await onEach(async (s) => {
      await s.createStorageFile(wide(owner, 'a-last-int4.mp4', INT4_MAX));
      await s.createStorageFile(wide(owner, 'b-first-wide.mp4', INT4_MAX + 1));
      await s.createStorageFile(wide(owner, 'c-film.mp4', 5 * GIB));
      await s.createStorageFile(wide(owner, 'd-small.mp4', 12));
      return {
        meta: (await s.getStorageFileMeta(owner, 'c-film.mp4'))?.size,
        whole: (await s.getStorageFile(owner, 'c-film.mp4'))?.size,
        tagged: (await s.updateFileTagsByKey(owner, 'c-film.mp4', ['kept']))?.size,
        list: sizes(await s.listStorageFiles(owner)),
        page: sizes(await s.listStorageFilesPage(owner, { limit: 10 })),
        owners: sizes((await s.listStorageFilesForOwners([owner]))[owner]!),
        inStore: sizes(await s.listStorageFilesIn({ store: STORE, limit: 10, owners: [owner] })),
      };
    });
    const all = [['a-last-int4.mp4', INT4_MAX], ['b-first-wide.mp4', INT4_MAX + 1], ['c-film.mp4', 5 * GIB], ['d-small.mp4', 12]];
    expect(same(r)).toEqual({ meta: 5 * GIB, whole: 5 * GIB, tagged: 5 * GIB, list: all, page: all, owners: all, inStore: all });
  });

  it('counts whole in every sum of file sizes', async () => {
    const owner = `bob-${RUN}@n`;
    const appId = `app_01a0${RUN.slice(0, 4)}-0000-7000-8000-${RUN.padEnd(12, '0')}`;
    const space = `app:${appId}`;
    const r = await onEach(async (s) => {
      const ofStore = async () => (await s.countStorageFilesByStore()).find(x => x.store === STORE) ?? { count: 0, bytes: 0 };
      const before = await ofStore();
      await s.createStorageFile(wide(owner, 'one.mp4', 3 * GIB));
      await s.createStorageFile(wide(owner, 'two.mp4', 4 * GIB));
      await s.ensureAppIdentity({ appId, ownerGhii: owner, ownerName: `bob-${RUN}`, filename: 'films.html', createdAt: AT });
      await s.createStorageFile(wide(space, 'appspace/films/three.mp4', 6 * GIB));
      const after = await ofStore();
      return {
        owner: await s.sumStorageBytesForOwners([owner]),
        over: (await s.fileTotalsOver(6.5 * GIB, 1000)).filter(x => x.ownerGaii === owner),
        store: [after.count - before.count, after.bytes - before.bytes],
        groups: (await s.appSpaceFileGroups(space, 'appspace/')).map(g => [g.name, g.count, g.bytes]),
        totals: (await s.appSpaceTotalsFor([appId])).map(t => [t.files, t.fileBytes, t.bytes]),
        spaces: (await s.sumAppSpaceUsageOfOwner(owner)).bytes,
      };
    });
    expect(same(r)).toEqual({
      owner: { bytes: 7 * GIB, count: 2 }, over: [{ ownerGaii: owner, bytes: 7 * GIB }], store: [3, 13 * GIB],
      groups: [['films', 1, 6 * GIB]], totals: [[1, 6 * GIB, 6 * GIB]], spaces: 6 * GIB,
    });
  });

  it('follows the file through a new upload, a move of the bytes and a change of holder', async () => {
    const owner = `carol-${RUN}@n`;
    const next = `dave-${RUN}@n`;
    const r = await onEach(async (s) => {
      const size = async (o = owner, k = 'film.mp4') => (await s.getStorageFileMeta(o, k))?.size;
      const seen: Array<number | undefined> = [];
      for (const n of [5 * GIB, 40, INT4_MAX, 3 * GIB]) { await s.createStorageFile(wide(owner, 'film.mp4', n)); seen.push(await size()); }
      const row = (await s.getStorageFileMeta(owner, 'film.mp4'))!;
      const moved = await s.moveStorageFileBytes(owner, 'film.mp4', {
        expect: { rowVersion: row.rowVersion, blobRef: row.blobRef }, blobRef: `${STORE}|again`, data: Buffer.alloc(0), size: 9 * GIB,
      });
      seen.push(await size());
      const reassigned = await s.reassignStorageFile(owner, 'film.mp4', next, 'kept/film.mp4');
      seen.push(await size(next, 'kept/film.mp4'));
      return { seen, moved, reassigned };
    });
    expect(same(r)).toEqual({ seen: [5 * GIB, 40, INT4_MAX, 3 * GIB, 9 * GIB, 9 * GIB], moved: true, reassigned: true });
  });

  it('is compared whole when a file in the database gets its object reference', async () => {
    const owner = `erin-${RUN}@n`;
    const r = await onEach(async (s) => {
      await s.createStorageFile({ ...wide(owner, 'note.txt', 4), data: Buffer.from('note'), blobRef: undefined });
      return [
        await s.setStorageFileBlobRef(owner, 'note.txt', `${STORE}|note`, 4 * GIB),
        await s.setStorageFileBlobRef(owner, 'note.txt', `${STORE}|note`, 4),
      ];
    });
    expect(same(r)).toEqual([false, true]);
  });
});

describe.runIf(!!PG_URL)('on PostgreSQL, beside the previous release', () => {
  const owner = `frank-${RUN}@n`;
  let db: pg.Client;
  let storage: Storage;
  beforeAll(async () => {
    storage = provs.find(p => p.name === 'postgres-kysely')!.storage;
    db = new pg.Client({ connectionString: PG_URL });
    await db.connect();
  });
  afterAll(async () => { await db?.end(); });

  /** The upsert of the previous release: it names `size` and no newer column. */
  const oldWrite = (key: string, size: number) => db.query(
    `INSERT INTO "StorageFile" ("id","key","ownerGaii","visibility","mimeType","size","data","blobRef")
     VALUES ($1,$2,$3,'private','video/mp4',$4,'',$5)
     ON CONFLICT ("ownerGaii","key") DO UPDATE SET "size" = excluded."size", "blobRef" = excluded."blobRef"`,
    [randomUUID(), key, owner, size, `${STORE}|old/${key}`]);
  const sizeOf = async (key: string) => (await storage.getStorageFileMeta(owner, key))?.size;

  it('reads a row that the previous release wrote', async () => {
    await oldWrite('old.mp4', 700);
    expect(await sizeOf('old.mp4')).toBe(700);
  });

  it('takes the size the previous release wrote over a large file', async () => {
    await storage.createStorageFile(wide(owner, 'again.mp4', 5 * GIB));
    await oldWrite('again.mp4', 900);
    expect(await sizeOf('again.mp4')).toBe(900);
    expect(await storage.sumStorageBytesForOwners([owner])).toMatchObject({ bytes: 700 + 900 });
  });

  it('gives the previous release a row it can read', async () => {
    await storage.createStorageFile(wide(owner, 'large.mp4', 5 * GIB));
    const r = await db.query<{ size: number }>('SELECT "size" FROM "StorageFile" WHERE "ownerGaii" = $1 AND "key" = $2', [owner, 'large.mp4']);
    expect(r.rows[0]!.size).toBe(INT4_MAX);
  });

  it('names the whole size of a file in a node store in the backup', async () => {
    await storage.createStorageFile(wide(owner, 'backup.mp4', 8 * GIB));
    const sink = { entry: async () => { /* counted, not kept */ }, bytes: async () => { /* counted, not kept */ } };
    const counts = await writePgBackup(PG_URL, { owner: 'nobody@n', key: 'none' }, sink);
    expect(counts.elsewhere.find(f => f.ref === `${STORE}|${owner}/backup.mp4`)?.size).toBe(8 * GIB);
  }, 60_000);
});
