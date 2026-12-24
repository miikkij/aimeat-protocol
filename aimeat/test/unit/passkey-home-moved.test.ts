/**
 * @file test/unit/passkey-home-moved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A passkey sign-in asks the account rules every sign-in asks before it writes: an account
 *   whose home is another node is refused with that home, and the device keeps no mark of a sign-in that
 *   did not happen. An account whose home is here signs in as before, and a deactivated one is refused as
 *   before. The account rules come after the device's answer is proven, so a stranger learns nothing.
 *   Real routes on in-memory SQLite; only the library's verify call is stubbed, as in
 *   passkeys-user-verification.test.ts.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/passkey-home-moved.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 53, C5).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('@simplewebauthn/server', async (importOriginal) => {
  const real = await importOriginal<typeof import('@simplewebauthn/server')>();
  return { ...real, verifyAuthenticationResponse: vi.fn() };
});

import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { passkeysRouter } from '../../src/routes/passkeys.js';

const NODE_ID = 'aimeat-passkey-moved';
let storage: SqliteStorage;
let server: http.Server;
let base = '';

const post = async (path: string, body: unknown) => {
  const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const b = await r.json() as { data?: { ceremony_id?: string }; error?: { code: string; details?: Record<string, unknown> } };
  return { status: r.status, code: b.error?.code ?? 'ok', details: b.error?.details, data: b.data };
};
/** One whole sign-in with `owner`'s device; `verified` is what the library says of the device's answer. */
async function signIn(owner: string, verified = true) {
  const begun = await post('/v1/ghii/login/passkey/options', { username: owner });
  vi.mocked(verifyAuthenticationResponse).mockResolvedValueOnce({
    verified, authenticationInfo: { newCounter: 1, credentialID: `cred-${owner}`, userVerified: true, credentialDeviceType: 'singleDevice', credentialBackedUp: false, origin: base, rpID: 'localhost' },
  } as never);
  return post('/v1/ghii/login/passkey/verify', { ceremony_id: begun.data!.ceremony_id, response: { id: `cred-${owner}` } });
}
const lastUsed = async (owner: string) => (await storage.getPasskey(`cred-${owner}`))!.lastUsedAt ?? null;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const config = { ...loadConfig().config, nodeId: NODE_ID, passkeyEnabled: true, passkeyRpId: 'localhost', passkeyExtraOrigins: [], loginTarpitEnabled: false } as AimeatConfig;
  const k = await generateKeyPair();
  await initNodeKeys(k.publicKey, k.privateKey);
  initSessionAuth(storage as never, config);
  initRevocationStorage(storage as never, NODE_ID);
  const app = express();
  app.use(express.json());
  app.use(passkeysRouter(config, storage as never));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  config.baseUrl = base;
  for (const owner of ['operator', 'alice', 'bob']) {
    await provisionOwner(storage as never, config, { via: 'provisioning', username: owner, displayName: owner, noWelcomeBonus: true });
    await storage.createPasskey({
      id: `cred-${owner}`, ghii: `${owner}@${NODE_ID}`, owner, publicKey: 'AQID', counter: 0, transports: ['internal'], label: 'Laptop', aaguid: '',
      backedUp: false, createdAt: new Date(Date.now() + 1000).toISOString(), lastUsedAt: null,
    } as never);
  }
}, 60_000);
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); storage.close(); });

describe('a passkey sign-in', () => {
  it('for an account whose home is another node: refused with the home, and the device is not marked as used', async () => {
    await storage.updateOwner('alice', { managedBy: 'federation:aimeat-new-home' });
    const r = await signIn('alice');
    expect([r.status, r.code]).toEqual([403, 'SIGN_IN_AT_HOME']);
    expect(r.details).toMatchObject({ home_node: 'aimeat-new-home' });
    expect(await lastUsed('alice')).toBeNull();
    // An answer the device did not sign learns nothing about the account.
    expect((await signIn('alice', false)).code).toBe('PASSKEY_INVALID');
  });

  it('use kept: an account that lives here signs in and its device is marked; a deactivated one is refused as before', async () => {
    expect((await signIn('bob')).status).toBe(200);
    const used = await lastUsed('bob');
    expect(used).not.toBeNull();
    await storage.updateOwner('bob', { disabledAt: new Date().toISOString() });
    const off = await signIn('bob');
    expect([off.status, off.code]).toEqual([403, 'ACCOUNT_DISABLED']);
    expect(await lastUsed('bob')).toBe(used);
  });
});
