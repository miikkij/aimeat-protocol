/**
 * @file test/unit/schema-lock-writers-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who holds the structure locks of a workspace when they are written beside the erasure of
 *   its creator or its maker. A lock outlives the account that holds it and an erased name is released
 *   for reuse, so the lock names the organism from then on, as the locks the erasure itself found do, and
 *   the next account of the name does not hold it. On both storage providers, the four code paths:
 *     - an admin's change (services/workspace/meta.ts) and an added space (change-core.ts) succeed, with
 *       the lock held by the organism;
 *     - a new workspace (provision.ts) and a restored one (import.ts) are for the maker: 410 ACCOUNT_GONE,
 *       and nothing of the workspace stays.
 *     - the workspace's other records (manifest, readme, app list, rules, registry entry) that an admin
 *       changes, and the role schema of a network's organism, are held the same way;
 *     - a cortex an operator redeploys while its owner is erased: 410 ACCOUNT_GONE, and the cortex that the
 *       next account of the name has under the same name keeps its version, its status and its lock.
 *   While the account stands each lock is held as before. The accounts' own locks are in
 *   schema-lock-beside-erasure.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-lock-writers-beside-erasure.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — The next account of the name reads the lock as missing (consumer accounts phase 3).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 59).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, NODE, now, type Held, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { organismNamespace } from '../../src/services/place/own-namespace.js';
import { activateCortex } from '../../src/services/cortex/lifecycle.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import type { NetworkRole } from '../../src/services/federation/network/documents.js';
import { ROLE_NAMESPACE, ROLE_SPACE, readRoleRows, writeRoleRows } from '../../src/services/federation/network/internal/roles-organism.js';
import { removeSchemaLock } from '../../src/services/schema-lock/write.js';
import { applySpaces, isRefusal } from '../../src/services/workspace/operations/change-core.js';
import { WS_EXPORT_VERSION } from '../../src/services/workspace/operations/export.js';
import { restoreWorkspace } from '../../src/services/workspace/operations/import.js';
import { updateWorkspaceMeta } from '../../src/services/workspace/meta.js';
import { findWorkspaceRegistration, workspaceRegistrations } from '../../src/services/place/meta-read.js';
import { provisionWorkspace } from '../../src/services/workspace/provision.js';

requirePostgresWhenAsked('schema-lock-writers-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
// The PostgreSQL test database keeps the cortexes of earlier runs, so the node's ceiling on them is out of the way.
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, cortexMaxInstalled: 1_000_000 };
beforeAll(() => { setThisNodeId(NODE); });
let held: Held | null = null;
afterEach(() => { held?.release(); held?.restore(); held = null; });

const SHAPE = { type: 'object', required: ['a'], properties: { a: { type: 'string' } } };
const space = (name: string) => ({ name, namespace: name, mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: name });
const keyOf = (args: unknown[]): string => String((args[0] as { key?: string; keyPattern?: string }).key ?? (args[0] as { keyPattern?: string }).keyPattern);

const register = async (s: TestStorage, name: string): Promise<void> => {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
};

/** Bob's organism, with alice a member of it. */
async function organismOf(s: TestStorage, p: People): Promise<string> {
  const org = `org-${randomUUID().slice(0, 8)}`, at = now();
  await s.createOrganism({ id: org, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob],
    admins: [], members: [p.alice, p.bob], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at } as never);
  await s.createMembership({ id: `mb-${org}`, organismId: org, ghii: p.bob, role: 'creator', status: 'active', joinedAt: at } as never);
  await s.createMembership({ id: `ma-${org}`, organismId: org, ghii: p.alice, role: 'member', status: 'active', joinedAt: at } as never);
  return org;
}

const provision = (s: TestStorage, p: People, org: string, schemas?: Record<string, Record<string, unknown>>) =>
  provisionWorkspace(s, config, { orgId: org, ownerName: p.alice, ownerGhii: p.aliceGhii, name: 'Diary', schemas,
    manifest: { manifestVersion: '1.0', id: org, name: 'Diary', kind: 'project', status: 'active', objectTypes: [space('forms')] } });

const restore = (s: TestStorage, p: People, org: string) => restoreWorkspace(s, config, {
  orgId: org, importerGaii: p.aliceGhii, importerOwner: p.alice, images: new Map(),
  caller: { principal: p.aliceGhii, owner: p.alice, roles: ['owner'], scopes: [] } as never,
  data: { aimeatWorkspaceExport: WS_EXPORT_VERSION, source: { organismId: 'org-old', ws: 'ws-old' }, name: 'Diary',
    manifest: { manifestVersion: '1.0', id: 'org-old', name: 'Diary', kind: 'project', status: 'active',
      objectTypes: [space('forms'), { name: 'log', namespace: 'log', backing: 'rows', writeRole: 'member' }] },
    readme: '# Diary', schemas: { forms: { schema: SHAPE, mode: 'strict' } },
    objects: [{ namespace: 'forms', id: 'f1', role: '', value: { a: 'x' }, visibility: 'private' }],
    rows: [{ namespace: 'log', rowId: 'r1', occurredAt: now(), body: { a: 1 } }] } as never,
});

const answerOf = (work: Promise<unknown>) => work.then(() => 'made', (e: { code?: string }) => e.code ?? String(e));

describe.each(names)('%s', which => {
  const start = async (): Promise<{ s: TestStorage; p: People; org: string }> => {
    const s = storageOf(which);
    const p = await people(s);
    return { s, p, org: await organismOf(s, p) };
  };
  /** The erasure runs until it is done or waits for the held write; then the held write goes on. */
  const eraseBeside = async (s: TestStorage, p: People, work: Promise<unknown>): Promise<void> => {
    await held!.began;
    const erased = eraseOwner(s, NODE, p.alice, config);
    await settledOrWaiting(erased);
    held!.release();
    await Promise.all([erased, work]);
    await register(s, p.alice);
  };
  /** The erasure is done and the name taken again before the held call answers. */
  const eraseBefore = async (s: TestStorage, p: People, work: Promise<unknown>): Promise<void> => {
    await held!.began;
    await eraseOwner(s, NODE, p.alice, config);
    await register(s, p.alice);
    held!.release();
    await work;
  };

  describe('a workspace that is there', () => {
    const change = (s: TestStorage, p: People, org: string, ws: string) => updateWorkspaceMeta(s, config, {
      orgId: org, ws, callerOwner: p.bob, isAdmin: true, schemas: { forms: SHAPE },
      caller: { principal: p.bobGhii, roles: ['owner'], scopes: [] },
    });
    const addSpace = async (s: TestStorage, p: People, org: string, ws: string) => {
      const caller = { principal: p.bobGhii, owner: p.bob, roles: ['owner'], scopes: [] } as never;
      const out = await applySpaces({ storage: s, config },
        { orgId: org, ws, request: { spaces: [space('notes')], schemas: { notes: SHAPE } }, stamp: {}, caller });
      if (isRefusal(out)) throw new Error(out.message);
      expect(out.added).toEqual(['notes']);
    };
    const PATHS = [
      ['an admin\'s change', 'forms', change, 'listSchemas'],
      ['an added space', 'notes', addSpace, 'setMemoryIfVersion'],
    ] as const;

    it.each(PATHS)('%s beside the erasure of the creator succeeds, and the organism holds the lock', async (_what, ns, path) => {
      const { s, p, org } = await start();
      const { ws } = await provision(s, p, org);
      const pattern = `organism.${org}.w.${ws}.${ns}`;
      held = holdFirst(s, 'setSchema', 'before', a => keyOf(a) === pattern);
      const work = path(s, p, org, ws);
      await eraseBeside(s, p, work);
      const lock = await s.getSchema(pattern, 'prefix');
      expect(lock?.schemaJson).toEqual(SHAPE);
      expect(lock?.lockedBy).toBe(organismNamespace(org));
      const next = callerFromAuth({ sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] }, NODE, s);
      // The next account of the name is a stranger to the organism, so it is told of no lock, and the lock stays.
      expect(await removeSchemaLock({ storage: s, config }, next, pattern, 'prefix')).toMatchObject({ ok: false, code: 'NO_SCHEMA' });
      expect(await s.getSchema(pattern, 'prefix')).not.toBeNull();
    });

    it.each(PATHS)('%s that read the workspace before the erasure succeeds after it, and the organism holds the lock', async (_what, ns, path, read) => {
      const { s, p, org } = await start();
      const { ws } = await provision(s, p, org);
      const pattern = `organism.${org}.w.${ws}.${ns}`;
      held = holdFirst(s, read, 'after', a => (typeof a[0] === 'string' ? a[0] : keyOf(a)).startsWith(`organism.${org}.w.${ws}`));
      await eraseBefore(s, p, path(s, p, org, ws));
      const lock = await s.getSchema(pattern, 'prefix');
      expect(lock?.schemaJson).toEqual(SHAPE);
      expect(lock?.lockedBy).toBe(organismNamespace(org));
    });

    it.each(PATHS)('%s while the creator stands leaves the lock with the creator, in force at once', async (_what, ns, path) => {
      const { s, p, org } = await start();
      const { ws } = await provision(s, p, org);
      const key = `organism.${org}.w.${ws}.${ns}`;
      expect((await s.findApplicableSchema(`${key}.1`))?.keyPattern).not.toBe(key);
      await path(s, p, org, ws);
      expect((await s.findApplicableSchema(`${key}.1`))?.schemaJson).toEqual(SHAPE);
      expect((await s.getSchema(key, 'prefix'))?.lockedBy).toBe(p.aliceGhii);
    });
  });

  describe('the records of a workspace that is there', () => {
    const FORMS = [
      ['a new name', { name: 'Log' }],
      ['an added space with a new name', { name: 'Log', addObjectTypes: [space('notes')] }],
      ['a full manifest', { manifest: { manifestVersion: '1.0', name: 'Log', kind: 'project', status: 'active', objectTypes: [space('forms')] } }],
      ['new AI rules with a new name', { name: 'Log', agentPolicy: { level: 'L2' } }],
    ] as const;
    const change = (s: TestStorage, p: People, org: string, ws: string, form: object) => updateWorkspaceMeta(s, config, {
      orgId: org, ws, callerOwner: p.bob, isAdmin: true, readme: 'the text', apps: [{ owner: p.bob, filename: 'a.html' }], memberChanges: 'direct', ...form,
      caller: { principal: p.bobGhii, roles: ['owner'], scopes: [] },
    });
    const theOrganismHoldsAll = async (s: TestStorage, p: People, org: string, ws: string): Promise<void> => {
      expect((await s.listMemory(p.aliceGhii, { prefix: 'organism.' })).map(r => r.key), 'records of the next account').toEqual([]);
      const valueOf = async (rel: string) => (await s.getMemory(organismNamespace(org), `organism.${org}.w.${ws}.meta.${rel}`))?.value;
      expect(await valueOf('manifest')).toMatchObject({ name: 'Log' });
      expect(await valueOf('readme')).toBe('the text');
      expect(await valueOf('apps')).toEqual({ apps: [{ owner: p.bob, filename: 'a.html' }] });
      expect(await valueOf('rules')).toMatchObject({ member_changes: 'direct' });
      expect(JSON.stringify(await valueOf('manifest'))).not.toContain(p.alice);
      const reg = await findWorkspaceRegistration(s, org, ws);
      expect(reg).toMatchObject({ entry: { name: 'Log' }, record: { ownerGaii: organismNamespace(org) } });
      expect(reg?.creator).not.toBe(p.alice);
    };

    it.each(FORMS)('take %s beside the erasure of the creator, and the organism holds them', async (_what, form) => {
      const { s, p, org } = await start();
      const { ws } = await provision(s, p, org);
      held = holdFirst(s, 'setMemory', 'before', a => keyOf(a).endsWith('.meta.manifest'));
      const work = change(s, p, org, ws, form);
      await eraseBeside(s, p, work);
      expect((await work).updated).toEqual(expect.arrayContaining(['manifest', 'registry', 'readme', 'apps', 'rules']));
      await theOrganismHoldsAll(s, p, org, ws);
    });

    const afterTheReads = (s: TestStorage, org: string, ws: string) =>
      holdFirst(s, 'listAllMemory', 'after', a => (a[0] as { prefix?: string } | undefined)?.prefix === `organism.${org}.w.${ws}.meta.apps`);

    it('refuse a change on the version it read when somebody changed the organism\'s copy after the erasure', async () => {
      const { s, p, org } = await start();
      const { ws } = await provision(s, p, org);
      held = afterTheReads(s, org, ws);
      const work = answerOf(change(s, p, org, ws, { name: 'Log', expectedVersion: 1 }));
      await held.began;
      await eraseOwner(s, NODE, p.alice, config);
      await change(s, p, org, ws, { name: 'Theirs' });
      held.release();
      expect(await work).toBe('VERSION_CONFLICT');
      expect((await s.getMemory(organismNamespace(org), `organism.${org}.w.${ws}.meta.manifest`))?.value).toMatchObject({ name: 'Theirs' });
    });

    it.each(FORMS)('take %s that read the workspace before the erasure, with the version it read', async (_what, form) => {
      const { s, p, org } = await start();
      const { ws } = await provision(s, p, org);
      held = afterTheReads(s, org, ws);
      const work = change(s, p, org, ws, { ...form, expectedVersion: 1 });
      await eraseBefore(s, p, work);
      expect((await work).updated).toEqual(expect.arrayContaining(['manifest', 'registry', 'readme', 'apps', 'rules']));
      await theOrganismHoldsAll(s, p, org, ws);
      expect((await s.getMemory(organismNamespace(org), `organism.${org}.w.${ws}.meta.manifest`))?.version).toBe((await work).manifest_version);
    });

    it('keep both of two rules that are changed at the same moment', async () => {
      const { s, p, org } = await start();
      const { ws } = await provision(s, p, org);
      const rule = (form: object) => updateWorkspaceMeta(s, config, { orgId: org, ws, callerOwner: p.bob, isAdmin: true,
        caller: { principal: p.bobGhii, roles: ['owner'], scopes: [] }, ...form });
      held = holdFirst(s, 'listAllMemory', 'after', a => (a[0] as { prefix?: string } | undefined)?.prefix === `organism.${org}.w.${ws}.meta.rules`);
      const first = rule({ memberChanges: 'direct' });
      await held.began;
      await rule({ workflowAgentModel: 'required' });
      held.release();
      await first;
      expect((await s.getMemory(p.aliceGhii, `organism.${org}.w.${ws}.meta.rules`))?.value).toMatchObject({ member_changes: 'direct', workflow_agent_model: 'required' });
    });

    it.each(FORMS)('take %s while the creator stands, and stay with the creator',async (_what, form) => {
      const { s, p, org } = await start();
      const { ws } = await provision(s, p, org);
      expect((await change(s, p, org, ws, { ...form, expectedVersion: 1 })).manifest_version).toBe(2);
      for (const rel of ['manifest', 'readme', 'apps', 'rules']) expect(await s.getMemory(p.aliceGhii, `organism.${org}.w.${ws}.meta.${rel}`), rel).not.toBeNull();
      expect((await s.listMemory(organismNamespace(org), { prefix: `organism.${org}.w.` }))).toEqual([]);
      expect(await findWorkspaceRegistration(s, org, ws)).toMatchObject({ creator: p.alice, entry: { name: 'Log' } });
    });
  });

  it('the role schema of a network, brought to the current one beside the erasure of its holder, is held by the organism', async () => {
    const { s, p, org } = await start();
    const { ws } = await provisionWorkspace(s, config, { orgId: org, ownerName: p.alice, ownerGhii: p.aliceGhii, name: 'Network',
      schemas: { [ROLE_NAMESPACE]: { type: 'object', properties: { name: { type: 'string' } } } },
      manifest: { manifestVersion: '1.0', id: org, name: 'Network', kind: 'project', status: 'active',
        objectTypes: [{ name: ROLE_SPACE, namespace: ROLE_NAMESPACE, backing: 'rows', writeRole: 'member' }] } });
    const pattern = `organism.${org}.w.${ws}.${ROLE_NAMESPACE}`;
    held = holdFirst(s, 'getSchema', 'after', a => a[0] === pattern);
    const role = { id: 'edge', name: 'Edge', tier: 'member', ttl_days: 30, connects_to: '*', flags: {}, join: 'open' } as NetworkRole;
    await eraseBefore(s, p, writeRoleRows({ storage: s, config }, { organismId: org, wsId: ws, owner: p.bob, roles: [role] }));
    expect(await s.getSchema(pattern, 'prefix')).toMatchObject({ lockedBy: organismNamespace(org), schemaJson: { properties: { join: { type: 'string' } } } });
    expect(await readRoleRows(s, org, ws)).toEqual([role]);
  });

  describe('a cortex the operator redeploys while its owner is erased and the name taken again', () => {
    const manifestOf = (cortex: string, owner: string, pattern: string, version: string) => JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
      metadata: { name: cortex, namespace: owner },
      spec: { version, description: 'locks a family', components: [
        { type: 'schema', name: 's', key_pattern: pattern, apply_to: 'prefix', schema: SHAPE }, { type: 'prompt', name: 'ask', content: version }] } });

    it.each(['before its first write', 'after the old activation was removed'])('%s: the cortex of the next account stays as it is', async when => {
      const { s, p } = await start();
      const pattern = `book${randomUUID().slice(0, 8)}`, cortex = `cx-${randomUUID().slice(0, 8)}`;
      const alice = { ownerName: p.alice, gaii: p.alice, identity: p.aliceGhii, isOperator: false };
      const deploy = async (version: string): Promise<void> => {
        const made = await upsertCortex({ storage: s, config }, alice, { name: cortex, manifest: manifestOf(cortex, p.alice, pattern, version), libs: {} });
        expect(made.ok, JSON.stringify(made)).toBe(true);
        const on = await activateCortex({ storage: s, config }, alice, cortex);
        expect(on.ok, JSON.stringify(on)).toBe(true);
      };
      await deploy('1.0.0');
      held = when.startsWith('before') ? holdFirst(s, 'getSchema', 'after', a => a[0] === pattern)
        : holdFirst(s, 'getMemory', 'after', a => a[0] === p.bob && a[1] === `__cortex__/${cortex}/prompts/ask`);
      const work = answerOf(upsertCortex({ storage: s, config }, { ownerName: p.bob, gaii: p.bob, identity: p.bobGhii, isOperator: true },
        { name: cortex, manifest: manifestOf(cortex, p.alice, pattern, '1.1.0'), libs: {} }));
      await held.began;
      await eraseOwner(s, NODE, p.alice, config);
      await register(s, p.alice);
      await deploy('2.0.0');
      const before = await s.getCortexExtension(cortex);
      expect(before).toMatchObject({ status: 'active', version: '2.0.0', installedBy: p.alice });
      held.release();
      expect(await work).toBe('ACCOUNT_GONE');
      expect(await s.getCortexExtension(cortex)).toEqual(before);
      expect(await s.listAccountSchemas(p.alice)).toHaveLength(1);
      expect(await s.getMemory(p.alice, `__cortex__/${cortex}/prompts/ask`)).toMatchObject({ value: { content: '2.0.0' } });
      expect(await s.listSchemas(pattern)).toEqual([]);
    });
  });

  describe.each([
    ['a new workspace', (s: TestStorage, p: People, org: string) => provision(s, p, org, { forms: SHAPE })],
    ['a restored workspace', restore],
  ] as const)('%s', (_what, make) => {
    const nothingStays = async (s: TestStorage, p: People, org: string): Promise<void> => {
      expect(await s.listSchemas(`organism.${org}.`), 'locks').toEqual([]);
      expect([...(await workspaceRegistrations(s, org)).keys()], 'registrations').toEqual([]);
      expect((await s.listAllMemory({ prefix: `organism.${org}.w.`, limit: 100 })).items.map(r => `${r.ownerGaii} ${r.key}`), 'records').toEqual([]);
      expect((await s.workspaceRowUsage({ organismId: org })).rows, 'rows').toBe(0);
      expect(await s.listMemory(p.aliceGhii, { prefix: 'organism.' }), 'records of the next account').toEqual([]);
    };

    it('whose maker is erased while its locks are stored names nobody\'s next account', async () => {
      const { s, p, org } = await start();
      held = holdFirst(s, 'setSchema', 'before', a => keyOf(a).startsWith(`organism.${org}.`));
      const work = answerOf(make(s, p, org));
      await eraseBeside(s, p, work);
      if (await work === 'ACCOUNT_GONE') { await nothingStays(s, p, org); return; }
      // It was made first, and the erasure gave it to the organism whole.
      const [reg] = [...(await workspaceRegistrations(s, org)).values()];
      expect(reg?.record.ownerGaii).toBe(organismNamespace(org));
      expect(reg?.creator).not.toBe(p.alice);
      expect((await s.listSchemas(`organism.${org}.`)).map(l => l.lockedBy)).toEqual([organismNamespace(org)]);
    });

    it('whose maker is erased after its locks were stored answers ACCOUNT_GONE, and nothing of it stays', async () => {
      const { s, p, org } = await start();
      held = holdFirst(s, 'setMemory', 'before', a => keyOf(a).endsWith('.meta.manifest'));
      const work = answerOf(make(s, p, org));
      await eraseBefore(s, p, work);
      expect(await work).toBe('ACCOUNT_GONE');
      await nothingStays(s, p, org);
    });

    it('whose maker is erased after its manifest was stored answers ACCOUNT_GONE, and nothing of it stays', async () => {
      const { s, p, org } = await start();
      held = holdFirst(s, 'setMemory', 'before', a => keyOf(a).endsWith('.meta.readme'));
      const work = answerOf(make(s, p, org));
      await eraseBefore(s, p, work);
      expect(await work).toBe('ACCOUNT_GONE');
      await nothingStays(s, p, org);
    });

    it('of an account that stands is registered with its lock held by the maker', async () => {
      const { s, p, org } = await start();
      const { ws } = await make(s, p, org);
      expect((await findWorkspaceRegistration(s, org, ws))?.creator).toBe(p.alice);
      expect(await s.getSchema(`organism.${org}.w.${ws}.forms`, 'prefix')).toMatchObject({ lockedBy: p.aliceGhii, schemaJson: SHAPE });
    });
  });
});
