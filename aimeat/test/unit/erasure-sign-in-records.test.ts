/**
 * @file test/unit/erasure-sign-in-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure takes the sign-in records the node keeps under names of its own, one
 *   per address (services/owner/erasure.ts, step sign_in_records): the sealed first password and the
 *   agent keys of a code key (services/owner/key-credentials.ts), and the count and the lock of wrong
 *   passwords and wrong codes (services/sign-in/password-check.ts). None of them stays, also not in the bin,
 *   and the next account of the released name starts with no wrong password counted.
 *   What stays: every such record of another account.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/erasure-sign-in-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 53, F-b5668af62a).
 */
import { describe, it, expect } from 'vitest';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { checkPassword, checkSecondFactor } from '../../src/services/sign-in/password-check.js';
import { heldKey, notePreSignInAgentKey, NS_HELD } from '../../src/services/owner/key-credentials.js';
import { hashPassword } from '../../src/services/sign-in/password.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { NODE, now, people, twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('erasure-sign-in-records');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NAMESPACES = [NS_HELD, 'password-attempts', 'totp-attempts'];

/** Every record of the sign-in namespaces that names `ghii`, the binned ones too. */
async function recordsOf(s: Storage, ghii: string): Promise<string[]> {
  const out: string[] = [];
  for (const ns of NAMESPACES) {
    for (const r of [...await s.listMemory(ns), ...await s.listDeletedMemory(ns)]) if (r.key.includes(ghii)) out.push(`${ns}/${r.key}`);
  }
  return out.sort();
}

describe.each(names)('an account erasure on %s', (provider) => {
  it('removes the sign-in records kept under the node\'s own names, and nobody else\'s', async () => {
    const s = storageOf(provider);
    const p = await people(s);
    const config = { ...loadConfig().config, nodeId: NODE, signInLockout: 'on', passwordLockoutAttempts: 3, passwordLockoutMinutes: 60 } as AimeatConfig;
    const passwordHash = await hashPassword('correct horse battery');
    for (const ghii of [p.aliceGhii, p.bobGhii]) {
      await s.updateGHII(ghii, { passwordHash, totpEnabled: true, totpSecret: 'JBSWY3DPEHPK3PXP' });
      for (let n = 0; n < 3; n++) await checkPassword(s, config, (await s.getGHII(ghii))!, 'wrong');
      await checkSecondFactor(s, config, (await s.getGHII(ghii))!, { backup_code: 'not-one-of-them' });
      await notePreSignInAgentKey(s, ghii, `app#${ghii}`, 'pk');
      const at = now();
      for (const key of [heldKey(ghii), `key-credentials-owed.${ghii}`]) {
        await s.setMemory({ key, ownerGaii: NS_HELD, value: { sealed: 'x' }, visibility: 'private', tags: ['system'], ttlHours: 720, version: 1, createdAt: at, updatedAt: at });
      }
      // One of them was used already: it lies in the bin.
      await s.deleteMemory(NS_HELD, `key-credentials-owed.${ghii}`);
    }
    const before = await recordsOf(s, p.bobGhii);
    expect(before).toHaveLength(5);
    expect(await recordsOf(s, p.aliceGhii)).toHaveLength(5);

    const { deletionLog } = await eraseOwner(s, NODE, p.alice, config);

    expect(await recordsOf(s, p.aliceGhii)).toEqual([]);
    expect(deletionLog).toContain('sign_in_records:5');
    expect(await recordsOf(s, p.bobGhii)).toEqual(before);

    // The next account of the name signs in with its own password, and starts with no wrong one counted.
    const at = now();
    await s.createOwner({ name: p.alice, displayName: p.alice, publicKey: 'pk2', roles: ['owner'], createdAt: at });
    await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: p.alice,
      verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at, passwordHash: await hashPassword('another long password') } as never);
    expect(await checkPassword(s, config, (await s.getGHII(p.aliceGhii))!, 'another long password')).toEqual({ ok: true });
  });
});
