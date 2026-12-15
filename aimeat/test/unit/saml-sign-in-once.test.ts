/**
 * @file saml-sign-in-once.test.ts
 * @description The SAML organisation sign-in against real in-memory SQLite storage and real signed
 *   Responses from the fake IdP (test/helpers/fake-saml-idp.ts), for the security audit of 2026-12-15:
 *   - F-17c87c5ca8: a captured IdP-initiated Response signs in once, and again not after the SAML
 *     instance was rebuilt (the spent ids are in storage); an SP-initiated sign-in in flight survives a
 *     SCIM call and a sign-in stamp on the connection (the instance is keyed on its configuration).
 *   - Coherence C1: an account whose home is another node gets no session through the identity provider.
 *   - Coherence C2: a deactivated account gets no provider link and no login count from a refused sign-in.
 *   - Coherence C3: the finalize limiter counts by address, so a bearer token does not buy its own count.
 *   And the designed uses on the same routes: a first and a later sign-in, an IdP-initiated sign-in with
 *   a fresh assertion each time.
 * @usage cd aimeat && pnpm exec vitest run test/unit/saml-sign-in-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (F-17c87c5ca8, coherence C1, C2, C3).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { samlLoginRouter } from '../../src/routes/saml-login.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { FAKE_IDP, OTHER_IDP, buildSamlResponse, requestIdFromAuthorizeUrl } from '../helpers/fake-saml-idp.js';

const NODE_ID = 'aimeat-local-001-dev';
const emailHashOf = (email: string): string => createHash('sha256').update(email.toLowerCase().trim()).digest('hex');

interface RawResponse { status: number; location?: string; setCookie?: string[]; body: string }

function rawGet(url: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, location: res.headers.location, setCookie: res.headers['set-cookie'], body }));
    }).on('error', reject);
  });
}

function rawPost(url: string, form: Record<string, string>, opts: { json?: string; headers?: Record<string, string> } = {}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = opts.json ?? new URLSearchParams(form).toString();
    const headers: Record<string, string> = {
      'Content-Type': opts.json ? 'application/json' : 'application/x-www-form-urlencoded',
      'Content-Length': String(Buffer.byteLength(payload)),
      ...(opts.headers ?? {}),
    };
    const req = http.request({ method: 'POST', hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, location: res.headers.location, setCookie: res.headers['set-cookie'], body }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

const sessionCookie = (setCookie: string[] | undefined): string | null =>
  (setCookie ?? []).find(c => c.startsWith('aimeat_rt=')) ?? null;

async function listen(app: express.Express): Promise<{ server: http.Server; base: string }> {
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  return { server, base: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}` };
}

describe('SAML sign-in: one assertion once, and the account rules before any write', () => {
  let storage: SqliteStorage;
  let server: http.Server;
  let base: string;
  let config: AimeatConfig;
  const CONN = 'fabrikam';
  const IDPI = 'fabtile';   // allows IdP-initiated responses

  async function account(name: string, opts: { links?: Record<string, string>; email?: string; managedBy?: string; disabled?: boolean } = {}): Promise<void> {
    const now = new Date().toISOString();
    const kp = await generateKeyPair();
    await storage.createOwner({ name, displayName: name, publicKey: kp.publicKey, roles: ['owner'], createdAt: now });
    await storage.createGHII({
      username: name, nodeId: NODE_ID, ghii: `${name}@${NODE_ID}`, displayName: name,
      ...(opts.links ? { externalIdentities: opts.links } : {}),
      ...(opts.email ? { emailHash: emailHashOf(opts.email), emailVerifiedAt: now } : {}),
      verificationLevel: 1, verificationMethod: 'email', ownerName: name, totpEnabled: false, loginCount: 0,
      createdAt: now, updatedAt: now,
    });
    if (opts.managedBy) await storage.updateOwner(name, { managedBy: opts.managedBy });
    if (opts.disabled) await storage.updateOwner(name, { disabledAt: now, disabledBy: 'op' });
  }

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: NODE_ID, ssoEnabled: true, registrationRateLimitMax: 10000, registrationRateLimitWindowMs: 60_000, loginRateLimitMax: 10000, loginRateLimitWindowMs: 60_000 };
    const kp = await generateKeyPair();
    await initNodeKeys(kp.publicKey, kp.privateKey);

    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));
    app.use(samlLoginRouter(config, storage));
    ({ server, base } = await listen(app));
    config.baseUrl = base;

    const now = new Date().toISOString();
    await storage.createSsoConnection({
      id: CONN, name: 'Fabrikam Oy', organismId: null, domains: ['fabrikam.com'],
      saml: { idpEntityId: FAKE_IDP.entityId, ssoUrl: 'https://fake-idp-one.example/sso', idpCerts: [FAKE_IDP.cert] },
      allowIdpInitiated: false, loginVisibility: 'listed', createdBy: 'op', createdAt: now, updatedAt: now,
    });
    await storage.createSsoConnection({
      id: IDPI, name: 'Fabrikam Tiles Oy', organismId: null, domains: [],
      saml: { idpEntityId: FAKE_IDP.entityId, ssoUrl: 'https://fake-idp-one.example/sso', idpCerts: [FAKE_IDP.cert] },
      allowIdpInitiated: true, loginVisibility: 'hidden', createdBy: 'op', createdAt: now, updatedAt: now,
    });
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    storage.close();
  });

  const acsUrl = (conn: string) => `${base}/v1/ghii/login/saml/${conn}/acs`;
  const audience = (conn: string) => `${base}/v1/sso/${conn}/metadata`;

  async function authorize(conn: string): Promise<{ requestId: string; relayState: string }> {
    const authz = await rawGet(`${base}/v1/ghii/login/saml/${conn}`);
    expect(authz.status).toBe(302);
    return { requestId: requestIdFromAuthorizeUrl(authz.location!), relayState: new URL(authz.location!).searchParams.get('RelayState')! };
  }

  async function spInitiated(conn: string, opts: { nameId: string; email?: string }): Promise<RawResponse> {
    const { requestId, relayState } = await authorize(conn);
    const samlResponse = buildSamlResponse({ acsUrl: acsUrl(conn), audience: audience(conn), inResponseTo: requestId, ...opts });
    return rawPost(acsUrl(conn), { SAMLResponse: samlResponse, RelayState: relayState });
  }

  // ── F-17c87c5ca8: replay ──

  it('a captured IdP-initiated Response signs in once; the second post of it is refused and opens no session', async () => {
    await account('tilda', { links: { [`saml:${IDPI}`]: 'tile-tilda' } });
    const captured = buildSamlResponse({ acsUrl: acsUrl(IDPI), audience: audience(IDPI), nameId: 'tile-tilda' });
    const first = await rawPost(acsUrl(IDPI), { SAMLResponse: captured });
    expect(first.status).toBe(302);
    expect(first.location).toBe(`${base}/`);
    expect(sessionCookie(first.setCookie)).toBeTruthy();

    const again = await rawPost(acsUrl(IDPI), { SAMLResponse: captured });
    expect(again.location).toBe(`${base}/?auth_error=SAML_INVALID_RESPONSE`);
    expect(sessionCookie(again.setCookie)).toBeNull();
  });

  it('the spent assertion stays refused after the SAML instance is rebuilt (the record is in storage, not in the instance)', async () => {
    await account('tauno', { links: { [`saml:${IDPI}`]: 'tile-tauno' } });
    const captured = buildSamlResponse({ acsUrl: acsUrl(IDPI), audience: audience(IDPI), nameId: 'tile-tauno' });
    expect(sessionCookie((await rawPost(acsUrl(IDPI), { SAMLResponse: captured })).setCookie)).toBeTruthy();
    // A certificate rollover: the configuration changes, so this process builds a new instance with
    // empty caches, as a second process or a restart would have.
    await storage.updateSsoConnection(IDPI, { saml: { idpEntityId: FAKE_IDP.entityId, ssoUrl: 'https://fake-idp-one.example/sso', idpCerts: [FAKE_IDP.cert, OTHER_IDP.cert] } });
    const again = await rawPost(acsUrl(IDPI), { SAMLResponse: captured });
    expect(again.location).toBe(`${base}/?auth_error=SAML_INVALID_RESPONSE`);
    expect(sessionCookie(again.setCookie)).toBeNull();
  });

  it('use kept: an IdP-initiated sign-in with a fresh assertion works every time', async () => {
    for (let i = 0; i < 2; i++) {
      const fresh = buildSamlResponse({ acsUrl: acsUrl(IDPI), audience: audience(IDPI), nameId: 'tile-tilda' });
      const res = await rawPost(acsUrl(IDPI), { SAMLResponse: fresh });
      expect(res.location).toBe(`${base}/`);
      expect(sessionCookie(res.setCookie)).toBeTruthy();
    }
  });

  it('an SP-initiated sign-in in flight finishes after a SCIM call and a sign-in stamp moved the connection\'s updatedAt', async () => {
    await account('selma', { links: { [`saml:${CONN}`]: 'fab-selma' } });
    const { requestId, relayState } = await authorize(CONN);
    const before = (await storage.getSsoConnection(CONN))!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    await storage.updateSsoConnection(CONN, { lastScimRequestAt: new Date().toISOString() });
    await storage.updateSsoConnection(CONN, { lastLoginAt: new Date().toISOString() });
    expect((await storage.getSsoConnection(CONN))!.updatedAt).not.toBe(before);
    const samlResponse = buildSamlResponse({ acsUrl: acsUrl(CONN), audience: audience(CONN), inResponseTo: requestId, nameId: 'fab-selma' });
    const res = await rawPost(acsUrl(CONN), { SAMLResponse: samlResponse, RelayState: relayState });
    expect(res.location).toBe(`${base}/`);
    expect(sessionCookie(res.setCookie)).toBeTruthy();
  });

  it('use kept: a person signs in by SAML the first time (username step) and later straight in', async () => {
    const first = await spInitiated(CONN, { nameId: 'fab-new-1', email: 'uusi@fabrikam.com' });
    expect(first.location).toContain('aimeat_signup=1');
    const pending = (first.setCookie ?? []).find(c => c.startsWith('aimeat_pending_signup='))!.split(';')[0];
    const fin = await new Promise<RawResponse>((resolve, reject) => {
      const u = new URL(`${base}/v1/ghii/login/saml/${CONN}/finalize`);
      const payload = JSON.stringify({ username: 'uusi' });
      const req = http.request({ method: 'POST', hostname: u.hostname, port: u.port, path: u.pathname, headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)), Cookie: pending } }, (res) => {
        let body = ''; res.on('data', (c) => (body += c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject); req.write(payload); req.end();
    });
    expect(fin.status).toBe(200);
    const later = await spInitiated(CONN, { nameId: 'fab-new-1', email: 'uusi@fabrikam.com' });
    expect(later.location).toBe(`${base}/`);
    expect(sessionCookie(later.setCookie)).toBeTruthy();
  });

  // ── Coherence C1: an account whose home is another node ──

  it('an account whose home moved to another node gets no session through the identity provider, and nothing is written', async () => {
    await account('muuttaja', { links: { [`saml:${CONN}`]: 'fab-muuttaja' }, managedBy: 'federation:home.example' });
    const res = await spInitiated(CONN, { nameId: 'fab-muuttaja' });
    expect(res.location).toBe(`${base}/?auth_error=SIGN_IN_AT_HOME`);
    expect(sessionCookie(res.setCookie)).toBeNull();
    expect((await storage.getGHII(`muuttaja@${NODE_ID}`))!.loginCount ?? 0).toBe(0);
  });

  it('the same account is not linked by its address to a new subject either', async () => {
    await account('kotiva', { email: 'kotiva@fabrikam.com', managedBy: 'federation:home.example' });
    const res = await spInitiated(CONN, { nameId: 'fab-kotiva-new', email: 'kotiva@fabrikam.com' });
    expect(res.location).toBe(`${base}/?auth_error=SIGN_IN_AT_HOME`);
    expect((await storage.getGHII(`kotiva@${NODE_ID}`))!.externalIdentities?.[`saml:${CONN}`]).toBeUndefined();
  });

  // ── Coherence C2: refuse before write ──

  it('a deactivated account: the refused sign-in saves no provider link and counts no login', async () => {
    await account('suljettu', { email: 'suljettu@fabrikam.com', disabled: true });
    const res = await spInitiated(CONN, { nameId: 'fab-suljettu', email: 'suljettu@fabrikam.com' });
    expect(res.location).toBe(`${base}/?auth_error=ACCOUNT_DISABLED`);
    expect(sessionCookie(res.setCookie)).toBeNull();
    const after = (await storage.getGHII(`suljettu@${NODE_ID}`))!;
    expect(after.externalIdentities?.[`saml:${CONN}`]).toBeUndefined();
    expect(after.loginCount ?? 0).toBe(0);
    expect(after.lastLoginAt ?? null).toBeNull();
  });

  it('a deactivated account already linked: refused, and the login count stays', async () => {
    await account('lukittu', { links: { [`saml:${CONN}`]: 'fab-lukittu' }, disabled: true });
    const res = await spInitiated(CONN, { nameId: 'fab-lukittu' });
    expect(res.location).toBe(`${base}/?auth_error=ACCOUNT_DISABLED`);
    expect((await storage.getGHII(`lukittu@${NODE_ID}`))!.loginCount ?? 0).toBe(0);
  });

  // ── Coherence C3: the finalize limiter ──

  it('the finalize limiter counts by address: three different bearer tokens from one address share one count', async () => {
    const limited: AimeatConfig = { ...config, registrationRateLimitMax: 2 };
    const app = express();
    app.use(express.json());
    // What the node's optionalAuth does for any bearer: fills req.auth with the token's subject.
    app.use((req, _res, next) => {
      const sub = req.headers['x-test-sub'];
      if (typeof sub === 'string') (req as unknown as { auth: unknown }).auth = { sub, owner: sub, roles: ['owner'] };
      next();
    });
    app.use(samlLoginRouter(limited, storage));
    const second = await listen(app);
    try {
      const statuses: number[] = [];
      for (const sub of ['anna', 'berit', 'cecilia']) {
        const r = await rawPost(`${second.base}/v1/ghii/login/saml/${CONN}/finalize`, {}, { json: '{}', headers: { 'x-test-sub': sub } });
        statuses.push(r.status);
      }
      expect(statuses.slice(0, 2)).toEqual([400, 400]);   // no pending sign-up, counted
      expect(statuses[2]).toBe(429);
    } finally {
      await new Promise<void>((r) => second.server.close(() => r()));
    }
  });
});
