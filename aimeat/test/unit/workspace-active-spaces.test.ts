/**
 * @file test/unit/workspace-active-spaces.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many active spaces one workspace may have (services/place/space-room.ts), on both
 *   storage providers and through the real services:
 *
 *   - a space past the limit is refused through every path that changes the structure, and a refused
 *     change stores nothing, its structure locks included;
 *   - an archived space is not counted, and one with an active record is;
 *   - a workspace already over the limit keeps its spaces: it is edited, made smaller and has a space
 *     exchanged for another;
 *   - a memory write of the manifest meets the same limit, compared with the copy that counts; an import
 *     does not.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-active-spaces.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { archiveTarget, unarchiveTarget } from '../../src/services/archive/archive.js';
import { validateMemoryWrite } from '../../src/services/schema-validator.js';
import { activeSpacesRefusal, bindSpaceRoom } from '../../src/services/place/space-room.js';
import { updateWorkspaceMeta } from '../../src/services/workspace/meta.js';
import { provisionWorkspace } from '../../src/services/workspace/provision.js';
import type { MemoryRecord, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('workspace-active-spaces');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const base: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const limit = (workspaceActiveSpacesMax: number): AimeatConfig => ({ ...base, workspaceActiveSpacesMax });
const space = (n: string) => ({ name: n, namespace: `shared.${n}`, mode: 'records', backing: 'memory', schemaRef: n, writeRole: 'member' });
const manifestOf = (...n: string[]) => ({ manifestVersion: '1', name: 'Notes', kind: 'project', objectTypes: n.map(space) });
const SHAPE = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };

beforeAll(() => { setThisNodeId(NODE); });

/** alice made an organism and in it a workspace with the spaces a, b and c, one record in each. */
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
  const make = (config: AimeatConfig, manifest: object) => provisionWorkspace(s, config, {
    orgId: org, ownerName: p.alice, ownerGhii: p.aliceGhii, name: 'Notes', manifest: structuredClone(manifest) as never, schemas: {} });
  const { ws } = await make(base, manifestOf('a', 'b', 'c'));
  const root = `organism.${org}.w.${ws}`;
  const record = (n: string, id = 'one') => s.setMemory({
    ownerGaii: p.aliceGhii, key: `${root}.shared.${n}.${id}.latest`, value: { title: id }, visibility: 'private', tags: [], version: 1, createdAt: now(), updatedAt: now(),
  } as unknown as MemoryRecord);
  for (const n of ['a', 'b', 'c']) await record(n);
  const change = (config: AimeatConfig, over: object) => updateWorkspaceMeta(s, config, {
    orgId: org, ws, callerOwner: p.alice, callerGaii: p.aliceGhii, isAdmin: true,
    caller: { principal: p.aliceGhii, owner: p.alice, roles: ['owner'], scopes: [] }, ...over } as never);
  const stored = async () => ((await s.getMemory(p.aliceGhii, `${root}.meta.manifest`))!.value as { objectTypes: Array<{ name: string }> }).objectTypes.map(o => o.name);
  const target = (n: string) => ({ level: 'space' as const, orgId: org, ws, namespace: `shared.${n}` });
  return { s, ...p, org, ws, root, make, record, change, stored,
    archive: (n: string) => archiveTarget(s, target(n) as never, p.aliceGhii), unarchive: (n: string) => unarchiveTarget(s, target(n) as never, p.aliceGhii),
    locks: async () => (await s.listSchemas(`organism.${org}.`)).map(l => l.keyPattern) };
}
const FULL = expect.objectContaining({ code: 'QUOTA_EXCEEDED' });

describe.each(names)('the active spaces of a workspace (%s)', (which) => {
  const open = () => world(storageOf(which));

  it('refuses a space past the limit, stores nothing of it, and takes one inside the limit', async () => {
    const w = await open();
    const add = (n: string) => ({ addObjectTypes: [space(n)], schemas: { [`shared.${n}`]: SHAPE } });
    await expect(w.change(limit(3), add('d'))).rejects.toEqual(FULL);
    await expect(w.change(limit(3), { manifest: manifestOf('a', 'b', 'c', 'd') })).rejects.toEqual(FULL);
    expect(await w.stored()).toEqual(['a', 'b', 'c']);
    expect(await w.locks(), 'no lock of a refused space').toEqual([]);
    await w.change(limit(4), add('d'));
    expect(await w.stored()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('refuses a new workspace with more spaces than the limit, and registers none', async () => {
    const w = await open();
    const registered = async () => ((await w.s.getMemory(w.aliceGhii, `organism.${w.org}.meta.workspaces`))!.value as { workspaces: unknown[] }).workspaces.length;
    await expect(w.make(limit(2), manifestOf('a', 'b', 'c'))).rejects.toEqual(FULL);
    expect(await registered()).toBe(1);
    await w.make(limit(3), manifestOf('a', 'b', 'c'));
    expect(await registered()).toBe(2);
  });

  it('does not count an archived space, and counts it again when it has an active record', async () => {
    const w = await open();
    await w.archive('a');
    await w.change(limit(3), { addObjectTypes: [space('d')] });
    expect(await w.stored()).toEqual(['a', 'b', 'c', 'd']);
    await expect(w.change(limit(3), { addObjectTypes: [space('e')] })).rejects.toEqual(FULL);

    await w.archive('b');
    await w.record('b', 'two');
    await expect(w.change(limit(3), { addObjectTypes: [space('e')] }), 'b has an active record').rejects.toEqual(FULL);
    await w.archive('b');
    await w.change(limit(3), { addObjectTypes: [space('e')] });
    await w.unarchive('a');
    expect((await w.s.listAllMemoryMeta({ prefix: `${w.root}.shared.a.`, archived: 'exclude', limit: 5 })).items, 'an unarchive is not stopped').toHaveLength(1);
  });

  it('a workspace over the limit is edited, made smaller and has a space exchanged', async () => {
    const w = await open();
    const renamed = manifestOf('a', 'b', 'c');
    (renamed.objectTypes[0] as Record<string, unknown>).description = 'Letters';
    await w.change(limit(1), { manifest: renamed });
    await w.change(limit(1), { manifest: manifestOf('a', 'b', 'd') });
    expect(await w.stored()).toEqual(['a', 'b', 'd']);
    await expect(w.change(limit(1), { manifest: manifestOf('a', 'b', 'e', 'f') }), 'one out, two in').rejects.toEqual(FULL);
    await w.change(limit(1), { manifest: manifestOf('a', 'b') });
    expect(await w.stored()).toEqual(['a', 'b']);
  });

  it('an archived space exchanged for a new one makes the number larger, so it is refused', async () => {
    const w = await open();
    await w.archive('a');
    await expect(w.change(limit(2), { manifest: manifestOf('b', 'c', 'd') })).rejects.toEqual(FULL);
  });

  it('a memory write of the manifest meets the limit, compared with the copy that counts', async () => {
    const w = await open();
    const key = `${w.root}.meta.manifest`;
    const write = (value: unknown, ctx?: object) => validateMemoryWrite(key, value, w.s, ctx as never, undefined, w.bobGhii);
    const four = { ...((await w.s.getMemory(w.aliceGhii, key))!.value as object), objectTypes: ['a', 'b', 'c', 'd'].map(space) };
    try {
      bindSpaceRoom(limit(3));
      const refused = await write(four);
      expect(refused.valid).toBe(false);
      expect(JSON.stringify(refused)).toContain('workspace_active_spaces_max');
      expect((await write({ ...four, objectTypes: ['a', 'b', 'c'].map(space) })).valid).toBe(true);
      expect((await write(four, { restoring: true })).valid, 'an import').toBe(true);
      bindSpaceRoom(limit(4));
      expect((await write(four)).valid).toBe(true);
    } finally { bindSpaceRoom(base); }
  });

  it('reads the records only when the write passes the limit', async () => {
    const w = await open();
    let reads = 0;
    const counted = new Proxy(w.s, { get: (t, k) => {
      const v = Reflect.get(t, k) as unknown;
      if (typeof v !== 'function') return v;
      return (...a: unknown[]) => { if (k === 'listAllMemoryMeta') reads++; return (v as (...x: unknown[]) => unknown).apply(t, a); };
    } });
    const many = Array.from({ length: 500 }, (_, i) => `s${i}`);
    expect(await activeSpacesRefusal(counted, base, w.root, manifestOf(...many.slice(1)), manifestOf(...many))).toBeNull();
    expect(reads).toBe(0);
    expect(await activeSpacesRefusal(counted, base, w.root, manifestOf(...many), manifestOf(...many, 'more'))).toMatchObject({ status: 413 });
    expect(reads, 'at most two reads for each space').toBeLessThanOrEqual(2 * 520);
  });
});
