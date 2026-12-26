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
 *   2026-12-27 — The data map of an installed app goes with the parts of its package.
 *   2026-12-27 — A company's public facts stay for an agent without company:write, and the answer names them.
 *   2026-12-26 — A list that names a credential or a customer due diligence record, and entries that are no keys.
 *   2026-12-26 — Initial (security review portion 73).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, PackageInstanceRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { addPackageVersion, createPackageGroup } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { instancesRouter } from '../../src/routes/instances.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { takeBackParts } from '../../src/services/packages/install/package-remove.js';

const NODE = 'aimeat-remove-records-001';
const ALICE = `alice@${NODE}`;
const AGENT = { sub: `helper#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['packages:write', 'packages:read', 'memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner'] };
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let as: { sub: string; owner: string; roles: string[]; scopes: string[] } = AGENT;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  for (const n of ['alice', 'bob']) await standingAccount(storage, n);
  const at = new Date().toISOString();
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  await storage.createAgent({ name: 'helper', owner: 'alice', gaii: AGENT.sub, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: AGENT.scopes, createdAt: at, lastSeen: at } as never);
  const web = express();
  web.use(express.json());
  web.use((req, _res, next) => { req.auth = as as never; next(); });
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

interface Answer { status: number; code?: string; data?: { kept_records?: { key: string; reason: string }[] } }
const call = async (method: string, path: string, body?: unknown): Promise<Answer> => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const answer = await res.json() as { error?: { code: string }; data?: Answer['data'] };
  return { status: res.status, code: answer.error?.code, data: answer.data };
};
const put = async (key: string, value: unknown): Promise<void> => {
  const at = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};
async function installed(name: string, ...more: string[]): Promise<PackageInstanceRecord> {
  const pkg = await createPackageGroup({ storage, config }, { owner: 'bob' }, {
    name, visibility: 'public', status: 'published', category: 'utility', description: `${name}, a fixture`,
    components: [{ id: 'notes', type: 'memory', label: 'Notes', dependencies: [], content: JSON.stringify({ entries: [`${name}.plan`, ...more].map(key => ({ key, value: 'plan' })) }) }],
  });
  if (!pkg.ok) throw new Error(`${pkg.code} ${pkg.message}`);
  const out = await installPackage({ storage, config }, { owner: 'alice', ownerGhii: ALICE, sub: 'alice', roles: ['owner'], scopes: [] }, { groupId: pkg.package.packageGroupId });
  if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 300));
  return out.instance;
}
const remove = (id: string) => call('DELETE', `/v1/instances/${id}`, { removeComponents: true });

describe('a package that brought a company\'s public facts', () => {
  const FACTS = 'company.public.alice-oy';
  beforeAll(async () => { await createCompany(storage, ALICE, { name: 'Alice Oy', slug: 'alice-oy' } as never); });
  afterEach(async () => { as = AGENT; await storage.deleteMemory(ALICE, FACTS); });

  it('DENIAL: leaves them when an agent without company:write removes it, takes the rest and says so', async () => {
    const inst = await installed('salonkit', FACTS);
    expect((await call('DELETE', `/v1/memory/${FACTS}?owner_scope=true`)).status).toBe(403);
    const out = await remove(inst.id);
    expect(await storage.getMemory(ALICE, FACTS), `the removal answered ${out.status}`).not.toBeNull();
    expect(out.status).toBe(200);
    expect(await storage.getMemory(ALICE, 'salonkit.plan')).toBeNull();
    expect(await storage.getInstance(inst.id)).toBeFalsy();
    expect(out.data!.kept_records).toEqual([{ key: FACTS, reason: expect.stringContaining('company:write') }]);
  });

  it('USE KEPT: takes them when the owner in person or an agent with company:write removes it', async () => {
    const may = { ...AGENT, scopes: [...AGENT.scopes, 'company:write'] };
    for (const [name, who] of [['ownerkit', { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }], ['agentkit', may]] as const) {
      as = AGENT;
      const inst = await installed(name, FACTS);
      expect(await storage.getMemory(ALICE, FACTS)).not.toBeNull();
      as = { ...who, roles: [...who.roles], scopes: [...who.scopes] };
      const out = await remove(inst.id);
      expect([out.status, out.data!.kept_records]).toEqual([200, undefined]);
      expect(await storage.getMemory(ALICE, FACTS), name).toBeNull();
    }
  });

  it('DENIAL: an update by that agent to a version without them leaves them too, and a warning says so', async () => {
    const inst = await installed('nextkit', FACTS);
    const next = await addPackageVersion({ storage, config }, { owner: 'bob' }, {
      groupId: inst.packageGroupId, status: 'published', changelog: 'next',
      components: [{ id: 'notes', type: 'memory', label: 'Notes', dependencies: [], content: JSON.stringify({ entries: [{ key: 'nextkit.plan', value: 'next' }] }) }],
    });
    if (!next.ok) throw new Error(`${next.code} ${next.message}`);
    const out = await applyInstanceMigration({ storage, config }, { ...AGENT, ownerGhii: ALICE },
      { instanceId: inst.id, targetVersion: next.package.version, actions: [{ componentId: 'notes', action: 'replace' }] });
    expect(await storage.getMemory(ALICE, FACTS)).not.toBeNull();
    expect((await storage.getMemory(ALICE, 'nextkit.plan'))!.value).toBe('next');
    expect(out).toMatchObject({ ok: true, outcome: { warnings: [expect.stringContaining(FACTS)] } });
  });

  it('USE KEPT: the rollback of an install takes back the facts it wrote', async () => {
    const inst = await installed('rollkit', FACTS);
    await takeBackParts({ storage, config }, ALICE, { groupId: inst.packageGroupId, instanceId: inst.id }, inst.installedComponents);
    expect(await storage.getMemory(ALICE, FACTS)).toBeNull();
    expect(await storage.getMemory(ALICE, 'rollkit.plan')).toBeNull();
  });
});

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

describe('the data map of an installed app (Jouni, 2026-12-27)', () => {
  const MAP = { spec: 'aimeat.datamap/2', what: 'Notes.', usedFor: 'Keeping notes.', form: 'one-person', arrangement: 'Nothing is stored yet.', machinery: [], leaves: [], held: [], elsewhere: [] };
  /** Install a package with one app that brings a data map and a tool list, and price the tool as the person does. */
  async function withApp(name: string): Promise<{ id: string; app: string; map: string; tools: string }> {
    const pkg = await createPackageGroup({ storage, config }, { owner: 'bob' }, {
      name, visibility: 'public', status: 'published', category: 'utility', description: `${name}, a fixture`,
      components: [{
        id: 'notes.html', type: 'app', label: 'Notes', dependencies: [], content: '<!doctype html><html><head><title>Notes</title></head><body><h1>Notes</h1></body></html>',
        meta: { app: { name: 'Notes', datamap: MAP, tools: [{ name: 'add_note', description: 'Adds a note', inputSchema: { type: 'object', properties: {} } }] } },
      }],
    } as never);
    if (!pkg.ok) throw new Error(`${pkg.code} ${pkg.message}`);
    const out = await installPackage({ storage, config }, { owner: 'alice', ownerGhii: ALICE, sub: 'alice', roles: ['owner'], scopes: [] }, { groupId: pkg.package.packageGroupId });
    if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 300));
    const app = out.instance.installedComponents[0]!.registeredAs;
    const at = { id: out.instance.id, app, map: `apps.${app.replace(/\.html$/, '')}.datamap`, tools: `apps.${app}.tools` };
    const tools = (await storage.getMemory(ALICE, at.tools))!;
    const doc = tools.value as { tools: object[] };
    await storage.setMemory({ ...tools, value: { ...doc, tools: [{ ...doc.tools[0], priceMoney: { amount: 500, currency: 'EUR' } }] } });
    expect(await storage.getMemory(ALICE, at.map), 'the install brought the map').not.toBeNull();
    return at;
  }

  it('goes with the parts of the package, for good, and the price of the app\'s tool stays', async () => {
    const at = await withApp('mapkit');
    expect((await remove(at.id)).status).toBe(200);
    expect(await storage.getApp(ALICE, at.app)).toBeNull();
    expect(await storage.getMemory(ALICE, at.map)).toBeNull();
    expect((await storage.listDeletedMemory(ALICE)).map(m => m.key)).not.toContain(at.map);
    expect((await storage.getMemory(ALICE, at.tools))!.value).toMatchObject({ tools: [{ priceMoney: { amount: 500 } }] });
  });

  it('USE KEPT: a removal that leaves the parts leaves the app and its map', async () => {
    const at = await withApp('leftkit');
    expect((await call('DELETE', `/v1/instances/${at.id}`, {})).status).toBe(200);
    expect(await storage.getApp(ALICE, at.app)).not.toBeNull();
    expect(await storage.getMemory(ALICE, at.map)).not.toBeNull();
  });

  it('EDGE: a map that another app of the person states too stays, and so do the maps of their other apps', async () => {
    const other = await withApp('otherkit');
    const at = await withApp('twinkit');
    // The id of a map drops `.html`, so an app of the bare name has the same one.
    const app = (await storage.getApp(ALICE, at.app))!;
    await storage.createApp({ ...app, filename: at.app.replace(/\.html$/, '') });
    expect((await remove(at.id)).status).toBe(200);
    expect(await storage.getMemory(ALICE, at.map)).not.toBeNull();
    expect(await storage.getMemory(ALICE, other.map)).not.toBeNull();
  });
});
