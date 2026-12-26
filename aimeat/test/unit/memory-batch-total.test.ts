/**
 * @file test/unit/memory-batch-total.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a memory batch counts towards the holder's quota is what it stores: a key that comes
 *   several times counts once, with its last value, and new content for a public record that waits for the
 *   owner frees no room, because it is not stored. Real storage, both providers.
 * @structure a repeated key · new content that waits for the owner · uses kept
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-batch-total.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 73, F-9eb24b659e).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { writeMemoryBatch } from '../../src/services/memory/batch-write.js';
import { createMemoryDbService } from '../../src/services/db/index.js';
import type { BulkWriteItem } from '../../src/services/db/memory-db-service.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('memory-batch-total');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-local-001-dev';
const KB = 1024, MB = 1024 * KB;
const config = { ...loadConfig().config, nodeId: NODE, memoryMaxValueSizeKb: 100, memoryQuotaMb: 1, contentAccess: 'open' } as AimeatConfig;
const text = (kb: number): string => 'x'.repeat(kb * KB - 2);

describe.each(names)('on %s', (backend) => {
  let storage: Storage, ALICE = '', SCOUT = '';
  beforeEach(async () => {
    storage = storageOf(backend);
    const alice = `alice${randomUUID().slice(0, 8)}`;
    ALICE = `${alice}@${NODE}`;
    SCOUT = `scout#${ALICE}`;
    const at = new Date().toISOString();
    await storage.createOwner({ name: alice, displayName: alice, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: alice, nodeId: NODE, ghii: ALICE, displayName: alice, verificationLevel: 0, ownerName: alice, createdAt: at, updatedAt: at } as never);
    await storage.createAgent({ name: 'scout', owner: alice, gaii: SCOUT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at } as never);
  });
  const put = (ownerGaii: string, key: string, kb: number, visibility: MemoryRecord['visibility'] = 'private') => {
    const at = new Date().toISOString();
    return storage.setMemory({ key, ownerGaii, value: text(kb), visibility, tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  };
  const batch = (holder: string, items: BulkWriteItem[], opts: { waits?: boolean; maxKeys?: number; mode?: 'skip' } = {}) => writeMemoryBatch(
    { storage, config, memoryDb: createMemoryDbService(storage, { nodeId: NODE }) },
    { principal: holder, targetGaii: holder, session: { roles: ['owner'] }, ...(opts.waits ? { publishRequester: { principal: holder, kind: 'agent', sub: holder } } : {}) },
    items,
    { ...(opts.mode ? { mode: opts.mode } : {}), quota: { maxKeysPerOwner: opts.maxKeys ?? 1000, maxValueSizeBytes: 100 * KB, totalQuotaBytes: MB } }, 'bulk',
  );
  const held = (holder: string): Promise<number> => storage.sumMemoryBytes(holder);

  it('one stored key named many times makes room once, so the batch stays within the quota', async () => {
    for (let i = 0; i < 5; i++) await put(ALICE, `kept.${i}`, 90);
    const again = Array.from({ length: 20 }, () => ({ key: 'kept.0', value: 'small' }));
    const large = Array.from({ length: 20 }, (_, i) => ({ key: `new.${i}`, value: text(90) }));
    const out = await batch(ALICE, [...again, ...large]);
    expect(await held(ALICE)).toBeLessThanOrEqual(MB);
    expect(out.items.filter(i => i.status === 'failed').every(i => i.reason === 'memory quota exceeded')).toBe(true);
    // 360 KB were left beside the small value: seven more of 90 KB fit into 1024.
    expect(out.created).toBe(7);
  });

  it('a new key named twice counts as one key and with its last value', async () => {
    const out = await batch(ALICE, [{ key: 'a', value: text(90) }, { key: 'a', value: 'small' }, { key: 'b', value: 1 }], { maxKeys: 2 });
    expect(out.failed).toBe(0);
    expect((await storage.getMemory(ALICE, 'a'))!.value).toBe('small');
    expect((await storage.getMemory(ALICE, 'b'))!.value).toBe(1);
    // The small value is what is held: eleven of 90 KB fit beside it, and not ten.
    const more = await batch(ALICE, Array.from({ length: 20 }, (_, i) => ({ key: `new.${i}`, value: text(90) })));
    expect(more.created).toBe(11);
  });

  it('new content that waits for the owner makes no room for other entries of the batch', async () => {
    for (let i = 0; i < 10; i++) await put(SCOUT, `page.${i}`, 90, 'public');
    const smaller = Array.from({ length: 10 }, (_, i) => ({ key: `page.${i}`, value: 'small', visibility: 'public' as const }));
    const large = Array.from({ length: 10 }, (_, i) => ({ key: `new.${i}`, value: text(90) }));
    const out = await batch(SCOUT, [...smaller, ...large], { waits: true });
    expect(out.skipped).toBe(10);
    expect(out.publishRequests).toHaveLength(10);
    expect((await storage.getMemory(SCOUT, 'page.0'))!.value).toBe(text(90));
    expect(await held(SCOUT)).toBeLessThanOrEqual(MB);
    expect(out.created).toBe(1);
  });

  it('use kept: a batch that makes a record smaller has the room for what follows it', async () => {
    for (let i = 0; i < 10; i++) await put(ALICE, `kept.${i}`, 90, 'public');
    const smaller = Array.from({ length: 5 }, (_, i) => ({ key: `kept.${i}`, value: 'small', visibility: 'public' as const }));
    const out = await batch(ALICE, [...smaller, ...Array.from({ length: 5 }, (_, i) => ({ key: `new.${i}`, value: text(90) }))]);
    expect(out).toMatchObject({ updated: 5, created: 5, failed: 0 });
  });

  it('use kept: a repeated key is reported for each entry, its last value is stored, and skip leaves a stored key', async () => {
    await put(ALICE, 'kept', 1);
    const out = await batch(ALICE, [{ key: 'kept', value: 1 }, { key: 'kept', value: 2 }, { key: 'fresh', value: 1 }, { key: 'fresh', value: 2 }]);
    expect(out.items.map(i => i.status)).toEqual(['updated', 'updated', 'created', 'created']);
    expect((await storage.getMemory(ALICE, 'kept'))!.value).toBe(2);
    expect((await storage.getMemory(ALICE, 'fresh'))!.value).toBe(2);
    expect((await batch(ALICE, [{ key: 'kept', value: 3 }], { mode: 'skip' })).skipped).toBe(1);
    expect((await storage.getMemory(ALICE, 'kept'))!.value).toBe(2);
  });
});
