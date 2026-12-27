/**
 * @file test/unit/package-record-list-reserved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of the records an installed package brought (`_pkg:<registered name>`) is one the
 *   node acts on, so a granted app, an incoming webhook and an agent without `memory:write-reserved` do not
 *   write it (security review portion 72). And every designed way such a list comes to a person's memory
 *   still brings it: an install, an update, a removal, an import, an account move and an operator's restore.
 *   Real storage (SQLite), the real memory routes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-record-list-reserved.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-27 — An agent writes no such list in its own space either, on any memory path, and
 *     the refusal names the package tools (security review portion 73).
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup, addPackageVersion } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { updateInstanceToLatest } from '../../src/services/packages/install/internal/package-migrate.js';
import { removePackageInstance } from '../../src/services/packages/install/package-remove.js';
import { recordStays, movedRecordRefusal } from '../../src/services/identity/internal/moved-record.js';
import { restoreBackup } from '../../src/services/node-admin/restore.js';
import { appMayWriteKey, isReservedServerKey, reservedKeyRefusalText } from '../../src/utils/reserved-keys.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { resolveMcpWriteTarget } from '../../src/services/record/write-target.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';

const NODE = 'aimeat-record-list-001';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const HELPER = `helper#${ALICE}`;
const LIST = '_pkg:notes-1';
type Auth = { sub: string; owner: string; roles: string[]; scopes: string[] };
const AS = {
  person: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] },
  app: { sub: ALICE, owner: 'alice', roles: ['app'], scopes: ['memory:read', 'memory:write', 'memory:delete'] },
  agent: { sub: HELPER, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner'] },
  trusted: { sub: HELPER, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner', 'memory:write-reserved'] },
} satisfies Record<string, Auth>;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let who: Auth = AS.person;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  for (const n of ['alice', 'bob']) await standingAccount(storage, n);
  const at = new Date().toISOString();
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  await storage.createAgent({ name: 'helper', owner: 'alice', gaii: HELPER, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: AS.trusted.scopes, createdAt: at, lastSeen: at } as never);
  const web = express();
  web.use(express.json());
  web.use((req, _res, next) => { req.auth = who as never; next(); });
  web.use(memoryRouter(config, storage));
  server = http.createServer(web);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

async function call(as: Auth, method: string, path: string, body?: unknown) {
  who = as;
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const answer = await res.json() as { data?: Record<string, unknown>; error?: { code: string; message: string } };
  return { status: res.status, code: answer.error?.code, message: answer.error?.message, data: answer.data };
}
const valueOf = async (key: string): Promise<unknown> => (await storage.getMemory(ALICE, key))?.value;
const put = async (key: string, value: unknown): Promise<void> => {
  const at = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};

describe('who writes the list of the records a package brought', () => {
  it('a granted app and an agent without memory:write-reserved are refused, on a new list and on one that is there', async () => {
    for (const [name, as, more] of [['app', AS.app, {}], ['agent', AS.agent, { owner_scope: true }]] as const) {
      const made = await call(as, 'POST', '/v1/memory', { key: `_pkg:${name}-new`, value: ['notes.a'], ...more });
      expect([made.status, made.code], name).toEqual([403, 'RESERVED_KEY']);
      expect(await valueOf(`_pkg:${name}-new`), name).toBeUndefined();

      await put(LIST, ['notes.a']);
      const changed = await call(as, 'POST', '/v1/memory', { key: LIST, value: ['notes.b'], ...more });
      expect([changed.status, changed.code], name).toEqual([403, 'RESERVED_KEY']);
      const patched = await call(as, 'PATCH', `/v1/memory/${encodeURIComponent(LIST)}`, { patch: { 0: 'notes.b' }, ...more });
      expect([patched.status, patched.code], name).toEqual([403, 'RESERVED_KEY']);
      expect(await valueOf(LIST), name).toEqual(['notes.a']);
    }
  });

  it('the refusal says what the record is and what writes it, in words for an agent too', () => {
    expect(isReservedServerKey(LIST)).toBe(true);
    expect(appMayWriteKey(['receiver'], LIST, true, false)).toBe(false);
    expect(reservedKeyRefusalText(LIST)).toContain('installing');
  });

  it('USE KEPT: the person, and an agent they gave memory:write-reserved, still write one, and a key beside it is ordinary data', async () => {
    expect((await call(AS.person, 'POST', '/v1/memory', { key: LIST, value: ['notes.p'] })).status).toBeLessThan(300);
    expect(await valueOf(LIST)).toEqual(['notes.p']);
    expect((await call(AS.trusted, 'POST', '/v1/memory', { key: LIST, value: ['notes.t'], owner_scope: true })).status).toBeLessThan(300);
    expect(await valueOf(LIST)).toEqual(['notes.t']);
    for (const key of ['_pkg', '_pkgs.mine', 'my._pkg:x']) {
      expect((await call(AS.app, 'POST', '/v1/memory', { key, value: 1 })).status, key).toBeLessThan(300);
    }
  });
});

describe('an agent without memory:write-reserved writes no such list on any memory path, and reads what does (portion 73)', () => {
  const OWN = '_pkg:direct';
  const own = async (): Promise<unknown> => (await storage.getMemory(HELPER, OWN))?.value;
  const WAY = 'aimeat_package_install';

  it('the single write, the PUT, the patch, the copy, the bulk write and the import refuse it in its own space too', async () => {
    const at = new Date().toISOString();
    const write = await call(AS.agent, 'POST', '/v1/memory', { key: OWN, value: ['notes.a'] });
    expect([write.status, write.code]).toEqual([403, 'RESERVED_KEY']);
    expect(write.message).toContain(WAY);
    const bulk = await call(AS.agent, 'POST', '/v1/memory/bulk', { entries: [{ key: OWN, value: ['notes.a'] }, { key: 'beside.bulk', value: 1 }] });
    expect(JSON.stringify(bulk.data)).toContain(WAY);
    const imported = await call(AS.agent, 'POST', '/v1/memory/import', { entries: [{ key: OWN, value: ['notes.a'] }, { key: 'beside.import', value: 1 }] });
    expect(JSON.stringify(imported.data)).toContain(WAY);
    await storage.setMemory({ key: OWN, ownerGaii: BOB, value: ['notes.bob'], visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    const copied = await call(AS.agent, 'POST', '/v1/memory/copy', { source_gaii: BOB, key: OWN });
    expect([copied.status, copied.code]).toEqual([403, 'RESERVED_KEY']);
    expect(copied.message).toContain(WAY);
    expect(await own()).toBeUndefined();
    // The entries beside it landed: one refused entry stops nothing else.
    for (const key of ['beside.bulk', 'beside.import']) expect((await storage.getMemory(HELPER, key))?.value, key).toBe(1);

    await storage.setMemory({ key: OWN, ownerGaii: HELPER, value: ['old.a'], visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    const put = await call(AS.agent, 'PUT', `/v1/memory/${encodeURIComponent(OWN)}`, { value: ['notes.b'], version: 1 });
    expect([put.status, put.code]).toEqual([403, 'RESERVED_KEY']);
    const patched = await call(AS.agent, 'PATCH', `/v1/memory/${encodeURIComponent(OWN)}`, { patch: { 0: 'notes.b' } });
    expect([patched.status, patched.code]).toEqual([403, 'RESERVED_KEY']);
    expect(await own()).toEqual(['old.a']);
  });

  it('the MCP write names the package tools, for the owner\'s space and its own', async () => {
    const target = resolveMcpWriteTarget({ agentGaii: HELPER, ownerName: 'alice', nodeId: NODE, baseUrl: config.baseUrl, scopes: AS.agent.scopes, key: LIST, ownerScope: true });
    expect('deny' in target && [target.deny.error, target.deny.message.includes(WAY)]).toEqual(['RESERVED_KEY', true]);
    const caller = { principal: HELPER, owner: 'alice', roles: ['agent'], scopes: AS.agent.scopes, targetGaii: HELPER };
    const out = await writeMemoryRecord({ storage, config }, caller as never, { key: '_pkg:mcp', value: ['notes.a'], pipeline: 'mcp.memory_write' } as never);
    expect(out.ok ? 'written' : out.code).toBe('RESERVED_KEY');
    expect(await storage.getMemory(HELPER, '_pkg:mcp')).toBeNull();
  });

  it('it does not delete or put back the owner\'s list, and the answer names the removal of the package', async () => {
    await put(LIST, ['notes.keep']);
    const gone = await call(AS.agent, 'DELETE', `/v1/memory/${encodeURIComponent(LIST)}?owner_scope=true`);
    expect([gone.status, gone.code]).toEqual([404, 'NOT_FOUND']);
    expect(gone.message).toContain('aimeat_package_instance_set');
    expect(await valueOf(LIST)).toEqual(['notes.keep']);
    await storage.deleteMemory(ALICE, LIST, ALICE);
    const back = await call(AS.agent, 'POST', `/v1/memory/${encodeURIComponent(LIST)}/restore?owner_scope=true`, {});
    expect([back.status, back.code]).toEqual([403, 'RESERVED_KEY']);
    expect(await valueOf(LIST)).toBeUndefined();
  });

  it('EDGE: an old list in the agent\'s own space is still read and removed by the agent', async () => {
    const at = new Date().toISOString();
    await storage.setMemory({ key: '_pkg:mine', ownerGaii: HELPER, value: ['old.a'], visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    expect((await call(AS.agent, 'GET', `/v1/memory/${encodeURIComponent('_pkg:mine')}`)).data?.value).toEqual(['old.a']);
    expect((await call(AS.agent, 'DELETE', `/v1/memory/${encodeURIComponent('_pkg:mine')}`)).status).toBeLessThan(300);
    expect(await storage.getMemory(HELPER, '_pkg:mine')).toBeNull();
  });
});

describe('USE KEPT: the list still comes with a package and with an account', () => {
  const part = (keys: string[], v: string) => [{ id: 'notes', type: 'memory' as const, label: 'Notes', dependencies: [], content: JSON.stringify({ entries: keys.map(key => ({ key, value: v })) }) }];

  it('an install by an agent stores it, an update rewrites it, and a removal takes it and the records away', async () => {
    const pkg = await createPackageGroup({ storage, config }, { owner: 'bob' }, {
      name: 'listkit', visibility: 'public', status: 'published', category: 'utility', description: 'listkit, a fixture', components: part(['listkit.a'], 'one'),
    });
    if (!pkg.ok) throw new Error(`${pkg.code} ${pkg.message}`);
    const groupId = pkg.package.packageGroupId;
    // The agent holds packages:write and nothing about reserved keys.
    const caller = { owner: 'alice', ownerGhii: ALICE, sub: HELPER, roles: ['agent'], scopes: ['packages:write', 'packages:read', 'packages:install-code', 'memory:write', 'memory:write-as-owner'] };
    const out = await installPackage({ storage, config }, caller, { groupId });
    if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 300));
    const list = `_pkg:${out.instance.installedComponents[0]!.registeredAs}`;
    expect(await valueOf(list)).toEqual(['listkit.a']);

    const next = await addPackageVersion({ storage, config }, { owner: 'bob' }, { groupId, components: part(['listkit.a', 'listkit.b'], 'two'), status: 'published' });
    if (!next.ok) throw new Error(`${next.code} ${next.message}`);
    const updated = await updateInstanceToLatest({ storage, config }, caller, { instanceId: out.instance.id });
    if (!updated.ok) throw new Error(JSON.stringify(updated).slice(0, 300));
    expect(await valueOf(list)).toEqual(['listkit.a', 'listkit.b']);
    expect(await valueOf('listkit.b')).toBe('two');

    const removed = await removePackageInstance({ storage, config }, { owner: 'alice', ownerGhii: ALICE }, out.instance.id, { removeComponents: true });
    expect(removed.ok).toBe(true);
    for (const key of [list, 'listkit.a', 'listkit.b']) expect(await storage.getMemory(ALICE, key), key).toBeNull();
  });

  it('the person\'s own import brings it, with content_only too, beside the settings that stay out', async () => {
    const whole = await call(AS.person, 'POST', '/v1/memory/import', { entries: [{ key: '_pkg:brought-1', value: ['brought.a'] }] });
    expect(whole.status).toBe(200);
    expect(await valueOf('_pkg:brought-1')).toEqual(['brought.a']);
    const content = await call(AS.person, 'POST', '/v1/memory/import', { content_only: true, entries: [{ key: '_pkg:brought-2', value: ['brought.b'] }, { key: 'ai.policy.models', value: {} }] });
    expect(content.data?.left_out).toBe(1);
    expect(await valueOf('_pkg:brought-2')).toEqual(['brought.b']);
  });

  it('an account move takes it out of the old home and into the new one', async () => {
    expect(recordStays(LIST, ['notes.a'])).toBeNull();
    expect(await movedRecordRefusal({ storage, config }, ALICE, { key: LIST, value: ['notes.a'], visibility: 'private', tags: ['package-manifest'] })).toBeNull();
  });

  it('an operator\'s restore writes it back, in person and through the operator\'s agent', async () => {
    const at = new Date().toISOString();
    for (const inPerson of [true, false]) {
      const key = `_pkg:back-${inPerson}`;
      const record = { key, ownerGaii: HELPER, value: ['back.a'], visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at };
      const out = await restoreBackup(storage, { agent_data: { [HELPER]: { memories: [record] } } }, {
        config, operatorGhii: `bob@${NODE}`, actorGaii: inPerson ? `bob@${NODE}` : `ops#bob@${NODE}`, inPerson, auth: { roles: inPerson ? ['owner', 'operator'] : ['agent'], scopes: ['operator:admin'] },
      } as never);
      expect(out.failures, key).toEqual([]);
      expect((await storage.getMemory(HELPER, key))?.value, key).toEqual(['back.a']);
    }
  });
});
