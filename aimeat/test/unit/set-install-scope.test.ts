/**
 * @file test/unit/set-install-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person's set install takes as its own, and what its removal may delete, on real
 *   SQLite storage (security review portion 29):
 *   - C2: a set that names `notes::bob` does not take the owner's own `notes`, nor a copy of another
 *     author's `notes`, as its package: not `present`, not stamped with the set install, and the
 *     set's removal leaves it installed. A copy of `notes::bob` from the set's node is still adopted.
 *   - F-6fa0a9aa5c / F-cf0cff6d5f: a place the person was removed from is not described and nothing in
 *     it is deleted; a place they were demoted in keeps everything; one they run is cleaned as before.
 *   - F-0b16de0f29: a workspace removed with the set takes its installed workflows with it.
 *   - F-72a99b4612: a workspace with a key the install did not write and no declared space holds (a
 *     comment) is kept; one with only what the install wrote goes.
 *   - F-4dd7f187d2: joining a place another set made reads the records of the place's members, not
 *     every record of the node; the place name of a sold node is read by the start-up record's key.
 * @usage cd aimeat && pnpm exec vitest run test/unit/set-install-scope.test.ts
 * @version-history
 *   2026-12-25 — The people acted for have an account; no case changed.
 *   2026-12-21 — Initial (security review portion 29: C2, F-6fa0a9aa5c, F-cf0cff6d5f, F-0b16de0f29,
 *     F-72a99b4612, F-4dd7f187d2).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, PackageRecord, PackageComponent } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { installSetForOwner } from '../../src/services/install/bundle-owner.js';
import { removeSetInstall } from '../../src/services/install/set-remove.js';
import { ownerSetInstalls } from '../../src/services/install/set-view.js';
import { newAppliedRecord, appliedRecordKey, sharedOrganismOf, NS_INSTALL_SETS, type AppliedRecord } from '../../src/services/install/set-apply.js';
import { placeOrganism } from '../../src/services/install/place-name.js';
import { createOrganismRecord } from '../../src/services/organism/lifecycle.js';
import { provisionWorkspace } from '../../src/services/workspace/provision.js';
import { setTeamEntry, readAllTeamEntries } from '../../src/services/workflow/team-registry.js';
import { readWorkspaceManifest } from '../../src/services/workspace/meta.js';
import { standingAccount } from '../helpers/standing-account.js';

type TestStorage = Storage & { close(): void | Promise<void> };

const config = {
    nodeId: 'test-node', baseUrl: 'http://localhost:40050', federationTimeoutMs: 200,
    packageRepositoryUrl: '', packageRepositoryNodeId: '', packageRepositoryPublicKey: '',
    extensionMaxCodeSizeKb: 512, extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000,
    extensionMaxApiCalls: 10, extensionMaxDebitPerCall: 100, extensionMaxPayMorsels: 1000,
} as unknown as AimeatConfig;

const NODE_X = 'node-x';
const now = () => new Date().toISOString();
const ghii = (name: string) => `${name}@${config.nodeId}`;

let storage: TestStorage;
let peers: Map<string, import('../../src/services/federation.js').PeerInfo>;
const deps = () => ({ storage, config, peers });
type Plan = { plan: { packages: Array<{ group_id: string; result: string }>; problems: string[] } };

async function pkg(groupId: string, components: PackageComponent[], upstream?: PackageRecord['upstream']): Promise<PackageRecord> {
    const [name, author] = groupId.split('::');
    const t = now();
    return storage.createPackage({
        id: randomUUID(), packageGroupId: groupId, name, author, authorGhii: ghii(author), version: `v${Date.now()}`,
        changelog: '', description: '', category: 'other', tags: [], visibility: 'private', status: 'published',
        components, manifest: '', ...(upstream ? { upstream } : {}), createdAt: t, updatedAt: t,
    });
}

async function install(p: PackageRecord, owner: string, extra: Record<string, unknown> = {}) {
    const t = now();
    return storage.createInstance({
        id: randomUUID(), packageGroupId: p.packageGroupId, packageVersion: p.version, packageRecordId: p.id,
        owner, ownerGhii: ghii(owner), label: p.name, installedComponents: [], status: 'installed', installedAt: t, updatedAt: t, ...extra,
    });
}

const upstreamOf = (groupId: string, node = NODE_X): PackageRecord['upstream'] => ({
    node, url: 'https://x.example', groupId, version: 'v1', publishedAt: now(), authorGhii: `${groupId.split('::')[1]}@${node}`, publicKey: '', verifiedAt: null,
});

const bundleComponent = (packages: Array<Record<string, unknown>>, organisms: unknown[] = []): PackageComponent => ({
    id: 'install-bundle', type: 'memory', label: 'What the install makes', contentHash: '', dependencies: [],
    content: JSON.stringify({ spec: 'aimeat.install-bundle/1', name: 'Kit', packages, agents: [], organisms }),
});

const owner = (name: string) => ({ owner: name, sub: ghii(name), ownerGhii: ghii(name), roles: ['owner'], scopes: [] as string[] });

const MANIFEST = { manifestVersion: '1.0', id: '', name: 'Notes', kind: 'project', status: 'active', objectTypes: [{ name: 'page', namespace: 'shared.pages', mode: 'document', backing: 'memory', writeRole: 'member' }] };

/** A place made by `creator`, with one workspace made by `maker`, and the set record of `maker` that names both. */
async function placeWithSet(creator: string, maker: string, opts: { makerRole?: 'admin' | 'member' } = {}) {
    const made = await createOrganismRecord({ storage, config }, creator, { name: `Place of ${creator}`, description: '', joinPolicy: 'invite_only', visibility: 'private' });
    if (!made.ok) throw new Error(`organism: ${JSON.stringify(made)}`);
    const orgId = made.organism.id;
    if (maker !== creator) {
        await storage.createMembership({ id: randomUUID(), organismId: orgId, ghii: maker, role: opts.makerRole ?? 'admin', status: 'active', joinedAt: now() });
        await storage.addOrganismMemberName(orgId, maker, { admin: (opts.makerRole ?? 'admin') === 'admin' });
    }
    const ws = await provisionWorkspace(storage, config, { orgId, ownerName: maker, ownerGhii: ghii(maker), name: 'Notes', manifest: structuredClone(MANIFEST) as never });
    const record: AppliedRecord = newAppliedRecord(maker, { group_id: `kit-${maker}::${maker}`, local_group_id: `kit-${maker}::${maker}`, node_id: null, version: 'v1', name: 'Kit' }, ghii(maker));
    record.organisms = { home: { id: orgId, workspaces: { notes: ws.ws } } };
    const key = appliedRecordKey(maker, record.bundle.local_group_id);
    await storage.setMemory({ key, ownerGaii: NS_INSTALL_SETS, value: record, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
    return { orgId, wsId: ws.ws, setId: key.slice(`install-sets.${maker}.`.length), record };
}

beforeEach(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
    for (const name of ['alice', 'bob', 'carol']) await standingAccount(storage, name);
    peers = new Map();
});
afterEach(async () => { vi.restoreAllMocks(); await storage.close(); });

describe('C2: a set takes only the package it names as its own', () => {
    it('the owner\'s own same-named package is not present, not stamped, and stays when the set goes', async () => {
        // alice publishes and installs her own `notes`; a set copied from node-x names `notes::bob`.
        const own = await pkg('notes::alice', []);
        const ownInstall = await install(own, 'alice');
        await pkg('kit::alice', [bundleComponent([{ group_id: 'notes::bob' }])], upstreamOf('kit::carol'));

        const plan = await installSetForOwner(deps(), owner('alice') as never, { groupId: 'kit::alice', dryRun: true });
        expect(plan.ok && plan.kind === 'set-plan').toBe(true);
        const planned = (plan as unknown as Plan).plan;
        // Failed on the old code: `present`, from the name alone.
        expect(planned.packages.find(p => p.group_id === 'notes::bob')?.result).not.toBe('present');
        expect(planned.problems.some(p => p.startsWith('notes::bob:'))).toBe(true);

        const real = await installSetForOwner(deps(), owner('alice') as never, { groupId: 'kit::alice' });
        expect(real.ok).toBe(false);
        if (!real.ok) expect(real.code).toBe('CANNOT_INSTALL_SET');
        const after = await storage.getInstance(ownInstall.id);
        expect(after?.status).toBe('installed');
        expect(after?.setInstall).toBeUndefined();
    });

    it('a copy of another author\'s same-named package is not the set\'s either', async () => {
        const other = await pkg('notes::alice', [], upstreamOf('notes::dave'));
        const otherInstall = await install(other, 'alice');
        await pkg('kit::alice', [bundleComponent([{ group_id: 'notes::bob' }])], upstreamOf('kit::carol'));
        const real = await installSetForOwner(deps(), owner('alice') as never, { groupId: 'kit::alice' });
        expect(real.ok).toBe(false);
        expect((await storage.getInstance(otherInstall.id))?.setInstall).toBeUndefined();
    });

    it('a record that adopted the owner\'s own package before the fix: the removal leaves that package installed', async () => {
        const own = await pkg('notes::alice', []);
        const ownInstall = await install(own, 'alice', { setInstall: appliedRecordKey('alice', 'kit::alice') });
        const record = newAppliedRecord('alice', { group_id: 'kit::alice', local_group_id: 'kit::alice', node_id: NODE_X, version: 'v1', name: 'Kit' }, ghii('alice'));
        record.packages = { 'notes::bob': { group_id: 'notes::bob', local_group_id: 'notes::alice', instance_id: ownInstall.id, result: 'present', mode: 'editable' } };
        await storage.setMemory({ key: appliedRecordKey('alice', 'kit::alice'), ownerGaii: NS_INSTALL_SETS, value: record, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
        const out = await removeSetInstall({ storage, config }, owner('alice'), 'kit-alice');
        expect(out.ok).toBe(true);
        if (out.ok) expect(out.removed?.packages).toBe(0);
        expect((await storage.getInstance(ownInstall.id))?.status).toBe('installed');
    });

    it('use kept: a copy of the named package from the set\'s node is present and adopted, as before', async () => {
        const copy = await pkg('notes::alice', [], upstreamOf('notes::bob'));
        const copyInstall = await install(copy, 'alice');
        await pkg('kit::alice', [bundleComponent([{ group_id: 'notes::bob' }])], upstreamOf('kit::carol'));
        const plan = await installSetForOwner(deps(), owner('alice') as never, { groupId: 'kit::alice', dryRun: true });
        const planned = (plan as unknown as Plan).plan;
        expect(planned.packages[0]?.result).toBe('present');
        expect(planned.problems).toEqual([]);
        const real = await installSetForOwner(deps(), owner('alice') as never, { groupId: 'kit::alice' });
        expect(real.ok && real.kind).toBe('set-installed');
        expect((await storage.getInstance(copyInstall.id))?.setInstall).toBe(appliedRecordKey('alice', 'kit::alice'));
    });
});

describe('F-6fa0a9aa5c / F-cf0cff6d5f: a removal deletes only where the person runs the place now', () => {
    it('removed from the place: it is not described and its workspace is not deleted', async () => {
        const { orgId, wsId, setId } = await placeWithSet('alice', 'bob');
        const m = await storage.getMembership(orgId, 'bob');
        await storage.deleteMembership(m!.id);
        await storage.removeOrganismMemberName(orgId, 'bob');

        const [state] = await ownerSetInstalls({ storage, config }, 'bob');
        // Failed on the old code: the place's current name and its workspace were read for bob.
        expect(state.places[0]).toMatchObject({ exists: false, member: false, name: 'home' });
        const out = await removeSetInstall({ storage, config }, owner('bob'), setId);
        expect(out.ok).toBe(true);
        if (out.ok) expect(out.removed?.workspaces).toBe(0);
        expect(await readWorkspaceManifest(storage, orgId, wsId, config.nodeId)).not.toBeNull();
    });

    it('demoted to a plain member: everything in the place is kept', async () => {
        const { orgId, wsId, setId } = await placeWithSet('alice', 'bob');
        const m = await storage.getMembership(orgId, 'bob');
        await storage.updateMembership(m!.id, { role: 'member' });
        const dry = await removeSetInstall({ storage, config }, owner('bob'), setId, { dryRun: true });
        expect(dry.ok && dry.removal.workspaces).toEqual([]);
        const out = await removeSetInstall({ storage, config }, owner('bob'), setId);
        expect(out.ok && out.removed?.workspaces).toBe(0);
        expect(await readWorkspaceManifest(storage, orgId, wsId, config.nodeId)).not.toBeNull();
    });

    it('use kept: an admin removes the workspace their set made, and the creator\'s place stays', async () => {
        const { orgId, wsId, setId } = await placeWithSet('alice', 'bob');
        const out = await removeSetInstall({ storage, config }, owner('bob'), setId);
        expect(out.ok && out.removed?.workspaces).toBe(1);
        expect(await readWorkspaceManifest(storage, orgId, wsId, config.nodeId)).toBeNull();
        expect(await storage.getOrganism(orgId)).not.toBeNull();
    });

    it('use kept: the creator removes the set, and the place with only what the set made goes whole', async () => {
        const { orgId, setId } = await placeWithSet('alice', 'alice');
        const out = await removeSetInstall({ storage, config }, owner('alice'), setId);
        expect(out.ok && out.removed?.places).toBe(1);
        expect(await storage.getOrganism(orgId)).toBeNull();
    });
});

describe('F-0b16de0f29: the removal takes the workspace\'s installed workflows', () => {
    it('a workflow installed for the removed workspace leaves the index', async () => {
        const { orgId, wsId, setId } = await placeWithSet('alice', 'bob');
        await setTeamEntry(storage, config.nodeId, orgId, wsId, 'weekly', { holderGhii: ghii('bob'), installedId: 'ws-1-weekly', version: 1, at: now() });
        const out = await removeSetInstall({ storage, config }, owner('bob'), setId);
        expect(out.ok && out.removed?.workspaces).toBe(1);
        // Failed on the old code: the entry stayed, so the copy went on running.
        expect(Object.keys(await readAllTeamEntries(storage, config.nodeId)).filter(r => r.startsWith(`${orgId}/${wsId}/`))).toEqual([]);
    });
});

describe('F-72a99b4612: a key outside the declared spaces keeps the workspace', () => {
    it('a comment under the workspace keeps it, and says so in other_content', async () => {
        const { orgId, wsId, setId } = await placeWithSet('alice', 'bob');
        const key = `organism.${orgId}.w.${wsId}.meta.comments.c1`;
        await storage.setMemory({ key, ownerGaii: ghii('alice'), value: { text: 'Remember the deadline' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
        const dry = await removeSetInstall({ storage, config }, owner('bob'), setId, { dryRun: true });
        // Failed on the old code: the plan named the workspace as one that goes whole.
        expect(dry.ok && dry.removal.workspaces).toEqual([]);
        const [state] = await ownerSetInstalls({ storage, config }, 'bob');
        expect(state.places[0].workspaces[0].other_content).toBeGreaterThan(0);
        await removeSetInstall({ storage, config }, owner('bob'), setId);
        expect((await storage.getMemory(ghii('alice'), key))?.value).toEqual({ text: 'Remember the deadline' });
    });

    it('use kept: a workspace with only what the install wrote goes', async () => {
        const { setId } = await placeWithSet('alice', 'bob');
        const dry = await removeSetInstall({ storage, config }, owner('bob'), setId, { dryRun: true });
        expect(dry.ok && dry.removal.workspaces.length).toBe(1);
    });
});

describe('F-4dd7f187d2: the readers list one person\'s records, never the node\'s', () => {
    it('joining reads the records of the place\'s members, and still finds the creator\'s place for an admin', async () => {
        const { orgId } = await placeWithSet('alice', 'alice');
        // carol's records on the node are none of bob's business.
        await placeWithSet('carol', 'carol');
        await storage.createMembership({ id: randomUUID(), organismId: orgId, ghii: 'bob', role: 'admin', status: 'active', joinedAt: now() });
        const spy = vi.spyOn(storage, 'listMemory');
        const probe = newAppliedRecord('bob', { group_id: 'kit2::bob', local_group_id: 'kit2::bob', node_id: null, version: '', name: 'Kit 2' }, ghii('bob'));
        const joined = await sharedOrganismOf(storage, 'bob', 'home', probe);
        expect(joined?.id).toBe(orgId);
        const prefixes = spy.mock.calls.filter(c => c[0] === NS_INSTALL_SETS).map(c => (c[1] as { prefix?: string } | undefined)?.prefix);
        // Failed on the old code: one read of the whole namespace, `install-sets.`.
        expect(prefixes).not.toContain('install-sets.');
        expect(prefixes.every(p => p === 'install-sets.bob.' || p === 'install-sets.alice.')).toBe(true);
    });

    it('the place name of a sold node: one scan for an old node, then the start-up record by its key', async () => {
        const { orgId, record } = await placeWithSet('alice', 'alice');
        record.via = 'startup';
        await storage.setMemory({ key: appliedRecordKey('alice', record.bundle.local_group_id), ownerGaii: NS_INSTALL_SETS, value: record, visibility: 'private', tags: [], ttlHours: null, version: 2, createdAt: now(), updatedAt: now() });
        expect((await placeOrganism(storage))?.id).toBe(orgId);
        const spy = vi.spyOn(storage, 'listMemory');
        expect((await placeOrganism(storage))?.id).toBe(orgId);
        // Failed on the old code: every read listed the namespace.
        expect(spy.mock.calls.filter(c => c[0] === NS_INSTALL_SETS)).toEqual([]);
    });
});
