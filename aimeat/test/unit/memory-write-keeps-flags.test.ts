/**
 * @file test/unit/memory-write-keeps-flags.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write of a record that does not name its flag count or its CORS origins keeps both
 *   (security review portion 72, coherence C2): the storage methods, a partial update and the batch
 *   write, so a record that people's reports hide stays hidden when its owner writes it again. A write
 *   that names them sets them. A record that is written again while the deleted one is in the bin keeps
 *   the count of the deleted one. On real storage, both providers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-write-keeps-flags.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   2026-12-27 — The count follows a deleted record while it is in the bin (security review portion 72/73, 72-3).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, C2).
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { createMemoryDbService } from '../../src/services/db/index.js';
import { patchMemoryRecord } from '../../src/services/memory-patch/patch.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { withoutFlagHiddenMemory } from '../../src/services/moderation/flags.js';
import { updateMemoryRecord } from '../../src/services/record-cas.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('memory-write-keeps-flags');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-local-001-dev';
const KEY = 'garden.plan';
const ORIGINS = ['https://garden.example'];
const config = { ...loadConfig().config, nodeId: NODE, autoHideThreshold: 5 } as AimeatConfig;

describe.each(names)('on %s', (backend) => {
  let storage: Storage, alice = '', ALICE = '';
  beforeEach(async () => {
    setThisNodeId(NODE);
    storage = storageOf(backend);
    alice = `alice${randomUUID().slice(0, 8)}`;
    ALICE = `${alice}@${NODE}`;
    const at = new Date().toISOString();
    await storage.createOwner({ name: alice, displayName: alice, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: alice, nodeId: NODE, ghii: ALICE, displayName: alice, verificationLevel: 0, ownerName: alice, createdAt: at, updatedAt: at } as never);
    await storage.setMemory({ ...rec({ text: 'one' }), allowedOrigins: ORIGINS });
    await storage.incrementMemoryFlagCount(ALICE, KEY);
    await storage.incrementMemoryFlagCount(ALICE, KEY);
  });
  const rec = (value: unknown, version = 1): MemoryRecord => {
    const at = new Date().toISOString();
    return { key: KEY, ownerGaii: ALICE, value, visibility: 'public', tags: [], ttlHours: null, version, createdAt: at, updatedAt: at };
  };
  const now = async () => (await storage.getMemory(ALICE, KEY))!;
  const auth = () => ({ sub: alice, owner: alice, roles: ['owner'], scopes: [] as string[] });
  const patch = (value: unknown) => patchMemoryRecord({ storage, config }, {
    auth: auth(), caller: callerFromAuth(auth(), NODE, storage), reader: readerFor({ storage, config }, auth()), organismChecked: true,
  }, { key: KEY, patch: value, ownerScope: false });
  const write = (value: unknown) => writeMemoryRecord({ storage, config },
    { principal: ALICE, targetGaii: ALICE, scopes: [], roles: ['owner'] }, { key: KEY, value, visibility: 'public', pipeline: 'test' } as never);

  const writes: Array<[string, () => Promise<unknown>]> = [
    ['setMemory', () => storage.setMemory(rec({ text: 'two' }))],
    ['setMemoryIfVersion', () => storage.setMemoryIfVersion(rec({ text: 'two' }), 1)],
    ['bulkSetMemory', () => storage.bulkSetMemory([rec({ text: 'two' })])],
    ['a partial update', () => patch({ text: 'two' })],
    ['a whole-value write', () => write({ text: 'two' })],
    ['a batch write', () => createMemoryDbService(storage, { nodeId: NODE }).writeMany(
      ALICE, [{ key: KEY, value: { text: 'two' }, visibility: 'public', tags: [] }], { mode: 'overwrite', quota: { maxKeysPerOwner: 100, maxValueSizeBytes: 1024, totalQuotaBytes: 1024 * 1024 } })],
  ];
  for (const [name, run] of writes) {
    it(`${name} that names neither keeps the flag count and the origins`, async () => {
      await run();
      expect(await now()).toMatchObject({ value: { text: 'two' }, version: 2, flagCount: 2, allowedOrigins: ORIGINS });
    });
  }

  it('a trackable record keeps both, with its earlier version', async () => {
    await storage.setMemory({ ...rec({ text: 'two' }), trackable: true });
    await storage.setMemory(rec({ text: 'three' }));
    await storage.setMemoryIfVersion(rec({ text: 'four' }), 3);
    expect(await now()).toMatchObject({ value: { text: 'four' }, version: 4, flagCount: 2, allowedOrigins: ORIGINS });
    expect((await storage.listMemoryHistory(ALICE, KEY)).map((h) => h.version).sort()).toEqual([2, 3]);
  });

  it('a flag raised between the read and the write of a changed record is kept', async () => {
    await updateMemoryRecord(storage, ALICE, KEY, async () => {
      await storage.incrementMemoryFlagCount(ALICE, KEY);
      return { value: { text: 'two' } };
    });
    expect(await now()).toMatchObject({ value: { text: 'two' }, flagCount: 3, allowedOrigins: ORIGINS });
  });

  it('a record that a reviewer hid stays hidden after its owner writes it again, and a dismissed flag shows it', async () => {
    const id = `flag-${randomUUID()}`;
    await storage.createFlag({ id, targetType: 'memory', targetId: `${ALICE}::${KEY}`, flaggedBy: 'bob', reason: 'spam', status: 'actioned', createdAt: new Date().toISOString() });
    const shown = async () => (await withoutFlagHiddenMemory({ storage, config }, [await now()])).length;
    expect(await shown()).toBe(0);
    expect(await patch({ text: 'two' })).toMatchObject({ ok: true });
    expect(await shown()).toBe(0);
    await storage.updateFlag(id, { status: 'dismissed' });
    expect(await shown()).toBe(1);
  });

  it('use kept: a write that names them sets them, and origins named as undefined are cleared', async () => {
    await storage.setMemory({ ...rec({ text: 'two' }), flagCount: 0, allowedOrigins: ['https://other.example'] });
    expect(await now()).toMatchObject({ flagCount: 0, allowedOrigins: ['https://other.example'] });
    await storage.setMemoryIfVersion({ ...await now(), flagCount: 7, allowedOrigins: undefined }, 2);
    expect(await now()).toMatchObject({ flagCount: 7, version: 3 });
    expect((await now()).allowedOrigins).toBeUndefined();
    await storage.setMemory({ ...rec({ text: 'three' }), allowedOrigins: ORIGINS });
    await storage.setMemory({ ...rec({ text: 'four' }), allowedOrigins: undefined });
    expect((await now()).allowedOrigins).toBeUndefined();
  });

  it('a key in the bin keeps its flags and starts with no origins, whoever writes it again', async () => {
    for (const again of [() => storage.setMemory(rec({ text: 'new' })), () => patch({ text: 'new' }), () => write({ text: 'new' }), () => storage.createMemoryIfAbsent(rec({ text: 'new' }))]) {
      await storage.setMemory({ ...rec({ text: 'old' }), flagCount: 4, allowedOrigins: ORIGINS });
      expect(await storage.deleteMemory(ALICE, KEY, ALICE)).toBe(true);
      await again();
      expect(await now()).toMatchObject({ value: { text: 'new' }, flagCount: 4 });
      expect((await now()).allowedOrigins).toBeUndefined();
    }
  });

  it('a record that a reviewer hid stays hidden after its owner deletes it and writes it again', async () => {
    await storage.createFlag({ id: `flag-${randomUUID()}`, targetType: 'memory', targetId: `${ALICE}::${KEY}`, flaggedBy: 'bob', reason: 'spam', status: 'actioned', createdAt: new Date().toISOString() });
    for (const again of [() => write({ text: 'new' }), () => storage.createMemoryIfAbsent(rec({ text: 'new' })), () => storage.bulkSetMemory([rec({ text: 'new' })])]) {
      expect(await storage.deleteMemory(ALICE, KEY, ALICE)).toBe(true);
      await again();
      expect(await withoutFlagHiddenMemory({ storage, config }, [await now()])).toEqual([]);
    }
  });

  it('a record in the bin whose lifetime ended there keeps its flags too, and an expired one outside it does not', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const again of [() => storage.setMemory(rec({ text: 'new' })), () => storage.createMemoryIfAbsent(rec({ text: 'new' }))]) {
        for (const [binned, flagCount] of [[true, 4], [false, 0]] as const) {
          await storage.setMemory({ ...rec({ text: 'old' }), ttlHours: 1, flagCount: 4 });
          if (binned) expect(await storage.deleteMemory(ALICE, KEY, ALICE)).toBe(true);
          vi.setSystemTime(Date.now() + 2 * 3_600_000);
          await again();
          expect(await now()).toMatchObject({ value: { text: 'new' }, version: 1, flagCount });
        }
      }
    } finally { vi.useRealTimers(); }
  });

  it('use kept: a key whose deleted record left the bin starts with no flags, and a write that names a count sets it', async () => {
    expect(await storage.deleteMemory(ALICE, KEY, ALICE)).toBe(true);
    await storage.purgeDeletedMemory(new Date(Date.now() + 60_000).toISOString());
    await write({ text: 'new' });
    expect(await now()).toMatchObject({ value: { text: 'new' }, version: 1, flagCount: 0 });
    for (const again of [storage.setMemory.bind(storage), storage.createMemoryIfAbsent.bind(storage)]) {
      await storage.setMemory({ ...rec({ text: 'old' }), flagCount: 4 });
      expect(await storage.deleteMemory(ALICE, KEY, ALICE)).toBe(true);
      await again({ ...rec({ text: 'new' }), flagCount: 0 });
      expect(await now()).toMatchObject({ value: { text: 'new' }, flagCount: 0 });
    }
  });
});
