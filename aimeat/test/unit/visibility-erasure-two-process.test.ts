/**
 * @file test/unit/visibility-erasure-two-process.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure on one node process while a second process on the same database
 *   merges the account's buffered visibility counts (services/visibility/visibility-counter.ts) or
 *   behaviour counts (behaviour-counter.ts). Several active processes on one database are a supported
 *   deployment (docs/it-adoption/18-scope-and-deployment-patterns.md, "Supported configurations"), and
 *   the erasure holds of a buffer are per process (services/erasure/holds.ts), so the second process
 *   does not see the erasure: its merge read the owner before the cascade and wrote after it. The
 *   merge reads the owner again after its write and removes what it wrote when the owner is gone.
 *
 *   The second process is a second copy of the counter modules (vi.resetModules), with its own
 *   buffer and its own holds, on the same storage; the erasure runs through the first copy.
 *   Security register finding F-6ead598f33. FAIL FIRST, 2026-12-13: both erasure tests were red on
 *   the code before the fix (the record was there after the erasure); the use test was green before
 *   and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/visibility-erasure-two-process.test.ts
 *   With PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/visibility-erasure-two-process.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (finding F-6ead598f33).
 */
import { describe, expect, it, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { VISIBILITY_MONTH_PREFIX } from '../../src/models/visibility-schemas.js';
import { behaviourAppKey } from '../../src/models/behaviour-schemas.js';
import { twoProviders, NODE, people, holdFirst } from './erasure-test-kit.js';

requirePostgresWhenAsked('visibility-erasure-two-process');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const visibilityConfig = {} as AimeatConfig;

/** The counter modules as a second process holds them: their own buffers and their own erasure holds. */
async function secondProcess() {
  vi.resetModules();
  const visibility = await import('../../src/services/visibility/visibility-counter.js');
  const behaviour = await import('../../src/services/visibility/behaviour-counter.js');
  return { visibility, behaviour };
}

/** Hold the second process's first write of a key under `prefix` until the erasure on the first process has ended. */
async function eraseWhileWriteHeld(s: Storage, alice: string, prefix: string, flush: () => Promise<void>): Promise<void> {
  const held = holdFirst(s, 'createMemoryIfAbsent', 'before', (a) => String((a[0] as { key: string }).key).startsWith(prefix));
  try {
    const merge = flush();
    await held.began;
    await eraseOwner(s, NODE, alice, { nodeId: NODE } as AimeatConfig);
    held.release();
    await merge;
  } finally { held.restore(); }
}

describe.each(names)('%s: an erasure and a second process\'s counter merge', provider => {
  const st = () => storageOf(provider) as Storage;
  const months = async (ghii: string) => (await st().listMemory(ghii, { prefix: VISIBILITY_MONTH_PREFIX })).map((r) => r.key);

  it('visibility counter: a merge that read the owner before the cascade leaves no month record after it', async () => {
    const s = st();
    const p = await people(s);
    const b = await secondProcess();
    b.visibility.countVisit(s, visibilityConfig, { ownerGaii: p.aliceGhii, target: 'app.html' });
    await new Promise((r) => setTimeout(r, 50));
    await eraseWhileWriteHeld(s, p.alice, VISIBILITY_MONTH_PREFIX, () => b.visibility.flushVisibility(s));
    expect(await months(p.aliceGhii)).toEqual([]);
  });

  it('behaviour counter: a merge that read the owner before the cascade leaves no app record after it', async () => {
    const s = st();
    const p = await people(s);
    const b = await secondProcess();
    b.behaviour.recordBehaviour(s, { ownerGhii: p.aliceGhii, app: 'app.html', optedOut: false });
    await eraseWhileWriteHeld(s, p.alice, 'signals.behaviour.app.', () => b.behaviour.flushBehaviour(s));
    expect(await s.getMemory(p.aliceGhii, behaviourAppKey('app.html'))).toBeNull();
  });

  it('a counter record another process writes between the cascade and the commit is gone after the erasure', async () => {
    const s = st();
    const p = await people(s);
    // The other process's merge lands inside the erasure's transaction window: after the cascade
    // deleted the rows, before the commit, so its own second owner read still finds the account.
    const original = s.transaction.bind(s);
    const now = new Date().toISOString();
    const late = (key: string) => ({
      key, ownerGaii: p.aliceGhii, value: { late: true }, visibility: 'owner' as const, tags: [], ttlHours: null,
      version: 1, createdAt: now, updatedAt: now,
    });
    let wrote = false;
    (s as { transaction: Storage['transaction'] }).transaction = async <T>(fn: () => Promise<T>): Promise<T> => original(async () => {
      const out = await fn();
      if (!wrote) {
        wrote = true;
        await s.createMemoryIfAbsent(late(`${VISIBILITY_MONTH_PREFIX}2026-12`) as never);
        await s.createMemoryIfAbsent(late(behaviourAppKey('late.html')) as never);
      }
      return out;
    });
    try {
      await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    } finally {
      (s as { transaction: Storage['transaction'] }).transaction = original;
    }
    expect(wrote).toBe(true);
    expect(await months(p.aliceGhii)).toEqual([]);
    expect(await s.getMemory(p.aliceGhii, behaviourAppKey('late.html'))).toBeNull();
  });

  it('USE KEPT: the second process merges a living owner\'s visits and views into their records', async () => {
    const s = st();
    const p = await people(s);
    const b = await secondProcess();
    b.visibility.countVisit(s, visibilityConfig, { ownerGaii: p.bobGhii, target: 'app.html' });
    b.behaviour.recordBehaviour(s, { ownerGhii: p.bobGhii, app: 'app.html', optedOut: false });
    await new Promise((r) => setTimeout(r, 50));
    await b.visibility.flushVisibility(s);
    await b.behaviour.flushBehaviour(s);
    expect((await months(p.bobGhii)).length).toBe(1);
    expect((await s.getMemory(p.bobGhii, behaviourAppKey('app.html')))?.value).toMatchObject({ app: 'app.html' });
  });
});
