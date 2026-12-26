/**
 * @file test/unit/prover-retired-name-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name of a deleted account stays taken after a restart of the node, also when the erasure's
 *   transaction was rolled back once and ran again (a deadlock on PostgreSQL, which eraseOwner asks to be run
 *   again; an error on SQLite, after which the caller deletes the account again). The key of the hash is made on
 *   first use, inside that transaction, and the process kept it after the rollback took its record away.
 * @usage pnpm exec vitest run test/unit/prover-retired-name-key.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { accountNameTaken } from '../../src/services/account-name/account-name.js';
import { resetPseudonymKey } from '../../src/services/classification/pseudonymise.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('prover-retired-name-key');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE, protectAccountNames: true } as AimeatConfig;
const KEY = 'compliance.pseudonym-key';

/** A node that has made no hash key yet: accounts exist, and nobody registered since the setting was turned on. */
async function freshKey(s: Storage): Promise<void> {
  await s.deleteMemory(`system@${NODE}`, KEY);
  for (const h of '0123456789abcdef') await s.deleteMemory(`system@${NODE}`, `names.retired.${h}`);
  resetPseudonymKey();
}

/** The write of the hash loses a deadlock the first time, and only then. */
function loseOnce(s: Storage): () => number {
  const at = s as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const real = at.createMemoryIfAbsent.bind(s);
  let lost = 0;
  at.createMemoryIfAbsent = async (...a) => {
    if (!lost && String((a[0] as { key: string }).key).startsWith('names.retired.')) {
      lost++;
      throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
    }
    return real(...a);
  };
  return () => { delete (s as unknown as Record<string, unknown>).createMemoryIfAbsent; return lost; };
}

describe.each(names)('%s', (backend) => {
  it('control: an erasure that commits at once keeps the name after a restart', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await freshKey(s);
    await eraseOwner(s, NODE, p.alice, config);
    resetPseudonymKey(); // the restart
    expect(await accountNameTaken(s, config, p.alice)).toBe(true);
  });

  it('an erasure that was rolled back once and ran again keeps the name after a restart', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await freshKey(s);
    const done = loseOnce(s);
    try {
      // PostgreSQL runs the transaction again by itself; on SQLite the person or the operator deletes again.
      await eraseOwner(s, NODE, p.alice, config).catch(() => eraseOwner(s, NODE, p.alice, config));
    } finally { expect(done()).toBe(1); }
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(await accountNameTaken(s, config, p.alice), 'before the restart').toBe(true);
    resetPseudonymKey(); // the restart, or another process of the node
    expect(await accountNameTaken(s, config, p.alice), 'after the restart').toBe(true);
  });
});
