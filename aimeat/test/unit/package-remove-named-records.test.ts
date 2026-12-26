/**
 * @file test/unit/package-remove-named-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the removal of an installed package deletes of the owner's memory (security review
 *   portion 73, the lead at services/component/registrar.ts deleteComponent), on real storage (SQLite)
 *   through the memory and the instance routes: the records the package brought, and never a record the
 *   memory routes themselves refuse to delete for the same caller.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-remove-named-records.test.ts
 * @version-history
 *   2026-12-26 — A list that names a credential or a customer due diligence record, and entries that are no keys.
 *   2026-12-26 — Initial (security review portion 73).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, PackageInstanceRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { instancesRouter } from '../../src/routes/instances.js';
import { memoryRouter } from '../../src/routes/memory.js';

const NODE = 'aimeat-remove-records-001';
const ALICE = `alice@${NODE}`;
const AGENT = { sub: `helper#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['packages:write', 'packages:read', 'memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner'] };
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  for (const n of ['alice', 'bob']) await standingAccount(storage, n);
  const at = new Date().toISOString();
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  await storage.createAgent({ name: 'helper', owner: 'alice', gaii: AGENT.sub, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: AGENT.scopes, createdAt: at, lastSeen: at } as never);
  const web = express();
  web.use(express.json());
  web.use((req, _res, next) => { req.auth = AGENT as never; next(); });
  web.use(memoryRouter(config, storage));
  web.use(instancesRouter(config, storage));
  server = http.createServer(web);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; code?: string }> => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, code: ((await res.json()) as { error?: { code: string } }).error?.code };
};
const put = async (key: string, value: unknown): Promise<void> => {
  const at = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};
async function installed(name: string): Promise<PackageInstanceRecord> {
  const pkg = await createPackageGroup({ storage, config }, { owner: 'bob' }, {
    name, visibility: 'public', status: 'published', category: 'utility', description: `${name}, a fixture`,
    components: [{ id: 'notes', type: 'memory', label: 'Notes', dependencies: [], content: JSON.stringify({ entries: [{ key: `${name}.plan`, value: 'plan' }] }) }],
  });
  if (!pkg.ok) throw new Error(`${pkg.code} ${pkg.message}`);
  const out = await installPackage({ storage, config }, { owner: 'alice', ownerGhii: ALICE, sub: 'alice', roles: ['owner'], scopes: [] }, { groupId: pkg.package.packageGroupId });
  if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 300));
  return out.instance;
}
const remove = (id: string) => call('DELETE', `/v1/instances/${id}`, { removeComponents: true });

describe('what a package removal deletes of the owner\'s memory', () => {
  it('USE KEPT: the records the package brought are gone after its removal', async () => {
    const inst = await installed('plainkit');
    expect(await storage.getMemory(ALICE, 'plainkit.plan')).not.toBeNull();
    expect((await remove(inst.id)).status).toBe(200);
    expect(await storage.getMemory(ALICE, 'plainkit.plan')).toBeNull();
  });

  it('a record the memory routes do not let this agent delete stays, whatever the package\'s record list names', async () => {
    const kept = ['commerce.agent-spend', 'audit.apps.shop.html', 'profile.settings'];
    for (const key of kept) await put(key, { fixture: key });
    // The memory route refuses each of them to this agent.
    for (const key of kept) {
      const r = await call('DELETE', `/v1/memory/${encodeURIComponent(key)}?owner_scope=true`);
      expect(r.status, key).toBeGreaterThanOrEqual(400);
      expect(await storage.getMemory(ALICE, key), key).not.toBeNull();
    }

    const inst = await installed('namedkit');
    const list = `_pkg:${inst.installedComponents[0]!.registeredAs}`;
    const written = await call('POST', '/v1/memory', { key: list, value: ['namedkit.plan', ...kept], owner_scope: true });
    // Either the list cannot be changed here, or the removal does not follow it to these records.
    if (written.status < 400) expect(((await storage.getMemory(ALICE, list))!.value as string[]).length).toBe(4);
    expect((await remove(inst.id)).status).toBe(200);
    const left = [];
    for (const key of kept) if (await storage.getMemory(ALICE, key)) left.push(key);
    expect({ written: written.status, left }).toEqual({ written: written.status, left: kept });
    expect(await storage.getMemory(ALICE, 'namedkit.plan')).toBeNull();
  });

  // The list is stored directly: a list written before the write rule, or by the owner in person.
  it('a stored list that names a setting, a credential, a due diligence record and entries that are no keys removes the package\'s own record alone', async () => {
    const kept = ['commerce.limits', 'openrouter.apikey', 'ai.apikey.provider.main', 'kyc.org.example'];
    for (const key of kept) await put(key, { fixture: key });
    const inst = await installed('oldkit');
    const list = `_pkg:${inst.installedComponents[0]!.registeredAs}`;
    await put(list, [...kept, null, 7, { key: 'commerce.limits' }, 'oldkit.plan']);
    expect((await remove(inst.id)).status).toBe(200);
    const left = [];
    for (const key of kept) if (await storage.getMemory(ALICE, key)) left.push(key);
    expect(left).toEqual(kept);
    expect(await storage.getMemory(ALICE, 'oldkit.plan')).toBeNull();
    // The list goes with the package.
    expect(await storage.getMemory(ALICE, list)).toBeNull();
  });
});
