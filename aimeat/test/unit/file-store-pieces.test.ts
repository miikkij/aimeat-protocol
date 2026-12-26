/**
 * @file test/unit/file-store-pieces.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A large file moves between stores in pieces: whatever its size, the node holds one piece
 *   of it at a time. The move is the real one (relocateStorageFile) on a real database, SQLite and,
 *   when DATABASE_URL is set, PostgreSQL, through the real S3 and Azure clients, to a bucket and a
 *   container in this process (test/helpers/fake-object-stores.ts) that count the bytes of every
 *   request and answer. A move that does not finish leaves the file as it was and nothing at the
 *   target; a store that sends another amount than it said is refused.
 * @structure rig · cases
 * @usage cd aimeat && pnpm exec vitest run test/unit/file-store-pieces.test.ts
 *   (with PostgreSQL: pnpm exec node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run …)
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (a file moves between stores in pieces).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { relocateStorageFile, wrapStorageWithFileStores, type FileStoreTarget } from '../../src/storage/blob/file-store-wrap.js';
import { formatBlobRef, type S3Spec } from '../../src/storage/blob/blob-types.js';
import { putInPieces } from '../../src/storage/blob/blob-pieces.js';
import { storeFor } from '../../src/services/file-store/internal/file-store-specs.js';
import { startFakeS3 } from '../helpers/fake-s3.js';
import { sweepStore } from '../../src/services/file-store/file-store-sweep.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, StorageFileRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { fakeObjectStore, Meter, refusal, type FakeObjectStore } from '../helpers/fake-object-stores.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('file-store-pieces');
const PG_URL = process.env.DATABASE_URL ?? '';
const MB = 1024 * 1024;
/** The size of one piece (src/storage/blob/blob-pieces.ts PIECE_BYTES), written out: the bound under test. */
const PIECE = 16 * MB;
const IDS = { s3: 'node:s3', azure: 'node:azure' } as const;
type Kind = keyof typeof IDS;

const databases = new Map<string, Storage>();
beforeAll(async () => {
  databases.set('sqlite', await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }));
  if (PG_URL) databases.set('postgres-kysely', await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }));
}, 60_000);
afterAll(async () => { for (const s of databases.values()) await (s as unknown as { close?: () => unknown }).close?.(); });

const sha = (b: Buffer | undefined) => createHash('sha256').update(b ?? '').digest('hex');
/** One random block over and over, with its place in front of each: cheap, and no two pieces are alike. */
function pattern(n: number): Buffer {
  const block = randomBytes(MB);
  const out = Buffer.alloc(n);
  for (let at = 0, i = 0; at < n; at += MB, i++) { block.writeUInt32BE(i, 0); block.copy(out, at); }
  return out;
}

interface Rig {
  storage: Storage; owner: string; s3: FakeObjectStore; azure: FakeObjectStore; meter: Meter;
  /** The largest read of the database's own bytes. */
  dbRead: () => number;
  target: (kind: Kind) => FileStoreTarget;
  /** A file whose bytes are one object of a store, or in the database. */
  put: (key: string, data: Buffer, where: Kind | 'database', over?: Partial<StorageFileRecord>) => Promise<StorageFileRecord>;
  row: (key: string) => Promise<StorageFileRecord | null>;
}

/** The provider's database under a wrapper of its own, with one bucket and one container. */
function rig(provider: string, opts: { maxFileBytes?: number } = {}): Rig {
  const base = databases.get(provider)!;
  const storage = Object.create(base) as Storage;
  let largest = 0;
  storage.getStorageFile = async (o, k) => { const f = await base.getStorageFile(o, k); largest = Math.max(largest, f?.data.length ?? 0); return f; };
  storage.readStorageFileRange = async (o, k, s, l) => { const b = await base.readStorageFileRange(o, k, s, l); largest = Math.max(largest, b?.length ?? 0); return b; };
  const meter = new Meter();
  const s3 = fakeObjectStore('s3', meter);
  const azure = fakeObjectStore('azure', meter);
  wrapStorageWithFileStores(storage, {
    forWrite: async () => null,
    forRead: async (id) => (id === IDS.s3 ? s3.store : id === IDS.azure ? azure.store : null),
    maxFileBytes: () => opts.maxFileBytes ?? 25 * MB,
  });
  const owner = `alice-${randomUUID().slice(0, 8)}@node-1`;
  return {
    storage, owner, s3, azure, meter, dbRead: () => largest,
    target: kind => ({ storeId: IDS[kind], store: kind === 's3' ? s3.store : azure.store, prefix: 'p/' }),
    row: key => base.getStorageFileMeta(owner, key),
    async put(key, data, where, over = {}) {
      const row: StorageFileRecord = {
        key, ownerGaii: owner, visibility: 'private', mimeType: 'video/mp4', size: data.length, data, tags: ['a'],
        createdAt: '2026-12-01T00:00:00.000Z', ...over,
      };
      if (where === 'database') return base.createStorageFile(row);
      const objectKey = `p/${key}`;
      (where === 's3' ? s3 : azure).objects.set(objectKey, { body: data, type: row.mimeType });
      return base.createStorageFile({ ...row, data: Buffer.alloc(0), blobRef: formatBlobRef(IDS[where], objectKey) });
    },
  };
}

const nothingAt = (f: FakeObjectStore) => expect({ objects: f.objects.size, unfinished: f.unfinished.size }).toEqual({ objects: 0, unfinished: 0 });

describe.each(['sqlite', 'postgres-kysely'])('a file moves in pieces, on %s', (provider) => {
  const it_ = (name: string, run: () => Promise<void>) => it(name, async (ctx) => {
    if (!databases.has(provider)) return ctx.skip();
    await run();
  }, 180_000);

  for (const [from, to] of [['s3', 'azure'], ['azure', 's3']] as const) {
    it_(`from ${from} to ${to}: a file of 40 MB, at most one piece of it held at a time`, async () => {
      const r = rig(provider);
      const data = pattern(40 * MB + 17);
      await r.put('film.mp4', data, from);
      const before = await r.row('film.mp4');
      expect(await relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target(to))).toBe('moved');
      expect(r.meter.largestAnswer).toBeLessThanOrEqual(PIECE);
      expect(r.meter.largestRequest).toBeLessThanOrEqual(PIECE);
      expect(r.meter.held).toBeLessThanOrEqual(PIECE);
      const target = to === 's3' ? r.s3 : r.azure;
      const source = to === 's3' ? r.azure : r.s3;
      expect(target.objects.size).toBe(1);
      const [object] = target.objects.values();
      expect(sha(object.body)).toBe(sha(data));
      expect(object.type).toBe('video/mp4');
      expect(target.unfinished.size).toBe(0);
      nothingAt(source);
      const after = await r.row('film.mp4');
      expect(after?.blobRef).toBe(formatBlobRef(IDS[to], [...target.objects.keys()][0]!));
      for (const k of ['size', 'mimeType', 'visibility', 'tags', 'createdAt', 'utf8Verified'] as const) expect(after?.[k]).toEqual(before?.[k]);
      expect((await r.storage.readStorageFileRange(r.owner, 'film.mp4', 20 * MB, 1000))?.equals(data.subarray(20 * MB, 20 * MB + 1000))).toBe(true);
    });

    it_(`from the database to ${to}: the database is read a piece at a time`, async () => {
      const r = rig(provider);
      const data = pattern(18 * MB);
      await r.put('film.mp4', data, 'database');
      expect(await relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target(to))).toBe('moved');
      expect(r.dbRead()).toBeLessThanOrEqual(PIECE);
      expect(r.meter.largestRequest).toBeLessThanOrEqual(PIECE);
      expect(sha([...(to === 's3' ? r.s3 : r.azure).objects.values()][0]?.body)).toBe(sha(data));
      expect((await r.storage.getStorageFile(r.owner, 'film.mp4'))?.data.length).toBe(data.length);
    });

    it_(`to ${to}: a refused piece leaves the file and its source as they were, and nothing at the target`, async () => {
      const r = rig(provider);
      const data = pattern(40 * MB);
      await r.put('film.mp4', data, from);
      const before = await r.row('film.mp4');
      const target = to === 's3' ? r.s3 : r.azure;
      let pieces = 0;
      target.before = q => (q.method === 'PUT' && q.body.length > MB && ++pieces === 2 ? refusal(500, 'InternalError') : undefined);
      await expect(relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target(to))).rejects.toMatchObject({ code: 'InternalError' });
      nothingAt(target);
      expect(await r.row('film.mp4')).toEqual(before);
      expect(sha((await r.storage.getStorageFile(r.owner, 'film.mp4'))?.data)).toBe(sha(data));
      // The next try moves it.
      expect(await relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target(to))).toBe('moved');
    });

    it_(`to ${to}: a refused last step leaves nothing at the target either`, async () => {
      const r = rig(provider);
      await r.put('film.mp4', pattern(20 * MB), from);
      const target = to === 's3' ? r.s3 : r.azure;
      let refused = false;
      target.before = q => {
        const last = (q.method === 'POST' && q.query.has('uploadId')) || q.query.get('comp') === 'blocklist';
        // S3 answers a completion that failed with status 200 and an error in the body.
        if (last && !refused) { refused = true; return to === 's3' ? new Response('<Error><Code>InternalError</Code><Message>Again.</Message></Error>', { status: 200 }) : refusal(500, 'InternalError'); }
        return undefined;
      };
      await expect(relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target(to))).rejects.toMatchObject({ code: 'InternalError' });
      expect(refused).toBe(true);
      nothingAt(target);
      expect((await r.row('film.mp4'))?.blobRef).toBe(`${IDS[from]}|p/film.mp4`);
    });
  }

  it_('a source that ends early, or holds more than it said, is refused and nothing stays at the target', async () => {
    const r = rig(provider);
    const data = pattern(40 * MB);
    await r.put('film.mp4', data, 's3');
    for (const said of [45 * MB, 39 * MB]) {
      r.s3.before = q => (q.method === 'HEAD' ? new Response(null, { status: 200, headers: { 'content-length': String(said) } }) : undefined);
      // The row says 45 MB as well, so the size alone does not refuse it.
      await databases.get(provider)!.createStorageFile({ ...(await r.row('film.mp4'))!, size: 45 * MB, data: Buffer.alloc(0) });
      await expect(relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target('azure'))).rejects.toMatchObject({ code: 'SIZE_MISMATCH' });
      nothingAt(r.azure);
      expect(r.s3.objects.size).toBe(1);
      expect((await r.row('film.mp4'))?.blobRef).toBe('node:s3|p/film.mp4');
    }
  });

  it_('an object replaced between two pieces is refused: a file is never put together from two', async () => {
    const r = rig(provider);
    await r.put('film.mp4', pattern(40 * MB), 's3');
    let reads = 0;
    r.s3.before = q => { if (q.method === 'GET' && ++reads === 2) r.s3.objects.set('p/film.mp4', { body: pattern(40 * MB), type: 'video/mp4' }); };
    await expect(relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target('azure'))).rejects.toMatchObject({ status: 412 });
    nothingAt(r.azure);
    expect((await r.row('film.mp4'))?.blobRef).toBe('node:s3|p/film.mp4');
  });

  it_('an object larger than its row and the per-file limit is refused before a byte of it is read', async () => {
    const r = rig(provider, { maxFileBytes: 20 * MB });
    await r.put('note.bin', pattern(MB), 's3');
    r.s3.objects.set('p/note.bin', { body: pattern(30 * MB), type: 'video/mp4' });
    await expect(relocateStorageFile(r.storage, r.owner, 'note.bin', r.target('azure'))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(r.meter.largestAnswer).toBe(0);
    nothingAt(r.azure);
  });

  it_('two moves of one file at the same time: one object is left, and the file reads whole', async () => {
    const r = rig(provider);
    const data = pattern(36 * MB);
    await r.put('film.mp4', data, 's3');
    const out = await Promise.all([1, 2].map(() => relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target('azure'))));
    expect(out.sort()).toEqual(['already-there', 'moved']);
    expect({ objects: r.azure.objects.size, unfinished: r.azure.unfinished.size }).toEqual({ objects: 1, unfinished: 0 });
    nothingAt(r.s3);
    expect(sha((await r.storage.getStorageFile(r.owner, 'film.mp4'))?.data)).toBe(sha(data));
  });

  it_('an account erased while its file moves: the move stops, and none of the bytes stay at the target', async () => {
    const r = rig(provider);
    await r.put('film.mp4', pattern(80 * MB), 's3');
    let pieces = 0;
    r.azure.before = async q => {
      if (q.query.get('comp') === 'block' && ++pieces === 1) await databases.get(provider)!.deleteStorageFile(r.owner, 'film.mp4');
      return undefined;
    };
    expect(await relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target('azure'))).toBe('gone');
    nothingAt(r.azure);
    expect(await r.row('film.mp4')).toBeNull();
    // It stops at the next piece instead of copying the rest of an erased file.
    expect(pieces).toBeLessThanOrEqual(2);
  });

  it_('a visibility narrowed while the pieces are on their way stays, and the file moves', async () => {
    const r = rig(provider);
    await r.put('film.mp4', pattern(40 * MB), 's3', { visibility: 'public' });
    let pieces = 0;
    r.azure.before = async q => {
      if (q.query.get('comp') === 'block' && ++pieces === 2) await databases.get(provider)!.updateFileVisibility(r.owner, 'film.mp4', 'private');
      return undefined;
    };
    expect(await relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target('azure'))).toBe('moved');
    expect((await r.row('film.mp4'))?.visibility).toBe('private');
    expect({ objects: r.azure.objects.size, unfinished: r.azure.unfinished.size }).toEqual({ objects: 1, unfinished: 0 });
  });

  it_('a row write whose answer was lost keeps the object the row names', async () => {
    const r = rig(provider);
    const data = pattern(20 * MB);
    await r.put('film.mp4', data, 's3');
    const move = databases.get(provider)!.moveStorageFileBytes.bind(databases.get(provider)!);
    r.storage.moveStorageFileBytes = async (...a) => { await move(...a); throw new Error('the connection closed'); };
    await expect(relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target('azure'))).rejects.toThrow('the connection closed');
    expect(sha((await r.storage.getStorageFile(r.owner, 'film.mp4'))?.data)).toBe(sha(data));
  });

  // The uses that must stay.
  it_('a file of exactly one piece, one of zero bytes and one byte over a piece all move', async () => {
    const r = rig(provider);
    for (const [key, n] of [['piece', PIECE], ['empty', 0], ['over', PIECE + 1]] as const) {
      const data = pattern(n);
      await r.put(key, data, 's3');
      expect(await relocateStorageFile(r.storage, r.owner, key, r.target('azure'))).toBe('moved');
      expect(await relocateStorageFile(r.storage, r.owner, key, r.target('azure'))).toBe('already-there');
      const got = await r.storage.getStorageFile(r.owner, key);
      expect(got?.data.length).toBe(n);
      expect(sha(got?.data)).toBe(sha(data));
    }
    expect(r.s3.objects.size).toBe(0);
    expect(r.meter.largestRequest).toBeLessThanOrEqual(PIECE);
  });

  it_('a store that cannot take pieces gets the file whole, as before', async () => {
    const r = rig(provider);
    const data = pattern(20 * MB);
    await r.put('film.mp4', data, 'azure');
    r.s3.before = q => (q.method === 'POST' && q.query.has('uploads') ? refusal(501, 'NotImplemented') : undefined);
    expect(await relocateStorageFile(r.storage, r.owner, 'film.mp4', r.target('s3'))).toBe('moved');
    expect(sha([...r.s3.objects.values()][0]?.body)).toBe(sha(data));
  });

  it_('a large text whose UTF-8 verdict was never kept gets the verdict of its whole bytes', async () => {
    const r = rig(provider);
    // A two-byte character over the edge of the first piece, and in the second file a broken byte.
    const good = Buffer.concat([Buffer.alloc(PIECE - 1, 120), Buffer.from('ä'), Buffer.alloc(MB, 120)]);
    const bad = Buffer.concat([Buffer.alloc(PIECE + 5, 120), Buffer.from([0xff])]);
    await r.put('good.txt', good, 's3', { mimeType: 'text/plain' });
    await r.put('bad.txt', bad, 's3', { mimeType: 'text/plain' });
    // Both rows as an old file has them: no verdict.
    for (const key of ['good.txt', 'bad.txt']) {
      const row = (await r.row(key))!;
      await databases.get(provider)!.moveStorageFileBytes(r.owner, key, { expect: { rowVersion: row.rowVersion, blobRef: row.blobRef }, blobRef: row.blobRef, data: Buffer.alloc(0), size: row.size });
      expect((await r.row(key))?.utf8Verified).toBeUndefined();
      expect(await relocateStorageFile(r.storage, r.owner, key, r.target('azure'))).toBe('moved');
    }
    expect((await r.row('good.txt'))?.utf8Verified).toBe(true);
    expect((await r.row('bad.txt'))?.utf8Verified).toBe(false);
  });

  it_('a file the database cannot hold is refused before a byte of it is read, and stays in its store', async () => {
    const r = rig(provider);
    await r.put('film.mp4', Buffer.from('x'), 's3', { size: 1500 * MB });
    await expect(relocateStorageFile(r.storage, r.owner, 'film.mp4', null)).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(r.s3.requests).toEqual([]);
    expect((await r.row('film.mp4'))?.blobRef).toBe('node:s3|p/film.mp4');
  });

  it_('the limit is the one the database names: a file of that size moves in, one byte more is refused unread', async () => {
    const r = rig(provider);
    (r.storage as { storageFileMaxBytes: number }).storageFileMaxBytes = 1000;
    const fits = pattern(1000);
    await r.put('fits.mp4', fits, 's3');
    await r.put('over.mp4', pattern(1001), 's3');
    expect(await relocateStorageFile(r.storage, r.owner, 'fits.mp4', null)).toBe('moved');
    expect((await r.row('fits.mp4'))?.blobRef).toBeUndefined();
    expect(sha((await r.storage.getStorageFile(r.owner, 'fits.mp4'))?.data)).toBe(sha(fits));
    const before = r.s3.requests.length;
    await expect(relocateStorageFile(r.storage, r.owner, 'over.mp4', null)).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(r.s3.requests.length).toBe(before);
    expect((await r.row('over.mp4'))?.blobRef).toBe('node:s3|p/over.mp4');
    expect(r.s3.objects.has('p/over.mp4')).toBe(true);
  });
});

describe('the largest file each database holds', () => {
  it('SQLite names exactly the largest value its driver takes, so no size it can hold is refused', () => {
    const storage = databases.get('sqlite') as unknown as { storageFileMaxBytes: number; db: { prepare: (q: string) => { get: (n: number) => unknown } } };
    // zeroblob gives the length without the memory, and the driver applies its limit to it.
    const value = storage.db.prepare('SELECT length(zeroblob(?)) AS n');
    expect(value.get(storage.storageFileMaxBytes)).toEqual({ n: storage.storageFileMaxBytes });
    expect(() => value.get(storage.storageFileMaxBytes + 1)).toThrow(/too big/);
  });

  it('PostgreSQL names 1 GiB', (ctx) => {
    const storage = databases.get('postgres-kysely');
    if (!storage) return ctx.skip();
    expect(storage.storageFileMaxBytes).toBe(1024 * MB);
  });
});

describe('the client the node uses, over HTTP', () => {
  const listen = () => new Promise<number>(r => {
    const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => r(port)); });
  });

  it('every request of an upload in pieces is signed, and none leaves when the address is a private one of a person', async () => {
    const http = await startFakeS3({ port: await listen(), buckets: ['files'], accessKeyId: 'id', secretAccessKey: 'secret' });
    try {
      const spec: S3Spec = { kind: 's3', endpoint: http.url, region: 'us-east-1', bucket: 'files', accessKeyId: 'id', secretAccessKey: 'secret' };
      const store = storeFor(spec, 'trusted');
      const data = pattern(20 * MB + 3);
      const read = async (start: number, length: number) => data.subarray(start, start + length);
      expect(await putInPieces(store, 'p/ä film.mp4', { size: data.length, read }, 'video/mp4')).toBe(true);
      expect(http.get('files', 'p/ä film.mp4')?.body.equals(data)).toBe(true);
      await store.startPieces!('p/left', 'video/mp4');
      expect(http.unfinished('files')).toEqual(['p/left']);
      const { uploads } = await store.unfinishedUploads!('p/');
      expect(uploads.map(u => u.key)).toEqual(['p/left']);
      await store.abortUpload!(uploads[0]!.key, uploads[0]!.id);
      await store.abortUpload!(uploads[0]!.key, uploads[0]!.id);
      expect(http.unfinished('files')).toEqual([]);
      expect(http.refused()).toBe(0);

      // As in production, also when the test environment lets the node reach this computer.
      vi.stubEnv('AIMEAT_ALLOW_PRIVATE_EGRESS', 'false');
      vi.stubEnv('AIMEAT_DEV_MODE', 'false');
      const theirs = storeFor(spec, 'guarded', { fileStoreOwnerPrivateOrigins: [] as string[] } as AimeatConfig);
      await expect(putInPieces(theirs, 'p/x', { size: data.length, read }, 'video/mp4')).rejects.toMatchObject({ code: 'UNREACHABLE' });
      expect(http.unfinished('files')).toEqual([]);
    } finally { vi.unstubAllEnvs(); await http.close(); }
  });
});

describe('an upload that a stopped process left unfinished', () => {
  it('is aborted by the sweep when it is older than a day, and one that may still run is left', async () => {
    const storage = databases.get('sqlite')!;
    const s3 = fakeObjectStore('s3');
    const day = 24 * 60 * 60 * 1000;
    const begun = (key: string, ageMs: number) => s3.unfinished.set(`u&${key}`, { key, type: '', startedAt: new Date(Date.now() - ageMs).toISOString(), parts: new Map() });
    begun('p/old', 2 * day);
    begun('p/now', 60_000);
    begun('elsewhere/old', 2 * day);
    const r = await sweepStore({ storage, config: {} as AimeatConfig }, 'node:s3', s3.store, 'p/');
    expect([...s3.unfinished.values()].map(u => u.key).sort()).toEqual(['elsewhere/old', 'p/now']);
    expect(r).toMatchObject({ aborted: 1 });
  });

  it('a store that does not tell its unfinished uploads is swept as before', async () => {
    const s3 = fakeObjectStore('s3');
    s3.before = q => (q.query.has('uploads') ? refusal(403, 'AccessDenied') : undefined);
    const r = await sweepStore({ storage: databases.get('sqlite')!, config: {} as AimeatConfig }, 'node:s3', s3.store, 'p/');
    expect(r).toEqual({ storeId: 'node:s3', listed: 0, removed: 0 });
  });
});
