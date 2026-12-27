/**
 * @file test/unit/agent-and-group-lists-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two changes of an organism's agent list, or of a sharing group's member list, at the same
 *   moment both stay (security review portion 58, coherence C3). Each writer wrote the whole list from the
 *   organism or the group it had read earlier. So an attach put back the agents of a person who had left
 *   meanwhile, a departure dropped the agent another member had attached meanwhile, and a member added to
 *   a group brought an erased person back on it, whose name the next account of that name reads with.
 *
 *   Every writer now changes the stored row in one step (changeOrganismAgents, changeSharingGroupMembers).
 *   Beside each race stands the ordinary use: who may attach and detach, and the answers with their codes.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-and-group-lists-same-moment.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — Two members added at the same moment are expected in either order; the fixed order failed
 *     now and then on PostgreSQL.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { holdFirst, now, NODE, people, settledOrWaiting, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import type { OrganismRecord, SharingGroupMember } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { attachOrganismAgent, detachOrganismAgent } from '../../src/services/organism-agents/attach.js';
import { leaveOrganism } from '../../src/services/organism/lifecycle.js';
import { removeOrganismMember } from '../../src/services/organism/member-remove.js';
import { runAutomationRecipesForWrite } from '../../src/services/ecosystem/automation.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { Scheduler } from '../../src/services/scheduler.js';
import {
  addSharingGroupMember, createSharingGroup, removeSharingGroupMember, setSharingGroupMemberPermissions,
} from '../../src/services/sharing-groups/sharing-group-members.js';

requirePostgresWhenAsked('agent-and-group-lists-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;

/** An organism of alice where the named accounts are members, with these agents on its list. */
async function organism(s: TestStorage, alice: string, members: string[], agentGaiis: string[]): Promise<OrganismRecord> {
  const id = `org-${randomUUID().slice(0, 8)}`;
  await s.createOrganism({
    id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice], admins: [],
    members: [alice, ...members], agentGaiis, boardId: `b-${id}`, joinPolicy: 'open', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord);
  for (const m of [alice, ...members]) {
    await s.createMembership({ id: `m-${randomUUID()}`, organismId: id, ghii: m, role: m === alice ? 'creator' : 'member', status: 'active', joinedAt: now() });
  }
  return (await s.getOrganism(id))!;
}

async function agent(s: TestStorage, name: string, owner: string): Promise<string> {
  const gaii = `${name}#${owner}@${NODE}`;
  await s.createAgent({
    name, owner, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: now(), lastSeen: now(),
  } as never);
  return gaii;
}

const attach = (s: TestStorage, organismId: string, callerOwner: string, agentGaii: string) =>
  attachOrganismAgent(s, config, { organismId, callerOwner, mayActAsPerson: true, agentGaii });
const agentsOf = async (s: TestStorage, id: string) => (await s.getOrganism(id))!.agentGaiis;
/** Two pairs of accounts: alice with her agents star and scout, and bob, carol, dave with one agent each. */
async function company(s: TestStorage): Promise<People & { carol: string; dave: string; bobAgent: string; carolAgent: string; daveAgent: string }> {
  const p = await people(s);
  const q = await people(s);
  return {
    ...p, carol: q.alice, dave: q.bob,
    bobAgent: await agent(s, 'helper', p.bob), carolAgent: await agent(s, 'helper', q.alice), daveAgent: await agent(s, 'helper', q.bob),
  };
}

describe.each(names)('the agent list of an organism: %s', which => {
  let s: TestStorage;
  let p: Awaited<ReturnType<typeof company>>;
  beforeEach(async () => { setThisNodeId(NODE); s = storageOf(which); p = await company(s); });

  it('storage: changes at once all land, one account\'s agents go together, and no organism is null', async () => {
    const org = await organism(s, p.alice, [p.bob], [p.bobAgent, p.star]);
    const [, , gone] = await Promise.all([
      s.changeOrganismAgents(org.id, { add: p.carolAgent }),
      s.changeOrganismAgents(org.id, { remove: p.star }),
      s.changeOrganismAgents(org.id, { removeOfOwner: p.bob }),
    ]);
    expect(gone!.removed).toEqual([p.bobAgent]);
    expect(await agentsOf(s, org.id)).toEqual([p.carolAgent]);
    // An agent that is there already keeps its place, and a change that changes nothing leaves the row's time.
    const before = (await s.getOrganism(org.id))!.updatedAt;
    expect((await s.changeOrganismAgents(org.id, { add: p.carolAgent, removeOfOwner: p.bob }))).toEqual({ agentGaiis: [p.carolAgent], removed: [] });
    expect((await s.getOrganism(org.id))!.updatedAt).toBe(before);
    expect(await s.changeOrganismAgents('no-such-organism', { add: p.star })).toBeNull();
  });

  it('an agent attached from a list read before a member was removed does not bring that member\'s agent back', async () => {
    const org = await organism(s, p.alice, [p.bob, p.dave], [p.bobAgent]);
    const held = holdFirst(s, 'getMembership', 'after', a => a[1] === p.dave); // the attach has read the list
    const attaching = attach(s, org.id, p.dave, p.daveAgent);
    await held.began;
    await removeOrganismMember(s, config, { organism: org, callerOwner: p.alice, targetRaw: p.bob });
    held.release();
    await attaching;
    held.restore();
    expect(await agentsOf(s, org.id)).toEqual([p.daveAgent]);
  });

  it('an agent another member attaches while a member leaves stays on the list', async () => {
    const org = await organism(s, p.alice, [p.bob, p.dave], [p.bobAgent]);
    const held = holdFirst(s, 'deleteMembership'); // the leaver's workspace content has moved
    const leaving = leaveOrganism({ storage: s, config }, org, p.bob);
    await held.began;
    await attach(s, org.id, p.dave, p.daveAgent);
    held.release();
    expect((await leaving).ok).toBe(true);
    held.restore();
    expect(await agentsOf(s, org.id)).toEqual([p.daveAgent]);
  });

  it('an agent the leaver attaches while they leave goes with them', async () => {
    const org = await organism(s, p.alice, [p.bob], []);
    const held = holdFirst(s, 'deleteMembership');
    const leaving = leaveOrganism({ storage: s, config }, org, p.bob);
    await held.began;
    await attach(s, org.id, p.bob, p.bobAgent);
    held.release();
    expect((await leaving).ok).toBe(true);
    held.restore();
    expect(await agentsOf(s, org.id)).toEqual([]);
  });

  it('an attach that ends after its agent\'s owner has left is refused, and the agent is not listed', async () => {
    const org = await organism(s, p.alice, [p.bob], [p.star]);
    const held = holdFirst(s, 'getMembership', 'after', a => a[1] === p.bob); // the attach has read the membership
    const attaching = attach(s, org.id, p.bob, p.bobAgent).then(() => 'attached', (e: { code?: string }) => e.code);
    await held.began;
    expect((await leaveOrganism({ storage: s, config }, org, p.bob)).ok).toBe(true);
    held.release();
    expect(await attaching).toBe('NOT_MEMBER');
    held.restore();
    expect(await agentsOf(s, org.id)).toEqual([p.star]);
  });

  it('an automation recipe\'s attach keeps a list changed meanwhile', async () => {
    provideNodeService('scheduler', new Scheduler(config, s));
    const org = await organism(s, p.alice, [p.bob], [p.bobAgent]);
    await s.upsertAutomationRecipe({
      id: randomUUID(), owner: p.alice, app: 'desk', trigger: { kind: 'data-published', keyGlob: 'desk.*' }, agents: ['star'], organism: org.id,
      email: false, requireApproval: false, enabled: true, createdAt: now(), updatedAt: now(),
    });
    const held = holdFirst(s, 'getOrganism', 'after', a => a[0] === org.id);
    const desk = `eco:desk#${p.aliceGhii}`;
    const running = runAutomationRecipesForWrite(s, config, desk, 'desk.stats', desk);
    await held.began;
    await removeOrganismMember(s, config, { organism: org, callerOwner: p.alice, targetRaw: p.bob });
    held.release();
    await running;
    held.restore();
    expect(await agentsOf(s, org.id)).toEqual([p.star]);
  });

  it('who attaches and who detaches, with the answers, are as they were', async () => {
    const org = await organism(s, p.alice, [p.bob], []);
    const code = (work: Promise<unknown>) => work.then(() => 'ok', (e: { code?: string }) => e.code);
    expect(await attach(s, org.id, p.bob, p.bobAgent)).toEqual({ attached: p.bobAgent });
    expect(await code(attach(s, org.id, p.bob, p.bobAgent))).toBe('ALREADY_ATTACHED');
    expect(await code(attach(s, org.id, p.bob, p.star)), 'another person\'s agent').toBe('ACCESS_DENIED');
    expect(await code(attach(s, org.id, p.carol, p.carolAgent)), 'not a member').toBe('NOT_MEMBER');
    expect(await code(attach(s, org.id, p.alice, `gone#${p.aliceGhii}`)), 'no such agent').toBe('NOT_FOUND');
    expect(await attach(s, org.id, p.alice, p.star), 'the owner\'s own agent').toEqual({ attached: p.star });
    expect(await agentsOf(s, org.id)).toEqual([p.bobAgent, p.star]);
    expect(await code(detachOrganismAgent(s, { organismId: org.id, callerOwner: p.bob, agentGaii: p.star }))).toBe('ACCESS_DENIED');
    expect(await detachOrganismAgent(s, { organismId: org.id, callerOwner: p.alice, agentGaii: p.bobAgent })).toEqual({ detached: p.bobAgent });
    expect(await code(detachOrganismAgent(s, { organismId: org.id, callerOwner: p.alice, agentGaii: p.bobAgent }))).toBe('NOT_FOUND');
    expect(await agentsOf(s, org.id)).toEqual([p.star]);
  });
});

describe.each(names)('the member list of a sharing group: %s', which => {
  let s: TestStorage;
  let p: Awaited<ReturnType<typeof company>>;
  const deps = () => ({ storage: s, config });
  const person = (ghii: string) => ({ identifier: ghii, identifier_type: 'ghii' });
  const group = async (members: string[]): Promise<string> => {
    const out = await createSharingGroup(deps(), p.aliceGhii, { name: 'Readers', members: members.map(person) });
    if (!out.ok) throw new Error(out.message);
    return out.group.id;
  };
  const membersOf = async (id: string) => (await s.getSharingGroup(id))!.members.map(m => m.identifier);
  const erase = (name: string) => eraseOwner(s, NODE, name, config);
  beforeEach(async () => { setThisNodeId(NODE); s = storageOf(which); p = await company(s); });

  it('storage: changes at once all land, and a change that answers null writes nothing', async () => {
    const id = await group([p.bobGhii]);
    const member = (identifier: string): SharingGroupMember => ({ identifier, identifierType: 'ghii', permissions: { read: true, write: false }, addedAt: now(), addedBy: p.aliceGhii } as SharingGroupMember);
    const [added] = await Promise.all([
      s.changeSharingGroupMembers(id, list => [...list, member('carol@far')]),
      s.changeSharingGroupMembers(id, list => list.filter(m => m.identifier !== p.bobGhii)),
      s.changeSharingGroupMembers(id, list => [...list, member('dave@far')]),
    ]);
    expect(added!.id).toBe(id);
    // The two additions run at the same moment, so either can be first on the list.
    const both = await membersOf(id);
    expect([...both].sort()).toEqual(['carol@far', 'dave@far']);
    expect(await s.changeSharingGroupMembers(id, () => null)).toBeNull();
    expect(await membersOf(id)).toEqual(both);
    expect(await s.changeSharingGroupMembers('no-such-group', list => list)).toBeNull();
  });

  it.each([
    ['a member added', (id: string) => addSharingGroupMember(deps(), p.aliceGhii, id, person(`${p.dave}@${NODE}`)), true],
    ['a member\'s new permissions', (id: string) => setSharingGroupMemberPermissions(deps(), p.aliceGhii, id, `${p.carol}@${NODE}`, { permissions: { read: true, write: true } }), false],
    ['a member removed', (id: string) => removeSharingGroupMember(deps(), p.aliceGhii, id, `scout#${p.aliceGhii}`), false],
  ])('%s from a list read before a member\'s account was erased does not bring that member back', async (_what, change, adds) => {
    const id = await group([p.bobGhii, `${p.carol}@${NODE}`, `scout#${p.aliceGhii}`]);
    const held = holdFirst(s, 'getSharingGroup', 'after', a => a[0] === id);
    const changing = change(id);
    await held.began;
    await erase(p.bob);
    held.release();
    expect((await changing).ok).toBe(true);
    held.restore();
    const left = await membersOf(id);
    expect(left).not.toContain(p.bobGhii);
    expect(left).toContain(`${p.carol}@${NODE}`);
    expect(left.includes(`${p.dave}@${NODE}`)).toBe(adds);
  }, 60_000);

  it('a group renamed while a member\'s account is erased does not bring that member back', async () => {
    const id = await group([p.bobGhii, `${p.carol}@${NODE}`]);
    const held = holdFirst(s, 'getSharingGroup', 'after', a => a[0] === id);
    const renaming = s.updateSharingGroup(id, { name: 'Friends' });
    await settledOrWaiting(renaming);
    await erase(p.bob);
    held.release();
    expect((await renaming)!.name).toBe('Friends');
    held.restore();
    const after = (await s.getSharingGroup(id))!;
    expect(after.name).toBe('Friends');
    expect(after.members.map(m => m.identifier)).toEqual([`${p.carol}@${NODE}`]);
  }, 60_000);

  it('adding, changing and removing a member answer as they did', async () => {
    const id = await group([p.bobGhii]);
    const carol = `${p.carol}@${NODE}`;
    const added = await addSharingGroupMember(deps(), p.aliceGhii, id, { ...person(p.carol), permissions: { read: true, write: true } });
    expect(added).toMatchObject({ ok: true, member: { identifier: carol, permissions: { read: true, write: true }, addedBy: p.aliceGhii }, group: { id } });
    expect(await addSharingGroupMember(deps(), p.aliceGhii, id, person(p.carol))).toMatchObject({ ok: false, status: 409, code: 'DUPLICATE' });
    expect(await addSharingGroupMember(deps(), p.bobGhii, id, person(p.dave))).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
    const changed = await setSharingGroupMemberPermissions(deps(), p.aliceGhii, id, carol, { permissions: { read: true, write: false } });
    expect(changed.ok && changed.group.members.find(m => m.identifier === carol)!.permissions).toMatchObject({ read: true, write: false });
    expect(await setSharingGroupMemberPermissions(deps(), p.aliceGhii, id, 'nobody@far', { permissions: { read: true, write: false } })).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await removeSharingGroupMember(deps(), p.aliceGhii, id, carol)).toMatchObject({ ok: true, identifier: carol });
    expect(await removeSharingGroupMember(deps(), p.aliceGhii, id, carol)).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await membersOf(id)).toEqual([p.bobGhii]);
  });
});
