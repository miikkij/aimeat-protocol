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
 *   v1.1.0 — 2026-12-29 — The apps under one shared ceiling keep deleted keys within it together.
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

describe.each(names)('the deleted keys of the apps under one shared ceiling (%s)', (name) => {
  /** Apps of one new owner, by file name, under a shared ceiling of two values of BIG. */
  async function apps(files: string[], limits: Partial<AimeatConfig> = {}) {
    const s: TestStorage = storageOf(name);
    const p = await people(s);
    const deps = { storage: s, config: { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example', appSpaceOwnerQuotaMb: 2, ...limits } as AimeatConfig };
    const caller = callerFromAuth({ sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] }, NODE, s);
    const ids: Record<string, string> = {};
    for (const file of files) {
      await s.createApp({
        ownerGaii: p.aliceGhii, ownerName: p.alice, filename: `${file}.html`, versionNumber: 1, manifest: { name: file } as AppRecord['manifest'],
        mimeType: 'text/html', size: 6, data: Buffer.from('<html>'), createdAt: new Date().toISOString(),
      } as AppRecord);
      ids[file] = (await s.getAppIdentityByApp(p.aliceGhii, `${file}.html`))!.appId;
    }
    /** Write the key and delete it: what the delete answers. */
    const gone = async (file: string, key: string, side: 'live' | 'draft' = 'live', value: unknown = BIG) => {
      expect((await writeSpaceKey(deps, { caller, appId: ids[file], key, value, side })).ok).toBe(true);
      return deleteSpaceKey(deps, { caller, appId: ids[file], key, side });
    };
    const bin = async (file: string, side: 'live' | 'draft' = 'live') =>
      (await s.listBinnedMemory(appSpaceOwner(ids[file], side), { limit: 1000 })).map(r => r.key.slice(SPACE_KEY_PREFIX.length));
    return { s, ids, gone, bin, deps, caller };
  }

  it('hold at most the ceiling together: the oldest go first, whichever app they were deleted in', async () => {
    const f = await apps(['one', 'two', 'three']);
    expect(await f.gone('one', 'a')).toEqual({ ok: true, side: 'live', key: 'a' });
    expect(await f.gone('two', 'b', 'draft')).toEqual({ ok: true, side: 'draft', key: 'b' });
    expect(await f.gone('three', 'c')).toEqual({ ok: true, side: 'live', key: 'c', older_removed: 1 });
    expect([await f.bin('one'), await f.bin('two', 'draft'), await f.bin('three')]).toEqual([[], ['b'], ['c']]);
    expect(await f.gone('one', 'd', 'draft')).toMatchObject({ older_removed: 1 });
    expect([await f.bin('one', 'draft'), await f.bin('two', 'draft'), await f.bin('three')]).toEqual([['d'], [], ['c']]);
  });

  it('deletes in two apps at the same moment leave no more than the ceiling', async () => {
    const f = await apps(['one', 'two'], { appSpaceOwnerQuotaMb: 8 });
    for (const file of ['one', 'two']) for (const k of ['a', 'b', 'c']) {
      await writeSpaceKey(f.deps, { caller: f.caller, appId: f.ids[file], key: k, value: BIG, side: 'live' });
    }
    (f.deps.config as { appSpaceOwnerQuotaMb: number }).appSpaceOwnerQuotaMb = 2;
    const all = await Promise.all(['one', 'two'].flatMap(file => ['a', 'b', 'c'].map(key => deleteSpaceKey(f.deps, { caller: f.caller, appId: f.ids[file], key, side: 'live' }))));
    expect(all.every(r => r.ok)).toBe(true);
    expect((await f.bin('one')).length + (await f.bin('two')).length).toBe(2);
  });

  it('an organism\'s apps share the organism\'s ceiling, and the owner\'s other apps are not counted in it', async () => {
    const f = await apps(['own', 'club', 'team'], { appSpaceOrganismQuotaMb: 1 });
    const organism = `org-${f.ids.club}`;
    await f.s.setAppOrganism(f.ids.club, organism);
    await f.s.setAppOrganism(f.ids.team, organism);
    await f.gone('own', 'mine');
    await f.gone('club', 'a');
    expect(await f.gone('team', 'b')).toMatchObject({ older_removed: 1 });
    expect([await f.bin('own'), await f.bin('club'), await f.bin('team')]).toEqual([['mine'], [], ['b']]);
  });

  it('more than one page of old small keys goes in one delete, and the newest stays', async () => {
    const f = await apps(['one', 'two'], { appSpaceOwnerQuotaMb: 1 });
    const t = new Date(Date.now() - 3_600_000).toISOString(), holder = appSpaceOwner(f.ids.one, 'live');
    for (let i = 0; i < 1100; i++) {
      const key = `${SPACE_KEY_PREFIX}old.${String(i).padStart(5, '0')}`;
      await f.s.setMemory({ key, ownerGaii: holder, value: 'x'.repeat(1000), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: t, updatedAt: t } as MemoryRecord);
      await f.s.deleteMemory(holder, key, f.caller.principal);
    }
    (f.deps.config as { appSpaceOwnerQuotaMb: number }).appSpaceOwnerQuotaMb = 0.01;
    expect(await f.gone('two', 'last', 'live', 'y'.repeat(9000))).toMatchObject({ ok: true });
    expect(await f.bin('two')).toEqual(['last']);
    expect((await f.bin('one')).length).toBeLessThanOrEqual(1);
  }, 120_000);

  it('USE KEPT: below the ceiling a delete ends nothing and lists nothing, and another person\'s keys never count', async () => {
    const f = await apps(['one', 'two']);
    const other = await apps(['theirs']);
    await other.gone('theirs', 'x'); await other.gone('theirs', 'y');
    const listed = vi.spyOn(f.s, 'listBinnedAppSpaces');
    await f.gone('one', 'a'); await f.gone('two', 'b');
    expect(listed).toHaveBeenCalledTimes(0);
    await f.gone('two', 'c');
    listed.mockRestore();
    expect([await f.bin('one'), await f.bin('two'), await other.bin('theirs')]).toEqual([[], ['b', 'c'], ['x', 'y']]);
  });

  it('USE KEPT: a delete larger than the ceiling itself is kept, and it can be put back', async () => {
    const f = await apps(['one', 'two']);
    await f.gone('one', 'a');
    expect((await writeSpaceKey(f.deps, { caller: f.caller, appId: f.ids.two, key: 'big', value: BIG, side: 'live' })).ok).toBe(true);
    (f.deps.config as { appSpaceOwnerQuotaMb: number }).appSpaceOwnerQuotaMb = 0.5;
    expect(await deleteSpaceKey(f.deps, { caller: f.caller, appId: f.ids.two, key: 'big', side: 'live' })).toMatchObject({ ok: true, older_removed: 1 });
    expect(await f.s.restoreMemory(appSpaceOwner(f.ids.two, 'live'), `${SPACE_KEY_PREFIX}big`)).toBe(true);
    expect(await readSpaceKey(f.deps, { caller: f.caller, appId: f.ids.two, key: 'big' })).toMatchObject({ ok: true, value: BIG });
  });
});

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
