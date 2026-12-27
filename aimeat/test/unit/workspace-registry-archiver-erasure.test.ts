/**
 * @file test/unit/workspace-registry-archiver-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspace registry of an organism names who archived a workspace (`archivedBy`,
 *   services/archive/archive.ts). The name is inside the registry record, which stays when that person's account
 *   is erased, and the name is released for reuse. After an erasure every registry entry the person or an
 *   agent of theirs archived holds the erasure's pseudonym: the entry the organism takes over, the entry
 *   the organism held already, the entry in another member's registry record, and the entries of an
 *   organism the person had left. The workspace stays archived. A member who leaves and keeps the
 *   account keeps the name. Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-registry-archiver-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, coherence C3).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setRegistryWorkspaceArchived } from '../../src/services/archive/archive.js';
import { placeKeepsDepartedContent } from '../../src/services/workspace/place-held.js';
import { organismNamespace } from '../../src/services/place/own-namespace.js';

requirePostgresWhenAsked('workspace-registry-archiver-erasure');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const NODE = 'place-test';
const CONFIG = { nodeId: NODE } as AimeatConfig;
const now = new Date().toISOString();

interface Entry { id: string; createdBy?: string; archived?: boolean; archivedBy?: string }

/** bob makes an organism; alice is a member. Workspaces: `hers` is alice's, `his` is bob's, `ours` the organism's. */
async function seed(s: Storage): Promise<{ org: string; key: string; alice: string; bob: string; aliceGhii: string; bobGhii: string }> {
  const tag = randomUUID().slice(0, 8);
  const alice = `alice${tag}`, bob = `bob${tag}`, org = `org-${tag}`, key = `organism.${org}.meta.workspaces`;
  for (const name of [alice, bob]) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
      verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  }
  await s.createOrganism({
    id: org, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: bob, createdBy: bob, owners: [bob],
    admins: [], members: [alice, bob], agentGaiis: [], boardId: `b-${tag}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: now, updatedAt: now,
  } as OrganismRecord);
  await s.createMembership({ id: `m-b-${tag}`, organismId: org, ghii: bob, role: 'creator', status: 'active', joinedAt: now } as OrganismMembershipRecord);
  await s.createMembership({ id: `m-a-${tag}`, organismId: org, ghii: alice, role: 'member', status: 'active', joinedAt: now } as OrganismMembershipRecord);
  const register = (ownerGaii: string, entry: Entry): Promise<unknown> => s.setMemory({
    key, ownerGaii, value: { workspaces: [{ name: entry.id, createdAt: now, ...entry }] }, visibility: 'private', tags: [],
    ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
  await register(`${alice}@${NODE}`, { id: 'hers', createdBy: alice });
  await register(`${bob}@${NODE}`, { id: 'his', createdBy: bob });
  await register(organismNamespace(org), { id: 'ours', createdBy: bob });
  return { org, key, alice, bob, aliceGhii: `${alice}@${NODE}`, bobGhii: `${bob}@${NODE}` };
}

const entries = async (s: Storage, holder: string, key: string): Promise<Entry[]> =>
  ((await s.getMemory(holder, key))?.value as { workspaces: Entry[] } | undefined)?.workspaces ?? [];

describe.each(names)('%s: who archived a workspace, after that person is erased', provider => {
  it('every entry stays archived under one pseudonym, whoever holds the registry record', async () => {
    const s = providers.get(provider)!;
    const p = await seed(s);
    await setRegistryWorkspaceArchived(s, p.org, 'hers', true, p.aliceGhii, now);
    await setRegistryWorkspaceArchived(s, p.org, 'his', true, `claude#${p.aliceGhii}`, now); // an agent that has no record any more
    await setRegistryWorkspaceArchived(s, p.org, 'ours', true, p.aliceGhii, now);
    await eraseOwner(s, NODE, p.alice, CONFIG);

    const organisms = await entries(s, organismNamespace(p.org), p.key);
    const his = await entries(s, p.bobGhii, p.key);
    const byId = (id: string): Entry | undefined => [...organisms, ...his].find(e => e.id === id);
    for (const id of ['hers', 'his', 'ours']) {
      expect(byId(id), id).toMatchObject({ archived: true, archivedBy: expect.stringMatching(/^erased:/) });
    }
    expect(new Set(['hers', 'his', 'ours'].map(id => byId(id)!.archivedBy)).size).toBe(1);
    expect(byId('his')?.createdBy).toBe(p.bob);
    expect(JSON.stringify([organisms, his])).not.toContain(p.alice);
  });

  it('what bob archived keeps bob\'s name, and an entry with no archiver is not written', async () => {
    const s = providers.get(provider)!;
    const p = await seed(s);
    await setRegistryWorkspaceArchived(s, p.org, 'ours', true, p.bobGhii, now);
    const before = await s.getMemory(p.bobGhii, p.key);
    await eraseOwner(s, NODE, p.alice, CONFIG);
    expect((await entries(s, organismNamespace(p.org), p.key)).find(e => e.id === 'ours')?.archivedBy).toBe(p.bobGhii);
    expect((await s.getMemory(p.bobGhii, p.key))?.version).toBe(before!.version);
  });

  it('a member who leaves keeps the name, and an erasure after that takes it', async () => {
    const s = providers.get(provider)!;
    const p = await seed(s);
    await setRegistryWorkspaceArchived(s, p.org, 'his', true, p.aliceGhii, now);
    await placeKeepsDepartedContent({ storage: s, config: CONFIG }, p.org, p.alice);
    await s.deleteMembership((await s.getMembership(p.org, p.alice))!.id);
    await s.updateOrganism(p.org, { members: [p.bob], updatedAt: now });
    expect((await entries(s, p.bobGhii, p.key))[0].archivedBy).toBe(p.aliceGhii);
    await eraseOwner(s, NODE, p.alice, CONFIG);
    expect((await entries(s, p.bobGhii, p.key))[0]).toMatchObject({ id: 'his', archived: true, archivedBy: expect.stringMatching(/^erased:/) });
  });
});
