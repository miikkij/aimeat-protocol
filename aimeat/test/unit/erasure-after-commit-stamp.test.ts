/**
 * @file test/unit/erasure-after-commit-stamp.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover run on 6ef0f7b407 (the sweeps after an erasure's commit delete only rows
 *   created up to the commit). Two writes through the real memory writer (services/memory/write.ts):
 *   A: a write of the erased account's own session that was in flight across the commit stamps its
 *      createdAt after the commit and lands before the sweep; the sweep must still remove it.
 *   B: the name's next holder overwrites a key where a raced write of the erased account sits; the
 *      writer keeps the old createdAt, and the sweep must still leave the new holder's record.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erasure-after-commit-stamp.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (change-prover run on the first version of the fix, which cut at the
 *     commit's time by createdAt: both red there; green once each sweep cuts by updatedAt at a line it
 *     reads just before it runs).
 *   v1.0.1 — 2026-12-21 — The writes name their pipeline, which MemoryWriteInput requires (check:test-types).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { eraseOwner } from '../../src/services/owner/erasure.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { twoProviders, people, NODE, now } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('erasure-after-commit-stamp');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;

async function register(s: Storage, name: string): Promise<string> {
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return `${name}@${NODE}`;
}

const ownerCaller = (ghii: string) => ({ principal: ghii, targetGaii: ghii, scopes: [], roles: ['owner'] });

describe.each(names)('the sweep after the commit and the writer\'s createdAt on %s', (name) => {
  it('A: a write of the erased account in flight across the commit does not outlive the sweep', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const ghii = p.aliceGhii;
    const target = s as unknown as Record<string, unknown>;
    const realGet = s.getMemory.bind(s);
    const realSubtree = s.deleteMemorySubtree.bind(s);
    let entered!: () => void;
    let release!: () => void;
    const began = new Promise<void>(r => { entered = r; });
    const released = new Promise<void>(r => { release = r; });
    let held = false;
    // The writer's read of the existing record (write.ts step "read before deciding the version") is
    // held until the erasure has committed.
    target.getMemory = async (ns: string, key: string) => {
      if (!held && ns === ghii && key === 'late.note') { held = true; entered(); await released; }
      return realGet(ns, key);
    };
    // The session of alice was authenticated before the erasure started; its write is in flight.
    const write = writeMemoryRecord({ storage: s, config }, ownerCaller(ghii),
      { key: 'late.note', value: { text: 'written by the erased person' }, visibility: 'private', pipeline: 'test.erasure-stamp' });
    await began;
    let landed = false;
    target.deleteMemorySubtree = async (ns: string, base: string, writtenUpTo?: string) => {
      const r = await realSubtree(ns, base, writtenUpTo);
      if (!landed && ns === ghii && base === 'signals.visibility.month') {
        // After the commit (the counter sweep runs after it), before the memory sweep: the write lands.
        landed = true;
        await new Promise(r2 => setTimeout(r2, 5));
        release();
        expect((await write).ok).toBe(true);
      }
      return r;
    };
    try {
      await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    } finally {
      delete target.deleteMemorySubtree;
      delete target.getMemory;
    }
    expect(landed).toBe(true);
    // Nobody holds the name: the record is the erased person's, and the next holder would receive it.
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(await s.getMemory(ghii, 'late.note'), 'the erased person\'s record after the sweep').toBeNull();
  }, 60_000);

  it('B: the next holder\'s overwrite of a raced record stays after the sweep', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const ghii = p.aliceGhii;
    const target = s as unknown as Record<string, unknown>;
    const realSubtree = s.deleteMemorySubtree.bind(s);
    const before = new Date(Date.now() - 60_000).toISOString();
    let registered = false;
    target.deleteMemorySubtree = async (ns: string, base: string, writtenUpTo?: string) => {
      const r = await realSubtree(ns, base, writtenUpTo);
      if (!registered && ns === ghii && base === 'signals.visibility.month' && !(await s.getOwner(p.alice))) {
        registered = true;
        // A write of the erased account that raced the cascade: created before the commit.
        const raced: MemoryRecord = { key: 'profile.bio', ownerGaii: ghii, value: { text: 'old' }, visibility: 'private',
          tags: [], ttlHours: null, version: 1, createdAt: before, updatedAt: before };
        await s.setMemory(raced);
        // The new holder registers the freed name and saves their bio.
        await register(s, p.alice);
        await new Promise(r2 => setTimeout(r2, 5));
        const w = await writeMemoryRecord({ storage: s, config }, ownerCaller(ghii),
          { key: 'profile.bio', value: { text: 'the new holder' }, visibility: 'private', pipeline: 'test.erasure-stamp' });
        expect(w.ok).toBe(true);
      }
      return r;
    };
    try {
      await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    } finally {
      delete target.deleteMemorySubtree;
    }
    expect(registered).toBe(true);
    expect(await s.getOwner(p.alice)).not.toBeNull();
    const bio = await s.getMemory(ghii, 'profile.bio');
    expect(bio, 'the new holder\'s record after the sweep').not.toBeNull();
    expect((bio!.value as { text: string }).text).toBe('the new holder');
  }, 60_000);
});
