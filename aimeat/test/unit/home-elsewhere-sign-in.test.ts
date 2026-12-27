/**
 * @file home-elsewhere-sign-in.test.ts
 * @description Coherence C1 of the security audit of 2026-12-15: an account whose home is another node
 *   (`managedBy: federation:<node>`, a member account or a person who moved their home away) is
 *   reached only through that home. The password, passkey and two-step sign-ins refused it already;
 *   the emailed sign-in link and the emailed code (which mints an app agent key) did not. Real
 *   in-memory SQLite storage and the real routes. The identity-provider sign-ins are in
 *   saml-sign-in-once.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-elsewhere-sign-in.test.ts
 * @version-history
 *   2026-12-15 — The JSON link endpoint and the emailed code answer one plain sentence that names the
 *     home server, with home_node and start_url in details.
 *   v1.0.0 — 2026-12-15 — Initial (coherence C1).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, AccountDisabledError } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { emailHashOf, provisionOwner } from '../../src/services/owner/provisioning.js';
import { registerWebVerifyRoutes } from '../../src/routes/ghii/web-verify.js';
import { issueLoginLink, redeemLoginLink, LOGIN_LINK_TTL_MS } from '../../src/services/sign-in-mail/login-link.js';

const NODE_ID = 'aimeat-home-elsewhere-test';
const HOME = 'federation:home.example';

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function person(name: string, managedBy?: string) {
  const email = `${name}@example.test`;
  const { ghii } = await provisionOwner(storage, config, { via: 'direct', fromLoopback: true, username: name, displayName: name, verifiedEmail: email });
  await storage.updateGHII(ghii.ghii, { notificationEmail: email, magicLinkEnabled: true });
  if (managedBy) await storage.updateOwner(name, { managedBy });
  return { ghii: (await storage.getGHII(ghii.ghii))!, email };
}

async function seedCode(owner: string, code: string): Promise<string> {
  const id = randomBytes(16).toString('hex');
  await storage.createEmailVerification({
    id, ownerName: owner, emailHash: emailHashOf(`${owner}@example.test`), code: createHash('sha256').update(code).digest('hex'),
    purpose: 'registration', status: 'pending', attempts: 0,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), createdAt: new Date().toISOString(), verifiedAt: null,
  });
  return id;
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  // A loopback base URL: the first account provisionOwner makes here needs no operator setup code.
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'http://127.0.0.1:40999' };
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  const routes = express.Router();
  registerWebVerifyRoutes(routes, config, storage, undefined, undefined, (_req, _res, next) => next());
  app.use(routes);
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('an account whose home is another node', () => {
  it('the emailed code mints no app agent key for it, and answers SIGN_IN_AT_HOME', async () => {
    await person('kaukana', HOME);
    const id = await seedCode('kaukana', '614203');
    const v = await call('POST', '/v1/ghii/verify-email', { verification_id: id, code: '614203' });
    expect(v.status).toBe(403);
    expect(v.body.error.code).toBe('SIGN_IN_AT_HOME');
    expect(v.body.data?.token).toBeUndefined();
    expect(await storage.getAgent(`app#kaukana@${NODE_ID}`)).toBeNull();
  });

  it('use kept: the emailed code of an account that signs in here mints its app agent key', async () => {
    await person('taalla');
    const id = await seedCode('taalla', '320918');
    const v = await call('POST', '/v1/ghii/verify-email', { verification_id: id, code: '320918' });
    expect(v.status, JSON.stringify(v.body?.error)).toBe(200);
    expect(typeof v.body.data.token).toBe('string');
  });

  it('the emailed sign-in link is refused before it is spent: it opens nothing while the home is elsewhere', async () => {
    const { ghii, email } = await person('muualla', HOME);
    const token = new URL(await issueLoginLink(storage, config, ghii, email, LOGIN_LINK_TTL_MS)).searchParams.get('token')!;
    const r = await redeemLoginLink(storage, config, token);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('SIGN_IN_AT_HOME');
    // Unspent: had the person not moved, the same link would still sign in.
    await storage.updateOwner('muualla', { managedBy: null });
    expect((await redeemLoginLink(storage, config, token)).ok).toBe(true);
  });

  it('the JSON link endpoint and the emailed code name the home server in one plain sentence, with the next step in details', async () => {
    const { ghii, email } = await person('kotona', HOME);
    const token = new URL(await issueLoginLink(storage, config, ghii, email, LOGIN_LINK_TTL_MS)).searchParams.get('token')!;
    const link = await call('GET', `/v1/ghii/magic-link/verify?token=${encodeURIComponent(token)}`);
    const id = await seedCode('kotona', '771204');
    const code = await call('POST', '/v1/ghii/verify-email', { verification_id: id, code: '771204' });
    for (const r of [link, code]) {
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('SIGN_IN_AT_HOME');
      expect(r.body.error.message).toContain('This account signs in on another server, home.example. Sign in there');
      expect(r.body.error.details).toMatchObject({ home_node: 'home.example', start_url: '/v1/ghii/login/federated/start?home=home.example' });
    }
  });

  it('use kept: the sign-in through the home (viaHome) passes the rule; a deactivated account is refused first', async () => {
    const { refuseSignIn, SignInAtHomeError } = await import('../../src/services/owner/session.js');
    expect(() => refuseSignIn({ managedBy: HOME, disabledAt: null }, 'x', { viaHome: true })).not.toThrow();
    expect(() => refuseSignIn({ managedBy: HOME, disabledAt: null }, 'x')).toThrow(SignInAtHomeError);
    expect(() => refuseSignIn({ managedBy: HOME, disabledAt: new Date().toISOString() }, 'x', { viaHome: true })).toThrow(AccountDisabledError);
    expect(() => refuseSignIn({ managedBy: 'northwind', disabledAt: null }, 'x')).not.toThrow();
  });
});
