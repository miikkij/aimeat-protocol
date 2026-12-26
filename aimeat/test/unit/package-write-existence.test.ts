/**
 * @file test/unit/package-write-existence.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every package write route over the real router and SQLite: a package the caller has no
 *   relation to answers as a missing one (services/packages/compose/package-read.ts knowsPackage), so a
 *   write confirms no name and no version. The author still makes each change; a public package of
 *   another author still answers 403.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/package-write-existence.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 63, F-4c0eebc85c). Red on the code before knowsPackage:
 *     every route answered 403 for the private package and 404 for the missing one.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { PackageRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { packagesRouter } from '../../src/routes/packages.js';
import { listGroups } from '../../src/services/packages/distribution/distribution-groups.js';

const NODE = 'aimeat-unit-pkgexist-001';
const config = { ...loadConfig().config, nodeId: NODE, packageCreateRole: 'owner', packageRepository: true } as AimeatConfig;
const AS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] },
  carol: { sub: 'carol', owner: 'carol', roles: ['owner', 'operator'], scopes: [] },
};
const V = 'v2026-12-05-1000';

let storage: Storage;
let server: Server;
let base = '';

const pkg = (name: string, extra: Partial<PackageRecord> = {}): PackageRecord => ({
  id: `id-${name}`, packageGroupId: `${name}::alice`, name, author: 'alice', authorGhii: `alice@${NODE}`, version: V,
  changelog: '', description: 'd', category: 'utility', tags: [], visibility: 'private', status: 'published',
  components: [{ id: 'csm', type: 'csm', label: 'c', content: '{"fields":[]}', contentHash: 'h', dependencies: [] }],
  manifest: '', createdAt: '2026-12-05T10:00:00.000Z', updatedAt: '2026-12-05T10:00:00.000Z', ...extra,
});

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const [name, roles] of [['alice', ['owner']], ['bob', ['owner']], ['carol', ['owner', 'operator']]] as const) {
    await storage.createOwner({ name, publicKey: `pk-${name}`, roles, createdAt: new Date().toISOString() } as never);
  }
  await storage.createPackage(pkg('secret'));
  await storage.createPackage(pkg('shown', { visibility: 'public' }));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const as = req.headers['x-as']; if (typeof as === 'string') req.auth = AS[as] as never; next(); });
  app.use(packagesRouter(config, storage));
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise(resolve => server.close(resolve)); });

async function ask(as: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-as': as }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const parsed = JSON.parse(await res.text()) as { data?: Record<string, unknown>; error?: { code: string; message: string } };
  return { status: res.status, code: parsed.error?.code, message: parsed.error?.message };
}

const REASON = 'It shows the wrong totals.';
/** Every route that changes or manages one package: method, the path after the group, body. */
const WRITES: Array<[string, string, string, unknown?]> = [
  ['propose', 'POST', '/propose', {}],
  ['a new version', 'POST', '/versions', { changelog: 'x', dry_run: true }],
  ['a version\'s status', 'PATCH', `/versions/${V}`, { status: 'draft' }],
  ['the status', 'PATCH', '/status', { status: 'draft' }],
  ['the group', 'PATCH', '', { description: 'x' }],
  ['withdraw', 'POST', `/versions/${V}/withdraw`, { reason: REASON }],
  ['archive a version', 'DELETE', `/versions/${V}`],
  ['archive the group', 'DELETE', ''],
  ['the price', 'PUT', '/price', { price: { amount: 1_000_000, currency: 'EUR' } }],
  ['the sales', 'GET', '/sales'],
  ['the offer', 'PUT', '/offer', { state: 'ended' }],
  ['the entitlements', 'GET', '/entitlements'],
  ['an entitlement', 'PUT', '/entitlements/customer-node-001', {}],
];
const path = (group: string, rest: string) => `/v1/packages/${encodeURIComponent(group)}${rest}`;

describe('a package write confirms nothing about another author\'s private package', () => {
  for (const [name, method, rest, body] of WRITES) {
    it(`${name}: the private package and a missing one answer another account the same`, async () => {
      const hidden = await ask('bob', method, path('secret::alice', rest), body);
      const missing = await ask('bob', method, path('nothing::alice', rest), body);
      expect(hidden).toMatchObject({ status: 404, code: 'NOT_FOUND' });
      expect({ ...missing, message: missing.message?.replace('nothing::', 'secret::') }).toEqual(hidden);
      // A public package is known to everybody, so its refusal names the author's right.
      expect(await ask('bob', method, path('shown::alice', rest), body)).toMatchObject({ status: 403, code: 'FORBIDDEN' });
      expect((await storage.getPackage('id-secret'))!).toEqual(pkg('secret'));
    });
  }

  it('a version that does not exist answers another account as an existing one does', async () => {
    for (const [method, rest, body] of [['PATCH', '/versions/', { status: 'draft' }], ['DELETE', '/versions/', undefined]] as const) {
      const missing = await ask('bob', method, path('secret::alice', `${rest}v1`), body);
      const hidden = await ask('bob', method, path('secret::alice', `${rest}${V}`), body);
      expect(missing).toMatchObject({ status: 404, code: 'NOT_FOUND' });
      expect({ ...missing, message: missing.message?.replace('Version v1 ', `Version ${V} `) }).toEqual(hidden);
    }
  });

  it('the groups a package is distributed to: the same for both, and the author reads them', async () => {
    const bob = { owner: 'bob', isOperator: false };
    expect(await listGroups(storage, bob, { package: 'nothing::alice' })).toMatchObject({ ok: false, status: 404 });
    expect(await listGroups(storage, bob, { package: 'secret::alice' })).toMatchObject({ ok: false, status: 404 });
    expect(await listGroups(storage, { owner: 'alice', isOperator: false }, { package: 'secret::alice' })).toMatchObject({ ok: true });
  });

  it('the author still makes the changes, and an operator withdraws', async () => {
    expect((await ask('alice', 'PATCH', path('secret::alice', ''), { description: 'new words' })).status).toBe(200);
    expect((await storage.getPackage('id-secret'))!.description).toBe('new words');
    expect((await ask('alice', 'POST', path('secret::alice', '/propose'), {})).status).toBe(201);
    expect(await ask('carol', 'POST', path('nothing::alice', `/versions/${V}/withdraw`), { reason: REASON })).toMatchObject({ status: 404 });
    expect((await ask('carol', 'POST', path('shown::alice', `/versions/${V}/withdraw`), { reason: REASON })).status).toBe(200);
    expect((await ask('alice', 'DELETE', path('secret::alice', `/versions/${V}`))).status).toBe(200);
    expect((await storage.getPackage('id-secret'))!.status).toBe('archived');
  });
});
