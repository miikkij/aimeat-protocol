/**
 * @file test/unit/organism-lock-after-removal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schema lock on an organism's records belongs to the place, not to the person who set
 *   it (services/schema-lock-rule.ts keepsPlaceLock): an admin who left, was removed or became a plain
 *   member no longer removes it, with DELETE or by taking a cortex down, and the people who manage the
 *   place now do. A holder who still manages the place, the operator and a person's own keys are as
 *   before. On both storage providers, through the real removal, demotion and lock services.
 * @usage cd aimeat && pnpm exec vitest run test/unit/organism-lock-after-removal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65, F-d321cad7d1).
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { agentSessionCaller, callerFromAuth } from '../../src/services/caller-context.js';
import { deactivateExtension } from '../../src/services/cortex/activation.js';
import { removeOrganismMember } from '../../src/services/organism/member-remove.js';
import { removeSchemaLock, writeSchemaLock } from '../../src/services/schema-lock/write.js';
import type { CortexExtensionRecord, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('organism-lock-after-removal');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const SHAPE = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };

beforeAll(() => { setThisNodeId(NODE); });

/** alice made the organism, bob is its admin, dave a member who made the workspace `ws`. */
async function world(s: TestStorage) {
  const p = await people(s);
  const dave = `dave${randomUUID().slice(0, 8)}`;
  await s.createOwner({ name: dave, displayName: dave, publicKey: 'pk', roles: ['owner'], createdAt: now() });
  await s.createGHII({ ghii: `${dave}@${NODE}`, username: dave, nodeId: NODE, ownerName: dave, displayName: dave,
    verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
  const org = randomUUID();
  await s.createOrganism({
    id: org, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: p.aliceGhii, createdBy: p.aliceGhii,
    owners: [p.alice], admins: [p.bob], members: [p.alice, p.bob, dave], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'invite_only',
    maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord);
  for (const [name, role] of [[p.alice, 'creator'], [p.bob, 'admin'], [dave, 'member']] as const) {
    await s.createMembership({ id: `m-${org}-${name}`, organismId: org, ghii: name, role, status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  }
  await s.setMemory({ key: `organism.${org}.meta.workspaces`, ownerGaii: `${dave}@${NODE}`,
    value: { workspaces: [{ id: 'ws', name: 'Notes', createdAt: now(), createdBy: dave }] },
    visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
  const deps = { storage: s, config };
  const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s);
  const set = async (name: string, key: string) => {
    const out = await writeSchemaLock(deps, person(name), key, { schema: SHAPE, apply_to: 'prefix', schema_mode: 'open' });
    expect(out, `${name} locks ${key}`).toMatchObject({ ok: true });
  };
  const unset = (name: string, key: string) => removeSchemaLock(deps, person(name), key, 'prefix');
  const there = async (key: string) => !!(await s.getSchema(key, 'prefix'));
  const remove = async (name: string) => removeOrganismMember(s, config, {
    organism: (await s.getOrganism(org))!, callerOwner: p.alice, targetRaw: name });
  return { s, p, dave, org, deps, person, set, unset, there, remove,
    wsKey: `organism.${org}.w.ws.shared.notes`, orgKey: `organism.${org}.shared.notes` };
}

/** A cortex of `owner`, active, whose activation set the lock on `key`. */
const cortexThatLocked = (owner: string, key: string): CortexExtensionRecord => ({
  name: `cx-${randomUUID()}`, namespace: owner, shortName: 'cx', apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: '', author: owner,
  tags: [], labels: {}, status: 'active', visibility: 'private', installedAt: now(), installedBy: owner, manifest: '',
  components: [{ type: 'schema', name: 'shape', key_pattern: key, apply_to: 'prefix', schema: SHAPE }],
  activationArtifacts: { schemaKeys: [key], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
});

describe.each(names)('a lock on an organism\'s records (%s)', (which) => {
  it('stays when the admin who set it was removed, and the managers of the place remove it', async () => {
    const w = await world(storageOf(which));
    for (const key of [w.wsKey, w.orgKey]) await w.set(w.p.bob, key);
    await w.remove(w.p.bob);

    for (const key of [w.wsKey, w.orgKey]) {
      expect(await w.unset(w.p.bob, key), key).toMatchObject({ ok: false, status: 403, code: 'NOT_SCHEMA_OWNER' });
      expect(await w.there(key), `${key} is still locked`).toBe(true);
    }
    // The workspace's creator in the workspace, not in the organism's own keys; the organism's creator in both.
    expect(await w.unset(w.dave, w.orgKey)).toMatchObject({ ok: false, status: 403 });
    expect(await w.unset(w.dave, w.wsKey)).toMatchObject({ ok: true });
    expect(await w.unset(w.p.alice, w.orgKey)).toMatchObject({ ok: true });
    for (const key of [w.wsKey, w.orgKey]) expect(await w.there(key), `${key} is free`).toBe(false);
  });

  it('stays when the admin became a plain member', async () => {
    const w = await world(storageOf(which));
    await w.set(w.p.bob, w.orgKey);
    const m = (await w.s.getMembership(w.org, w.p.bob))!;
    await w.s.updateMembership(m.id, { role: 'member' });
    expect(await w.unset(w.p.bob, w.orgKey)).toMatchObject({ ok: false, status: 403, code: 'NOT_SCHEMA_OWNER' });
    expect(await w.there(w.orgKey)).toBe(true);
  });

  it('is changed by the managers of the place, and by their agent that holds the permission', async () => {
    const w = await world(storageOf(which));
    await w.set(w.p.bob, w.orgKey);
    await w.remove(w.p.bob);
    const change = await writeSchemaLock(w.deps, w.person(w.p.alice), w.orgKey, { schema: { type: 'object' }, apply_to: 'prefix', schema_mode: 'open' });
    expect(change).toMatchObject({ ok: true });
    expect((await w.s.getSchema(w.orgKey, 'prefix'))!.schemaJson).toEqual({ type: 'object' });
    const agent = (scopes: string[]) => agentSessionCaller(w.p.star, w.p.alice, scopes, NODE, w.s);
    expect(await removeSchemaLock(w.deps, agent(['memory:write']), w.orgKey, 'prefix')).toMatchObject({ ok: false, status: 403 });
    expect(await w.there(w.orgKey)).toBe(true);
    expect(await removeSchemaLock(w.deps, agent(['memory:write', 'organism:write']), w.orgKey, 'prefix')).toMatchObject({ ok: true });
    expect(await w.there(w.orgKey)).toBe(false);
  });

  it('stays when the removed admin takes down the cortex that set it', async () => {
    const w = await world(storageOf(which));
    await w.set(w.p.bob, w.orgKey);
    await w.remove(w.p.bob);
    await deactivateExtension(cortexThatLocked(w.p.bob, w.orgKey), w.s, { gaii: w.p.bob, identity: w.p.bobGhii });
    expect(await w.there(w.orgKey)).toBe(true);
  });

  it('use kept: an admin and a workspace\'s creator remove their own locks, by DELETE and with their cortex', async () => {
    const w = await world(storageOf(which));
    await w.set(w.p.bob, w.orgKey);
    await w.set(w.dave, w.wsKey);
    expect(await w.unset(w.dave, w.orgKey), 'a member who manages nothing here').toMatchObject({ ok: false, status: 403 });
    expect(await w.unset(w.p.alice, w.orgKey), 'a manager leaves the lock of an admin who is there').toMatchObject({ ok: false, status: 403 });
    expect(await w.unset(w.p.bob, w.orgKey)).toMatchObject({ ok: true });
    expect(await w.unset(w.dave, w.wsKey)).toMatchObject({ ok: true });
    await w.set(w.p.bob, w.orgKey);
    await deactivateExtension(cortexThatLocked(w.p.bob, w.orgKey), w.s, { gaii: w.p.bob, identity: w.p.bobGhii });
    expect(await w.there(w.orgKey)).toBe(false);
  });

  it('use kept: a removed member\'s own keys, their own area, and a lock of an organism that is gone', async () => {
    const w = await world(storageOf(which));
    const own = `notes-${randomUUID().slice(0, 8)}`;
    const area = `organism.${w.org}.member.${w.p.bob}.notes`;
    await w.set(w.p.bob, own);
    await w.set(w.p.bob, area);
    await w.remove(w.p.bob);
    expect(await w.unset(w.p.bob, own)).toMatchObject({ ok: true });
    expect(await w.unset(w.p.bob, area)).toMatchObject({ ok: true });
    const gone = `organism.${randomUUID()}.shared.notes`;
    await w.s.setSchema({ keyPattern: gone, applyTo: 'prefix', schemaJson: SHAPE, schemaMode: 'open', lockedBy: w.p.bob, setAt: now(), updatedAt: now() });
    expect(await w.unset(w.p.bob, gone)).toMatchObject({ ok: true });
  });

  it('use kept: the operator\'s own lock is the operator\'s, and the operator removes a removed admin\'s with the cortex', async () => {
    const w = await world(storageOf(which));
    const op = `erin${randomUUID().slice(0, 8)}`;
    await w.s.createOwner({ name: op, displayName: op, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: now() });
    const lock = (lockedBy: string) => w.s.setSchema({ keyPattern: w.orgKey, applyTo: 'prefix', schemaJson: SHAPE, schemaMode: 'open', lockedBy, setAt: now(), updatedAt: now() });
    await lock(op);
    expect(await w.unset(w.p.alice, w.orgKey)).toMatchObject({ ok: false, status: 403 });
    const operator = callerFromAuth({ sub: op, owner: op, roles: ['owner', 'operator'], scopes: [] }, NODE, w.s);
    expect(await removeSchemaLock(w.deps, operator, w.orgKey, 'prefix')).toMatchObject({ ok: true });

    await lock(w.p.bob);
    await w.remove(w.p.bob);
    await deactivateExtension(cortexThatLocked(w.p.bob, w.orgKey), w.s, { gaii: op, identity: `${op}@${NODE}` });
    expect(await w.there(w.orgKey)).toBe(false);
  });
});
