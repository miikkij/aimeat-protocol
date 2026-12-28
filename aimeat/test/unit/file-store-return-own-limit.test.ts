/**
 * @file test/unit/file-store-return-own-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The job that brings files back from a person's own store asks the file limit of that
 *   account: the number the operator gave it, or the node's when it has none
 *   (services/file-store/file-store-return.ts). Real SQLite storage and real moves; the store is in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/file-store-return-own-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { wrapStorageWithFileStores, type FileStoreTarget } from '../../src/storage/blob/file-store-wrap.js';
import type { BlobStore } from '../../src/storage/blob/blob-types.js';
import { returnUntakenFiles } from '../../src/services/file-store/file-store-return.js';
import { setAccountLimits } from '../../src/services/operator/account-limits.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { standingAccount } from '../helpers/standing-account.js';

const MB = 1024 * 1024;
const NODE = 'aimeat-return-limit-001';
const OPERATOR = `carol@${NODE}`;
/** 700 kB: one fits in 1 MB, two fit in 2 MB, four are 2.7 MB. */
const SIZE = 700 * 1024;

let storage: Storage;
let into: FileStoreTarget | null;
let bytes: Map<string, Buffer>;

function store(): BlobStore {
  return {
    kind: 's3', describe: () => 'fake',
    async put(k: string, d: Buffer) { bytes.set(k, Buffer.from(d)); },
    async get(k: string) { return bytes.get(k) ?? null; },
    async getRange(k: string, start: number, len: number) { return bytes.get(k)?.subarray(start, start + len) ?? null; },
    async head(k: string) { const b = bytes.get(k); return b ? { size: b.length, contentType: 'application/octet-stream' } : null; },
    async delete(k: string) { bytes.delete(k); },
    async list() { return { objects: [] }; },
  } as unknown as BlobStore;
}
const cfg = (over: Partial<AimeatConfig>): AimeatConfig => ({ ...loadConfig({}).config, nodeId: NODE, storageMaxFileSizeMb: 1, ...over }) as AimeatConfig;
const target = (storeId: string): FileStoreTarget => ({ storeId, store: store(), prefix: 'p/' });

/** Four files of `owner` in `storeId`, which then takes none of them. */
async function fill(storeId: string, owner: string): Promise<void> {
  into = target(storeId);
  for (const n of ['a', 'b', 'c', 'd']) {
    await storage.createStorageFile({ key: `${n}.txt`, ownerGaii: owner, visibility: 'private', mimeType: 'text/plain', size: SIZE, data: Buffer.alloc(SIZE, 120), createdAt: '2026-11-01T00:00:00Z' });
  }
  into = null;
}
const run = (config: AimeatConfig) => returnUntakenFiles({ storage, config }, {
  targetOf: async id => ({ ...target(id), takes: { minBytes: 100 * MB, kinds: [] } }),
});
const inDatabase = async (owner: string) => (await storage.listStorageFiles(owner)).filter(f => !f.blobRef).length;
const own = async (config: AimeatConfig, who: string, files_mb: number) =>
  expect((await setAccountLimits({ storage, config }, { operatorGhii: OPERATOR, actorGaii: OPERATOR }, who, { files_mb })).ok).toBe(true);

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  bytes = new Map();
  wrapStorageWithFileStores(storage, { forWrite: async () => into, forRead: async () => store(), takesOf: async () => null });
  for (const name of ['alice', 'bob', 'carol']) await standingAccount(storage, name);
});

describe('the return of files from a person\'s own store', () => {
  it('stops at the smaller number the operator gave the account, and every file still reads', async () => {
    const config = cfg({ storageQuotaMb: 100 });
    const alice = `alice@${NODE}`;
    await own(config, 'alice', 1);
    await fill(`owner:${alice}/main`, alice);
    expect((await run(config))[0]).toMatchObject({ moved: 1, kept: 3, failed: 0 });
    expect(await inDatabase(alice)).toBe(1);
    for (const n of ['a', 'b', 'c', 'd']) expect((await storage.getStorageFile(alice, `${n}.txt`))?.data.length).toBe(SIZE);
  });

  it('uses the larger number the operator gave the account', async () => {
    const config = cfg({ storageQuotaMb: 1 });
    const alice = `alice@${NODE}`;
    await own(config, 'alice', 10);
    await fill(`owner:${alice}/main`, alice);
    expect((await run(config))[0]).toMatchObject({ moved: 4, failed: 0 });
    expect(await inDatabase(alice)).toBe(4);
  });

  it('holds the account together with its agents to its own number, when the node counts them together', async () => {
    const config = cfg({ storageQuotaMb: 100, quotaPerAccount: true });
    const [alice, helper] = [`alice@${NODE}`, `helper#alice@${NODE}`];
    await storage.createAgent({ name: 'helper', owner: 'alice', gaii: helper, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: '2026-11-01T00:00:00Z', lastSeen: '2026-11-01T00:00:00Z' } as never);
    await own(config, 'alice', 2);
    await fill(`owner:${alice}/main`, alice);
    await fill(`owner:${alice}/main`, helper);
    expect((await run(config))[0]).toMatchObject({ checked: 8, moved: 2, kept: 6 });
  });

  it('use kept: an account with no number of its own has the node\'s', async () => {
    const config = cfg({ storageQuotaMb: 2 });
    const bob = `bob@${NODE}`;
    await own(config, 'alice', 1);
    await fill(`owner:${bob}/main`, bob);
    expect((await run(config))[0]).toMatchObject({ moved: 2, kept: 2 });
  });

  it('use kept: a file in the node\'s own store comes back whatever the account\'s number is', async () => {
    const config = cfg({ storageQuotaMb: 100 });
    const alice = `alice@${NODE}`;
    await own(config, 'alice', 1);
    await fill('node:main', alice);
    expect((await run(config))[0]).toMatchObject({ moved: 4 });
  });
});
