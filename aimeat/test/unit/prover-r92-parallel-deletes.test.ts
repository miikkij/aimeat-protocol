/**
 * @file test/unit/prover-r92-parallel-deletes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Several deletes of an extension's keys at the same moment (services/extension/internal/ctx.ts
 *   ctx.memory.delete, services/quota/bin-room.ts keepNewestBinned): the namespace keeps as many deleted keys
 *   as its limit allows, and the keys deleted now are the newest, so they stay restorable.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-r92-parallel-deletes.test.ts
 *   with DATABASE_URL (.env.test.postgres-kysely) both providers run.
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (change-prover, security review portion 92).
 */
import { describe, it, expect } from 'vitest';
import { twoProviders } from './erasure-test-kit.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';
import { loadConfig } from '../../src/config.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-r92-parallel-deletes');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const LIMIT = 40;

describe.each(names)('deletes of an extension\'s keys at the same moment (%s)', (name) => {
  it.each([[2, 40], [20, 5]])('%i at once keep as many deleted keys as the limit, the ones deleted now among them', async (AT_ONCE, rounds) => {
    const storage = storageOf(name);
    for (let round = 0; round < rounds; round++) {
      const owner = `ext:prover-${name}-${process.pid}-${Date.now()}-${AT_ONCE}-${round}`;
      const { memory } = buildExtensionCtx({
        capabilities: { network: true, ai: true, email: true, payments: true, declared: true },
        config: { ...loadConfig().config, memoryMaxKeysPerAgent: LIMIT }, storage: storage as never, extMemoryOwner: owner,
        caller: { gaii: 'alice@aimeat-local-001-dev', owner: 'alice', roles: ['owner'] } as never, extConfig: {}, logPrefix: 'test',
      });
      // The namespace's bin is full: LIMIT keys, deleted one after the other.
      for (let i = 0; i < LIMIT; i++) { await memory.set(`old${i}`, i); await memory.delete(`old${i}`); }
      const now = Array.from({ length: AT_ONCE }, (_, i) => `new${i}`);
      for (const key of now) await memory.set(key, 1);
      await Promise.all(now.map(key => memory.delete(key)));

      const kept = (await storage.listBinnedMemory(owner, { limit: 1000 })).map(r => r.key);
      expect({ round, kept: kept.length, ofNow: kept.filter(k => k.startsWith('new')).length })
        .toEqual({ round, kept: LIMIT, ofNow: AT_ONCE });
    }
  }, 120_000);
});
