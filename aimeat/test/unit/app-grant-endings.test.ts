/**
 * @file test/unit/app-grant-endings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What ends or narrows an app grant holds on every endpoint that mints from it, on the real
 *   grant routes (routes/app-grants.ts, routes/app-grants-manage.ts) over in-memory SQLite:
 *   - an app an operator hid gets no new token: the silent bridge, the consent, the code exchange and
 *     the refresh; the app's owner keeps theirs, and an app that is shown again works with the refresh
 *     token its people already hold (F-aee8b8cc30);
 *   - a token issued to an app's draft stays a draft's through every refresh, whatever the refresh
 *     request says or leaves out (F-5359fcaa5f);
 *   - a permission the owner takes away stays away when a sign-in, a refresh or another change of the
 *     same grant writes at the same time (F-008447ee23), and a code approved before the owner revoked
 *     or narrowed the grant gives nothing back (F-174c04d3ba). A new consent after the revoke works at once.
 *
 *   A write at the same time is made inside the route's own read of the grant (`duringRead`), so each
 *   race happens on every run.
 * @structure setup · hidden app · draft mark · races · a code and what ended after it
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-grant-endings.test.ts
 * @version-history
 *   2026-12-24 — Initial (security review portion 53).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { appGrantsRouter } from '../../src/routes/app-grants.js';
import { appGrantsManageRouter } from '../../src/routes/app-grants-manage.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppGrantRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE_ID = 'aimeat-grant-endings-test';
const APP_HOST = 'apps.node.test';
const past = new Date(Date.now() - 3_600_000).toISOString();
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
const cookies: Record<string, string> = {};
const tokens: Record<string, string> = {};
let appCount = 0;

/** The claims of a token the node issued. */
const claims = (jwt: string): { scopes: string[]; app_space?: string } => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString('utf8'));

interface Answer { status: number; body: any }
async function call(method: string, path: string, opts: { as?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Answer> {
  const res = await fetch(`${base}${path}`, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(opts.as ? { Authorization: `Bearer ${tokens[opts.as]}` } : {}), ...opts.headers },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* a redirect has no JSON body */ }
  return { status: res.status, body: res.status === 302 ? { location: res.headers.get('location') } : body };
}

async function person(name: string): Promise<void> {
  const kp = await generateKeyPair();
  await storage.createOwner({ name, displayName: name, publicKey: kp.publicKey, roles: ['owner'], createdAt: past } as never);
  await storage.createGHII({
    username: name, nodeId: NODE_ID, ghii: `${name}@${NODE_ID}`, displayName: name, ownerName: name,
    totpEnabled: false, verificationLevel: 0, createdAt: past, updatedAt: past,
  } as never);
  const raw = randomBytes(32).toString('hex');
  const far = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
  await storage.createOwnerSession({
    sessionId: `sess-${name}`, gaii: `${name}@${NODE_ID}`, owner: name, issuedAt: new Date().toISOString(),
    refreshTokenHash: sha256(raw), idleExpiresAt: far, absoluteExpiresAt: far, lastUsedAt: new Date().toISOString(),
  } as never);
  cookies[name] = raw;
  tokens[name] = await issueJWT({ sub: name, owner: name, node: NODE_ID, roles: ['owner'] } as never, 3600);
}

/** A published app of alice's at an address of its own, declaring `scopes`. */
async function publishedApp(scopes: string): Promise<{ target: string; filename: string; origin: string; draft: string }> {
  const n = ++appCount;
  const filename = `app-${n}.html`;
  const data = Buffer.from(`<html><head><meta name="aimeat-scopes" content="${scopes}"></head><body>x</body></html>`);
  await storage.createApp({
    ownerGaii: `alice@${NODE_ID}`, ownerName: 'alice', filename, versionNumber: 1,
    manifest: { name: `App ${n}`, description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: past,
  } as never);
  await storage.createSubdomainSite({
    subdomain: `app${n}`, kind: 'app', target: `alice/${filename}`, enabled: true, createdBy: `alice@${NODE_ID}`, createdAt: past, updatedAt: past,
  } as never);
  return { target: `alice/${filename}`, filename, origin: `https://app${n}.${APP_HOST}`, draft: `https://app${n}--draft.${APP_HOST}` };
}

/** The app declares `scopes` from now on. */
async function redeclare(filename: string, scopes: string): Promise<void> {
  const data = Buffer.from(`<html><head><meta name="aimeat-scopes" content="${scopes}"></head><body>y</body></html>`);
  const cur = (await storage.getAppByOwnerName('alice', filename))!;
  await storage.createApp({ ...cur, versionNumber: cur.versionNumber + 1, data, size: data.length } as never);
}

const silent = async (origin: string, scope: string, as: string) =>
  (await call('GET', `/v1/auth/app-grant-silent?origin=${encodeURIComponent(origin)}&scope=${encodeURIComponent(scope)}`,
    { headers: { Cookie: `aimeat_rt=${cookies[as]}` } })).body.data;

const refresh = (token: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  call('POST', '/v1/app-grants/token', { body: { grant_type: 'refresh_token', refresh_token: token, ...extra }, headers });

/** A code `as` approves now, not exchanged yet. */
async function approve(app: string, origin: string, scope: string, as: string): Promise<{ consent: Answer; exchange: () => Promise<Answer> }> {
  const verifier = randomBytes(32).toString('base64url');
  const redirect = `${origin}/cb`;
  const q = new URLSearchParams({
    app, response_type: 'code', scope, redirect_uri: redirect, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const started = await call('GET', `/v1/app-grants/authorize?${q}`);
  expect(started.status, JSON.stringify(started.body)).toBe(302);
  const requestId = new URL(started.body.location).searchParams.get('req');
  const consent = await call('POST', '/v1/app-grants/authorize-consent', { as, body: { request_id: requestId } });
  const code = consent.status === 200 ? new URL(consent.body.data.redirect_url).searchParams.get('code') : '';
  return {
    consent,
    exchange: () => call('POST', '/v1/app-grants/token', { body: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect } }),
  };
}

/** The person approves the app and the app holds its first tokens. */
async function granted(app: string, origin: string, scope: string, as: string): Promise<{ access_token: string; refresh_token: string; grant_id: string; scope: string }> {
  const a = await approve(app, origin, scope, as);
  expect(a.consent.status, JSON.stringify(a.consent.body)).toBe(200);
  const r = await a.exchange();
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data;
}

/** An operator hides alice's app, or shows it again. */
async function hide(filename: string, hidden: boolean): Promise<void> {
  expect(await storage.setAppOperatorHidden(`alice@${NODE_ID}`, filename, hidden, { by: 'operator' })).toBe(true);
}

const grantNow = async (id: string): Promise<AppGrantRecord> => (await storage.getAppGrant(id))!;

/** Run `act` once, right after the route read the grant with `method` and before it writes. */
function duringRead(method: 'getAppGrant' | 'getAppGrantByOwnerAndApp' | 'getAppGrantByRefreshHash', act: () => Promise<unknown>): () => boolean {
  const real = (storage[method] as (...a: string[]) => Promise<AppGrantRecord | null>).bind(storage);
  let fired = false;
  vi.spyOn(storage, method).mockImplementation(async (...args: string[]) => {
    const row = await real(...args);
    if (row && !fired) { fired = true; await act(); }
    return row;
  });
  return () => fired;
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID, appHost: APP_HOST };
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  const app = express();
  app.use(express.json());
  app.use(appGrantsRouter(config, storage));
  app.use(appGrantsManageRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.baseUrl = base;
  for (const name of ['alice', 'bob', 'carol']) await person(name);
}, 60_000);

afterEach(() => { vi.restoreAllMocks(); });

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('an app an operator hid gets no new token (F-aee8b8cc30)', () => {
  it('refuses the refresh, the silent bridge, a new consent and a code approved before, and an app shown again goes on', async () => {
    const a = await publishedApp('memory:read');
    const g = await granted(a.target, a.origin, 'memory:read', 'bob');
    const waiting = await approve(a.target, a.origin, 'memory:read', 'carol');
    expect(waiting.consent.status).toBe(200);

    await hide(a.filename, true);
    const renewed = await refresh(g.refresh_token);
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(401);
    expect(renewed.body.error.code).toBe('INVALID_GRANT');
    const bridge = await silent(a.origin, 'memory:read', 'bob');
    expect(bridge.ok).toBe(false);
    expect(bridge.error).toBe('unknown_app');
    const consent = (await approve(a.target, a.origin, 'memory:read', 'bob')).consent;
    expect(consent.status).toBe(404);
    expect(consent.body.error.code).toBe('APP_NOT_FOUND');
    const code = await waiting.exchange();
    expect(code.status, JSON.stringify(code.body)).toBe(400);
    expect(code.body.error.code).toBe('INVALID_GRANT');
    // Nothing was written: bob's grant stands as it was, and carol has none.
    expect((await grantNow(g.grant_id)).refreshTokenHash).toBe(sha256(g.refresh_token));
    expect(await storage.getAppGrantByOwnerAndApp('carol', a.target)).toBeNull();

    await hide(a.filename, false);
    const again = await refresh(g.refresh_token);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(claims(again.body.data.access_token).scopes).toEqual(['memory:read']);
  });

  it('kept: the owner of a hidden app signs in to it and renews as before', async () => {
    const a = await publishedApp('memory:read');
    await hide(a.filename, true);
    const own = await silent(a.origin, 'memory:read', 'alice');
    expect(own.ok, JSON.stringify(own)).toBe(true);
    expect((await refresh(own.refresh_token)).status).toBe(200);
    expect((await granted(a.target, a.origin, 'memory:read', 'alice')).scope).toBe('memory:read');
  });
});

describe('a token issued to a draft stays a draft\'s (F-5359fcaa5f)', () => {
  it('through a refresh that names no origin and no bytes, one from the app\'s own origin, and every later one', async () => {
    const a = await publishedApp('memory:read memory:write');
    // The app's owner opens the draft; its page hands the refresh token to somebody else's server.
    const g = await granted(a.target, a.draft, 'memory:read', 'alice');
    expect(claims(g.access_token).app_space).toBe('draft');
    const bare = await refresh(g.refresh_token);
    expect(bare.status, JSON.stringify(bare.body)).toBe(200);
    expect(claims(bare.body.data.access_token).app_space).toBe('draft');
    const own = await refresh(bare.body.data.refresh_token, {}, { Origin: a.origin });
    expect(own.status).toBe(200);
    expect(claims(own.body.data.access_token).app_space).toBe('draft');
    const last = await refresh(own.body.data.refresh_token, { bytes: 'published' });
    expect(claims(last.body.data.access_token).app_space).toBe('draft');
  });

  it('holds for the silent sign-in of a draft too', async () => {
    const a = await publishedApp('memory:read');
    await granted(a.target, a.origin, 'memory:read', 'alice');
    const s = await silent(a.draft, 'memory:read', 'alice');
    expect(s.ok, JSON.stringify(s)).toBe(true);
    expect(claims((await refresh(s.refresh_token)).body.data.access_token).app_space).toBe('draft');
  });

  it('kept: the published app\'s token has no mark, and renews on the live side', async () => {
    const a = await publishedApp('memory:read');
    const s = await silent(a.origin, 'memory:read', 'alice');
    expect(claims(s.access_token).app_space).toBeUndefined();
    const r = await refresh(s.refresh_token, {}, { Origin: a.origin });
    expect(claims(r.body.data.access_token).app_space).toBeUndefined();
    const bare = await refresh(r.body.data.refresh_token);
    expect(claims(bare.body.data.access_token).app_space).toBeUndefined();
    // After a draft sign-in, a sign-in at the app's own origin is the live app's again.
    await silent(a.draft, 'memory:read', 'alice');
    const back = await silent(a.origin, 'memory:read', 'alice');
    expect(claims((await refresh(back.refresh_token)).body.data.access_token).app_space).toBeUndefined();
  });
});

describe('a permission the owner takes away stays away (F-008447ee23)', () => {
  const narrow = (id: string, scopes: string[], as = 'bob') => call('PATCH', `/v1/app-grants/${id}`, { as, body: { scopes } });

  it('while a silent sign-in writes: the person is asked again for the word', async () => {
    const a = await publishedApp('memory:read memory:write');
    const g = await granted(a.target, a.origin, 'memory:read memory:write', 'bob');
    const fired = duringRead('getAppGrantByOwnerAndApp', () => narrow(g.grant_id, ['memory:read']));
    const s = await silent(a.origin, 'memory:read memory:write', 'bob');
    expect(fired()).toBe(true);
    expect((await grantNow(g.grant_id)).scopes).toEqual(['memory:read']);
    expect(s.ok).toBe(false);
    expect(s.error).toBe('consent_required');
    expect(s.added).toBe('memory:write');
  });

  it('while the owner\'s own app signs in: it asks, as it does after every narrowing', async () => {
    const a = await publishedApp('memory:read memory:write');
    const first = await silent(a.origin, 'memory:read memory:write', 'alice');
    duringRead('getAppGrantByOwnerAndApp', () => narrow(first.grant_id, ['memory:read'], 'alice'));
    const s = await silent(a.origin, 'memory:read memory:write', 'alice');
    expect((await grantNow(first.grant_id)).scopes).toEqual(['memory:read']);
    expect(s.error).toBe('consent_required');
    expect(s.why).toBe('owner_narrowed');
  });

  it('while a refresh that follows the app\'s declaration writes', async () => {
    const a = await publishedApp('memory:read memory:write storage:read');
    const g = await granted(a.target, a.origin, 'memory:read memory:write storage:read', 'bob');
    await redeclare(a.filename, 'memory:read memory:write');
    duringRead('getAppGrantByRefreshHash', () => narrow(g.grant_id, ['memory:read', 'storage:read']));
    const r = await refresh(g.refresh_token);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await grantNow(g.grant_id)).scopes).toEqual(['memory:read']);
    expect(claims(r.body.data.access_token).scopes).toEqual(['memory:read']);
  });

  it('while the owner takes another word away in a second window', async () => {
    const a = await publishedApp('memory:read memory:write storage:read');
    const g = await granted(a.target, a.origin, 'memory:read memory:write storage:read', 'bob');
    duringRead('getAppGrant', () => narrow(g.grant_id, ['memory:read', 'storage:read']));
    const r = await narrow(g.grant_id, ['memory:read', 'memory:write']);
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('SCOPES_WIDEN');
    vi.restoreAllMocks();
    expect((await grantNow(g.grant_id)).scopes).toEqual(['memory:read', 'storage:read']);
  });

  it('while reading mail is allowed or taken away for the same app', async () => {
    const a = await publishedApp('memory:read memory:write connections:use');
    const g = await granted(a.target, a.origin, 'memory:read memory:write connections:use', 'bob');
    duringRead('getAppGrant', () => narrow(g.grant_id, ['memory:read', 'connections:use']));
    const add = await call('POST', `/v1/app-grants/${g.grant_id}/read-through`, { as: 'bob' });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    vi.restoreAllMocks();
    let now = await grantNow(g.grant_id);
    expect(now.scopes).toEqual(['memory:read', 'connections:use', 'connections:read-through']);
    expect(now.ownerAddedScopes).toEqual(['connections:read-through']);

    duringRead('getAppGrant', () => narrow(g.grant_id, ['connections:use', 'connections:read-through']));
    const del = await call('DELETE', `/v1/app-grants/${g.grant_id}/read-through`, { as: 'bob' });
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    vi.restoreAllMocks();
    now = await grantNow(g.grant_id);
    expect(now.scopes).toEqual(['connections:use']);
    expect(now.ownerAddedScopes).toEqual([]);
  });

  it('a revoke during a silent sign-in ends in a question, never in a token of the ended grant', async () => {
    const a = await publishedApp('memory:read');
    const g = await granted(a.target, a.origin, 'memory:read', 'bob');
    duringRead('getAppGrantByOwnerAndApp', () => call('DELETE', `/v1/app-grants/${g.grant_id}`, { as: 'bob' }));
    const s = await silent(a.origin, 'memory:read', 'bob');
    expect(s.error, JSON.stringify(s)).toBe('consent_required');
    const row = await grantNow(g.grant_id);
    expect([row.revoked, row.refreshTokenHash]).toEqual([true, null]);
  });

  it('kept: a narrowing, a sign-in, a widening consent and a refresh one after another work as before', async () => {
    const a = await publishedApp('memory:read memory:write');
    const g = await granted(a.target, a.origin, 'memory:read memory:write', 'bob');
    const n = await narrow(g.grant_id, ['memory:read']);
    expect(n.status).toBe(200);
    expect(n.body.data.removed).toEqual(['memory:write']);
    expect(n.body.data.scopes_fixed_at).toBeTruthy();
    expect((await silent(a.origin, 'memory:read', 'bob')).ok).toBe(true);
    const wide = await granted(a.target, a.origin, 'memory:read memory:write', 'bob');
    expect(wide.grant_id).toBe(g.grant_id);
    const r = await refresh(wide.refresh_token);
    expect(claims(r.body.data.access_token).scopes).toEqual(['memory:read', 'memory:write']);
  });
});

describe('a code approved before the owner ended or narrowed the grant (F-174c04d3ba)', () => {
  it('gives nothing after a revoke, and a new consent works at once', async () => {
    const a = await publishedApp('memory:read');
    const g = await granted(a.target, a.origin, 'memory:read', 'bob');
    const early = await approve(a.target, a.origin, 'memory:read', 'bob');
    expect((await call('DELETE', `/v1/app-grants/${g.grant_id}`, { as: 'bob' })).status).toBe(200);
    const late = await early.exchange();
    expect(late.status, JSON.stringify(late.body)).toBe(400);
    expect(late.body.error.code).toBe('INVALID_GRANT');
    expect(await storage.getAppGrantByOwnerAndApp('bob', a.target)).toBeNull();
    // The person approves again: the app has its access at once.
    const again = await granted(a.target, a.origin, 'memory:read', 'bob');
    expect((await refresh(again.refresh_token)).status).toBe(200);
  });

  it('gives nothing when the grant it would have joined was made and revoked after the approval', async () => {
    const a = await publishedApp('memory:read');
    const one = await approve(a.target, a.origin, 'memory:read', 'bob');
    const two = await approve(a.target, a.origin, 'memory:read', 'bob');
    const g = (await one.exchange()).body.data;
    expect((await call('DELETE', `/v1/app-grants/${g.grant_id}`, { as: 'bob' })).status).toBe(200);
    expect((await two.exchange()).status).toBe(400);
    expect(await storage.getAppGrantByOwnerAndApp('bob', a.target)).toBeNull();
  });

  it('gives nothing when the revoke lands while the code is exchanged', async () => {
    const a = await publishedApp('memory:read');
    const g = await granted(a.target, a.origin, 'memory:read', 'bob');
    const early = await approve(a.target, a.origin, 'memory:read', 'bob');
    duringRead('getAppGrantByOwnerAndApp', () => call('DELETE', `/v1/app-grants/${g.grant_id}`, { as: 'bob' }));
    expect((await early.exchange()).status).toBe(400);
    vi.restoreAllMocks();
    expect(await storage.getAppGrantByOwnerAndApp('bob', a.target)).toBeNull();
  });

  it('does not bring back a word the owner took away after the approval', async () => {
    const a = await publishedApp('memory:read memory:write');
    const g = await granted(a.target, a.origin, 'memory:read memory:write', 'bob');
    const early = await approve(a.target, a.origin, 'memory:read memory:write', 'bob');
    await call('PATCH', `/v1/app-grants/${g.grant_id}`, { as: 'bob', body: { scopes: ['memory:read'] } });
    const late = await early.exchange();
    expect(late.status, JSON.stringify(late.body)).toBe(200);
    expect(late.body.data.scope).toBe('memory:read');
    expect((await grantNow(g.grant_id)).scopes).toEqual(['memory:read']);
  });
});
