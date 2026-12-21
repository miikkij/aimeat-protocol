/**
 * @file test/unit/erasure-after-commit-holder.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sweeps after an account erasure's commit (services/owner/erasure.ts) and a person who
 *   registers the freed name while they run. The new person's first records (memory, service
 *   namespace, an agent's memory, the counters, the mandate book) stay; a row of the erased account
 *   last written before the new account was made, which a write that raced the cascade leaves, still goes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erasure-after-commit-holder.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial. Red before the fix on SQLite and on PostgreSQL: the sweep read
 *     "no holder" before its deletes and then removed the new person's records.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { eraseOwner } from '../../src/services/owner/erasure.js';
import { serviceNamespaceOf } from '../../src/utils/service-namespace.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { twoProviders, people, NODE, now } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('erasure-after-commit-holder');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

function record(ownerGaii: string, key: string, at: string): MemoryRecord {
  return { key, ownerGaii, value: { v: key }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at };
}

async function register(s: Storage, name: string): Promise<string> {
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return `${name}@${NODE}`;
}

describe.each(names)('the sweeps after the commit and a new holder of the name on %s', (name) => {
  it('keeps what the new holder made, and still removes what the erased account left', async () => {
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
        await s.setMemory(record(ghii, 'raced.note', before));
        // The name is free: a new person registers it, and their first requests write.
        await register(s, p.alice);
        await new Promise(r2 => setTimeout(r2, 5));
        const at = now();
        await s.setMemory(record(ghii, 'profile.first', at));
        await s.setMemory(record(serviceNamespaceOf(ghii), 'svc.first', at));
        await s.setMemory(record(p.star, 'agent.first', at));
        await s.setMemory(record(ghii, 'signals.behaviour.app.first', at));
        await s.setMemory(record(ghii, 'signals.errors.app.first', at));
        await s.setMemory(record('sys:mandate', `book.${ghii}`, at));
      }
      return r;
    };
    try {
      await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    } finally {
      delete target.deleteMemorySubtree;
    }
    expect(registered).toBe(true);
    expect(await s.getMemory(ghii, 'raced.note')).toBeNull();
    for (const [ns, key] of [
      [ghii, 'profile.first'], [serviceNamespaceOf(ghii), 'svc.first'], [p.star, 'agent.first'],
      [ghii, 'signals.behaviour.app.first'], [ghii, 'signals.errors.app.first'], ['sys:mandate', `book.${ghii}`],
    ] as const) {
      expect(await s.getMemory(ns, key), `${ns} ${key}`).not.toBeNull();
    }
  }, 60_000);
});
