/**
 * @file test/unit/place-held-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person wrote into an organism's workspace is never lost at their erasure,
 *   also when a step of the erasure fails (services/workspace/place-held.ts, services/owner/erasure.ts).
 *   - The move runs inside the erasure's transaction, before every delete: when the storage cascade
 *     throws after it, the whole erasure rolls back and the workspace reads as before, under the
 *     account that is still there.
 *   - The move is not a tolerant step: when the move itself fails, the erasure stops, so the deletes
 *     that would have taken the workspace never run.
 *   - When nothing fails, the manifest, the registry entry and the document are the organism's own,
 *     and nothing names the erased account.
 *   - placeKeyOf: the line between what is the organism's and what stays the person's own.
 *   - scrubIdentities: full identities anywhere, the bare name only in a field for a name, the
 *     address of an embedded file, and the running text untouched.
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/place-held-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { placeKeyOf, scrubIdentities } from '../../src/services/workspace/place-held.js';
import { readWorkspaceMetaRecord, findWorkspaceRegistration } from '../../src/services/workspace/meta-read.js';
import { organismNamespace } from '../../src/services/organism/own-namespace.js';

requirePostgresWhenAsked('place-held-erasure');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely',
    sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const NODE = 'place-test';
const CONFIG = { nodeId: NODE } as AimeatConfig;
const now = new Date().toISOString();

/** alice makes an organism and a workspace held under her own name; bob is a member; both write a document. */
async function seed(s: Storage): Promise<{ org: string; alice: string; bob: string; root: string }> {
  const tag = randomUUID().slice(0, 8);
  const alice = `alice${tag}`, bob = `bob${tag}`, org = `org-${tag}`;
  for (const name of [alice, bob]) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
      verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  }
  await s.createOrganism({
    id: org, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice],
    admins: [], members: [alice, bob], agentGaiis: [], boardId: `b-${tag}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: now, updatedAt: now,
  } as OrganismRecord);
  await s.createMembership({ id: `m-a-${tag}`, organismId: org, ghii: alice, role: 'creator', status: 'active', joinedAt: now } as OrganismMembershipRecord);
  await s.createMembership({ id: `m-b-${tag}`, organismId: org, ghii: bob, role: 'member', status: 'active', joinedAt: now } as OrganismMembershipRecord);
  const put = (owner: string, key: string, value: unknown) => s.setMemory({ key, ownerGaii: `${owner}@${NODE}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
  const root = `organism.${org}.w.ws1`;
  await put(alice, `organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Notes', createdAt: now, createdBy: alice }] });
  await put(alice, `${root}.meta.manifest`, { manifestVersion: '1.0', name: 'Notes', kind: 'project', objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', backing: 'memory' }] });
  await put(alice, `${root}.shared.notes.from-alice.latest`, { id: 'from-alice', title: 'A', markdown: 'Alice wrote this.', author: alice });
  await put(bob, `${root}.shared.notes.from-bob.latest`, { id: 'from-bob', title: 'B', markdown: 'Bob wrote this.' });
  // Her own record that she only made visible to the organism: hers, and it goes with her.
  await s.setMemory({ key: 'notes.private-thought', ownerGaii: `${alice}@${NODE}`, value: { text: 'mine' }, visibility: `organism:${org}`, tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
  return { org, alice, bob, root };
}

describe.each(names)('%s: a workspace at its creator\'s erasure', provider => {
  it('a failure after the move rolls the whole erasure back: the workspace reads as before', async () => {
    const s = providers.get(provider)!;
    const { org, alice, root } = await seed(s);
    const real = s.deleteOwner.bind(s);
    s.deleteOwner = async () => { throw new Error('the cascade failed'); };
    try {
      await expect(eraseOwner(s, NODE, alice, CONFIG)).rejects.toThrow('the cascade failed');
    } finally { s.deleteOwner = real; }
    const man = await readWorkspaceMetaRecord(s, org, 'ws1', 'meta.manifest', NODE);
    expect(man?.ownerGaii).toBe(`${alice}@${NODE}`);
    expect((await s.getMemory(`${alice}@${NODE}`, `${root}.shared.notes.from-alice.latest`))?.value).toMatchObject({ author: alice });
    expect(await s.getMemory(organismNamespace(org), `${root}.meta.manifest`)).toBeNull();
    expect((await findWorkspaceRegistration(s, org, 'ws1'))?.creator).toBe(alice);
    expect(await s.getOwner(alice)).not.toBeNull();
  });

  it('a failure of the move itself stops the erasure before any delete', async () => {
    const s = providers.get(provider)!;
    const { org, alice, root } = await seed(s);
    const real = s.reassignMemoryOwner.bind(s);
    s.reassignMemoryOwner = async () => { throw new Error('the move failed'); };
    try {
      await expect(eraseOwner(s, NODE, alice, CONFIG)).rejects.toThrow('the move failed');
    } finally { s.reassignMemoryOwner = real; }
    expect((await readWorkspaceMetaRecord(s, org, 'ws1', 'meta.manifest', NODE))?.ownerGaii).toBe(`${alice}@${NODE}`);
    expect(await s.getMemory(`${alice}@${NODE}`, `${root}.shared.notes.from-alice.latest`)).not.toBeNull();
    expect(await s.getMemory(`${alice}@${NODE}`, 'notes.private-thought')).not.toBeNull();
    expect(await s.getOwner(alice)).not.toBeNull();
  });

  it('with no failure the organism holds the workspace, and nothing names the erased account', async () => {
    const s = providers.get(provider)!;
    const { org, alice, bob, root } = await seed(s);
    const { deletionLog } = await eraseOwner(s, NODE, alice, CONFIG);
    expect(deletionLog.some(l => l.startsWith('place_content_kept:'))).toBe(true);
    const ns = organismNamespace(org);
    const man = await readWorkspaceMetaRecord(s, org, 'ws1', 'meta.manifest', NODE);
    expect(man?.ownerGaii).toBe(ns);
    const reg = await findWorkspaceRegistration(s, org, 'ws1');
    expect(reg?.record.ownerGaii).toBe(ns);
    expect(reg?.creator.startsWith('erased:')).toBe(true);
    const doc = await s.getMemory(ns, `${root}.shared.notes.from-alice.latest`);
    expect(doc?.value).toMatchObject({ markdown: 'Alice wrote this.' });
    expect(String((doc?.value as { author: string }).author).startsWith('erased:')).toBe(true);
    expect(doc?.tags.some(t => t.startsWith('written-by:erased:'))).toBe(true);
    // Bob's document is his own still, and her record outside the organism's key space went with her.
    expect(await s.getMemory(`${bob}@${NODE}`, `${root}.shared.notes.from-bob.latest`)).not.toBeNull();
    expect(await s.getMemory(`${alice}@${NODE}`, 'notes.private-thought')).toBeNull();
    const { items } = await s.listAllMemory({ prefix: `organism.${org}.`, limit: 100, archived: 'include' });
    expect(JSON.stringify(items)).not.toContain(alice);
  });
});

describe('placeKeyOf: what is the organism\'s and what stays the person\'s', () => {
  it('a key in an organism\'s key space is the organism\'s', () => {
    expect(placeKeyOf('organism.o1.w.ws1.shared.notes.a.latest')).toEqual({ organismId: 'o1', ws: 'ws1', rel: 'shared.notes.a.latest' });
    expect(placeKeyOf('organism.o1.w.ws1.meta.manifest')).toEqual({ organismId: 'o1', ws: 'ws1', rel: 'meta.manifest' });
    expect(placeKeyOf('organism.o1.meta.workspaces')).toEqual({ organismId: 'o1', ws: null, rel: 'meta.workspaces' });
    expect(placeKeyOf('organism.o1.shared.decisions.d1')).toEqual({ organismId: 'o1', ws: null, rel: 'shared.decisions.d1' });
  });
  it('a key that names its account, and every key outside an organism, is the person\'s own', () => {
    expect(placeKeyOf('organism.o1.member.alice.notes')).toBeNull();
    expect(placeKeyOf('organism.o1.w.ws1.access.request.alice')).toBeNull();
    expect(placeKeyOf('notes.private-thought')).toBeNull();
    expect(placeKeyOf('organisms.list')).toBeNull();
  });
});

describe('scrubIdentities', () => {
  const who = { name: 'alice', ghii: 'alice@n1', identities: ['alice@n1', 'claude#alice@n1'] };
  it('replaces a full identity anywhere and the bare name only in a field for a name', () => {
    const out = scrubIdentities({
      author: 'alice', title: 'alice', by: 'claude#alice@n1', reviewers: ['bob@n1', 'alice@n1'], nested: { createdBy: 'alice', note: 'alice' },
      markdown: 'Written by alice, see alice@n1.',
    }, who, 'erased:x') as Record<string, unknown>;
    expect(out).toEqual({
      author: 'erased:x', title: 'alice', by: 'erased:x', reviewers: ['bob@n1', 'erased:x'], nested: { createdBy: 'erased:x', note: 'alice' },
      markdown: 'Written by alice, see alice@n1.',
    });
  });
  it('leaves the address of an embedded file pointing at nobody', () => {
    const out = scrubIdentities({ markdown: '![boat](/v1/pub/alice%40n1/img/boat.png) and ![b](/v1/pub/alice@n1/b.png)' }, who, 'erased:x') as { markdown: string };
    expect(out.markdown).toBe('![boat](/v1/pub/erased%3Ax/img/boat.png) and ![b](/v1/pub/erased%3Ax/b.png)');
  });
});
