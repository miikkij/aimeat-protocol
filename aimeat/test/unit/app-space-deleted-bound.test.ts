/**
 * @file test/unit/app-space-deleted-bound.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much of an app space's deleted keys the node keeps (services/app-space/memory.ts
 *   deleteSpaceKey), on both providers: at most the space's own limits again on each side, the oldest go
 *   first and the newest always stays, whoever deletes. A delete makes room at once and is never refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-space-deleted-bound.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx scripts/test-unit-postgres.ts test/unit/app-space-deleted-bound.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92).
 */
import { describe, it, expect, vi } from 'vitest';
import { twoProviders, people, NODE, type TestStorage } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { deleteSpaceKey, listSpaceKeys, readSpaceKey, writeSpaceKey, SPACE_KEY_PREFIX } from '../../src/services/app-space/memory.js';
import { spaceUsageView } from '../../src/services/app-space/usage.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { appSpaceOwner } from '../../src/utils/app-id.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { AppRecord, MemoryRecord } from '../../src/storage/interface.js';

const DB = process.env.DATABASE_URL;
requirePostgresWhenAsked('app-space-deleted-bound');
const { names, storageOf } = twoProviders(['sqlite', ...(DB ? ['postgres-kysely'] : [])]);

const MB = 1024 * 1024;
const BIG = 'x'.repeat(900 * 1024);

describe.each(names)('the deleted keys of an app space (%s)', (name) => {
  /** One app of a new owner, with the limits the test sets. */
  async function space(limits: Partial<AimeatConfig>) {
    const s: TestStorage = storageOf(name);
    const p = await people(s);
    await s.createApp({
      ownerGaii: p.aliceGhii, ownerName: p.alice, filename: 'game.html', versionNumber: 1, manifest: { name: 'game' } as AppRecord['manifest'],
      mimeType: 'text/html', size: 6, data: Buffer.from('<html>'), createdAt: new Date().toISOString(),
    } as AppRecord);
    const appId = (await s.getAppIdentityByApp(p.aliceGhii, 'game.html'))!.appId;
    const deps = { storage: s, config: { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example', ...limits } as AimeatConfig };
    const owner = callerFromAuth({ sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] }, NODE, s);
    const agent = callerFromAuth({ sub: p.star, owner: p.alice, roles: ['agent'], scopes: ['*'] }, NODE, s);
    const holder = (side: 'live' | 'draft' = 'live') => appSpaceOwner(appId, side);
    return {
      s, deps, appId, owner, agent, holder,
      put: (key: string, value: unknown, side: 'live' | 'draft' = 'live', caller: CallerContext = owner) => writeSpaceKey(deps, { caller, appId, key, value, side }),
      del: (key: string, side: 'live' | 'draft' = 'live', caller: CallerContext = owner) => deleteSpaceKey(deps, { caller, appId, key, side }),
      bin: async (side: 'live' | 'draft' = 'live') => (await s.listBinnedMemory(holder(side), { limit: 20_000 })).map(r => ({ key: r.key.slice(SPACE_KEY_PREFIX.length), bytes: r.byteSize })),
    };
  }
  const bytes = (rows: Array<{ bytes: number }>) => rows.reduce((n, r) => n + r.bytes, 0);

  it('hold at most the space\'s size again, and the oldest go first', async () => {
    const f = await space({ appSpaceQuotaMb: 2 });
    for (let i = 0; i < 6; i++) {
      expect((await f.put(`levels.n${i}`, BIG)).ok).toBe(true);
      expect((await f.del(`levels.n${i}`)).ok).toBe(true);
    }
    const kept = await f.bin();
    expect(bytes(kept)).toBeLessThanOrEqual(2 * MB);
    expect(kept.map(r => r.key)).toEqual(['levels.n4', 'levels.n5']);
  });

  it('hold at most the space\'s number of keys, whoever of its builders deletes', async () => {
    const f = await space({ appSpaceMaxKeys: 3 });
    for (let i = 0; i < 8; i++) {
      const who = i % 2 ? f.agent : f.owner;
      expect((await f.put(`k${i}`, i, 'live', who)).ok).toBe(true);
      expect((await f.del(`k${i}`, 'live', who)).ok).toBe(true);
    }
    expect((await f.bin()).map(r => r.key)).toEqual(['k5', 'k6', 'k7']);
  });

  it('keep the last deleted key also when it alone passes the size', async () => {
    const f = await space({ appSpaceQuotaMb: 1 });
    await f.put('one', BIG);
    await f.del('one');
    // The operator made the space smaller after the write.
    await f.put('two', BIG);
    (f.deps.config as { appSpaceQuotaMb: number }).appSpaceQuotaMb = 0.5;
    expect((await f.del('two')).ok).toBe(true);
    expect((await f.bin()).map(r => r.key)).toEqual(['two']);
  });

  it('say how many older keys went, and the usage says what is kept and how long', async () => {
    const f = await space({ appSpaceMaxKeys: 2 });
    for (const k of ['a', 'b']) { await f.put(k, k); expect(await f.del(k)).toEqual({ ok: true, side: 'live', key: k }); }
    await f.put('c', 'c');
    expect(await f.del('c')).toEqual({ ok: true, side: 'live', key: 'c', older_removed: 1 });
    const usage = await spaceUsageView(f.deps, { caller: f.owner, appId: f.appId });
    expect(usage.ok && usage.deleted).toEqual({
      live: { keys: 2, bytes: 6 }, draft: { keys: 0, bytes: 0 },
      max_keys: 2, max_bytes: f.deps.config.appSpaceQuotaMb * MB, kept_days: f.deps.config.memoryDeleteGraceDays,
    });
  });

  it('at a production size: a delete reads no list below the limit and one page over it', async () => {
    const f = await space({ appSpaceMaxKeys: 3000 });
    const at = Date.now() - 3_600_000;
    for (let i = 0; i < 3000; i++) {
      const t = new Date(at).toISOString(), key = `${SPACE_KEY_PREFIX}old.${String(i).padStart(5, '0')}`;
      await f.s.setMemory({ key, ownerGaii: f.holder(), value: i, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: t, updatedAt: t } as MemoryRecord);
      if (i < 2999) await f.s.deleteMemory(f.holder(), key, f.owner.principal);
    }
    const listed = vi.spyOn(f.s, 'listBinnedMemory');
    await f.del('old.02999');
    expect(listed).toHaveBeenCalledTimes(0);
    for (let i = 0; i < 5; i++) { await f.put(`new.${i}`, i); await f.del(`new.${i}`); }
    expect(listed).toHaveBeenCalledTimes(5);
    listed.mockRestore();
    const kept = await f.bin();
    expect(kept).toHaveLength(3000);
    expect(kept.some(r => r.key === 'new.4')).toBe(true);
    expect(kept.some(r => r.key === 'old.00000')).toBe(false);
  }, 120_000);

  it('a space that held more from before is brought to its limit by the next delete', async () => {
    const f = await space({ appSpaceMaxKeys: 10 });
    const t = new Date(Date.now() - 3_600_000).toISOString();
    for (let i = 0; i < 1200; i++) {
      const key = `${SPACE_KEY_PREFIX}old.${String(i).padStart(5, '0')}`;
      await f.s.setMemory({ key, ownerGaii: f.holder(), value: i, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: t, updatedAt: t } as MemoryRecord);
      await f.s.deleteMemory(f.holder(), key, f.owner.principal);
    }
    await f.put('last', 1);
    expect(await f.del('last')).toMatchObject({ ok: true, older_removed: 1191 });
    const kept = (await f.bin()).map(r => r.key);
    expect(kept).toHaveLength(10);
    expect(kept).toContain('last');
  }, 120_000);

  it('USE KEPT: a full space makes room with one delete, and the new key is stored at once', async () => {
    const f = await space({ appSpaceQuotaMb: 1 });
    expect((await f.put('art', BIG)).ok).toBe(true);
    expect(await f.put('art2', BIG)).toMatchObject({ ok: false, code: 'QUOTA_EXCEEDED' });
    for (let i = 0; i < 4; i++) {
      expect((await f.del(i ? `art${i}x` : 'art')).ok).toBe(true);
      expect((await f.put(`art${i + 1}x`, BIG)).ok).toBe(true);
    }
    const live = await listSpaceKeys(f.deps, { caller: f.owner, appId: f.appId });
    expect(live.ok && live.items.map(i => i.key)).toEqual(['art4x']);
  });

  it('USE KEPT: a deleted key can be put back, and a delete on the draft side takes nothing of the live side', async () => {
    const f = await space({ appSpaceMaxKeys: 2 });
    await f.put('levels.one', { rows: 3 });
    await f.del('levels.one');
    for (let i = 0; i < 6; i++) { await f.put(`d${i}`, i, 'draft'); await f.del(`d${i}`, 'draft'); }
    expect((await f.bin('draft')).map(r => r.key)).toEqual(['d4', 'd5']);
    expect((await f.bin()).map(r => r.key)).toEqual(['levels.one']);
    expect(await f.s.restoreMemory(f.holder(), `${SPACE_KEY_PREFIX}levels.one`)).toBe(true);
    const back = await readSpaceKey(f.deps, { caller: f.owner, appId: f.appId, key: 'levels.one' });
    expect(back).toMatchObject({ ok: true, value: { rows: 3 } });
  });

  it('USE KEPT: another app keeps its deleted keys', async () => {
    const f = await space({ appSpaceMaxKeys: 2 });
    const other = await space({ appSpaceMaxKeys: 2 });
    await other.put('theirs', 1); await other.del('theirs');
    for (let i = 0; i < 5; i++) { await f.put(`k${i}`, i); await f.del(`k${i}`); }
    expect((await other.bin()).map(r => r.key)).toEqual(['theirs']);
  });

  it('USE KEPT: a key that is not there is 404 and ends nothing', async () => {
    const f = await space({ appSpaceMaxKeys: 1 });
    await f.put('a', 1); await f.del('a');
    expect(await f.del('b')).toMatchObject({ ok: false, status: 404 });
    expect((await f.bin()).map(r => r.key)).toEqual(['a']);
  });
});
