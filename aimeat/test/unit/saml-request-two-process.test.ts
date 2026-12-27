/**
 * @file test/unit/saml-request-two-process.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An SP-initiated SAML sign-in begun on one node process ends on another, over one
 *   database (services/sso/saml-sp.ts: the request ids are in the node's short-lived store,
 *   services/ephemeral-claims.ts). Before 2026-12-20 the request id lived in the first process's
 *   memory, so the second refused the Response as unsolicited, and a deploy that moved traffic to a
 *   new process mid sign-in cut it (wish-node-prerequisites-for-a-deploy-of-aimeat-io-without-a-gap).
 *   The refusals stay: the same Response posted again is refused on either process, and a Response
 *   that answers a request no process made is refused.
 *
 *   "A process" is a fresh copy of the module graph (vi.resetModules) with its own storage instance
 *   on one database, as in ephemeral-claims-two-process.test.ts: SQLite always, PostgreSQL when
 *   DATABASE_URL is set.
 * @usage
 *   cd aimeat && pnpm exec vitest run test/unit/saml-request-two-process.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx node_modules/vitest/vitest.mjs run test/unit/saml-request-two-process.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { FAKE_IDP, buildSamlResponse, requestIdFromAuthorizeUrl } from '../helpers/fake-saml-idp.js';

requirePostgresWhenAsked('saml-request-two-process');

type TestStorage = Storage & { close(): void | Promise<void> };
const RUN = randomUUID().slice(0, 8);
const NODE_ID = `saml-two-${RUN}`;
const BASE_URL = 'https://node.test';
const CONN = `fab${RUN}`;
const PERSON = `sp${RUN}`;
const NAME_ID = `fab-${RUN}`;
const ACS = `${BASE_URL}/v1/ghii/login/saml/${CONN}/acs`;
const AUDIENCE = `${BASE_URL}/v1/sso/${CONN}/metadata`;

const config = {
  ...loadConfig().config, nodeId: NODE_ID, baseUrl: BASE_URL, ssoEnabled: true,
  registrationRateLimitMax: 10000, registrationRateLimitWindowMs: 60_000, loginRateLimitMax: 10000, loginRateLimitWindowMs: 60_000,
} as AimeatConfig;

let nodeKeys: { publicKey: string; privateKey: string };

/** One node process: its own module graph over its own storage instance. */
async function bootProcess(storage: Storage) {
  vi.resetModules();
  const jwt = await import('../../src/auth/jwt.js');
  await jwt.initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  jwt.initRevocationStorage(storage, NODE_ID);
  (await import('../../src/auth/middleware.js')).initSessionAuth(storage, config);
  const { samlLoginRouter } = await import('../../src/routes/saml-login.js');
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use(samlLoginRouter(config, storage));
  const server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
type Proc = Awaited<ReturnType<typeof bootProcess>>;

interface Raw { status: number; location?: string; setCookie?: string[] }
const raw = (url: string, form?: Record<string, string>, cookie?: string): Promise<Raw> => new Promise((resolve, reject) => {
  const u = new URL(url);
  const payload = form ? new URLSearchParams(form).toString() : '';
  const req = http.request({
    method: form ? 'POST' : 'GET', hostname: u.hostname, port: u.port, path: u.pathname + u.search,
    headers: {
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
  }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode ?? 0, location: res.headers.location, setCookie: res.headers['set-cookie'] })); });
  req.on('error', reject);
  if (form) req.write(payload);
  req.end();
});
const session = (r: Raw): boolean => (r.setCookie ?? []).some(c => c.startsWith('aimeat_rt='));

async function databases(): Promise<Array<{ name: string; a: TestStorage; b: TestStorage; dispose(): Promise<void> }>> {
  const out: Array<{ name: string; a: TestStorage; b: TestStorage; dispose(): Promise<void> }> = [];
  const dir = mkdtempSync(join(tmpdir(), 'aimeat-saml-two-'));
  const file = join(dir, 'node.db');
  const sa = await createStorage({ provider: 'sqlite', sqlitePath: file }) as TestStorage;
  const sb = await createStorage({ provider: 'sqlite', sqlitePath: file }) as TestStorage;
  out.push({ name: 'sqlite', a: sa, b: sb, async dispose() { await sa.close(); await sb.close(); rmSync(dir, { recursive: true, force: true }); } });
  if (process.env.DATABASE_URL) {
    const pa = await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL }) as TestStorage;
    const pb = await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL }) as TestStorage;
    out.push({ name: 'postgres-kysely', a: pa, b: pb, async dispose() { await pa.close(); await pb.close(); } });
  }
  return out;
}

let dbs: Awaited<ReturnType<typeof databases>> = [];

beforeAll(async () => {
  nodeKeys = await generateKeyPair();
  dbs = await databases();
  for (const { a } of dbs) {
    const now = new Date().toISOString();
    await a.createOwner({ name: PERSON, displayName: PERSON, publicKey: nodeKeys.publicKey, roles: ['owner'], createdAt: now } as never);
    await a.createGHII({
      username: PERSON, nodeId: NODE_ID, ghii: `${PERSON}@${NODE_ID}`, displayName: PERSON, externalIdentities: { [`saml:${CONN}`]: NAME_ID },
      verificationLevel: 1, verificationMethod: 'email', ownerName: PERSON, totpEnabled: false, loginCount: 0, createdAt: now, updatedAt: now,
    } as never);
    await a.createSsoConnection({
      id: CONN, name: 'Fabrikam Oy', organismId: null, domains: [],
      saml: { idpEntityId: FAKE_IDP.entityId, ssoUrl: 'https://fake-idp-one.example/sso', idpCerts: [FAKE_IDP.cert] },
      allowIdpInitiated: false, loginVisibility: 'listed', createdBy: 'op', createdAt: now, updatedAt: now,
    } as never);
  }
}, 120_000);

afterAll(async () => {
  for (const { a, dispose } of dbs) {
    await a.deleteSsoConnection?.(CONN).catch(() => false);
    await a.deleteOwner(PERSON).catch(() => false);
    await dispose();
  }
});

describe.each(['sqlite', 'postgres-kysely'].filter(n => n === 'sqlite' || !!process.env.DATABASE_URL))('two processes on %s', (name) => {
  let A: Proc;
  let B: Proc;

  beforeAll(async () => {
    const db = dbs.find(d => d.name === name)!;
    A = await bootProcess(db.a);
    B = await bootProcess(db.b);
  }, 180_000);

  afterAll(async () => {
    for (const p of [A, B]) {
      p?.server.closeAllConnections();
      await new Promise((r) => p?.server.close(() => r(null)) ?? r(null));
    }
  });

  it('a sign-in begun on A ends on B with a session; the same Response is refused again on either process', async () => {
    const authz = await raw(`${A.base}/v1/ghii/login/saml/${CONN}`);
    expect(authz.status).toBe(302);
    const requestId = requestIdFromAuthorizeUrl(authz.location!);
    const relayState = new URL(authz.location!).searchParams.get('RelayState')!;
    // The browser that started the round carries its cookie to the ACS (middleware/login-round-binding.ts).
    const browser = (authz.setCookie ?? []).map(c => c.split(';')[0]).join('; ');
    const response = buildSamlResponse({ acsUrl: ACS, audience: AUDIENCE, inResponseTo: requestId, nameId: NAME_ID });

    const onB = await raw(`${B.base}/v1/ghii/login/saml/${CONN}/acs`, { SAMLResponse: response, RelayState: relayState }, browser);
    expect(onB.location).toBe(`${BASE_URL}/`);
    expect(session(onB)).toBe(true);

    for (const p of [A, B]) {
      const again = await raw(`${p.base}/v1/ghii/login/saml/${CONN}/acs`, { SAMLResponse: response, RelayState: relayState }, browser);
      expect(again.location).toBe(`${BASE_URL}/?auth_error=SAML_INVALID_RESPONSE`);
      expect(session(again)).toBe(false);
    }
  });

  it('a Response to a request no process made is refused on both', async () => {
    const forged = buildSamlResponse({ acsUrl: ACS, audience: AUDIENCE, inResponseTo: `_never-asked-${randomUUID()}`, nameId: NAME_ID });
    for (const p of [A, B]) {
      const res = await raw(`${p.base}/v1/ghii/login/saml/${CONN}/acs`, { SAMLResponse: forged });
      expect(res.location).toBe(`${BASE_URL}/?auth_error=SAML_INVALID_RESPONSE`);
      expect(session(res)).toBe(false);
    }
  });
});
