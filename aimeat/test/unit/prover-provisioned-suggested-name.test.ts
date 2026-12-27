/**
 * @file test/unit/prover-provisioned-suggested-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a node where only the administration makes accounts (registration.mode `provisioned`), a stranger who
 *   signs in through an identity provider is not told whether an account name exists: GET /v1/ghii/login/pending says
 *   the same kind of thing for a name in use, a name of a deleted account and a free one.
 * @usage pnpm exec vitest run test/unit/prover-provisioned-suggested-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import { oauthLoginRouter } from '../../src/routes/oauth-login.js';
import { mapGoogleClaims, type OidcProvider } from '../../src/services/sign-in/oidc-providers.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { retireAccountName } from '../../src/services/account-name/account-name.js';
import type { OidcClient } from '../../src/services/sign-in/oidc-client.js';

let claims: Record<string, unknown> = {};
let n = 0;
const client: OidcClient = {
  initialized: true,
  async initialize() { /* no network */ },
  createAuthRequest() { n += 1; return { authorizationUrl: `https://idp.example/auth?state=s-${n}`, state: `s-${n}`, nonce: `n-${n}` }; },
  async exchangeCode() { return { valid: true, claims }; },
};
const google: OidcProvider = {
  id: 'google', label: 'Google', i18nKey: 'googleSignIn', enabled: true, client,
  scopes: ['openid', 'email'], nonceType: 'google_login', mapClaims: mapGoogleClaims,
};

const storage = new SqliteStorage(':memory:');
let server: http.Server;
let base = '';
beforeAll(async () => {
  const config = { ...loadConfig().config, registrationMode: 'provisioned' as const, protectAccountNames: true };
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'k', roles: ['owner'], createdAt: new Date().toISOString() });
  await retireAccountName(storage, config, 'carol');
  const app = express();
  app.use(express.json());
  app.use(oauthLoginRouter(config, storage, [google]));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  config.baseUrl = base;
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

/** What a stranger with the address `<name>@stranger.example` reads after the provider's sign-in. */
async function toldAbout(name: string): Promise<string | null> {
  claims = { sub: `sub-${name}`, email: `${name}@stranger.example`, email_verified: true, name: 'Someone' };
  const start = await fetch(`${base}/v1/ghii/login/google`, { redirect: 'manual' });
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
  const back = await fetch(`${base}/v1/ghii/login/google/callback?code=x&state=${state}`, { redirect: 'manual' });
  const cookie = back.headers.getSetCookie().find(c => c.startsWith('aimeat_pending_signup='))?.split(';')[0];
  if (!cookie) return null;
  const pending = await fetch(`${base}/v1/ghii/login/pending`, { headers: { cookie } });
  return ((await pending.json()) as { data?: { suggested?: string } }).data?.suggested ?? null;
}

describe('a stranger at a node in registration mode provisioned', () => {
  it('control: the name question answers 403 for every name', async () => {
    for (const name of ['alice', 'carol', 'dora']) expect((await fetch(`${base}/v1/ghii/username-available?name=${name}`)).status).toBe(403);
  });
  it('is not told by the sign-in through a provider which account names are taken', async () => {
    const told = Object.fromEntries(await Promise.all(['alice', 'carol', 'dora'].map(async (name, i) => { await new Promise(r => setTimeout(r, i * 300)); return [name, (await toldAbout(name)) === name ? 'free' : 'taken']; })));
    expect(new Set(Object.values(told)).size, JSON.stringify(told)).toBe(1);
  });
});
