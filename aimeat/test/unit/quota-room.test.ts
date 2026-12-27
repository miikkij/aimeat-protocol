/**
 * @file test/unit/quota-room.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The last step of a write near its quota (services/quota/room.ts) and the bound of the bin
 *   (services/quota/bin-room.ts), on real storage: an ordinary write takes no lock, writes of every kind
 *   at one moment share the last room, a long write keeps its room until it is done, and the bin gives up
 *   its oldest records only when it holds more than one quota.
 * @structure the lock · the shared room · the bin
 * @usage cd aimeat && pnpm exec vitest run test/unit/quota-room.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { writeMemoryBatch } from '../../src/services/memory/batch-write.js';
import { deleteMemoryRecord, restoreMemoryRecord } from '../../src/services/memory-bin/bin.js';
import { patchMemoryRecord } from '../../src/services/memory-patch/patch.js';
import { createMemoryDbService } from '../../src/services/db/index.js';
import { memoryRoom, reserveRoom, writeInRoom } from '../../src/services/quota/room.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('quota-room');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-local-001-dev';
const KB = 1024, MB = 1024 * KB;
const base = { ...loadConfig().config, nodeId: NODE, memoryMaxValueSizeKb: 100 } as AimeatConfig;

describe.each(names)('on %s', (backend) => {
  let storage: Storage, config: AimeatConfig, alice = '', ALICE = '';
  beforeEach(async () => {
    storage = storageOf(backend);
    config = { ...base, memoryQuotaMb: 1 };
    alice = `alice${randomUUID().slice(0, 8)}`;
    ALICE = `${alice}@${NODE}`;
    const at = new Date().toISOString();
    await storage.createOwner({ name: alice, displayName: alice, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: alice, nodeId: NODE, ghii: ALICE, displayName: alice, verificationLevel: 0, ownerName: alice, createdAt: at, updatedAt: at } as never);
  });
  const deps = () => ({ storage, config });
  const write = async (key: string, kb: number): Promise<string> => {
    const r = await writeMemoryRecord(deps(), { principal: ALICE, targetGaii: ALICE, scopes: [], roles: ['owner'] },
      { key, value: 'x'.repeat(kb * KB - 2), visibility: 'private', pipeline: 'test' } as never);
    return r.ok ? 'ok' : r.code;
  };
  const patch = async (key: string, kb: number): Promise<string> => {
    const r = await patchMemoryRecord(deps() as never, { auth: { sub: alice, owner: alice, roles: ['owner'], scopes: [] }, caller: ALICE, organismChecked: true } as never,
      { key, value: { text: 'x'.repeat(kb * KB) } } as never);
    return r.ok ? 'ok' : (r as { code: string }).code;
  };
  const batch = async (prefix: string, count: number, kb: number): Promise<number> => {
    const items = Array.from({ length: count }, (_, i) => ({ key: `${prefix}.${i}`, value: 'x'.repeat(kb * KB) }));
    const r = await writeMemoryBatch({ ...deps(), memoryDb: createMemoryDbService(storage, { nodeId: NODE }) }, { principal: ALICE, targetGaii: ALICE, session: { roles: ['owner'] } }, items as never,
      { quota: { maxKeysPerOwner: 1000, maxValueSizeBytes: MB, totalQuotaBytes: config.memoryQuotaMb * MB } } as never, 'bulk');
    return r.created;
  };
  const who = (key: string) => ({ caller: ALICE, ownerName: alice, roles: ['owner'], scopes: [], key }) as never;
  const live = async (): Promise<number> => await storage.sumMemoryBytes(ALICE) - await storage.binnedMemoryBytes(ALICE);
  const inBin = async (): Promise<string[]> => (await storage.listBinnedMemory(ALICE, { limit: 100 })).map(r => r.key);

  it('an ordinary write takes no lock; one near the quota does', async () => {
    config.memoryQuotaMb = 10;
    const lock = vi.spyOn(storage, 'lockAppSpaceWrites');
    try {
      expect(await write('far', 90)).toBe('ok');
      expect(lock).not.toHaveBeenCalled();
      config.memoryQuotaMb = 1;
      for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) expect(await write(key, 90)).toBe('ok');
      expect(lock).toHaveBeenCalled();
      expect(lock.mock.calls.every(c => c[0] === `quota:memory:${ALICE}`)).toBe(true);
    } finally { lock.mockRestore(); }
  });

  it('single writes, patches and a batch at one moment share the last room', async () => {
    for (let i = 0; i < 8; i++) expect(await write(`fill.${i}`, 90)).toBe('ok');
    const out = await Promise.all([
      ...Array.from({ length: 4 }, (_, i) => write(`one.${i}`, 80)), ...Array.from({ length: 4 }, (_, i) => patch(`patch.${i}`, 80)), batch('many', 4, 80),
    ]);
    const landed = out.filter(o => o === 'ok').length + (out[8] as number);
    expect(landed).toBe(3);
    expect(await live()).toBeLessThanOrEqual(MB);
  });

  it('a write in the midst of others is never lost to room that none of them takes', async () => {
    config.memoryQuotaMb = 10;
    const out = await Promise.all(Array.from({ length: 40 }, (_, i) => write(`many.${i}`, 90)));
    expect(out.every(o => o === 'ok')).toBe(true);
  });

  it('a long write keeps its room until it is done, and gives it back when it fails', async () => {
    const room = await reserveRoom(deps(), memoryRoom(deps(), ALICE, 900 * KB));
    if (!room.ok) throw new Error(room.reason);
    expect(await write('beside', 90)).toBe('ok');
    expect(await write('too.much', 90)).toBe('QUOTA_EXCEEDED');
    room.release();
    room.release();
    expect(await write('too.much', 90)).toBe('ok');
    await expect(writeInRoom(deps(), memoryRoom(deps(), ALICE, 700 * KB), async () => { throw new Error('the disk stopped'); })).rejects.toThrow('the disk stopped');
    expect(await write('after', 90)).toBe('ok');
  });

  it('USE: what is deleted stays to be put back while the bin holds up to a quota; past it the oldest goes', async () => {
    const pause = () => new Promise(resolve => { setTimeout(resolve, 5); });
    for (let i = 0; i < 10; i++) { expect(await write(`old.${i}`, 90)).toBe('ok'); }
    for (let i = 0; i < 10; i++) { expect((await deleteMemoryRecord(deps() as never, who(`old.${i}`))).ok).toBe(true); await pause(); }
    // The room is there at once, and nothing of the bin was given up for it.
    for (let i = 0; i < 10; i++) expect(await write(`new.${i}`, 90)).toBe('ok');
    expect(await inBin()).toHaveLength(10);
    for (let i = 1; i < 6; i++) { expect((await deleteMemoryRecord(deps() as never, who(`new.${i}`))).ok).toBe(true); await pause(); }
    expect(await inBin(), 'a delete gives nothing up').toHaveLength(15);
    // Two quotas are full with the next ones: the oldest deletes end first, and no write is refused.
    for (let i = 0; i < 5; i++) expect(await write(`next.${i}`, 90)).toBe('ok');
    const kept = await inBin();
    expect(kept.length).toBeGreaterThanOrEqual(11);
    expect(kept.length).toBeLessThan(15);
    expect(kept[0]).toBe(`old.${15 - kept.length}`);
    expect(await storage.sumMemoryBytes(ALICE)).toBeLessThanOrEqual(2 * MB);
    expect(await restoreMemoryRecord(deps() as never, who('old.0'))).toMatchObject({ ok: false, code: 'NOT_RESTORABLE' });
    expect((await deleteMemoryRecord(deps() as never, who('new.0'))).ok).toBe(true);
    expect((await restoreMemoryRecord(deps() as never, who('old.9'))).ok).toBe(true);
  });

  it('an agent without memory:purge never ends what is in the bin; it is refused there, and with the permission it writes on', async () => {
    const byAgent = async (key: string, scopes: string[]): Promise<{ code: string; message: string }> => {
      const r = await writeMemoryRecord(deps(), { principal: `helper#${ALICE}`, targetGaii: ALICE, scopes, roles: ['agent'] },
        { key, value: 'x'.repeat(90 * KB - 2), visibility: 'private', pipeline: 'test', ownerScoped: true } as never);
      return r.ok ? { code: 'ok', message: '' } : { code: r.code, message: r.message };
    };
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 10; i++) expect(await write(`w.${round}.${i}`, 90)).toBe('ok');
      for (let i = 0; i < 10; i++) await storage.deleteMemory(ALICE, `w.${round}.${i}`, ALICE);
    }
    const before = await inBin();
    const plain = ['memory:write', 'memory:write-as-owner', 'memory:delete'];
    expect((await byAgent('first', plain)).code).toBe('ok');
    expect((await byAgent('second', plain)).code).toBe('ok');
    const refused = await byAgent('third', plain);
    expect(refused.code).toBe('QUOTA_EXCEEDED');
    expect(refused.message).toMatch(/of deleted records can still be put back here.*Nothing was stored.*account holder writes in person.*memory:purge.*7 days after each delete/s);
    expect(await inBin()).toEqual(before);
    expect((await byAgent('third', [...plain, 'memory:purge'])).code).toBe('ok');
    expect((await inBin()).length).toBeLessThan(before.length);
    expect(await write('in.person', 90)).toBe('ok');
  });

  it('a checkout of today stays in the bin when the oldest go: the day\'s count is read from it', async () => {
    const at = new Date().toISOString();
    const put = (key: string, createdAt: string) => storage.setMemory({ key, ownerGaii: ALICE, value: 'x'.repeat(90 * KB) as never, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt, updatedAt: at });
    await put('commerce.session.today', at);
    await put('commerce.session.before', new Date(Date.now() - 25 * 3_600_000).toISOString());
    for (const key of ['commerce.session.today', 'commerce.session.before']) await storage.deleteMemory(ALICE, key, ALICE);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 9; i++) expect(await write(`n.${round}.${i}`, 90)).toBe('ok');
      for (let i = 0; i < 9; i++) await storage.deleteMemory(ALICE, `n.${round}.${i}`, ALICE);
    }
    const kept = await inBin();
    expect(kept).toContain('commerce.session.today');
    expect(kept).not.toContain('commerce.session.before');
  });
});
