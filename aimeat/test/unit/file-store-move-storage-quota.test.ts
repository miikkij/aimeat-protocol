/**
 * @file test/unit/file-store-move-storage-quota.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's move of their files from their own store to the server asks the storage quota of the
 *   account, as an upload and the daily return do (services/file-store/owner-file-store-actions.ts
 *   moveOwnerFiles, internal/quota-room.ts): a file over it stays in the person's store, readable, and the
 *   answer names it in `over_quota`. The account's own number and the whole account's count hold too.
 *   Use kept: a move with room, one out of the server, and one between a person's own stores ask no quota.
 * @usage cd aimeat && pnpm exec vitest run test/unit/file-store-move-storage-quota.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileStoreTarget } from '../../src/storage/blob/file-store-wrap.js';

const places = vi.hoisted(() => ({ home: null as unknown, chosen: {} as Record<string, unknown> }));
vi.mock('../../src/services/file-store/file-store-resolver.js', async (orig) => ({
  ...await orig<typeof import('../../src/services/file-store/file-store-resolver.js')>(),
  nodeTarget: async () => places.home,
  resolveChoice: async (_ctx: unknown, _ghii: string, to: string) => ({ ok: true, target: places.chosen[to] }),
}));

import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { moveOwnerFiles } from '../../src/services/file-store/owner-file-store-actions.js';
import { updateOwnerStores } from '../../src/services/file-store/owner-file-store.js';
import { setAccountLimits } from '../../src/services/operator/account-limits.js';
import type { BlobStore } from '../../src/storage/blob/blob-types.js';
import { wrapStorageWithFileStores } from '../../src/storage/blob/file-store-wrap.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';

const MB = 1024 * 1024;
const N = 'node-1';
const BOB = `bob@${N}`;
const HELPER = `helper#bob@${N}`;
const OWN = `owner:${BOB}/main`;
const OTHER = `owner:${BOB}/second`;
const who = { account: 'bob', operator: false };
let config: AimeatConfig;

function fakeStore() {
  const map = new Map<string, Buffer>();
  return {
    kind: 's3', describe: () => 'fake',
    async put(k: string, d: Buffer) { map.set(k, Buffer.from(d)); },
    async get(k: string) { return map.get(k) ?? null; },
    async getRange(k: string, start: number, len: number) { return map.get(k)?.subarray(start, start + len) ?? null; },
    async head(k: string) { const b = map.get(k); return b ? { size: b.length, contentType: 'application/octet-stream' } : null; },
    async delete(k: string) { map.delete(k); },
    async list() { return { objects: [] }; },
  } as unknown as BlobStore;
}

let storage: Storage;
let into: FileStoreTarget | null;
let stores: Record<string, FileStoreTarget>;
beforeEach(async () => {
  config = { ...loadConfig({}).config, nodeId: N, storageMaxFileSizeMb: 5, storageQuotaMb: 3 } as AimeatConfig;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await standingAccount(storage, 'bob');
  stores = Object.fromEntries([OWN, OTHER, 'node:s3'].map(id => [id, { storeId: id, store: fakeStore(), prefix: 'p/' }]));
  places.home = null;
  places.chosen = { 'own:main': stores[OWN], 'own:second': stores[OTHER], 'node:s3': stores['node:s3'] };
  into = null;
  wrapStorageWithFileStores(storage, { forWrite: async () => into, forRead: async id => stores[id]!.store, takesOf: async () => null });
  await updateOwnerStores({ storage, config }, 'bob', () => ({
    spec: 'aimeat.owner-file-stores/v2', owner: 'bob', default: 'main',
    stores: [['main', OWN], ['second', OTHER]].map(([name, storeId]) => ({
      name: name!, storeId: storeId!, target: { kind: 'azure' as const, account: 'a', container: name!, endpoint: '' }, prefix: 'p/', credential: '', connectedAt: '', connectedBy: BOB,
    })),
  }));
});

const put = async (key: string, mb: number, where: string | null, ownerGaii = BOB): Promise<void> => {
  into = where ? stores[where]! : null;
  await storage.createStorageFile({ key, ownerGaii, visibility: 'private', mimeType: 'application/octet-stream', size: mb * MB, data: Buffer.alloc(mb * MB, 120), createdAt: '2026-11-01T00:00:00Z' });
};
const place = async (key: string, ownerGaii = BOB) => (await storage.getStorageFileMeta(ownerGaii, key))?.blobRef?.split('|')[0] ?? 'database';
async function moved(body: Parameters<typeof moveOwnerFiles>[2]) {
  const r = await moveOwnerFiles({ storage, config }, who, body);
  if (!r.ok) throw new Error(r.message);
  return r.data;
}

describe('a move from a person\'s own store to the server asks the storage quota', () => {
  beforeEach(async () => {
    await put('on-the-server.bin', 1, null);
    await put('a.bin', 1, OWN);
    await put('b.bin', 1.5, OWN);
    await put('c.bin', 1, OWN);
  });

  it.each([['the database', null], ['a store of the server', 'node:s3']])('into %s: a file over the quota stays, readable, and is named; a smaller one after it moves', async (_name, home) => {
    if (home) places.home = stores[home];
    const r = await moved({ to: 'home' });
    expect(r).toMatchObject({ moved: 2, skipped: 0, failed: [], remaining: 0, too_large: { count: 0 } });
    expect(r.over_quota).toEqual({ count: 1, files: [{ key: 'b.bin', size: 1.5 * MB, store: 'own:main', max_bytes: MB }] });
    expect([await place('a.bin'), await place('b.bin'), await place('c.bin')]).toEqual([home ?? 'database', OWN, home ?? 'database']);
    expect((await storage.getStorageFile(BOB, 'b.bin'))?.data.length).toBe(1.5 * MB);
  });

  it('a store of the server named by the caller asks it too', async () => {
    const r = await moved({ to: 'node:s3', from: 'own:main' });
    expect([r.moved, r.over_quota.count]).toEqual([2, 1]);
  });

  it('one file at a time comes to an end, with the file that stays named each time', async () => {
    const seen: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await moved({ to: 'home', limit: 1 });
      seen.push([r.moved, r.remaining]);
      if (r.remaining === 0) break;
    }
    expect(seen.at(-1)).toEqual([1, 0]);
    expect([await place('a.bin'), await place('b.bin'), await place('c.bin')]).toEqual(['database', OWN, 'database']);
  });

  it('the number the operator gave the account is the one that counts', async () => {
    const operator = `carol@${N}`;
    expect((await setAccountLimits({ storage, config }, { operatorGhii: operator, actorGaii: operator }, 'bob', { files_mb: 10 })).ok).toBe(true);
    expect(await moved({ to: 'home' })).toMatchObject({ moved: 3, over_quota: { count: 0, files: [] } });
  });

  it('with one quota for the whole account the files of the person\'s agents count', async () => {
    config = { ...config, quotaPerAccount: true };
    const at = '2026-11-01T00:00:00Z';
    await storage.createAgent({ name: 'helper', owner: 'bob', gaii: HELPER, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at } as never);
    await put('of-the-agent.bin', 1.5, null, HELPER);
    expect(await moved({ to: 'home' })).toMatchObject({ moved: 0, over_quota: { count: 3 } });
  });
});

describe('use kept', () => {
  it('files with room all move, and nothing is named', async () => {
    await put('a.bin', 1, OWN);
    await put('b.bin', 2, OWN);
    expect(await moved({ to: 'home' })).toMatchObject({ moved: 2, remaining: 0, over_quota: { count: 0, files: [] }, too_large: { count: 0 } });
  });

  it('out of the server, between own stores, and from the database to a store of the server ask no quota', async () => {
    await put('a.bin', 3, null);
    await put('b.bin', 2, OWN);
    config = { ...config, storageQuotaMb: 1 };
    expect(await moved({ to: 'node:s3', from: 'database' })).toMatchObject({ moved: 1, over_quota: { count: 0 } });
    expect(await moved({ to: 'own:second', from: 'own:main' })).toMatchObject({ moved: 1, over_quota: { count: 0 } });
    expect(await moved({ to: 'own:main' })).toMatchObject({ moved: 2, over_quota: { count: 0 } });
    expect([await place('a.bin'), await place('b.bin')]).toEqual([OWN, OWN]);
  });
});
