/**
 * @file test/unit/file-store-sweep-turns.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily sweep of the file stores ends, and it reaches every store: a store whose
 *   listing does not end takes turns with the others and stops at the run's limit, while a store of
 *   many pages is swept to its last page, over several turns when one is not enough. The stores are
 *   fakes in memory and the time is a counter the fakes move.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { BlobSpec, BlobStore } from '../../src/storage/blob/blob-types.js';
import type { Storage } from '../../src/storage/interface.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.parse('2026-12-20T03:37:00Z');
const OLD = new Date(START - 5 * DAY).toISOString();
const PREFIX = 'aimeat/n1/files/';
/** The unending listing ends here all the same, so a sweep without a limit fails the test and does not hang it. */
const LAST_PAGE = 5000;

let clock = START;
const stores: Partial<Record<BlobSpec['kind'], BlobStore>> = {};

vi.mock('../../src/services/notifications/push.js', () => ({}));
vi.mock('../../src/services/file-store/internal/file-store-specs.js', async (original) => ({
  ...await original<typeof import('../../src/services/file-store/internal/file-store-specs.js')>(),
  storeFor: (spec: BlobSpec) => stores[spec.kind],
}));

const { sweepFileStores } = await import('../../src/services/file-store/file-store-sweep.js');

const config = {
  nodeId: 'n1', fileStorePrefix: PREFIX,
  fileStoreS3Bucket: 'b', fileStoreS3AccessKeyId: 'id', fileStoreS3SecretAccessKey: 'fake',
  fileStoreAzureAccount: 'acc', fileStoreAzureContainer: 'c', fileStoreAzureCredential: 'ZmFrZQ==',
} as unknown as AimeatConfig;

/** A store of `pages`, each `perPage` old objects; one listing request takes `listMs`, one delete `deleteMs`. */
function pagedStore(kind: BlobSpec['kind'], o: { pages: number; perPage: number; listMs: number; deleteMs?: number; failAt?: number }) {
  const live = new Set<string>();
  const name = (p: number, i: number) => `${PREFIX}${kind}-${String(p).padStart(5, '0')}-${i}`;
  for (let p = 0; p < Math.min(o.pages, 500); p++) for (let i = 0; i < o.perPage; i++) live.add(name(p, i));
  const seen = { lists: 0, lastAt: 0, deleted: [] as string[], live };
  const store: BlobStore = {
    kind, describe: () => kind, put: async () => undefined, get: async () => null, getRange: async () => null,
    delete: async (key: string) => { clock += o.deleteMs ?? 0; live.delete(key); seen.deleted.push(key); },
    list: async (_prefix: string, next?: string) => {
      const p = next ? Number(next) : 0;
      seen.lists++;
      clock += o.listMs;
      seen.lastAt = clock;
      if (p === o.failAt) throw new Error('the store answered 503');
      const objects = Array.from({ length: o.perPage }, (_, i) => name(p, i)).filter(k => live.has(k))
        .map(key => ({ key, lastModified: OLD, size: 1 }));
      return { objects, ...(p + 1 < o.pages ? { next: String(p + 1) } : {}) };
    },
  };
  stores[kind] = store;
  return seen;
}

/** The rows of the node: `named` are the references a stored file holds. */
const ctxWith = (named: readonly string[] = []) => {
  const rows = new Set(named);
  return {
    config,
    storage: {
      getMemory: async () => null,
      listAllMemory: async () => ({ items: [], total: 0 }),
      storageFileBlobRefsIn: async (refs: string[]) => refs.filter(r => rows.has(r)),
    } as unknown as Storage,
  };
};

beforeEach(() => { clock = START; vi.spyOn(Date, 'now').mockImplementation(() => clock); });
afterEach(() => { vi.restoreAllMocks(); delete stores.s3; delete stores.azure; });

describe('a store whose listing does not end', () => {
  it('lets the store after it be swept early in the run', async () => {
    pagedStore('s3', { pages: LAST_PAGE, perPage: 0, listMs: MINUTE });
    const other = pagedStore('azure', { pages: 3, perPage: 4, listMs: 1000 });
    const [, second] = await sweepFileStores(ctxWith());
    expect(second).toMatchObject({ storeId: 'node:azure', listed: 12, removed: 12 });
    expect(other.live.size).toBe(0);
    expect(other.lastAt - START).toBeLessThan(60 * MINUTE);
  });

  it('is left before the next daily run starts, and the result says so', async () => {
    const endless = pagedStore('s3', { pages: LAST_PAGE, perPage: 0, listMs: MINUTE });
    pagedStore('azure', { pages: 1, perPage: 0, listMs: 1 });
    const [first, second] = await sweepFileStores(ctxWith());
    expect(clock - START).toBeLessThan(DAY);
    expect(endless.lists).toBeLessThan(LAST_PAGE);
    expect(first.error).toMatch(/not at its end/);
    expect(second.error).toBeUndefined();
  });

  it('keeps no other store waiting when an answer of its takes longer than a turn', async () => {
    const endless = pagedStore('s3', { pages: LAST_PAGE, perPage: 0, listMs: 10 * MINUTE });
    const other = pagedStore('azure', { pages: 2, perPage: 1, listMs: 1000 });
    await sweepFileStores(ctxWith());
    expect(other.live.size).toBe(0);
    expect(endless.lists).toBeLessThan(200);
  });
});

describe('a large store', () => {
  it('is swept to its last page over several turns, and keeps what a file names', async () => {
    // 300 pages at 6 s are 30 minutes of listing, and the deletes take more: many turns.
    const large = pagedStore('s3', { pages: 300, perPage: 5, listMs: 6000, deleteMs: 2000 });
    const other = pagedStore('azure', { pages: 40, perPage: 5, listMs: 30_000 });
    const kept = [`${PREFIX}s3-00000-2`, `${PREFIX}s3-00150-0`, `${PREFIX}s3-00299-4`];
    const [first, second] = await sweepFileStores(ctxWith(kept.map(k => `node:s3|${k}`)));
    expect([...large.live].sort()).toEqual(kept);
    expect(new Set(large.deleted).size).toBe(large.deleted.length);
    expect(first).toEqual({ storeId: 'node:s3', listed: 1500, removed: 1497 });
    expect(other.live.size).toBe(0);
    expect(second).toEqual({ storeId: 'node:azure', listed: 200, removed: 200 });
  });

  it('goes on inside a page when the deletes of one page take longer than a turn', async () => {
    const slow = pagedStore('s3', { pages: 2, perPage: 50, listMs: 1000, deleteMs: MINUTE });
    pagedStore('azure', { pages: 1, perPage: 1, listMs: 1000 });
    const [first] = await sweepFileStores(ctxWith([`node:s3|${PREFIX}s3-00000-0`]));
    expect([...slow.live]).toEqual([`${PREFIX}s3-00000-0`]);
    expect(first.removed).toBe(99);
    expect(first.error).toBeUndefined();
  });

  it('keeps the count of its earlier turns when it fails later, and the other store is swept', async () => {
    pagedStore('s3', { pages: 20, perPage: 1, listMs: MINUTE, failAt: 12 });
    const other = pagedStore('azure', { pages: 20, perPage: 1, listMs: MINUTE });
    const [first, second] = await sweepFileStores(ctxWith());
    expect(first).toMatchObject({ listed: 12, removed: 12, error: 'the store answered 503' });
    expect(second).toMatchObject({ listed: 20, removed: 20 });
    expect(other.live.size).toBe(0);
  });
});
