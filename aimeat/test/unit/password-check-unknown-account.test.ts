/**
 * @file test/unit/password-check-unknown-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A password sign-in does not say whether an account exists (Core AUTH-06).
 *
 *   An unknown name was answered without a comparison, in about 2 ms against about 50 ms for an
 *   account, and an account with no password answered NO_PASSWORD. Both told a caller which names are
 *   accounts. The work is counted here instead of timed, so the result does not depend on the
 *   machine's load: every refusal costs one comparison at the current scrypt parameters.
 * @usage cd aimeat && pnpm exec vitest run test/unit/password-check-unknown-account.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/** The scrypt cost (N) of every comparison made since the last reset. */
const { costs } = vi.hoisted(() => ({ costs: [] as number[] }));
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>();
  const scrypt = ((password: string, salt: Buffer, len: number, opts: { N?: number }, cb: never) => {
    costs.push(opts.N ?? 16384);
    return real.scrypt(password, salt, len, opts, cb);
  }) as typeof real.scrypt;
  return { ...real, scrypt, default: { ...real, scrypt } };
});

import { scryptSync } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { checkSignInPassword } from '../../src/services/sign-in/password-check.js';
import { hashPassword } from '../../src/services/sign-in/password.js';
import type { GHIIRecord } from '../../src/storage/interface.js';

const NODE = 'aimeat-local-001-dev';
const config = { passwordLockoutAttempts: 5, passwordLockoutMinutes: 15, signInLockout: 'off' } as never;
const RIGHT = 'Right-Password-1234';
const WRONG = { ok: false, status: 401, code: 'AUTH_REQUIRED', message: 'Invalid username or password' };

let storage: SqliteStorage;

async function account(name: string, passwordHash?: string): Promise<GHIIRecord> {
  const now = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'x', roles: ['owner'], createdAt: now });
  await storage.createGHII({
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name,
    verificationLevel: 0, passwordHash, createdAt: now, updatedAt: now,
  } as GHIIRecord);
  return (await storage.getGHII(`${name}@${NODE}`))!;
}
const total = () => costs.reduce((a, b) => a + b, 0);

beforeEach(() => { storage = new SqliteStorage(':memory:'); costs.length = 0; });
afterEach(() => { storage.close(); });

describe('a refused password sign-in does not say whether the account exists', () => {
  it('an account, an unknown name and an account with no password get one answer for one amount of work', async () => {
    const alice = await account('alice', await hashPassword(RIGHT));
    const bob = await account('bob');
    for (const rec of [alice, bob, null, undefined]) {
      costs.length = 0;
      expect(await checkSignInPassword(storage, config, rec, 'wrong-password')).toEqual(WRONG);
      expect(total()).toBe(32768);
    }
  });

  it('an account whose hash has the old parameters costs the same', async () => {
    const salt = Buffer.alloc(16, 7);
    const carol = await account('carol', `${salt.toString('hex')}:${scryptSync(RIGHT, salt, 64).toString('hex')}`);
    costs.length = 0;
    expect(await checkSignInPassword(storage, config, carol, 'wrong-password')).toEqual(WRONG);
    expect(total()).toBe(32768);
    expect((await checkSignInPassword(storage, config, carol, RIGHT)).ok).toBe(true);
  });

  it('the right password still signs in, and no password opens an account that has none', async () => {
    expect((await checkSignInPassword(storage, config, await account('alice', await hashPassword(RIGHT)), RIGHT)).ok).toBe(true);
    const bob = await account('bob');
    for (const guess of ['', '0', RIGHT]) expect((await checkSignInPassword(storage, config, bob, guess)).ok).toBe(false);
  });
});
