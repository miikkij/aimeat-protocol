/**
 * @file test/unit/person-log-sweep-holder.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home log and the next holder of an erased name (services/owner/erasure.ts, the sweep
 *   after the commit; services/identity/person-store.ts homeLogOf, forgetEarlierHomeLog).
 *   A: a person registers the freed name after the sweep read "no holder" and before the home log is
 *      swept; the sweep must leave the new person's home log alone.
 *   B: a first homeLogOf of the erased person writes after the whole erasure, when a new person already
 *      holds the name; the new person must not get the log made for the erased one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/person-log-sweep-holder.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (change-prover run on the erasure sweep). Both red before the fix
 *     on SQLite and on PostgreSQL.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { generateKeyPair } from '../../src/auth/keypair.js';
import { homeLogOf, storedHomeLog, PERSON_GAII } from '../../src/services/identity/person-store.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { twoProviders, people, holdFirst, NODE, now } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('person-log-sweep-holder');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const CONFIG = { nodeId: NODE, baseUrl: 'https://home.invalid' };

async function register(s: Storage, name: string): Promise<string> {
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return `${name}@${NODE}`;
}

describe.each(names)('the sweep after the commit and the next holder on %s', (name) => {
  it('A: keeps the home log of a person who registered the name during the sweep', async () => {
    const s = storageOf(name);
    const key = await generateKeyPair();
    await s.setNodeKey(key.publicKey, key.privateKey);
    const p = await people(s);
    const target = s as unknown as Record<string, unknown>;
    const realSubtree = s.deleteMemorySubtree.bind(s);
    const realGetOwner = s.getOwner.bind(s);
    let sweepStarted = false;
    let newLogId: string | null = null;
    target.deleteMemorySubtree = async (ns: string, base: string) => {
      const r = await realSubtree(ns, base);
      if (ns === p.aliceGhii && base === 'signals.errors.app') sweepStarted = true;
      return r;
    };
    target.getOwner = async (n: string) => {
      const answer = await realGetOwner(n);
      if (sweepStarted && n === p.alice && !answer && newLogId === null) {
        // The sweep read "no holder" (erasure.ts, the read before the sweep); the new person registers now
        // and a first request makes their log.
        const ghii = await register(s, p.alice);
        newLogId = (await homeLogOf(s, CONFIG, ghii)).id;
      }
      return answer;
    };
    try {
      await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    } finally {
      delete target.deleteMemorySubtree;
      delete target.getOwner;
    }
    expect(newLogId).not.toBeNull();
    expect(await s.getGHII(p.aliceGhii)).not.toBeNull();
    expect((await storedHomeLog(s, p.aliceGhii))?.id ?? null).toBe(newLogId);
  }, 60_000);

  it('B: gives a later holder of the name no log made for the erased person', async () => {
    const s = storageOf(name);
    const key = await generateKeyPair();
    await s.setNodeKey(key.publicKey, key.privateKey);
    const p = await people(s);
    const held = holdFirst(s, 'getMemory', 'after', a => a[0] === PERSON_GAII && a[1] === `person.${p.aliceGhii}`);
    const making = homeLogOf(s, CONFIG, p.aliceGhii).catch((e: Error) => e);
    await held.began;
    await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
    await register(s, p.alice);
    held.release();
    const madeForErased = await making;
    held.restore();
    const stored = await storedHomeLog(s, p.aliceGhii);
    const erasedGot = madeForErased instanceof Error ? null : madeForErased.id;
    // The id the erased person's request received must not be the new person's identifier.
    expect(erasedGot === null || stored?.id !== erasedGot, `erased request got ${erasedGot}, new holder holds ${stored?.id ?? null}`).toBe(true);
  }, 60_000);
});
