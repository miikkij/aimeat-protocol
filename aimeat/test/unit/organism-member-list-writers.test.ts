/**
 * @file test/unit/organism-member-list-writers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two membership changes of one organism on different code paths at the same moment both
 *   stay, on both backends. Each writer of the organism's member list used to write the whole list
 *   from the organism it had read earlier, so the later write put back the list it had read: a member
 *   removed meanwhile came back, or a member who joined meanwhile was dropped. Since 2026-12-14 every
 *   writer changes the list one name at a time in storage (addOrganismMemberName,
 *   removeOrganismMemberName), and the owner list the same way (addOrganismOwnerName,
 *   removeOrganismOwnerName, whose condition keeps the last owner).
 *
 *   The pairs, each from a read taken before the other change landed:
 *     - an accepted named invitation and a member removal (services/invitations.ts, member-remove.ts);
 *     - a leave and a single sign-on join (services/organism/lifecycle.ts, services/sso/membership.ts);
 *     - a single sign-on join that read the organism before a leave finished;
 *     - a new owner and a member removal (services/organism/ownership.ts);
 *     - an owner added while an account is erased (services/owner/internal/erasure-organisms.ts);
 *     - two owner removals at once, of which one must be refused as the last owner;
 *     - two new owners at once.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/organism-member-list-writers.test.ts
 * @version-history
 *   2026-12-25 — ensureSsoMembership is called with the config it takes now; no assertion changed.
 *   2026-12-24 — The erasure's read of the organism is found in its new file, erasure-organisms.ts.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-14 — Initial: one storage method adds or removes one member, and every writer uses it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord, SsoConnectionRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { acceptNameInvitation } from '../../src/services/invitations.js';
import { removeOrganismMember } from '../../src/services/organism/member-remove.js';
import { leaveOrganism } from '../../src/services/organism/lifecycle.js';
import { ensureSsoMembership } from '../../src/services/sso/membership.js';
import { addOrganismOwner, removeOrganismOwner } from '../../src/services/organism/ownership.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

requirePostgresWhenAsked('organism-member-list-writers');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
/** Per provider, the organisms and accounts this run made, removed at the end. */
const made = new Map<string, { orgs: string[]; owners: string[] }>();
beforeAll(async () => {
  for (const name of names) {
    providers.set(name, await createStorage({
      provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
    }) as TestStorage);
    made.set(name, { orgs: [], owners: [] });
  }
}, 60_000);
afterAll(async () => {
  for (const [name, s] of providers) {
    const m = made.get(name)!;
    for (const id of m.orgs) await s.deleteOrganism(id).catch(() => false);
    for (const o of m.owners) await s.deleteOwner(o).catch(() => false);
    await s.close();
  }
});

const NODE = 'member-writers-node';
const config = { nodeId: NODE } as AimeatConfig;
const now = () => new Date().toISOString();

/** An organism held by alice with carol as a member, and the account names of the run. */
async function setup(provider: string) {
  const s = providers.get(provider)!;
  const tag = randomUUID().slice(0, 8);
  const org = `org-${tag}`;
  const [alice, carol, bob, dave] = ['alice', 'carol', 'bob', 'dave'].map(n => `${n}-${tag}`);
  for (const o of [alice, carol, bob, dave]) {
    await s.createOwner({ name: o, displayName: o, publicKey: 'pk', roles: ['owner'], createdAt: now() } as never);
    made.get(provider)!.owners.push(o);
  }
  await s.createOrganism({
    id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice], admins: [],
    members: [alice, carol], agentGaiis: [], boardId: `b-${tag}`, joinPolicy: 'open', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord);
  made.get(provider)!.orgs.push(org);
  await s.createMembership({ id: `ma-${tag}`, organismId: org, ghii: alice, role: 'creator', status: 'active', joinedAt: now() });
  await s.createMembership({ id: `mc-${tag}`, organismId: org, ghii: carol, role: 'member', status: 'active', joinedAt: now() });
  return { s, org, alice, carol, bob, dave, tag };
}

const membersOf = async (s: Storage, org: string) => (await s.getOrganism(org))!.members;

describe.each(names)('%s: two member list writers at the same moment', provider => {
  it('an invitation accepted from a read taken before a removal does not bring the removed member back', async () => {
    const { s, org, alice, carol, bob, tag } = await setup(provider);
    const invite = await s.createMembership({ id: `mb-${tag}`, organismId: org, ghii: bob, role: 'member', status: 'invited', invitedBy: alice, joinedAt: now() });
    const read = (await s.getOrganism(org))!;
    await removeOrganismMember(s, config, { organism: read, callerOwner: alice, targetRaw: carol });
    await acceptNameInvitation(s, config, { organism: read, membership: invite });
    const members = await membersOf(s, org);
    expect(members).toContain(bob);
    expect(members).not.toContain(carol);
    expect(await s.getMembership(org, carol)).toBeNull();
  });

  it('a leave from a read taken before a single sign-on join keeps the new member', async () => {
    const { s, org, carol, dave, tag } = await setup(provider);
    const read = (await s.getOrganism(org))!;
    await ensureSsoMembership(s, { id: `sso-${tag}`, organismId: org } as SsoConnectionRecord, dave, config);
    const out = await leaveOrganism({ storage: s, config }, read, carol);
    expect(out.ok).toBe(true);
    const members = await membersOf(s, org);
    expect(members).toContain(dave);
    expect(members).not.toContain(carol);
  });

  it('a single sign-on join that read the organism before a leave finished does not bring the leaver back', async () => {
    const { s, org, carol, dave, tag } = await setup(provider);
    // The join's own read of the organism, then the leave runs to its end before the join goes on.
    let left = false;
    const racing: Storage = new Proxy(s, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (prop === 'getOrganism') {
          return async (...args: unknown[]) => {
            const r = await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
            if (!left) {
              left = true;
              const organism = (await target.getOrganism(org))!;
              const out = await leaveOrganism({ storage: target, config }, organism, carol);
              expect(out.ok).toBe(true);
            }
            return r;
          };
        }
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;
    await ensureSsoMembership(racing, { id: `sso-${tag}`, organismId: org } as SsoConnectionRecord, dave, config);
    expect(left).toBe(true);
    const members = await membersOf(s, org);
    expect(members).toContain(dave);
    expect(members).not.toContain(carol);
  });

  it('a new owner from a read taken before a removal does not bring the removed member back', async () => {
    const { s, org, alice, carol, bob, tag } = await setup(provider);
    await s.createMembership({ id: `mb-${tag}`, organismId: org, ghii: bob, role: 'member', status: 'active', joinedAt: now() });
    await s.addOrganismMemberName(org, bob);
    const read = (await s.getOrganism(org))!;
    await removeOrganismMember(s, config, { organism: read, callerOwner: alice, targetRaw: carol });
    const out = await addOrganismOwner(s, config, read, bob);
    expect(out.ok).toBe(true);
    const after = (await s.getOrganism(org))!;
    expect(after.owners).toEqual([alice, bob]);
    expect(after.members).toContain(bob);
    expect(after.members).not.toContain(carol);
    expect(after.admins).not.toContain(bob);
  });

  it('an owner added while an account is erased stays an owner', async () => {
    const { s, org, alice, carol, bob, tag } = await setup(provider);
    for (const o of [alice, carol]) {
      await s.createGHII({ ghii: `${o}@${NODE}`, username: o, nodeId: NODE, ownerName: o, displayName: o,
        verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as never);
    }
    await s.addOrganismOwnerName(org, carol);
    await s.createMembership({ id: `mb-${tag}`, organismId: org, ghii: bob, role: 'member', status: 'active', joinedAt: now() });
    await s.addOrganismMemberName(org, bob);
    // The read the erasure takes the account off the organism from (its one getOrganism call, in
    // services/owner/internal/erasure-organisms.ts; other steps read the organism too), then bob becomes an owner before
    // the erasure writes.
    let added = false;
    const racing: Storage = new Proxy(s, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (prop === 'getOrganism') {
          return async (...args: unknown[]) => {
            const fromErasure = /owner[\\/]internal[\\/]erasure-organisms\.ts/.test((new Error().stack ?? '').split('\n').slice(2, 3).join(''));
            const r = await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
            if (!added && fromErasure && args[0] === org) {
              added = true;
              const out = await addOrganismOwner(target, config, (await target.getOrganism(org))!, bob);
              expect(out.ok).toBe(true);
            }
            return r;
          };
        }
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;
    await eraseOwner(racing, NODE, carol, config);
    made.get(provider)!.owners.splice(made.get(provider)!.owners.indexOf(carol), 1);
    expect(added).toBe(true);
    const after = (await s.getOrganism(org))!;
    expect(after.owners).toEqual([alice, bob]);
    expect(after.members).toContain(bob);
    expect(after.members).not.toContain(carol);
  });

  it('two owner removals at once leave the organism one owner', async () => {
    const { s, org, alice, bob, tag } = await setup(provider);
    await s.createMembership({ id: `mb-${tag}`, organismId: org, ghii: bob, role: 'creator', status: 'active', joinedAt: now() });
    await s.addOrganismOwnerName(org, bob);
    const read = (await s.getOrganism(org))!;
    const [a, b] = await Promise.all([removeOrganismOwner(s, config, read, alice), removeOrganismOwner(s, config, read, bob)]);
    const refused = [a, b].filter(o => !o.ok);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ code: 'LAST_OWNER' });
    const kept = a.ok ? bob : alice;
    const after = (await s.getOrganism(org))!;
    expect(after.owners).toEqual([kept]);
    expect(after.creatorGhii).toBe(kept);
    expect(after.admins).toEqual([kept === alice ? bob : alice]);
    expect((await s.getMembership(org, kept))?.role).toBe('creator');
  });

  it('two new owners at once both stay', async () => {
    const { s, org, bob, dave, tag } = await setup(provider);
    for (const [i, m] of [bob, dave].entries()) {
      await s.createMembership({ id: `mo${i}-${tag}`, organismId: org, ghii: m, role: 'member', status: 'active', joinedAt: now() });
      await s.addOrganismMemberName(org, m);
    }
    const read = (await s.getOrganism(org))!;
    const outs = await Promise.all([addOrganismOwner(s, config, read, bob), addOrganismOwner(s, config, read, dave)]);
    expect(outs.every(o => o.ok)).toBe(true);
    const after = (await s.getOrganism(org))!;
    expect([...after.owners].sort()).toEqual([...read.owners, bob, dave].sort());
    expect(after.members).toEqual(expect.arrayContaining([bob, dave]));
  });
});
