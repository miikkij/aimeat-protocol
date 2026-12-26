/**
 * @file test/unit/file-store-admin-move-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's move of files out of a store of the server into the database holds the size
 *   limit an upload into the database has (services/file-store/file-store-admin.ts moveFilesToNodeStore,
 *   quota.storage_max_file_size_mb). A larger file stays in its store, readable, and the answer names it with
 *   the limit. A move into another store of the server has no such limit, as before. Real SQLite storage
 *   through the file store wrapper.
 * @usage cd aimeat && pnpm exec vitest run test/unit/file-store-admin-move-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 59, decision 2).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileStoreTarget } from '../../src/storage/blob/file-store-wrap.js';

const home = vi.hoisted(() => ({ target: null as unknown }));
vi.mock('../../src/services/file-store/file-store-resolver.js', async (orig) => ({
  ...await orig<typeof import('../../src/services/file-store/file-store-resolver.js')>(),
  nodeTarget: async () => home.target,
}));

import { wrapStorageWithFileStores } from '../../src/storage/blob/file-store-wrap.js';
import type { BlobStore } from '../../src/storage/blob/blob-types.js';
import { moveFilesToNodeStore } from '../../src/services/file-store/file-store-admin.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const MB = 1024 * 1024;
const N = 'node-1';
const BOB = `bob@${N}`;
const S3 = 'node:s3';
const config = { ...loadConfig().config, nodeId: N, storageMaxFileSizeMb: 1 } as AimeatConfig;

function fakeStore() {
  const map = new Map<string, Buffer>();
  return {
    map, kind: 's3', describe: () => 'fake',
    async put(k: string, d: Buffer) { map.set(k, Buffer.from(d)); },
    async get(k: string) { return map.get(k) ?? null; },
    async getRange(k: string, start: number, len: number) { return map.get(k)?.subarray(start, start + len) ?? null; },
    async head(k: string) { const b = map.get(k); return b ? { size: b.length, contentType: 'application/octet-stream' } : null; },
    async delete(k: string) { map.delete(k); },
    async list() { return { objects: [] }; },
  } as unknown as BlobStore & { map: Map<string, Buffer> };
}

let storage: Storage;
let s3: ReturnType<typeof fakeStore>;
let archive: ReturnType<typeof fakeStore>;
beforeEach(async () => {
  home.target = null;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  [s3, archive] = [fakeStore(), fakeStore()];
  let into: FileStoreTarget | null = { storeId: S3, store: s3, prefix: 'n/' };
  wrapStorageWithFileStores(storage, { forWrite: async () => into, forRead: async id => (id === S3 ? s3 : archive), takesOf: async () => null });
  for (const [key, bytes] of [['a-big.bin', 1.5 * MB], ['b-edge.bin', MB], ['c-small.txt', 500]] as const) {
    await storage.createStorageFile({ key, ownerGaii: BOB, visibility: 'private', mimeType: 'application/octet-stream', size: bytes, data: Buffer.alloc(bytes, 120), createdAt: '2026-11-01T00:00:00Z' });
  }
  into = null;
});
const place = async (key: string) => (await storage.getStorageFileMeta(BOB, key))?.blobRef?.split('|')[0] ?? 'database';

async function move(opts: Parameters<typeof moveFilesToNodeStore>[1]) {
  const r = await moveFilesToNodeStore({ storage, config }, opts);
  if (!r.ok) throw new Error(r.message);
  return r.data;
}
const BIG = { owner: BOB, key: 'a-big.bin', size: 1.5 * MB, store: S3, max_bytes: MB };

describe('the operator\'s move into the database holds the limit of an upload', () => {
  it('a file over the limit stays in its store and is named; one at the limit moves', async () => {
    const r = await move({ from: S3 });
    expect(r).toMatchObject({ from: S3, to: null, moved: 2, skipped: 0, failed: [], remaining: 1, next: null });
    expect(r.too_large).toEqual({ count: 1, files: [BIG] });
    expect([await place('a-big.bin'), await place('b-edge.bin'), await place('c-small.txt')]).toEqual([S3, 'database', 'database']);
    expect((await storage.getStorageFile(BOB, 'a-big.bin'))?.data.length).toBe(1.5 * MB);
  });

  it('one file at a time: `next` goes past the file that stays, and the move ends', async () => {
    let after: string | null = null, moved = 0, calls = 0;
    const stayed: string[] = [];
    do {
      const r = await move({ from: S3, limit: 1, after });
      moved += r.moved;
      stayed.push(...r.too_large.files.map(f => f.key));
      after = r.next;
    } while (after && ++calls < 10);
    expect([moved, stayed, calls < 10]).toEqual([2, ['a-big.bin'], true]);
  });

  it('into another store of the server there is no such limit', async () => {
    home.target = { storeId: 'node:archive', store: archive, prefix: 'x/', takes: { minBytes: 0, kinds: [] } };
    const r = await move({ from: S3 });
    expect([r.moved, r.too_large.count]).toEqual([3, 0]);
    expect(await place('a-big.bin')).toBe('node:archive');
  });

  it('a file that the other store does not take would go to the database, so the limit holds for it', async () => {
    home.target = { storeId: 'node:archive', store: archive, prefix: 'x/', takes: { minBytes: 2 * MB, kinds: [] } };
    const r = await move({ from: S3 });
    expect([r.moved, r.too_large]).toEqual([2, { count: 1, files: [BIG] }]);
    expect(await place('a-big.bin')).toBe(S3);
  });

  it('an object larger than its row says stays too', async () => {
    const ref = (await storage.getStorageFileMeta(BOB, 'c-small.txt'))!.blobRef!;
    s3.map.set(ref.split('|').slice(1).join('|'), Buffer.alloc(1.2 * MB));
    const r = await move({ from: S3 });
    expect([r.moved, r.too_large.count]).toEqual([1, 2]);
    expect(await place('c-small.txt')).toBe(S3);
  });

  it('out of the database nothing is too large', async () => {
    await move({ from: S3 });
    home.target = { storeId: 'node:archive', store: archive, prefix: 'x/' };
    const r = await move({});
    expect([r.from, r.moved, r.too_large]).toEqual(['database', 2, { count: 0, files: [] }]);
  });
});
