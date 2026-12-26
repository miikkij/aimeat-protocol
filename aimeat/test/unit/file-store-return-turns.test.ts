/**
 * @file test/unit/file-store-return-turns.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The job that brings files back from the stores that do not take them reaches every store:
 *   the stores take turns, so a slow one does not hold the others, and a run ends. The database is a
 *   real SQLite and the moves are the real ones; the stores are in memory and the time is a counter
 *   that a store moves when it is asked.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (each store gets its own turn).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wrapStorageWithFileStores, type FileStoreTarget } from '../../src/storage/blob/file-store-wrap.js';
import { formatBlobRef, type BlobStore } from '../../src/storage/blob/blob-types.js';
import { returnUntakenFiles } from '../../src/services/file-store/file-store-return.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const MINUTE = 60_000;
const START = Date.parse('2026-12-20T03:37:00Z');
const OWNER = 'alice@node-1';
let clock = START;

beforeEach(() => { clock = START; vi.spyOn(Date, 'now').mockImplementation(() => clock); });
afterEach(() => { vi.restoreAllMocks(); });

/** `files` small files in each store; reading one from a store takes its `ms`. */
async function world(stores: Record<string, { files: number; ms: number; fail?: boolean }>) {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const targets = new Map<string, FileStoreTarget>();
  const lastRead: Record<string, number> = {};
  for (const [storeId, s] of Object.entries(stores)) {
    const store = {
      kind: 's3', describe: () => storeId,
      get: async () => { clock += s.ms; lastRead[storeId] = clock; if (s.fail) throw new Error('the store answered 503'); return Buffer.from('tiny'); },
      getRange: async () => Buffer.from('tiny'), put: async () => undefined, delete: async () => undefined, list: async () => ({ objects: [] }),
    } as unknown as BlobStore;
    targets.set(storeId, { storeId, store, prefix: 'p/', takes: { minBytes: 1024 * 1024, kinds: [] } });
    for (let i = 0; i < s.files; i++) {
      const key = `${storeId}/${String(i).padStart(4, '0')}.txt`;
      await storage.createStorageFile({
        key, ownerGaii: OWNER, visibility: 'private', mimeType: 'text/plain', size: 4, data: Buffer.alloc(0),
        createdAt: '2026-12-01T00:00:00Z', blobRef: formatBlobRef(storeId, `p/${key}`),
      });
    }
  }
  wrapStorageWithFileStores(storage, { forWrite: async () => null, forRead: async id => targets.get(id)?.store ?? null });
  const run = (maxMoves?: number) => returnUntakenFiles({ storage, config: {} as AimeatConfig }, { targetOf: async id => targets.get(id) ?? null, ...(maxMoves ? { maxMoves } : {}) });
  const left = async (storeId: string) => (await storage.countStorageFilesByStore()).find(p => p.store === storeId)?.count ?? 0;
  return { run, left, lastRead };
}

describe('the files come back from every store', () => {
  it('a slow store does not hold the others: they are done while it still has files', async () => {
    const w = await world({ 'node:a-slow': { files: 60, ms: MINUTE }, 'node:b': { files: 5, ms: 1000 }, 'node:c': { files: 5, ms: 1000 } });
    const results = await w.run();
    // One turn of five minutes for the slow store, and then the others.
    expect(w.lastRead['node:b']! - START).toBeLessThan(7 * MINUTE);
    expect(w.lastRead['node:c']! - START).toBeLessThan(7 * MINUTE);
    // The slow one goes on from where it was, and every file of it is counted once.
    expect(results.map(({ storeId, checked, moved, failed }) => ({ storeId, checked, moved, failed })).sort((a, b) => a.storeId.localeCompare(b.storeId))).toEqual([
      { storeId: 'node:a-slow', checked: 60, moved: 60, failed: 0 },
      { storeId: 'node:b', checked: 5, moved: 5, failed: 0 },
      { storeId: 'node:c', checked: 5, moved: 5, failed: 0 },
    ]);
    expect(await w.left('node:a-slow')).toBe(0);
  });

  it('a file that fails is tried once in a run, also when the store has several turns', async () => {
    const w = await world({ 'node:a': { files: 20, ms: MINUTE, fail: true }, 'node:b': { files: 2, ms: 1000 } });
    const a = (await w.run()).find(r => r.storeId === 'node:a');
    expect(a).toMatchObject({ checked: 20, moved: 0, failed: 20 });
    expect(await w.left('node:a')).toBe(20);
  });

  it('a run ends, and the next one goes on', async () => {
    const w = await world({ 'node:a': { files: 100, ms: 5 * MINUTE }, 'node:b': { files: 1, ms: 1 } });
    const [first] = (await w.run()).filter(r => r.storeId === 'node:a');
    expect(clock - START).toBeLessThan(4 * 60 * MINUTE);
    expect(first!.error).toMatch(/next run/);
    expect(first!.moved).toBeGreaterThan(10);
    const left = await w.left('node:a');
    expect(left).toBe(100 - first!.moved);
    await w.run();
    expect(await w.left('node:a')).toBeLessThan(left);
  });
});
