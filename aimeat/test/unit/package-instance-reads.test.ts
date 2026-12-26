/**
 * @file test/unit/package-instance-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the reads of an installed package give, and what they write (security review
 *   portion 73), on real storage (SQLite) through the instance routes:
 *   - F-2bd4837c06: the migration prompt shows a new version only to an account that may read it;
 *   - F-03e8f91171: the migration prompt shows an agent the owner's records that the memory routes
 *     show it, and says how many it left out;
 *   - F-985e55582c: the status read writes the flags it found once, and never over a record another
 *     write changed since the read.
 *   Each also runs the designed use of the same route.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-instance-reads.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 73).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { Storage, PackageRecord, PackageInstanceRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createPackageGroup, addPackageVersion, updatePackageGroup } from '../../src/services/packages/compose/package-create.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { instancesRouter } from '../../src/routes/instances.js';

const NODE = 'aimeat-instance-reads-001';
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

type Auth = { sub: string; owner: string; roles: string[]; scopes: string[]; app?: string };
const person = (n: string): Auth => ({ sub: n, owner: n, roles: ['owner'], scopes: [] });
const agent = (n: string, scopes: string[]): Auth => ({ sub: `helper#${n}@${NODE}`, owner: n, roles: ['agent'], scopes });
const appGrant = (n: string, scopes: string[]): Auth => ({ sub: `${n}@${NODE}`, owner: n, roles: ['app'], scopes, app: `${n}/tool.html` });

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  for (const n of ['alice', 'bob', 'carol']) {
    await standingAccount(storage, n);
    const at = new Date().toISOString();
    await storage.createGHII({ username: n, nodeId: NODE, ghii: `${n}@${NODE}`, displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  }
  const web = express();
  web.use(express.json());
  web.use((req, _res, next) => { req.auth = JSON.parse(String(req.headers['x-auth'])) as never; next(); });
  web.use(instancesRouter(config, storage));
  server = http.createServer(web);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
});

type Prompt = { analyzePrompt: string; migratePrompt: string; omitted?: number; note?: string };
type Status = { components: Array<{ componentId: string; customized: boolean; customizedAt?: string }> };
async function call<T>(as: Auth, path: string, body?: unknown): Promise<{ status: number; data?: T; code?: string }> {
  const res = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'x-auth': JSON.stringify(as), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json() as { data?: T; error?: { code: string } };
  return { status: res.status, data: json.data, code: json.error?.code };
}
const prompt = (as: Auth, id: string, components: string[]) => call<Prompt>(as, `/v1/instances/${id}/migration-prompt`, { components });
const status = (as: Auth, id: string) => call<Status>(as, `/v1/instances/${id}/status`);

type Comp = { id: string; type: string; label: string; content: string; dependencies: string[] };
const csm = (id: string, v: string): Comp => ({ id, type: 'csm', label: id, dependencies: [], content: JSON.stringify({ fields: ['a'], v }) });
const records = (prefix: string, v: string): Comp => ({
  id: 'notes', type: 'memory', label: 'Notes', dependencies: [],
  content: JSON.stringify({ entries: [{ key: `${prefix}.plan`, value: `plan ${v}` }, { key: `${prefix}.public`, value: `page ${v}`, visibility: 'public' }] }),
});
async function publish(author: string, name: string, components: Comp[], visibility = 'public'): Promise<PackageRecord> {
  const r = await createPackageGroup({ storage, config }, { owner: author }, { name, components, visibility, status: 'published', category: 'utility', description: `${name}, a fixture` });
  if (!r.ok) throw new Error(`${name}: ${r.code} ${r.message}`);
  return r.package;
}
/** A new version, after the author gave the package this visibility (a version takes its group's). */
async function addVersion(author: string, groupId: string, components: Comp[], visibility = 'public'): Promise<PackageRecord> {
  const set = await updatePackageGroup({ storage, config }, { owner: author }, { groupId, visibility });
  if (!set.ok) throw new Error(`${groupId}: ${set.code} ${set.message}`);
  const r = await addPackageVersion({ storage, config }, { owner: author }, { groupId, components, status: 'published', changelog: 'next' });
  if (!r.ok) throw new Error(`${groupId}: ${r.code} ${r.message}`);
  return r.package;
}
async function installFor(owner: string, groupId: string): Promise<PackageInstanceRecord> {
  const out = await installPackage({ storage, config }, { owner, ownerGhii: `${owner}@${NODE}`, sub: owner, roles: ['owner'], scopes: [] }, { groupId });
  if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 400));
  return out.instance;
}
async function put(owner: string, key: string, value: unknown, visibility = 'private'): Promise<void> {
  const prior = await storage.getMemory(`${owner}@${NODE}`, key);
  const at = new Date().toISOString();
  await storage.setMemory({ key, ownerGaii: `${owner}@${NODE}`, value, visibility: visibility as never, tags: prior?.tags ?? [], ttlHours: null, version: (prior?.version ?? 0) + 1, createdAt: prior?.createdAt ?? at, updatedAt: at });
}

describe('the migration prompt and a version the caller may not read (F-2bd4837c06)', () => {
  it('a version its author made private is answered as a missing one; the author and a public version get the prompt', async () => {
    const v1 = await publish('bob', 'closedkit', [csm('core', 'one')]);
    const theirs = await installFor('alice', v1.packageGroupId);
    const own = await installFor('bob', v1.packageGroupId);
    await addVersion('bob', v1.packageGroupId, [csm('core', 'SECRET-TWO')], 'private');

    const refused = await prompt(person('alice'), theirs.id, ['core']);
    expect([refused.status, refused.code]).toEqual([404, 'NOT_FOUND']);
    expect(JSON.stringify(refused)).not.toContain('SECRET-TWO');

    const author = await prompt(person('bob'), own.id, ['core']);
    expect(author.status).toBe(200);
    expect(author.data!.migratePrompt).toContain('SECRET-TWO');

    await addVersion('bob', v1.packageGroupId, [csm('core', 'OPEN-THREE')]);
    const open = await prompt(agent('alice', ['packages:write']), theirs.id, ['core']);
    expect(open.status).toBe(200);
    expect(open.data!.migratePrompt).toContain('OPEN-THREE');
  });
});

describe('the migration prompt and the owner\'s private records (F-03e8f91171)', () => {
  let inst: PackageInstanceRecord;
  beforeAll(async () => {
    const v1 = await publish('bob', 'noteskit', [records('noteskit', 'one'), csm('core', 'one')]);
    inst = await installFor('carol', v1.packageGroupId);
    await addVersion('bob', v1.packageGroupId, [records('noteskit', 'two'), csm('core', 'two')]);
  });

  it('a part nobody edited is shown to an agent as the package has it', async () => {
    const r = await prompt(agent('carol', ['packages:write', 'memory:read']), inst.id, ['notes']);
    expect(r.status).toBe(200);
    expect(r.data!.analyzePrompt).toContain('noteskit.plan');
    expect(r.data!.omitted).toBeUndefined();
  });

  it('an agent without memory:read-as-owner gets the prompt without the private record, and is told', async () => {
    await put('carol', 'noteskit.plan', 'CAROL-PRIVATE-PLAN');
    await put('carol', 'noteskit.public', 'carol open page', 'public');
    const r = await prompt(agent('carol', ['packages:write', 'memory:read']), inst.id, ['notes', 'core']);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.data)).not.toContain('CAROL-PRIVATE-PLAN');
    expect(r.data!.analyzePrompt).toContain('carol open page');
    expect(r.data!.omitted).toBe(1);
    expect(r.data!.note).toContain('memory:read-as-owner');
    // The model that merges is told that the content is not whole, so it does not drop the record.
    expect(r.data!.migratePrompt).toContain('"conflict": true, "details": "1 ');
    expect(r.data!.migratePrompt).toContain('COMPONENT: core');
  });

  it('a record named by the part\'s record list outside the package is not shown either, and a credential never in full', async () => {
    const as = inst.installedComponents.find(c => c.componentId === 'notes')!.registeredAs;
    const list = (await storage.getMemory(`carol@${NODE}`, `_pkg:${as}`))!;
    await put('carol', 'diary.today', 'CAROL-DIARY');
    await put('carol', 'openrouter.apikey', { encrypted: 'CAROL-SEALED-KEY' });
    await storage.setMemory({ ...list, value: [...list.value as string[], 'diary.today', 'openrouter.apikey'], version: list.version + 1 });
    try {
      const r = await prompt(agent('carol', ['packages:write', 'memory:read', 'memory:write', 'memory:write-as-owner']), inst.id, ['notes']);
      expect(JSON.stringify(r)).not.toContain('CAROL-DIARY');
      expect(JSON.stringify(r)).not.toContain('CAROL-SEALED-KEY');
      const whole = await prompt(agent('carol', ['packages:write', 'memory:read', 'memory:read-as-owner']), inst.id, ['notes']);
      expect(whole.data!.analyzePrompt).toContain('CAROL-DIARY');
      expect(JSON.stringify(whole)).not.toContain('CAROL-SEALED-KEY');
    } finally {
      await storage.setMemory({ ...list, version: list.version + 2 });
    }
  });

  it('a caller without memory:read sees only what is public, an app grant as well as an agent', async () => {
    await put('carol', 'noteskit.public', 'carol for her agents', 'owner');
    for (const as of [agent('carol', ['packages:write']), appGrant('carol', ['packages:write'])]) {
      const r = await prompt(as, inst.id, ['notes']);
      expect(r.status).toBe(200);
      expect(JSON.stringify(r)).not.toContain('CAROL-PRIVATE-PLAN');
      expect(JSON.stringify(r)).not.toContain('carol for her agents');
      expect(r.data!.omitted).toBe(2);
      expect(r.data!.note).toContain('"memory:read"');
    }
    await put('carol', 'noteskit.public', 'carol open page', 'public');
  });

  it('USE KEPT: the owner, an agent that reads as the owner and an app that reads memory get the whole part', async () => {
    const readers = [person('carol'), agent('carol', ['packages:write', 'memory:read', 'memory:read-as-owner']), appGrant('carol', ['packages:write', 'memory:read'])];
    for (const as of readers) {
      const r = await prompt(as, inst.id, ['notes']);
      expect(r.status).toBe(200);
      expect(r.data!.analyzePrompt).toContain('CAROL-PRIVATE-PLAN');
      expect(r.data!.omitted).toBeUndefined();
      expect(r.data!.migratePrompt).not.toContain('left out');
    }
  });
});

describe('the status read beside an update of the same install (F-985e55582c)', () => {
  const edited = async (id: string) => (await storage.getInstance(id))!.installedComponents.map(c => [c.componentId, c.customized]);
  const editCsm = async (name: string): Promise<void> => {
    const stored = (await storage.getCsm(name))!;
    await storage.deleteCsm(name);
    await storage.createCsm({ ...stored, definition: { ...(stored.definition as object), mine: true } as never });
  };

  it('the flags of two parts edited since the last read are both stored', async () => {
    const pkg = await publish('bob', 'twokit', [csm('first', 'one'), csm('second', 'one')]);
    const inst = await installFor('alice', pkg.packageGroupId);
    for (const c of inst.installedComponents) await editCsm(c.registeredAs);
    const r = await status(person('alice'), inst.id);
    expect(r.data!.components.map(c => c.customized)).toEqual([true, true]);
    expect(await edited(inst.id)).toEqual([['first', true], ['second', true]]);
    const again = await status(person('alice'), inst.id);
    expect(again.data!.components.map(c => c.customizedAt)).toEqual(r.data!.components.map(c => c.customizedAt));
  });

  it('an update that finished after the read keeps its component list', async () => {
    const pkg = await publish('bob', 'racekit', [csm('first', 'one')]);
    const inst = await installFor('alice', pkg.packageGroupId);
    const c = inst.installedComponents[0]!;
    await editCsm(c.registeredAs);
    await new Promise(r => setTimeout(r, 5));
    const read = storage.getCsm.bind(storage);
    const spy = vi.spyOn(storage, 'getCsm').mockImplementationOnce(async name => {
      const row = await read(name);
      await storage.updateInstance(inst.id, {
        packageVersion: 'v-next', installedComponents: [{ ...c }, { ...c, componentId: 'added', registeredAs: 'added' }], updatedAt: new Date().toISOString(),
      });
      return row;
    });
    try { expect((await status(person('alice'), inst.id)).status).toBe(200); } finally { spy.mockRestore(); }
    const after = (await storage.getInstance(inst.id))!;
    expect(after.packageVersion).toBe('v-next');
    expect(after.installedComponents.map(x => x.componentId)).toEqual(['first', 'added']);
    // The next read finds the edit and stores it on the list the update wrote.
    await status(person('alice'), inst.id);
    expect((await edited(inst.id))[0]).toEqual(['first', true]);
  });
});
