/**
 * @file test/unit/file-store-move-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's move of their files from their own store back to the server holds the size limit
 *   an upload to that place has (services/file-store/owner-file-store-actions.ts moveOwnerFiles): into the
 *   database the per-file limit, into a store of the server the large-file limit. A larger file stays in the
 *   person's store, readable, and the answer names it with the limit; it is not counted in `remaining`, so a
 *   caller that goes on until nothing remains stops. Real SQLite storage through the file store wrapper.
 * @usage cd aimeat && pnpm exec vitest run test/unit/file-store-move-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, decision U3-14).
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
import { moveOwnerFiles } from '../../src/services/file-store/owner-file-store-actions.js';
import { updateOwnerStores } from '../../src/services/file-store/owner-file-store.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const MB = 1024 * 1024;
const N = 'node-1';
const BOB = `bob@${N}`;
const OWN = `owner:${BOB}/main`;
const config = { ...loadConfig().config, nodeId: N, storageMaxFileSizeMb: 1, storageMaxChunkedFileSizeGb: 2 / 1024 } as AimeatConfig;
const who = { account: 'bob', operator: false };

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
let own: ReturnType<typeof fakeStore>;
let node: ReturnType<typeof fakeStore>;
beforeEach(async () => {
  home.target = null;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  [own, node] = [fakeStore(), fakeStore()];
  let into: FileStoreTarget | null = { storeId: OWN, store: own, prefix: 'p/' };
  wrapStorageWithFileStores(storage, { forWrite: async () => into, forRead: async id => (id === OWN ? own : node), takesOf: async () => null });
  await updateOwnerStores({ storage, config }, 'bob', () => ({
    spec: 'aimeat.owner-file-stores/v2', owner: 'bob', default: 'main',
    stores: [{ name: 'main', storeId: OWN, target: { kind: 'azure', account: 'a', container: 'c', endpoint: '' }, prefix: 'p/', credential: '', connectedAt: '', connectedBy: BOB }],
  }));
  for (const [key, bytes] of [['a-big.bin', 1.5 * MB], ['b-huge.bin', 2.5 * MB], ['c-edge.bin', MB], ['d-small.txt', 500]] as const) {
    await storage.createStorageFile({ key, ownerGaii: BOB, visibility: 'private', mimeType: 'application/octet-stream', size: bytes, data: Buffer.alloc(bytes, 120), createdAt: '2026-11-01T00:00:00Z' });
  }
  into = null;
});
const place = async (key: string) => (await storage.getStorageFileMeta(BOB, key))?.blobRef?.split('|')[0] ?? 'database';

async function moved(body: Parameters<typeof moveOwnerFiles>[2]) {
  const r = await moveOwnerFiles({ storage, config }, who, body);
  if (!r.ok) throw new Error(r.message);
  return r.data;
}

describe('a move back to the server holds the limit of an upload', () => {
  it('into the database: a file over the per-file limit stays in the store and is named; one at the limit moves', async () => {
    const r = await moved({ to: 'home' });
    expect(r).toMatchObject({ to: 'database', moved: 2, skipped: 0, failed: [], remaining: 0 });
    expect(r.too_large).toEqual({ count: 2, files: [
      { key: 'a-big.bin', size: 1.5 * MB, store: 'own:main', max_bytes: MB },
      { key: 'b-huge.bin', size: 2.5 * MB, store: 'own:main', max_bytes: MB },
    ] });
    expect([await place('a-big.bin'), await place('b-huge.bin')]).toEqual([OWN, OWN]);
    expect([await place('c-edge.bin'), await place('d-small.txt')]).toEqual(['database', 'database']);
    expect((await storage.getStorageFile(BOB, 'a-big.bin'))?.data.length).toBe(1.5 * MB);
  });

  it('files that stay take no room in a batch: a move of one file at a time ends with the small ones moved', async () => {
    const first = await moved({ to: 'home', limit: 1 });
    expect([first.moved, first.remaining, first.too_large.count]).toEqual([1, 1, 2]);
    const second = await moved({ to: 'home', limit: 1 });
    expect([second.moved, second.remaining, second.too_large.count]).toEqual([1, 0, 2]);
  });

  it('into a store of the server: the large-file limit holds, and what an upload may put there moves', async () => {
    home.target = { storeId: 'node:s3', store: node, prefix: 'n/' };
    const r = await moved({ to: 'home' });
    expect([r.to, r.moved, r.remaining]).toEqual(['node:s3', 3, 0]);
    expect(r.too_large).toEqual({ count: 1, files: [{ key: 'b-huge.bin', size: 2.5 * MB, store: 'own:main', max_bytes: 2 * MB }] });
    expect([await place('a-big.bin'), await place('b-huge.bin')]).toEqual(['node:s3', OWN]);
  });

  it('an object larger than its row says stays too', async () => {
    const ref = (await storage.getStorageFileMeta(BOB, 'd-small.txt'))!.blobRef!;
    own.map.set(ref.split('|').slice(1).join('|'), Buffer.alloc(1.2 * MB));
    const r = await moved({ to: 'home' });
    expect([r.moved, r.remaining, r.too_large.count]).toEqual([1, 0, 3]);
    expect(await place('d-small.txt')).toBe(OWN);
  });
});
