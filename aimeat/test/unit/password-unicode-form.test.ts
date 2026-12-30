/**
 * @file test/unit/password-unicode-form.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One letter with a mark has two Unicode forms: one character, or the letter and its mark.
 *   Which one a keyboard, a password manager or a file gives differs between devices, and a person does
 *   not see it. A password set in one form is accepted in the other: an account's and a share's
 *   (services/sign-in/password.ts), the node's admin password and an app's access code. A hash made
 *   before this still answers what it answered, in either form.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/password-unicode-form.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-15).
 */
import { randomBytes, scryptSync } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/services/sign-in/password.js';
import { checkAdminPassword, resetAdminPasswordMisses } from '../../src/services/node-admin/password.js';
import { appCodeMatches } from '../../src/services/app-access/access-code.js';

const COMPOSED = 'Pääsyä-Hyvää-Yötä-한국-é'.normalize('NFC');
const DECOMPOSED = COMPOSED.normalize('NFD');

/** A hash as the versions before made it: of the password exactly as it was sent. */
const oldHash = (password: string, legacy = false): string => {
  const salt = randomBytes(16);
  const key = legacy ? scryptSync(password, salt, 64) : scryptSync(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `${legacy ? '' : 'v2:'}${salt.toString('hex')}:${key.toString('hex')}`;
};

beforeEach(() => resetAdminPasswordMisses());

describe('a password in the other Unicode form', () => {
  it('the two fixtures are two texts', () => { expect(COMPOSED).not.toBe(DECOMPOSED); });

  it('set in one form, typed in the other: accepted both ways', async () => {
    expect(await verifyPassword(DECOMPOSED, await hashPassword(COMPOSED))).toBe(true);
    expect(await verifyPassword(COMPOSED, await hashPassword(DECOMPOSED))).toBe(true);
  });

  it('a hash of the composed form made before accepts the decomposed one, the oldest format too', async () => {
    expect(await verifyPassword(DECOMPOSED, oldHash(COMPOSED))).toBe(true);
    expect(await verifyPassword(DECOMPOSED, oldHash(COMPOSED, true))).toBe(true);
  });

  it('the admin password and an app\'s access code are compared the same way', async () => {
    const config = { adminPassword: COMPOSED, adminAuthRateLimitMax: 5, adminAuthRateLimitWindowMs: 60_000 };
    expect(checkAdminPassword(config, '192.0.2.1', DECOMPOSED).kind).toBe('ok');
    expect(checkAdminPassword({ ...config, adminPassword: DECOMPOSED }, '192.0.2.1', COMPOSED).kind).toBe('ok');
    const app = { ownerName: 'alice', filename: 'garden.html', accessCode: COMPOSED };
    expect(await appCodeMatches(app, DECOMPOSED, { address: '192.0.2.2' } as Parameters<typeof appCodeMatches>[2])).toBe('match');
  });
});

describe('USE KEPT', () => {
  it('a hash made before accepts the password exactly as it was set, in either form and format', async () => {
    for (const legacy of [false, true]) {
      expect(await verifyPassword(DECOMPOSED, oldHash(DECOMPOSED, legacy))).toBe(true);
      expect(await verifyPassword(COMPOSED, oldHash(COMPOSED, legacy))).toBe(true);
      expect(await verifyPassword('plain-password-1', oldHash('plain-password-1', legacy))).toBe(true);
    }
  });

  it('another password is refused: another letter, another case, a mark left out, a look-alike', async () => {
    const hash = await hashPassword(COMPOSED);
    for (const wrong of [COMPOSED.replace('ää', 'aa'), COMPOSED.toLowerCase(), `${COMPOSED} `, '']) {
      expect(await verifyPassword(wrong, hash), wrong).toBe(false);
      expect(await verifyPassword(wrong.normalize('NFD'), hash), wrong).toBe(false);
    }
    // Compatibility forms stay apart: a ligature or a full-width digit is another password.
    expect(await verifyPassword('ﬁle-１２３', await hashPassword('file-123'))).toBe(false);
    const config = { adminPassword: COMPOSED, adminAuthRateLimitMax: 5, adminAuthRateLimitWindowMs: 60_000 };
    expect(checkAdminPassword(config, '192.0.2.3', COMPOSED.toLowerCase()).kind).toBe('wrong');
  });
});
