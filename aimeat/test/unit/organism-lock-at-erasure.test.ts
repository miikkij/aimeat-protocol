/**
 * @file test/unit/organism-lock-at-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schema lock on an organism's keys stays when the person who set it erases their account:
 *   the organism holds it from then on, as it holds the person's documents (services/workspace/place-held.ts).
 *   A lock their active cortex set was deleted with the cortex. A lock on the person's own keys, and one
 *   under an organism that is gone, end as before. On both storage providers, through the real erasure.
 * @usage cd aimeat && pnpm exec vitest run test/unit/organism-lock-at-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { agentSessionCaller, callerFromAuth } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { organismNamespace } from '../../src/services/place/own-namespace.js';
import { removeSchemaLock, writeSchemaLock } from '../../src/services/schema-lock/write.js';
import type { CortexExtensionRecord, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('organism-lock-at-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const SHAPE = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };

beforeAll(() => { setThisNodeId(NODE); });

/** bob made the organism, alice is its admin; an active cortex of hers set the locks on `keys`. */
async function world(s: TestStorage) {
  const p = await people(s);
  const org = randomUUID();
  await s.createOrganism({
    id: org, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: p.bobGhii, createdBy: p.bobGhii,
    owners: [p.bob], admins: [p.alice], members: [p.bob, p.alice], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'invite_only',
    maxMembers: 10, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord);
  for (const [name, role] of [[p.bob, 'creator'], [p.alice, 'admin']] as const) {
    await s.createMembership({ id: `m-${org}-${name}`, organismId: org, ghii: name, role, status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  }
  const lock = (keyPattern: string, lockedBy: string) =>
    s.setSchema({ keyPattern, applyTo: 'prefix', schemaJson: SHAPE, schemaMode: 'strict', lockedBy, setAt: now(), updatedAt: now() });
  const cortex = (keys: string[]) => s.createCortexExtension({
    name: `cx-${randomUUID()}`, namespace: p.alice, shortName: 'cx', apiVersion: 'cortex.aimeat.org/v1', version: '1.0.0', description: '', author: p.alice,
    tags: [], labels: {}, status: 'active', visibility: 'private', installedAt: now(), installedBy: p.alice, manifest: '',
    components: keys.map(key => ({ type: 'schema', name: 'shape', key_pattern: key, apply_to: 'prefix', schema: SHAPE })),
    activationArtifacts: { schemaKeys: keys, promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
  } as CortexExtensionRecord);
  const deps = { storage: s, config };
  const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s);
  return { s, p, org, lock, cortex, deps, person, heldBy: async (key: string) => (await s.getSchema(key, 'prefix'))?.lockedBy ?? null };
}

describe.each(names)('the locks a person set on an organism\'s keys, at their erasure (%s)', (which) => {
  it('stay under the organism, also when a cortex of theirs set them, and rule as before', async () => {
    const w = await world(storageOf(which));
    const wsKey = `organism.${w.org}.w.ws.shared.notes`, orgKey = `organism.${w.org}.shared.plans`, agentKey = `organism.${w.org}.shared.tasks`;
    await w.lock(wsKey, w.p.alice);
    await w.lock(orgKey, w.p.aliceGhii);
    await w.lock(agentKey, w.p.star);
    await w.cortex([wsKey, orgKey]);
    await eraseOwner(w.s, NODE, w.p.alice, config);
    for (const key of [wsKey, orgKey, agentKey]) expect(await w.heldBy(key), key).toBe(organismNamespace(w.org));
    expect((await w.s.getSchema(wsKey, 'prefix'))!.schemaJson).toEqual(SHAPE);
    expect(JSON.stringify(await w.s.listSchemas(`organism.${w.org}.`))).not.toContain(w.p.alice);
  });

  it('are the organism\'s creator\'s to change and remove, on a workspace\'s keys and on the organism\'s own', async () => {
    const w = await world(storageOf(which));
    const wsKey = `organism.${w.org}.w.ws.shared.notes`, orgKey = `organism.${w.org}.shared.plans`;
    for (const key of [wsKey, orgKey]) await w.lock(key, w.p.alice);
    await eraseOwner(w.s, NODE, w.p.alice, config);
    // The next holder of the name, a member of nothing, holds neither, and is not told that they exist.
    await w.s.createOwner({ name: w.p.alice, displayName: w.p.alice, publicKey: 'pk', roles: ['owner'], createdAt: now() });
    for (const key of [wsKey, orgKey]) {
      expect(await removeSchemaLock(w.deps, w.person(w.p.alice), key, 'prefix'), key).toMatchObject({ ok: false, status: 404, code: 'NO_SCHEMA' });
      expect(await w.heldBy(key), `${key} is untouched`).toBe(organismNamespace(w.org));
      const change = await writeSchemaLock(w.deps, w.person(w.p.bob), key, { schema: { type: 'object' }, apply_to: 'prefix', schema_mode: 'open' });
      expect(change, key).toMatchObject({ ok: true });
      expect(await w.heldBy(key), `${key} is still the organism's`).toBe(organismNamespace(w.org));
      const agent = (scopes: string[]) => agentSessionCaller(`helper#${w.p.bobGhii}`, w.p.bob, scopes, NODE, w.s);
      expect(await removeSchemaLock(w.deps, agent(['memory:write']), key, 'prefix'), key).toMatchObject({ ok: false, status: 403 });
      expect(await removeSchemaLock(w.deps, w.person(w.p.bob), key, 'prefix'), key).toMatchObject({ ok: true });
    }
  });

  it('a lock of an organism they left moves too, and another person\'s locks stay theirs', async () => {
    const w = await world(storageOf(which));
    const hers = `organism.${w.org}.shared.plans`, his = `organism.${w.org}.shared.minutes`;
    await w.lock(hers, w.p.alice);
    await w.lock(his, w.p.bob);
    await w.s.deleteMembership((await w.s.getMembership(w.org, w.p.alice))!.id);
    await w.cortex([hers]);
    await eraseOwner(w.s, NODE, w.p.alice, config);
    expect(await w.heldBy(hers)).toBe(organismNamespace(w.org));
    expect(await w.heldBy(his)).toBe(w.p.bob);
  });

  it('the locks on their own keys, and under an organism that is gone, end as before', async () => {
    const w = await world(storageOf(which));
    const own = `recipes.${w.p.alice}.soups`, member = `organism.${w.org}.member.${w.p.alice}.notes`, gone = `organism.${randomUUID()}.shared.x`;
    for (const key of [own, member, gone]) await w.lock(key, w.p.alice);
    await w.cortex([own, member, gone]);
    await eraseOwner(w.s, NODE, w.p.alice, config);
    for (const key of [own, member, gone]) expect(await w.heldBy(key), key).toBeNull();
  });
});
