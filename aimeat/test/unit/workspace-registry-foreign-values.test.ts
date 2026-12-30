/**
 * @file test/unit/workspace-registry-foreign-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspace registry of an organism (`organism.{id}.meta.workspaces`) is an ordinary
 *   memory record of an owner or admin, one per holder, so its value holds what a client sent. Every
 *   reader of it goes through registryEntriesOf (services/place/meta-read.ts): a record or an entry
 *   that does not fit names no workspace, and the workspaces of the other records and organisms are
 *   answered. A writer keeps what it does not know in the list as it was.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-registry-foreign-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-4).
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { twoProviders, people, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { createOrganismGate } from '../../src/services/workspace/operations/gate.js';
import { listWorkspaces } from '../../src/services/place/workspace-list.js';
import { isWorkspaceArchived } from '../../src/services/archive-record/state.js';
import { setRegistryWorkspaceArchived } from '../../src/services/archive/archive.js';
import { contactTogether } from '../../src/services/contact/contacts-together.js';
import { buildRecordContext } from '../../src/services/message/tracked-classify.js';
import { buildPlacementContext } from '../../src/services/notebook/classify.js';
import { scanOrganismDanglingRefs } from '../../src/services/workspace/dangling-refs.js';
import { createDataWalletService } from '../../src/services/db/data-wallet-db-service.js';
import { provisionWorkspace, registerEmptyWorkspace, removeWorkspaceRegistration } from '../../src/services/workspace/provision.js';
import { updateWorkspaceMeta } from '../../src/services/workspace/meta.js';
import { systemReader } from '../../src/services/classification/reader.js';

const { storageOf } = twoProviders(['sqlite']);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const NAME = '我能 خطأ 👩‍💻';

let s: TestStorage;
let p: People;
beforeAll(() => { setThisNodeId(NODE); });
beforeEach(async () => { s = storageOf('sqlite'); p = await people(s); });

const regKey = (id: string) => `organism.${id}.meta.workspaces`;
const store = (ownerGaii: string, key: string, value: unknown) =>
  s.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });

/** An organism alice made, bob is an admin of it, with one workspace of alice's. */
async function organism(): Promise<{ id: string; ws: string; org: OrganismRecord }> {
  const id = randomUUID();
  const org = {
    id, name: 'Garden', description: 'x', type: 'project', interests: [], creatorGhii: p.alice, createdBy: p.alice, owners: [p.alice],
    admins: [p.alice, p.bob], members: [p.alice, p.bob], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'open', maxMembers: 10, visibility: 'public',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
  } as unknown as OrganismRecord;
  await s.createOrganism(org);
  for (const [ghii, role] of [[p.alice, 'creator'], [p.bob, 'admin']] as const) {
    await s.createMembership({ id: randomUUID(), organismId: id, ghii, role, status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  }
  const { ws } = await provisionWorkspace(s, config, {
    orgId: id, ownerName: p.alice, ownerGhii: p.aliceGhii, name: NAME,
    manifest: { name: NAME, objectTypes: [
      { name: 'Tasks', namespace: 'tasks', mode: 'records', backing: 'memory', writeRole: 'member' },
      { name: 'Notes', namespace: 'notes', mode: 'document', backing: 'memory', writeRole: 'member' },
    ] },
  } as never);
  return { id, ws, org };
}

/** Registry values that are no registry, or that hold an entry that is no entry. */
const BAD: Array<[string, unknown]> = [
  ['a number for the list', { workspaces: 5 }],
  ['an object for the list', { workspaces: { length: 3 } }],
  ['entries of other types', { workspaces: [null, 7, 'x', [], { id: null }, { id: 5 }, { id: { toString: 1 } }, { id: 'x'.repeat(5000) }] }],
  ['a text', 'none'],
  ['null', null],
];

describe.each(BAD)('a registry record with %s', (_name, bad) => {
  it('the counts and the names of many organisms answer, and the others are right', async () => {
    const a = await organism(), c = await organism();
    await store(p.bobGhii, regKey(c.id), bad);
    const gate = createOrganismGate(config, s);
    expect(await gate.workspaceCountsByOrg([c.id, a.id])).toEqual(new Map([[c.id, 1], [a.id, 1]]));
    const names = await gate.workspaceNamesByOrg([c.id, a.id]);
    expect([names.get(a.id)?.get(a.ws), names.get(c.id)?.get(c.ws), names.get(c.id)?.size]).toEqual([NAME, NAME, 1]);
  });

  it('the list, the archive flag and the readers of one member answer its other workspaces', async () => {
    const c = await organism();
    await store(p.bobGhii, regKey(c.id), bad);
    expect(await listWorkspaces(s, c.id)).toEqual([{ id: c.ws, name: NAME, archived: false }]);
    expect(await isWorkspaceArchived(s, c.id, c.ws)).toBe(false);
    expect(await setRegistryWorkspaceArchived(s, c.id, c.ws, true, p.alice, now())).toBe(true);
    expect(await isWorkspaceArchived(s, c.id, c.ws)).toBe(true);
    expect(await setRegistryWorkspaceArchived(s, c.id, c.ws, false, p.alice, now())).toBe(true);

    const reader = systemReader({ storage: s, config }, p.aliceGhii);
    const me = { ownerName: p.alice, viewerGaii: p.aliceGhii, reader };
    expect((await buildRecordContext(s, config, me)).find(o => o.id === c.id)?.workspaces.map(w => w.id)).toEqual([c.ws]);
    expect((await buildPlacementContext(s, config, me)).find(o => o.id === c.id)?.workspaces.map(w => w.id)).toEqual([c.ws]);
    expect((await scanOrganismDanglingRefs(s, config, c.org, reader)).scannedWorkspaces).toEqual([c.ws]);
    expect((await contactTogether(s, config, p.aliceGhii, p.bobGhii)).workspaces.map(w => [w.ws, w.name])).toEqual([[c.ws, NAME]]);
  });

  it('the data wallet names the workspaces of the organisms a consent is on', async () => {
    const a = await organism(), c = await organism();
    await store(p.bobGhii, regKey(c.id), bad);
    for (const id of [a.id, c.id]) {
      await s.createConsent({ id: randomUUID(), ownerGaii: p.aliceGhii, dataPattern: `organism.${id}.x`, recipient: `ghii:${p.bobGhii}`, purpose: 'p', scope: 'private', expires: null, status: 'active', grantedAt: now(), revokedAt: null, metadata: {} } as never);
    }
    const wallet = await createDataWalletService(s).overview(p.aliceGhii, 30);
    expect(wallet.names.workspaces).toMatchObject({ [a.id]: { [a.ws]: NAME }, [c.id]: { [c.ws]: NAME } });
  });

  it('a workspace is registered and taken out in that record too, and what is no entry stays in the list', async () => {
    const c = await organism();
    const value = bad && typeof bad === 'object' ? { ...bad, later: 'kept' } : bad;
    await store(p.bobGhii, regKey(c.id), value);
    const { ws } = await registerEmptyWorkspace(s, { orgId: c.id, ownerName: p.bob, ownerGhii: p.bobGhii, name: 'Second' });
    expect((await listWorkspaces(s, c.id)).map(w => w.id).sort()).toEqual([c.ws, ws].sort());
    const before = (value as { workspaces?: unknown } | null)?.workspaces;
    const held = async () => (await s.getMemory(p.bobGhii, regKey(c.id)))!.value as { workspaces: unknown[]; later?: string };
    expect((await held()).workspaces.slice(0, -1)).toEqual(Array.isArray(before) ? before : []);
    if (bad && typeof bad === 'object') expect((await held()).later).toBe('kept');
    expect(await removeWorkspaceRegistration(s, c.id, ws)).toBe(1);
    expect((await held()).workspaces).toEqual(Array.isArray(before) ? before : []);
  });
});

it('a workspace beside an entry of another form is renamed, and its long stored name is shown cut', async () => {
  const c = await organism();
  const rec = (await s.getMemory(`organism:${c.id}`, regKey(c.id))) ?? (await s.getMemory(p.aliceGhii, regKey(c.id)))!;
  await store(rec.ownerGaii, regKey(c.id), { workspaces: [null, 5, ...(rec.value as { workspaces: object[] }).workspaces.map(w => ({ ...w, name: '界'.repeat(100_000), later: 1 }))], later: 2 });
  expect((await listWorkspaces(s, c.id))[0]!.name!.length).toBeLessThanOrEqual(500);
  await updateWorkspaceMeta(s, config, {
    orgId: c.id, ws: c.ws, callerOwner: p.alice, isAdmin: true, name: 'New name',
    caller: { principal: p.aliceGhii, owner: p.alice, roles: ['owner'] },
  } as never);
  expect((await s.getMemory(rec.ownerGaii, regKey(c.id)))!.value).toMatchObject({ workspaces: [null, 5, { id: c.ws, name: 'New name', later: 1 }], later: 2 });
});
