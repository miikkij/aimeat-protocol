/**
 * @file workspace-meta-version-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Workspace meta records written back on the version they were read at, on a real SQLite
 *   store, with a second write landing between the read and the write:
 *   - naming an extension on a space keeps a manifest change made meanwhile (F-5673bcb5ad);
 *   - renaming a workspace and archiving one keep a registry entry added meanwhile (coherence review
 *     2026-12-13, C5);
 *   and the version-history prune taking a number from a key any writer can set (F-ec24187954): the
 *   jump is refused, a row stored before the guard prunes nothing, and publish, the window, the next
 *   number written directly, a skills.* key and a restore from the bin keep working.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-meta-version-writes.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-13 — F-ec24187954 fixed: the it.fails case is a plain test, and the refusal and the kept uses
 *     have their own tests (each refusal test was red before the fix).
 *   2026-12-13 — Initial (security audit 2026-12-13, portion 6): each race test was red before the fix.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord, GHIIRecord, MemoryRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { nameSpaceExtensions } from '../../src/services/workspace/operations/space-extensions.js';
import { updateWorkspaceMeta } from '../../src/services/workspace/meta.js';
import { setRegistryWorkspaceArchived } from '../../src/services/archive/archive.js';
import { workspaceCallerOf, publishRecordsBatchOp } from '../../src/services/workspace/tool-ops.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { deleteMemoryRecord, restoreMemoryRecord } from '../../src/services/memory-bin/bin.js';

const NODE = 'test-node';
const ORG = 'b47c0e2a-1111-4222-8333-9444555566aa';
const WS = 'ws-meta';
const ROOT = `organism.${ORG}.w.${WS}`;
const MANIFEST = `${ROOT}.meta.manifest`;
const REGISTRY = `organism.${ORG}.meta.workspaces`;
const config = { nodeId: NODE, baseUrl: 'http://node.test', workspaceMaxVersions: 20 } as AimeatConfig;
const now = () => new Date().toISOString();

function organism(): OrganismRecord {
  return {
    id: ORG, name: 'Meta', description: 'x', type: 'project', interests: [],
    creatorGhii: `alice@${NODE}`, createdBy: `alice@${NODE}`, owners: [`alice@${NODE}`], admins: [`alice@${NODE}`, `bob@${NODE}`], members: [`alice@${NODE}`, `bob@${NODE}`], agentGaiis: [],
    boardId: 'board-meta', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord;
}

function ghii(name: string): GHIIRecord {
  return {
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now(),
  } as GHIIRecord;
}

async function put(storage: Storage, ownerGaii: string, key: string, value: unknown): Promise<void> {
  const prev = await storage.getMemory(ownerGaii, key);
  await storage.setMemory({
    key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null,
    version: (prev?.version ?? 0) + 1, createdAt: prev?.createdAt ?? now(), updatedAt: now(),
  } as MemoryRecord);
}

const SPACES = [{ name: 'notes', namespace: 'shared.notes', backing: 'memory', mode: 'records' }];

async function world(): Promise<SqliteStorage> {
  const storage = new SqliteStorage(':memory:');
  await storage.createOrganism(organism());
  for (const [name, role] of [['alice', 'creator'], ['bob', 'admin']] as const) {
    await storage.createGHII(ghii(name));
    await storage.createMembership({ id: `mem-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  }
  await put(storage, `alice@${NODE}`, REGISTRY, { workspaces: [{ id: WS, name: 'Meta', createdBy: 'alice' }] });
  await put(storage, `alice@${NODE}`, MANIFEST, { manifestVersion: '1', id: WS, name: 'Meta', kind: 'workspace', status: 'active', objectTypes: SPACES });
  return storage;
}

/**
 * The store, with one other write landing just before the first write of `key` this test watches:
 * `meanwhile` runs on the real store, then the watched write goes ahead. Every other call passes through.
 */
function racing(target: SqliteStorage, key: string, meanwhile: () => Promise<void>): Storage {
  let fired = false;
  const once = async () => { if (!fired) { fired = true; await meanwhile(); } };
  const extension = { name: 'alice/tool', installedBy: `alice@${NODE}` };
  return new Proxy(target, {
    get(t, prop) {
      if (prop === 'setMemory') return async (r: MemoryRecord) => { if (r.key === key) await once(); return t.setMemory(r); };
      if (prop === 'setMemoryIfVersion') return async (r: MemoryRecord, v: number) => { if (r.key === key) await once(); return t.setMemoryIfVersion(r, v); };
      // The extension the call names, installed by alice.
      if (prop === 'getExtension') return async (n: string) => (n === 'alice/tool' ? extension : t.getExtension(n));
      const v = Reflect.get(t, prop, t);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  }) as unknown as Storage;
}

describe('naming an extension keeps a manifest change made meanwhile (F-5673bcb5ad)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });

  it('a space added between the read and the write stays, and the extension is named', async () => {
    const raced = racing(storage, MANIFEST, async () => {
      const cur = await storage.getMemory(`alice@${NODE}`, MANIFEST);
      const value = cur!.value as { objectTypes: unknown[] };
      await put(storage, `alice@${NODE}`, MANIFEST, { ...value, objectTypes: [...value.objectTypes, { name: 'added', namespace: 'shared.added', backing: 'memory', mode: 'records' }] });
    });
    const r = await nameSpaceExtensions({ storage: raced, config }, { principal: `alice@${NODE}`, owner: 'alice', roles: ['owner'], scopes: [] },
      { orgId: ORG, ws: WS, space: 'notes', add: ['alice/tool'] });
    expect('ok' in r && r.ok === false).toBe(false);
    const types = (await storage.getMemory(`alice@${NODE}`, MANIFEST))!.value as { objectTypes: Array<{ namespace: string; extensions?: string[] }> };
    expect(types.objectTypes.map(o => o.namespace)).toEqual(['shared.notes', 'shared.added']);
    expect(types.objectTypes[0].extensions).toEqual(['alice/tool']);
  });
});

describe('the workspace registry keeps an entry added meanwhile (C5)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });
  const addOther = async () => {
    const cur = await storage.getMemory(`alice@${NODE}`, REGISTRY);
    const list = (cur!.value as { workspaces: unknown[] }).workspaces;
    await put(storage, `alice@${NODE}`, REGISTRY, { workspaces: [...list, { id: 'ws-other', name: 'Other', createdBy: 'alice' }] });
  };
  const entries = async () => ((await storage.getMemory(`alice@${NODE}`, REGISTRY))!.value as { workspaces: Array<{ id: string; name: string; archived?: boolean }> }).workspaces;

  it('a rename changes its own entry and keeps a workspace registered meanwhile', async () => {
    await updateWorkspaceMeta(racing(storage, REGISTRY, addOther), config, {
      orgId: ORG, ws: WS, callerOwner: 'alice', isAdmin: true, name: 'Renamed',
      caller: { principal: `alice@${NODE}`, roles: ['owner'], scopes: [] },
    });
    const list = await entries();
    expect(list.map(w => `${w.id}:${w.name}`)).toEqual([`${WS}:Renamed`, 'ws-other:Other']);
  });

  it('archiving marks its own entry and keeps a workspace registered meanwhile', async () => {
    const done = await setRegistryWorkspaceArchived(racing(storage, REGISTRY, addOther), ORG, WS, true, 'alice', now());
    expect(done).toBe(true);
    const list = await entries();
    expect(list.map(w => `${w.id}:${w.archived === true}`)).toEqual([`${WS}:true`, 'ws-other:false']);
  });

  it('keeps the use: a rename with no other write renames', async () => {
    await updateWorkspaceMeta(storage, config, {
      orgId: ORG, ws: WS, callerOwner: 'alice', isAdmin: true, name: 'Plain',
      caller: { principal: `alice@${NODE}`, roles: ['owner'], scopes: [] },
    });
    expect((await entries()).map(w => w.name)).toEqual(['Plain']);
  });
});

describe('the version-history prune and a version number set by a direct write (F-ec24187954)', () => {
  let storage: SqliteStorage;
  const alice = workspaceCallerOf({ principal: `alice@${NODE}`, ownerName: 'alice', roles: ['owner'] }, config);
  const forged = `${ROOT}.shared.notes.c0.version.999999999`;
  beforeEach(async () => {
    storage = await world();
    for (const n of [1, 2, 3]) {
      await publishRecordsBatchOp({ storage: storage as never, config }, alice, { organismId: ORG, ws: WS, namespace: 'shared.notes', records: [{ id: 'c0', value: { n } }] });
    }
  });

  it('a member who may write the workspace cannot store a .version.N key far past the newest one in an ordinary space', async () => {
    const w = await writeMemoryRecord({ storage, config }, { principal: `bob@${NODE}`, targetGaii: `bob@${NODE}`, scopes: [], roles: ['owner'] },
      { key: forged, value: { n: 0 }, visibility: 'private', pipeline: 'test' });
    expect(w.ok).toBe(false);
  });

  // The next publish took N from that key and pruned every real snapshot below N - window, alice's
  // included. Fixed in services/place/write-guards.ts (the number a direct write may take) and
  // services/workspace/versions.ts (the prune keeps the newest numbers that exist).
  it('the next publish keeps the history the publish path wrote', async () => {
    await writeMemoryRecord({ storage, config }, { principal: `bob@${NODE}`, targetGaii: `bob@${NODE}`, scopes: [], roles: ['owner'] },
      { key: forged, value: { n: 0 }, visibility: 'private', pipeline: 'test' });
    await publishRecordsBatchOp({ storage: storage as never, config }, alice, { organismId: ORG, ws: WS, namespace: 'shared.notes', records: [{ id: 'c0', value: { n: 4 } }] });
    expect(await storage.getMemory(`alice@${NODE}`, `${ROOT}.shared.notes.c0.version.1`)).not.toBeNull();
  });
});

describe('a history row takes no number past the next publish, and history keeps its uses (F-ec24187954)', () => {
  let storage: SqliteStorage;
  const alice = workspaceCallerOf({ principal: `alice@${NODE}`, ownerName: 'alice', roles: ['owner'] }, config);
  const bobWrite = (key: string, value: unknown = { n: 0 }) => writeMemoryRecord({ storage, config },
    { principal: `bob@${NODE}`, targetGaii: `bob@${NODE}`, scopes: [], roles: ['owner'] },
    { key, value, visibility: 'private', pipeline: 'test' });
  const publish = (n: number, cfg: AimeatConfig = config) => publishRecordsBatchOp({ storage: storage as never, config: cfg }, alice,
    { organismId: ORG, ws: WS, namespace: 'shared.notes', records: [{ id: 'c0', value: { n } }] });
  const history = async () => (await storage.listMemoryKeysByPrefix(`${ROOT}.shared.notes.c0.version.`))
    .map(a => Number(a.key.split('.').pop())).sort((a, b) => a - b);
  beforeEach(async () => {
    storage = await world();
    for (const n of [1, 2, 3]) await publish(n);
  });

  it('refused: a direct write of a version far past the newest one, with the next number named', async () => {
    const w = await bobWrite(`${ROOT}.shared.notes.c0.version.999999999`);
    expect(w.ok).toBe(false);
    expect(JSON.stringify(w)).toContain('write_guard_history_number');
    expect(JSON.stringify(w)).toContain('version 4 at most');
    expect(await storage.getMemory(`bob@${NODE}`, `${ROOT}.shared.notes.c0.version.999999999`)).toBeNull();
  });

  it('refused: the same jump on an organism-level record', async () => {
    const w = await bobWrite(`organism.${ORG}.shared.goals.g1.version.999999999`);
    expect(w.ok).toBe(false);
    expect(JSON.stringify(w)).toContain('write_guard_history_number');
  });

  it('a far-numbered row stored before the guard prunes no history on the next publish', async () => {
    await put(storage, `bob@${NODE}`, `${ROOT}.shared.notes.c0.version.999999999`, { n: 0 });
    await publish(4);
    expect(await history()).toEqual([1, 2, 3, 999999999, 1000000000]);
  });

  it('keeps the use: a publish appends the next version and keeps the history', async () => {
    const r = await publish(4);
    expect(JSON.stringify(r)).toContain('"version":4');
    expect(await history()).toEqual([1, 2, 3, 4]);
    expect((await storage.getMemory(`alice@${NODE}`, `${ROOT}.shared.notes.c0.version.4`))!.value).toEqual({ n: 4 });
  });

  it('keeps the use: an unbroken history is pruned to the window exactly as before', async () => {
    const narrow = { ...config, workspaceMaxVersions: 3 } as AimeatConfig;
    await publish(4, narrow);
    await publish(5, narrow);
    expect(await history()).toEqual([3, 4, 5]);
  });

  it('keeps the use: a direct write of the next number and of an existing number still writes', async () => {
    expect((await bobWrite(`${ROOT}.shared.notes.c0.version.4`, { n: 4 })).ok).toBe(true);
    expect((await bobWrite(`${ROOT}.shared.notes.c0.version.2`, { n: 2 })).ok).toBe(true);
    expect((await bobWrite(`${ROOT}.shared.notes.fresh.version.1`, { n: 1 })).ok).toBe(true);
  });

  it('keeps the use: a part the node keeps for itself (skills.*) is not a space and keeps writing', async () => {
    expect((await bobWrite(`${ROOT}.skills.guide.files.refs.version.3`, { v: 1 })).ok).toBe(true);
  });

  it('keeps the use: a deleted history row is restored from the bin', async () => {
    const key = `${ROOT}.shared.notes.c0.version.2`;
    const req = { caller: `alice@${NODE}`, ownerName: 'alice', key, roles: ['owner'], scopes: [] };
    expect((await deleteMemoryRecord({ storage, config }, req as never)).ok).toBe(true);
    expect(await storage.getMemory(`alice@${NODE}`, key)).toBeNull();
    expect((await restoreMemoryRecord({ storage, config: { ...config, memoryDeleteGraceDays: 30 } as AimeatConfig }, req as never)).ok).toBe(true);
    expect((await storage.getMemory(`alice@${NODE}`, key))!.value).toEqual({ n: 2 });
  });
});
