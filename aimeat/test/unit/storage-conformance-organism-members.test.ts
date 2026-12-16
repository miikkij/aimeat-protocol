/**
 * @file test/unit/storage-conformance-organism-members.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description addOrganismMemberName and removeOrganismMemberName give the same answer on both
 *   storage providers: one name onto or off an organism's member list (and its admins list), the
 *   organism after the change, nothing changed for a name already there or not there, and null for
 *   an organism that does not exist. Many changes at once all land. addOrganismOwnerName and
 *   removeOrganismOwnerName do the same for the owner list, and of two removals at once that would
 *   together leave no owner, one changes nothing.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure).
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-organism-members.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-14 — Initial: one storage method adds or removes one member, and every writer uses it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('storage-conformance-organism-members');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
const madeOrgs = new Map<string, string[]>();
beforeAll(async () => {
  for (const name of names) {
    providers.set(name, await createStorage({
      provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
    }) as TestStorage);
    madeOrgs.set(name, []);
  }
}, 60_000);
afterAll(async () => {
  for (const [name, s] of providers) {
    for (const id of madeOrgs.get(name)!) await s.deleteOrganism(id).catch(() => false);
    await s.close();
  }
});

const OLD = '2026-01-01T00:00:00.000Z';

async function makeOrganism(provider: string, members: string[], admins: string[]): Promise<string> {
  const s = providers.get(provider)!;
  const id = `org-${randomUUID().slice(0, 8)}`;
  await s.createOrganism({
    id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins,
    members, agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'open', maxMembers: 50, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: OLD, updatedAt: OLD,
  } as OrganismRecord);
  madeOrgs.get(provider)!.push(id);
  return id;
}

describe.each(names)('%s: one member name onto or off an organism', provider => {
  it('adds a name at the end of the member list, and with admin onto the admins list too', async () => {
    const s = providers.get(provider)!;
    const id = await makeOrganism(provider, ['alice', 'carol'], ['carol']);
    const out = await s.addOrganismMemberName(id, 'bob');
    expect(out?.members).toEqual(['alice', 'carol', 'bob']);
    expect(out?.admins).toEqual(['carol']);
    expect(out?.updatedAt).not.toBe(OLD);
    const admin = await s.addOrganismMemberName(id, 'dave', { admin: true });
    expect(admin?.members).toEqual(['alice', 'carol', 'bob', 'dave']);
    expect(admin?.admins).toEqual(['carol', 'dave']);
    const read = await s.getOrganism(id);
    expect(read?.members).toEqual(['alice', 'carol', 'bob', 'dave']);
    expect(read?.admins).toEqual(['carol', 'dave']);
  });

  it('a name already on the lists changes nothing, and admin adds only the missing admin seat', async () => {
    const s = providers.get(provider)!;
    const id = await makeOrganism(provider, ['alice', 'carol'], []);
    const same = await s.addOrganismMemberName(id, 'carol');
    expect(same?.members).toEqual(['alice', 'carol']);
    expect(same?.updatedAt).toBe(OLD);
    const seat = await s.addOrganismMemberName(id, 'carol', { admin: true });
    expect(seat?.members).toEqual(['alice', 'carol']);
    expect(seat?.admins).toEqual(['carol']);
  });

  it('removes a name from both lists, and a name on neither changes nothing', async () => {
    const s = providers.get(provider)!;
    const id = await makeOrganism(provider, ['alice', 'carol', 'bob'], ['carol']);
    const none = await s.removeOrganismMemberName(id, 'erin');
    expect(none?.members).toEqual(['alice', 'carol', 'bob']);
    expect(none?.admins).toEqual(['carol']);
    expect(none?.updatedAt).toBe(OLD);
    const out = await s.removeOrganismMemberName(id, 'carol');
    expect(out?.members).toEqual(['alice', 'bob']);
    expect(out?.admins).toEqual([]);
    expect(out?.updatedAt).not.toBe(OLD);
    expect((await s.getOrganism(id))?.members).toEqual(['alice', 'bob']);
  });

  it('answers null for an organism that does not exist', async () => {
    const s = providers.get(provider)!;
    expect(await s.addOrganismMemberName(`missing-${randomUUID()}`, 'bob')).toBeNull();
    expect(await s.removeOrganismMemberName(`missing-${randomUUID()}`, 'bob')).toBeNull();
  });

  it('adds an owner, seated as a member and off the admins list, and an existing owner changes nothing', async () => {
    const s = providers.get(provider)!;
    const id = await makeOrganism(provider, ['alice', 'carol'], ['carol']);
    const out = await s.addOrganismOwnerName(id, 'carol');
    expect(out?.owners).toEqual(['alice', 'carol']);
    expect(out?.creatorGhii).toBe('alice');
    expect(out?.members).toEqual(['alice', 'carol']);
    expect(out?.admins).toEqual([]);
    expect(out?.updatedAt).not.toBe(OLD);
    const outsider = await s.addOrganismOwnerName(id, 'erin');
    expect(outsider?.members).toEqual(['alice', 'carol', 'erin']);
    const nobody = await s.addOrganismOwnerName(id, 'erased:x', { member: false });
    expect(nobody?.owners).toEqual(['alice', 'carol', 'erin', 'erased:x']);
    expect(nobody?.members).toEqual(['alice', 'carol', 'erin']);
    const same = (await s.addOrganismOwnerName(id, 'alice'))!;
    expect(same.owners).toEqual(['alice', 'carol', 'erin', 'erased:x']);
    expect(same.updatedAt).toBe(nobody?.updatedAt);
  });

  it('removes an owner while another remains, follows the mirror, and keeps the last owner', async () => {
    const s = providers.get(provider)!;
    const id = await makeOrganism(provider, ['alice', 'bob'], []);
    await s.addOrganismOwnerName(id, 'bob');
    const out = await s.removeOrganismOwnerName(id, 'alice', { keepAsAdmin: true });
    expect(out?.owners).toEqual(['bob']);
    expect(out?.creatorGhii).toBe('bob');
    expect(out?.admins).toEqual(['alice']);
    const last = await s.removeOrganismOwnerName(id, 'bob', { keepAsAdmin: true });
    expect(last?.owners).toEqual(['bob']);
    expect(last?.admins).toEqual(['alice']);
    const stranger = await s.removeOrganismOwnerName(id, 'erin');
    expect(stranger?.owners).toEqual(['bob']);
    expect(await s.addOrganismOwnerName(`missing-${randomUUID()}`, 'bob')).toBeNull();
    expect(await s.removeOrganismOwnerName(`missing-${randomUUID()}`, 'bob')).toBeNull();
  });

  it('of two owner removals at once that would leave no owner, one is refused', async () => {
    const s = providers.get(provider)!;
    const id = await makeOrganism(provider, ['alice', 'bob'], []);
    await s.addOrganismOwnerName(id, 'bob');
    await Promise.all([s.removeOrganismOwnerName(id, 'alice'), s.removeOrganismOwnerName(id, 'bob')]);
    const read = (await s.getOrganism(id))!;
    expect(read.owners).toHaveLength(1);
    expect(read.creatorGhii).toBe(read.owners[0]);
  });

  it('many changes at once all land', async () => {
    const s = providers.get(provider)!;
    const id = await makeOrganism(provider, ['alice', 'gone-0', 'gone-1', 'gone-2'], ['gone-1']);
    const joiners = Array.from({ length: 12 }, (_, i) => `new-${i}`);
    await Promise.all([
      ...joiners.map(n => s.addOrganismMemberName(id, n)),
      ...['gone-0', 'gone-1', 'gone-2'].map(n => s.removeOrganismMemberName(id, n)),
    ]);
    const read = (await s.getOrganism(id))!;
    expect([...read.members].sort()).toEqual(['alice', ...joiners].sort());
    expect(read.admins).toEqual([]);
  });
});
