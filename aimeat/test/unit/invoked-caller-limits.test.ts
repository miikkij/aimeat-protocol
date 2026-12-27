/**
 * @file test/unit/invoked-caller-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A request the node sends to itself for a caller (services/request/injector.ts) comes from the
 *   node's own address, so a limit kept per address was one limit for everyone who calls through
 *   `aimeat_invoke`: one account's wrong codes refused every other account, and no count knew whose they
 *   were. Such a request counts to its caller's account (middleware/rate-limit.ts limitCallerOf). Real
 *   routes over in-memory SQLite, called with invokeRouteCapability and with a plain fetch.
 * @structure the node · invoke(cap, input, token) · secret-share codes · app access codes · address limits · the catalogue
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/invoked-caller-limits.test.ts
 * @version-history
 *   2026-12-24 — Initial (security review portion 53, F-b5e77c3180, lead u009).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth, optionalAuth } from '../../src/auth/middleware.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { createShare } from '../../src/services/secret-shares/service.js';
import { appCodeMatches } from '../../src/services/app-access/access-code.js';
import { secretSharesRouter } from '../../src/routes/vault/secret-shares.js';
import { registerAppConfigRoutes } from '../../src/routes/apps/app-config.js';
import { rateLimit } from '../../src/middleware/rate-limit.js';
import { registerInProcessApp, noteListeningServer } from '../../src/services/request/injector.js';
import { invokeRouteCapability } from '../../src/services/invoke/route-invoke.js';
import { findRouteCapability, listRouteCapabilities, type RouteCapability } from '../../src/services/invoke/route-capabilities.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'invoked-limits-test';
const WRONG = 'KARHU-0000-SUMU-VALO';

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
const tokens: Record<string, string> = {};

/** An account and one agent of it that may pick up secret shares; its token is kept under the account's name. */
async function account(name: string): Promise<void> {
  const at = new Date(Date.now() - 60_000).toISOString();
  const keys = await generateKeyPair();
  await storage.createOwner({ name, displayName: name, publicKey: keys.publicKey, roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
  } as never);
  const scopes = ['secrets:share', 'memory:read'];
  for (const bot of ['bot', 'bot2']) {
    const gaii = `${bot}#${name}@${NODE}`;
    await storage.createAgent({
      name: bot, owner: name, gaii, publicKey: keys.publicKey, trustScore: 50, morselBalance: 0,
      capabilities: [], defaultScopes: scopes, createdAt: at, lastSeen: at,
    } as never);
    tokens[bot === 'bot' ? name : `${name}2`] = await issueJWT({ sub: gaii, owner: name, node: NODE, roles: ['agent'], scopes }, 600);
  }
}

const invoke = (cap: RouteCapability, input: unknown, who: string) => invokeRouteCapability(config, cap, input, tokens[who]!);
const pickup = () => findRouteCapability('route:POST /v1/secret-shares/{id}/pickup')!;

async function codeShare(name: string): Promise<{ id: string; code: string }> {
  const maker = callerFromAuth({ sub: 'maker', owner: 'maker', roles: ['owner'], scopes: [] }, NODE, storage);
  const made = await createShare({ storage, config }, maker, { name, content: 'by-code', recipients: { code: true }, protection: 'open', retention: 'keep' });
  if (!made.ok || !made.data.code) throw new Error('no code share');
  return { id: made.data.share.id, code: made.data.code };
}

beforeAll(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const app = express();
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: base, port, encryptionKey: randomBytes(32).toString('hex'), secretShareCheck: false,
  } as AimeatConfig;
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE);
  for (const name of ['maker', 'alice', 'bob', 'carol', 'dave']) await account(name);
  app.use(express.json());
  app.use(optionalAuth());
  app.use(secretSharesRouter(config, storage));
  const apps = express.Router();
  registerAppConfigRoutes(apps, config, storage);
  app.use(apps);
  app.get('/v1/limited', rateLimit({ windowMs: 60_000, max: 3, keyBy: 'ip' }, { anonymous: 1, agent: 1, owner: 1, operator: 1 } as never), (_req, res) => { res.json({ ok: true, data: { in: true } }); });
  registerInProcessApp(port, app);
  noteListeningServer(port, server);
}, 60_000);

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('a pickup code guessed through invoke', () => {
  it('counts to the account that guesses, and another account still opens a share', async () => {
    const a = await codeShare('FIRST');
    const b = await codeShare('SECOND');
    for (let i = 0; i < 10; i++) {
      const out = await invoke(pickup(), { path: { id: a.id }, body: { to: 'reveal', code: WRONG } }, 'alice');
      expect(out).toMatchObject({ ok: false, code: 'WRONG_CODE' });
    }
    // The guesser's account is past its limit, with any of its agents and on any share.
    expect(await invoke(pickup(), { path: { id: b.id }, body: { to: 'reveal', code: b.code } }, 'alice')).toMatchObject({ ok: false, code: 'TOO_MANY_TRIES' });
    expect(await invoke(pickup(), { path: { id: b.id }, body: { to: 'reveal', code: b.code } }, 'alice2')).toMatchObject({ ok: false, code: 'TOO_MANY_TRIES' });
    // Everybody else goes on.
    const bobs = await invoke(pickup(), { path: { id: b.id }, body: { to: 'reveal', code: b.code } }, 'bob');
    expect(bobs, JSON.stringify(bobs)).toMatchObject({ ok: true });
    expect((bobs as { result: any }).result.content.text).toBe('by-code');
  }, 30_000);

  it('kept: a request from outside counts to its address, whatever account sends it', async () => {
    const s = await codeShare('OUTSIDE');
    const send = (who: string, code: string) => fetch(`${base}/v1/secret-shares/${s.id}/pickup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[who]}` },
      body: JSON.stringify({ to: 'reveal', code }),
    });
    for (let i = 0; i < 10; i++) expect((await send('carol', WRONG)).status).toBe(403);
    expect((await send('dave', s.code)).status).toBe(429);
    // The same person through invoke is not that address.
    expect(await invoke(pickup(), { path: { id: s.id }, body: { to: 'reveal', code: s.code } }, 'dave')).toMatchObject({ ok: true });
  }, 30_000);
});

describe('an app access code guessed through invoke', () => {
  it('counts to the account that guesses and not to the node\'s own address', async () => {
    const app = {
      ownerGaii: `maker@${NODE}`, ownerName: 'maker', filename: 'coded.html', versionNumber: 1, accessCode: '7391',
      manifest: { name: 'Coded', description: '', version: '1.0.0', category: 'utility', tags: [], authorDisplay: 'maker', usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('body'), createdAt: new Date().toISOString(),
    } as unknown as AppRecord;
    await storage.createApp(app);
    const read = findRouteCapability('route:GET /v1/apps/{owner}/{filename}/config')!;
    // The contract declares no `code` for this route, so the test names it, as the route reads it.
    const withCode: RouteCapability = { ...read, input: { ...read.input, query: { type: 'object', description: '' } }, parameters: [...read.parameters, { name: 'code', in: 'query', required: false }] };
    for (let i = 0; i < 10; i++) {
      const out = await invoke(withCode, { path: { owner: 'maker', filename: 'coded.html' }, query: { code: `${1000 + i}` } }, 'alice');
      expect(out, JSON.stringify(out)).toMatchObject({ ok: true });
    }
    expect(await appCodeMatches(app, '7391', { address: '127.0.0.1' })).toBe('match');
    expect(await appCodeMatches(app, '7391', { account: `alice@${NODE}` })).toBe('too-many');
    expect(await appCodeMatches(app, '7391', { account: `bob@${NODE}` })).toBe('match');
  }, 30_000);
});

describe('a route limited by address, called through invoke', () => {
  const limited: RouteCapability = {
    id: 'route:GET /v1/limited', kind: 'route', title: '', description: '', segment: 'limited', input: {}, required: [],
    caller: 'route', method: 'GET', path: '/v1/limited', parameters: [],
  };

  it('has one count for each account', async () => {
    for (let i = 0; i < 3; i++) expect(await invoke(limited, {}, 'alice')).toMatchObject({ ok: true });
    expect(await invoke(limited, {}, 'alice')).toMatchObject({ ok: false, status: 429 });
    expect(await invoke(limited, {}, 'alice2')).toMatchObject({ ok: false, status: 429 });
    expect(await invoke(limited, {}, 'bob')).toMatchObject({ ok: true });
  });

  it('kept: from outside every account of one address shares that address\'s count', async () => {
    const get = (who: string) => fetch(`${base}/v1/limited`, { headers: { Authorization: `Bearer ${tokens[who]}` } });
    for (let i = 0; i < 3; i++) expect((await get('carol')).status).toBe(200);
    expect((await get('dave')).status).toBe(429);
  });
});

describe('the catalogue of invoke', () => {
  it('leaves out every route that recovers an account or signs in with a mailed code', () => {
    const ids = listRouteCapabilities().map(c => c.id);
    for (const path of ['/v1/ghii/password/reset', '/v1/ghii/account/recover', '/v1/ghii/magic-link', '/v1/ghii/verify-email', '/v1/ghii/login', '/v1/auth/']) {
      expect(ids.filter(id => id.includes(` ${path}`))).toEqual([]);
    }
  });

  it('kept: a signed-in person\'s own account routes are in it', () => {
    for (const id of ['route:POST /v1/ghii/password/change', 'route:POST /v1/ghii/totp/setup', 'route:POST /v1/ghii/email/verify', 'route:POST /v1/secret-shares/{id}/pickup']) {
      expect(findRouteCapability(id), id).toBeTruthy();
    }
  });
});
