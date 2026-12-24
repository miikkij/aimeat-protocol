/**
 * @file test/unit/storage-conformance-backup-code.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description spendTotpBackupCode answers the same on both storage providers: one hashed backup code
 *   leaves the stored list for the one caller that removed it, also when several ask at once, the other
 *   codes stay, a code that is not in the list and an account that does not exist answer false, and an
 *   account write made at the same moment brings no spent code back.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure).
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/storage-conformance-backup-code.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 53).
 */
import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { GHIIRecord, Storage } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('storage-conformance-backup-code');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'backup-code-node';

describe.each(names)('one backup code is spent once, %s', (backend) => {
  const made: string[] = [];
  afterAll(async () => { for (const n of made) await storageOf(backend).deleteOwner(n).catch(() => false); });

  async function account(s: Storage, codes: string[] | undefined): Promise<string> {
    const name = `bc${randomUUID().slice(0, 8)}`;
    const at = new Date().toISOString();
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    made.push(name);
    await s.createGHII({
      username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0,
      totpEnabled: true, totpSecret: 's', totpBackupCodes: codes, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
    } as GHIIRecord);
    return `${name}@${NODE}`;
  }

  it('leaves the list once under five calls at once, and the others stay', async () => {
    const s = storageOf(backend);
    const ghii = await account(s, ['aa', 'bb', 'cc']);
    const got = await Promise.all(Array.from({ length: 5 }, () => s.spendTotpBackupCode(ghii, 'bb')));
    expect(got.filter(Boolean)).toHaveLength(1);
    expect((await s.getGHII(ghii))!.totpBackupCodes).toEqual(['aa', 'cc']);
    expect(await s.spendTotpBackupCode(ghii, 'bb')).toBe(false);
  });

  it('different codes at once are both gone, and an account write at the same moment restores none', async () => {
    const s = storageOf(backend);
    const ghii = await account(s, ['aa', 'bb', 'cc']);
    const got = await Promise.all([
      s.updateGHII(ghii, { displayName: 'New name' }), s.spendTotpBackupCode(ghii, 'aa'),
      s.updateGHII(ghii, { loginCount: 7 }), s.spendTotpBackupCode(ghii, 'cc'),
    ]);
    expect([got[1], got[3]]).toEqual([true, true]);
    const after = (await s.getGHII(ghii))!;
    expect(after.totpBackupCodes).toEqual(['bb']);
    expect([after.displayName, after.loginCount]).toEqual(['New name', 7]);
  });

  it('answers false for a code not in the list, an account with no list, and no account', async () => {
    const s = storageOf(backend);
    expect(await s.spendTotpBackupCode(await account(s, ['aa']), 'zz')).toBe(false);
    expect(await s.spendTotpBackupCode(await account(s, undefined), 'aa')).toBe(false);
    expect(await s.spendTotpBackupCode(`nobody@${NODE}`, 'aa')).toBe(false);
  });
});
