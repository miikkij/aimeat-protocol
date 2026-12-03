/**
 * @file test/unit/pqc-legacy-token-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tokens without a key id end on 2027-02-03 (auth/node-signer.ts, decision of 2026-12-03,
 *   "Tokens without a key id are refused from 2027-02-03").
 *
 *   WHAT THIS PINS.
 *   - A session signed with the node key and no kid, the shape every token before 2026-11-04 had,
 *     still opens on 2027-02-02 and opens nothing from 2027-02-03, whatever expiry it claims: a forger
 *     who can break the published Ed25519 key can set any expiry.
 *   - A token signed now (HS512, with a kid) still opens after that date.
 *   - The refusal says "expired", so a service that answers an expired token its own way answers it so.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pqc-legacy-token-end.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial (decision-tokens-without-a-key-id-are-refused-from-2027-02-03).
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { SignJWT } from 'jose';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { generateKeyPair } from '../../src/auth/keypair.js';

const NODE = 'aimeat-unit-001-legacy-end';
let jwt: typeof import('../../src/auth/jwt.js');
let signer: typeof import('../../src/auth/node-signer.js');

/** A session as every token before 2026-11-04 was signed: the node key, no kid, and a far expiry. */
async function noKidSession(): Promise<string> {
  const { privateKey } = jwt.getNodeCryptoKeys();
  return new SignJWT({ owner: 'alice', node: NODE, roles: ['owner'], scopes: [] })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' }).setSubject('alice')
    .setIssuedAt(Math.floor(Date.parse('2026-11-01T00:00:00Z') / 1000))
    .setExpirationTime(Math.floor(Date.parse('2030-01-01T00:00:00Z') / 1000))
    .sign(privateKey);
}

beforeAll(async () => {
  const keys = await generateKeyPair();
  jwt = await import('../../src/auth/jwt.js');
  signer = await import('../../src/auth/node-signer.js');
  await jwt.initNodeKeys(keys.publicKey, keys.privateKey);
});

afterEach(() => vi.useRealTimers());

describe('the end of tokens without a key id', () => {
  it('a no-kid session opens on 2027-02-02 and opens nothing from 2027-02-03', async () => {
    const token = await noKidSession();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-02-02T23:59:00Z') });
    expect(await jwt.verifyJWT(token)).toMatchObject({ sub: 'alice' });
    vi.setSystemTime(Date.parse('2027-02-03T00:00:00Z'));
    expect(await jwt.verifyJWT(token)).toBeNull();
  });

  it('the refusal is LegacyNodeKeyTokenError and says expired', async () => {
    const token = await noKidSession();
    await expect(signer.verifyFor('session', token, jwt.getNodeCryptoKeys(), { currentDate: new Date('2027-02-03T00:00:01Z') }))
      .rejects.toMatchObject({ name: 'LegacyNodeKeyTokenError', message: expect.stringMatching(/expired/) });
  });

  it('a token signed now, with its kid, still opens after that date', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-02-03T12:00:00Z') });
    const token = await jwt.issueJWT({ sub: 'alice', owner: 'alice', node: NODE, roles: ['owner'], scopes: [] }, 3600);
    expect(await jwt.verifyJWT(token)).toMatchObject({ sub: 'alice' });
  });
});
