/**
 * @file test/unit/schema-lock-room.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much room schema locks take, on both storage providers and through the real services:
 *
 *   - an organism holds a limited number of locks, an organism and an account a limited size of them
 *     together, and one lock a limited size (services/place/lock-room.ts); two locks set at the last
 *     free place store one;
 *   - a lock that is there over a limit governs on, and is set again, made smaller and removed;
 *   - the locks kept in memory for every write hold no schema, and a write is still checked against the
 *     lock that governs it, also right after that lock is changed or removed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-lock-room.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-7e4aeccbbb and F-8b85baf2ef).
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { getCachedAccountLocks, getCachedSchemaLocks, invalidateSchemaLockCache } from '../../src/storage/schema-lock-cache.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { registerComponent } from '../../src/services/component/registrar.js';
import { activationRefusal } from '../../src/services/cortex/activation.js';
import { validateMemoryWrite } from '../../src/services/schema-validator.js';
import { listSchemaLocks, readSchemaLock, removeSchemaLock, writeSchemaLock } from '../../src/services/schema-lock/write.js';
import { updateWorkspaceMeta } from '../../src/services/workspace/meta.js';
import { provisionWorkspace } from '../../src/services/workspace/provision.js';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('schema-lock-room');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const base: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const limited = (over: Record<string, number>): AimeatConfig => ({ ...base, ...over }) as AimeatConfig;

const SHAPE = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };
/** A schema of about `kb` kB whose length PostgreSQL's own spacing hardly changes. */
const sized = (kb: number, title = 'x') => ({ ...SHAPE, title, description: 'd'.repeat(kb * 1024) });
const FULL = { ok: false, status: 413, code: 'QUOTA_EXCEEDED' };

beforeAll(() => { setThisNodeId(NODE); });

/** alice made an organism; bob is a person who has nothing to do with it. */
async function world(s: TestStorage) {
  const p = await people(s);
  const org = randomUUID();
  await s.createOrganism({
    id: org, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: p.aliceGhii, createdBy: p.aliceGhii,
    owners: [p.alice], admins: [], members: [p.alice], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'invite_only',
    maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord);
  await s.createMembership({ id: `m-${org}`, organismId: org, ghii: p.alice, role: 'creator', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s);
  const lock = (config: AimeatConfig, name: string, key: string, schema: object = SHAPE) =>
    writeSchemaLock({ storage: s, config }, person(name), key, { schema, apply_to: 'prefix', schema_mode: 'open' });
  const manifest = { kind: 'project', objectTypes: ['a', 'b'].map(n => ({ name: n, namespace: `shared.${n}`, mode: 'records', backing: 'memory', schemaRef: n })) };
  const workspace = (config: AimeatConfig, schemas: Record<string, Record<string, unknown>>) => provisionWorkspace(s, config, {
    orgId: org, ownerName: p.alice, ownerGhii: p.aliceGhii, name: 'Notes', manifest: structuredClone(manifest) as never, schemas });
  return { s, ...p, org, person, lock, workspace, held: async () => (await s.listSchemas(`organism.${org}.`)).map(l => l.keyPattern) };
}

describe.each(names)('the room of schema locks (%s)', (which) => {
  const open = () => world(storageOf(which));

  it('an organism holds a limited number of locks, and another organism is not met by it', async () => {
    const w = await open();
    const other = await open();
    const config = limited({ structureLocksMaxPerOrganism: 3 });
    for (const n of [0, 1, 2]) expect(await w.lock(config, w.alice, `organism.${w.org}.meta.k${n}`)).toMatchObject({ ok: true });
    expect(await w.lock(config, w.alice, `organism.${w.org}.meta.k3`)).toMatchObject(FULL);
    expect(await w.held()).toHaveLength(3);
    expect(await w.lock(config, w.alice, `organism.${w.org}.meta.k2`, { ...SHAPE, title: 'changed' }), 'a lock that is there').toMatchObject({ ok: true });
    expect(await other.lock(config, other.alice, `organism.${other.org}.meta.k0`)).toMatchObject({ ok: true });
    expect(await w.lock(config, w.alice, 'notes'), 'the person\'s own records').toMatchObject({ ok: true });
  });

  it('stores one lock when several are set at once at the last free place of an organism', async () => {
    const w = await open();
    const config = limited({ structureLocksMaxPerOrganism: 1 });
    const answers = await Promise.all([0, 1, 2, 3].map(n => w.lock(config, w.alice, `organism.${w.org}.meta.k${n}`)));
    expect(await w.held()).toHaveLength(1);
    expect(answers.filter(a => a.ok)).toHaveLength(1);
  });

  it('a workspace made or changed is under the same limits, and nothing of a refused one stays', async () => {
    const w = await open();
    const two = { 'shared.a': SHAPE, 'shared.b': SHAPE };
    const config = limited({ structureLocksMaxPerOrganism: 3 });
    const { ws } = await w.workspace(config, two);
    await expect(w.workspace(config, two)).rejects.toThrow(/structure locks/);
    await expect(w.workspace(limited({ structureLockMaxKb: 64 }), { 'shared.a': sized(65) })).rejects.toThrow(/structure lock/);
    expect(await w.held()).toHaveLength(2);
    expect((await registryOf(w)).map(x => x.id)).toEqual([ws]);

    const change = (over: AimeatConfig, schemas: Record<string, Record<string, unknown>>) => updateWorkspaceMeta(w.s, over, {
      orgId: w.org, ws, schemas, callerOwner: w.alice, callerGaii: w.aliceGhii, isAdmin: true,
      caller: { principal: w.aliceGhii, owner: w.alice, roles: ['owner'], scopes: [] } } as never);
    await expect(change(limited({ structureLockMaxKb: 64 }), { 'shared.a': sized(65) })).rejects.toThrow(/structure lock/);
    await expect(change(config, { 'shared.a': { ...SHAPE, title: 'changed' } })).resolves.toBeTruthy();
  });

  it('refuses a lock over the size limit, and takes one under it', async () => {
    const w = await open();
    const config = limited({ structureLockMaxKb: 64 });
    for (const key of [`organism.${w.org}.meta.k`, 'notes']) {
      expect(await w.lock(config, w.alice, key, sized(65)), key).toMatchObject(FULL);
      expect(await w.lock(config, w.alice, key, sized(60)), key).toMatchObject({ ok: true });
    }
    const cortex = (schema: object) => activationRefusal({ name: 'cx', installedBy: w.alice,
      components: [{ type: 'schema', name: 's', key_pattern: 'recipes', apply_to: 'prefix', schema }] } as never,
    { ...config, cortexMaxLibSizeKb: 64 }, w.s, w.alice);
    expect(await cortex(sized(65))).toMatchObject(FULL);
    expect(await cortex(sized(60))).toBeNull();
  });

  it('refuses a lock that would take an account\'s or an organism\'s locks over their size together', async () => {
    const w = await open();
    const config = limited({ structureLocksQuotaMb: 1 });
    for (const root of [`organism.${w.org}.meta.`, 'notes.']) {
      for (const n of [0, 1, 2, 3]) expect(await w.lock(config, w.alice, `${root}k${n}`, sized(240)), root).toMatchObject({ ok: true });
      expect(await w.lock(config, w.alice, `${root}k4`, sized(240)), root).toMatchObject(FULL);
      expect(await w.lock(config, w.alice, `${root}k0`, SHAPE), `${root} smaller`).toMatchObject({ ok: true });
      expect(await w.lock(config, w.alice, `${root}k4`, sized(200)), `${root} after room was made`).toMatchObject({ ok: true });
    }
    expect(await w.lock(config, w.bob, 'notes.k', sized(240)), 'another account').toMatchObject({ ok: true });
  });

  it('two packages installed at once in the last room of an account: one is in with its lock, the other leaves nothing', async () => {
    const w = await open();
    const config = limited({ structureLocksQuotaMb: 1 });
    expect(await w.lock(limited({ structureLockMaxKb: 512 }), w.alice, 'notes', sized(400))).toMatchObject({ ok: true });
    const install = (part: string, dryRun = false) => registerComponent(w.s, {
      config, dryRun, componentId: part, type: 'cortex', registeredAs: `${w.alice}-${part}`, label: part, owner: w.alice, ownerGaii: w.aliceGhii, packageName: part,
      content: JSON.stringify({ libs: {}, manifest: JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension', metadata: { name: part },
        spec: { version: '1.0.0', components: [{ type: 'schema', name: 's', key_pattern: part, apply_to: 'prefix', schema: sized(400) }] } }) }),
    });
    for (const part of ['one', 'two']) expect(await install(part, true), `${part} alone fits`).toMatchObject({ success: true });
    const answers = await Promise.all(['one', 'two'].map(part => install(part)));
    const refused = answers.filter(a => !a.success);
    expect(refused.map(a => a.refusal)).toMatchObject([{ status: 413, code: 'QUOTA_EXCEEDED' }]);
    const inPlace = answers.find(a => a.success)!.componentId;
    expect((await w.s.listAccountSchemas(w.alice)).map(l => l.keyPattern).sort()).toEqual(['notes', inPlace].sort());
    expect(await w.s.getCortexExtension(`${w.alice}-${inPlace}`)).toBeTruthy();
    expect(await w.s.getCortexExtension(`${w.alice}-${refused[0]!.componentId}`)).toBeNull();
  });

  it('a lock that is there over every limit governs on, and is set again, made smaller and removed', async () => {
    const w = await open();
    const tight = limited({ structureLockMaxKb: 16, structureLocksMaxPerOrganism: 1, structureLocksQuotaMb: 0 });
    const large = sized(100);
    for (const root of [`organism.${w.org}.meta.`, 'notes.']) {
      for (const n of [0, 1]) expect(await w.lock(base, w.alice, `${root}k${n}`, large)).toMatchObject({ ok: true });
      expect((await validateMemoryWrite(`${root}k0.x`, {}, w.s, undefined, undefined, w.aliceGhii)).valid).toBe(false);
      expect(await w.lock(tight, w.alice, `${root}k0`, large), `${root} the same again`).toMatchObject({ ok: true });
      expect(await w.lock(tight, w.alice, `${root}k0`, sized(101)), `${root} larger`).toMatchObject(FULL);
      expect(await w.lock(tight, w.alice, `${root}k0`, sized(50)), `${root} smaller`).toMatchObject({ ok: true });
      expect(await removeSchemaLock({ storage: w.s, config: tight }, w.person(w.alice), `${root}k1`, 'prefix')).toMatchObject({ ok: true });
    }
  });

  it('keeps no schema in memory for the locks a write is not under, and still checks each write', async () => {
    const w = await open();
    const key = `organism.${w.org}.meta.k`;
    await w.lock(base, w.alice, key, sized(100));
    await w.lock(base, w.alice, 'notes', sized(100));
    const valid = async (value: unknown, at = 'notes.today') => (await validateMemoryWrite(at, value, w.s, undefined, undefined, w.aliceGhii)).valid;

    invalidateSchemaLockCache();
    expect(await valid({ any: 1 }, 'recipes.soup')).toBe(true);
    for (const held of [getCachedSchemaLocks(), getCachedAccountLocks(w.alice)]) {
      expect(held?.length).toBeGreaterThan(0);
      expect(JSON.stringify(held).length, 'the locks kept in memory').toBeLessThan(100 * 1024);
    }

    expect(await valid({ any: 1 })).toBe(false);
    expect(await valid({ title: 'a' })).toBe(true);
    expect(await valid({ any: 1 }, `${key}.x`)).toBe(false);
    await w.lock(base, w.alice, 'notes', { type: 'object', required: ['any'] });
    expect(await valid({ any: 1 }), 'right after the lock changed').toBe(true);
    expect(await valid({ title: 'a' })).toBe(false);
    await removeSchemaLock({ storage: w.s, config: base }, w.person(w.alice), 'notes', 'prefix');
    expect(await valid({ title: 'a' }), 'right after the lock went').toBe(true);
  });

  it('the lists and the read of one lock answer as before', async () => {
    const w = await open();
    const deps = { storage: w.s, config: base };
    const set = (key: string, body: object) => writeSchemaLock(deps, w.person(w.alice), key, { schema: SHAPE, apply_to: 'prefix', schema_mode: 'strict', ...body });
    expect(await set('notes', { semantic_context: { '@context': { schema: 'https://schema.org/' }, '@type': 'schema:Note' } })).toMatchObject({ ok: true });
    expect(await set(`organism.${w.org}.meta.k`, {})).toMatchObject({ ok: true });
    const list = await listSchemaLocks(deps, w.person(w.alice), undefined);
    const row = (key: string) => (list.ok ? list.data : []).find(l => l.keyPattern === key);
    expect(row('notes')).toMatchObject({ applyTo: 'prefix', schemaMode: 'strict', lockedBy: w.alice, account: w.alice });
    expect(row(`organism.${w.org}.meta.k`)).toMatchObject({ applyTo: 'prefix', schemaMode: 'strict', lockedBy: w.alice });
    expect(await readSchemaLock(deps, w.person(w.alice), 'notes.today')).toMatchObject({ ok: true, data: { has_schema: true, schema: SHAPE,
      semantic_context: { '@type': 'schema:Note' } } });
  });
});

async function registryOf(w: { s: TestStorage; org: string; aliceGhii: string }): Promise<Array<{ id: string }>> {
  const rec = await w.s.getMemory(w.aliceGhii, `organism.${w.org}.meta.workspaces`);
  return ((rec?.value as { workspaces?: Array<{ id: string }> } | undefined)?.workspaces) ?? [];
}
