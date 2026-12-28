/**
 * @file test/unit/direct-add-is-no-acceptance.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two members of an organism that nobody joins on their own write to each other without a
 *   message request. While the message limits are on for the sender, a membership the sender made by a
 *   direct add does not count: the person was never asked. An accepted invitation, an approved join
 *   request, an add by somebody else and a membership from before the mark count as they did.
 * @usage pnpm exec vitest run test/unit/direct-add-is-no-acceptance.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/direct-add-is-no-acceptance.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, D-1). Red on the source before the fix: the
 *     first message to a person added directly was in the inbox, took no place of the day's new people, and
 *     a group conversation took the person in at once.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { OrganismRecord } from '../../src/storage/interface.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { broadcastFromPrincipal } from '../../src/services/message/broadcast.js';
import { startGroupConversation, changeGroupMembers } from '../../src/services/conversation/group-manage.js';
import { acceptNameInvitation, addOrganismMember, createNameInvitation } from '../../src/services/invitations.js';
import { joinByInvitation } from '../../src/services/organism/join-by-invitation.js';
import { fileJoinRequest, reviewJoinRequest } from '../../src/services/organism-join-requests/requests.js';
import type { DeliveryCtx } from '../../src/services/message-delivery/delivery.js';

requirePostgresWhenAsked('direct-add-is-no-acceptance');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const LIMITS_ON: Partial<AimeatConfig> = { messagesOneUntilAccepted: true, messagesNewPeoplePerDay: 1, messagesNewAccountPeoplePerDay: 0 };
const LIMITS_OFF: Partial<AimeatConfig> = { messagesOneUntilAccepted: false, messagesNewPeoplePerDay: 0, messagesNewAccountPeoplePerDay: 0 };
const ctxOf = (s: TestStorage, limits: Partial<AimeatConfig> = LIMITS_ON): DeliveryCtx =>
  ({ config: { ...loadConfig().config, nodeId: NODE, ...limits }, storage: s, peers: new Map() }) as unknown as DeliveryCtx;

interface Person { name: string; ghii: string }
async function person(s: TestStorage, base: string, roles: string[] = ['owner']): Promise<Person> {
  const name = `${base}${randomUUID().slice(0, 8)}`;
  const ghii = `${name}@${NODE}`;
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at } as never);
  await s.createGHII({ ghii, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return { name, ghii };
}

/** An invite-only organism of `creator`. */
async function organism(s: TestStorage, creator: Person, joinPolicy = 'invite_only'): Promise<OrganismRecord> {
  const id = randomUUID();
  await s.createOrganism({
    id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: creator.name, createdBy: creator.name, owners: [creator.name],
    admins: [], members: [creator.name], agentGaiis: [], boardId: randomUUID(), joinPolicy, maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
  } as never);
  await s.createMembership({ id: randomUUID(), organismId: id, ghii: creator.name, role: 'creator', status: 'active', joinedAt: now() });
  return (await s.getOrganism(id))!;
}

const add = (s: TestStorage, org: OrganismRecord, by: Person, who: Person, more: { sendLimit?: 'exempt'; role?: string } = {}) =>
  addOrganismMember(s, ctxOf(s).config, { organism: org, inviterGhii: by.name, inviteeRaw: who.name, ...more } as never);
const write = (s: TestStorage, from: string, to: Person, limits?: Partial<AimeatConfig>, more: Record<string, unknown> = {}) =>
  sendDirectMessage(ctxOf(s, limits), { senderGhii: from, recipientGhii: to.ghii, body: 'Hello', ...more });
const REQUEST = { ok: true, awaitingApproval: true };
const INBOX = { ok: true, awaitingApproval: false };

/** alice, bob and an invite-only organism of alice's. */
async function setup(s: TestStorage) {
  const [alice, bob, carol] = [await person(s, 'alice'), await person(s, 'bob'), await person(s, 'carol')];
  return { alice, bob, carol, org: await organism(s, alice) };
}

describe.each(names)('a person the sender added directly, with the message limits on (%s)', name => {
  it('gets the first message as a request, and the next one waits for the answer', async () => {
    const s = storageOf(name);
    const { alice, bob, org } = await setup(s);
    await add(s, org, alice, bob);
    expect(await write(s, alice.ghii, bob)).toMatchObject(REQUEST);
    expect((await s.getContact(bob.ghii, alice.ghii))?.state).toBe('pending');
    expect(await write(s, alice.ghii, bob)).toMatchObject({ ok: false, code: 'AWAITING_ACCEPTANCE' });

    await s.setContactState(bob.ghii, alice.ghii, 'accepted');
    expect(await write(s, alice.ghii, bob)).toMatchObject(INBOX);
  });

  it('takes a place of the day\'s new people, in a message and in a broadcast', async () => {
    const s = storageOf(name);
    const { alice, bob, carol, org } = await setup(s);
    const dave = await person(s, 'dave');
    for (const who of [bob, carol, dave]) await add(s, org, alice, who);
    const all = await broadcastFromPrincipal(ctxOf(s), {
      senderGhii: alice.ghii, isOperator: false, mode: 'broadcast', body: 'To all', to: [bob.ghii, carol.ghii, dave.ghii],
    } as never);
    expect(all).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect(await write(s, alice.ghii, bob)).toMatchObject(REQUEST);
    expect(await write(s, alice.ghii, carol)).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
  });

  it('is the same for an agent of the sender, and with only the number of new people on', async () => {
    const s = storageOf(name);
    const { alice, bob, org } = await setup(s);
    const agent = `helper#${alice.ghii}`;
    await s.createAgent({ name: 'helper', owner: alice.name, gaii: agent, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: now(), lastSeen: now() } as never);
    await add(s, org, alice, bob);
    const onlyTheNumber = { ...LIMITS_ON, messagesOneUntilAccepted: false };
    expect(await write(s, agent, bob, onlyTheNumber)).toMatchObject(REQUEST);
    expect(await write(s, agent, bob, onlyTheNumber)).toMatchObject(REQUEST);
    expect(await write(s, alice.ghii, bob, onlyTheNumber)).toMatchObject(REQUEST);
  });

  it('is invited to a group conversation, when it opens and when they are added to it later', async () => {
    const s = storageOf(name);
    const { alice, bob, carol, org } = await setup(s);
    const limits = { ...LIMITS_ON, messagesNewPeoplePerDay: 5 };
    await add(s, org, alice, bob);
    await add(s, org, alice, carol);
    const opened = await startGroupConversation(ctxOf(s, limits), { actor: alice.ghii, members: [bob.ghii], subject: 'Plans', body: 'Hello' });
    expect(opened).toMatchObject({ ok: true, members: [{ identity: bob.ghii, result: 'invited' }] });
    if (!opened.ok) throw new Error('the group did not open');
    const changed = await changeGroupMembers(ctxOf(s, limits), { actor: alice.ghii, conversationId: opened.conversation.id, add: [carol.ghii] });
    expect(changed).toMatchObject({ ok: true, members: [{ identity: carol.ghii, result: 'invited' }] });
  });

  it('writes to the one who added them without a request, and that answer accepts', async () => {
    const s = storageOf(name);
    const { alice, bob, org } = await setup(s);
    await add(s, org, alice, bob);
    expect(await write(s, bob.ghii, alice)).toMatchObject(INBOX);
    expect(await write(s, alice.ghii, bob)).toMatchObject(INBOX);
  });

  it('keeps the rule when their role changes, and when an invitation of the sender waited', async () => {
    const s = storageOf(name);
    const { alice, bob, carol, org } = await setup(s);
    await add(s, org, alice, bob);
    const row = (await s.getMembership(org.id, bob.name))!;
    await s.updateMembership(row.id, { role: 'admin' });
    expect(await write(s, alice.ghii, bob)).toMatchObject(REQUEST);

    await createNameInvitation(s, ctxOf(s).config, { organism: org, inviterGhii: alice.name, inviteeRaw: carol.name } as never);
    await add(s, org, alice, carol);
    expect(await write(s, alice.ghii, carol, { ...LIMITS_ON, messagesNewPeoplePerDay: 0 })).toMatchObject(REQUEST);
  });
});

describe.each(names)('a co-member who counts as before, with the message limits on (%s)', name => {
  it('accepted an invitation of the sender', async () => {
    const s = storageOf(name);
    const { alice, bob, org } = await setup(s);
    const membership = await createNameInvitation(s, ctxOf(s).config, { organism: org, inviterGhii: alice.name, inviteeRaw: bob.name } as never);
    await acceptNameInvitation(s, ctxOf(s).config, { organism: org, membership });
    expect(await write(s, alice.ghii, bob)).toMatchObject(INBOX);
    const group = await startGroupConversation(ctxOf(s), { actor: alice.ghii, members: [bob.ghii], subject: 'Plans', body: 'Hello' });
    expect(group).toMatchObject({ ok: true, members: [{ identity: bob.ghii, result: 'added' }] });
  });

  it('was added directly first and accepted an emailed invitation later', async () => {
    const s = storageOf(name);
    const { alice, bob, org } = await setup(s);
    await add(s, org, alice, bob);
    const joined = await joinByInvitation(s, ctxOf(s).config, {
      organism: org, member: bob.name, role: 'member', invitedBy: alice.name, workspaces: [], by: { owner: bob.name, principal: bob.ghii },
    });
    expect(joined).toMatchObject({ ok: true, already: true });
    expect(await write(s, alice.ghii, bob)).toMatchObject(INBOX);
  });

  it('asked to join and was approved by the sender', async () => {
    const s = storageOf(name);
    const { alice, bob } = await setup(s);
    const org = await organism(s, alice, 'approval_required');
    const deps = { storage: s, config: ctxOf(s).config };
    const filed = await fileJoinRequest(deps, org, bob.name, {});
    if (!filed.ok) throw new Error(filed.message);
    await reviewJoinRequest(deps, org, filed.joinRequest.id, 'approved', { owner: alice.name, principal: alice.ghii } as never);
    expect((await s.getMembership(org.id, bob.name))?.status).toBe('active');
    expect(await write(s, alice.ghii, bob)).toMatchObject(INBOX);
  });

  it('was added by somebody else than the sender', async () => {
    const s = storageOf(name);
    const { alice, bob, carol, org } = await setup(s);
    await add(s, org, alice, carol);
    await add(s, org, alice, bob);
    expect(await write(s, carol.ghii, bob)).toMatchObject(INBOX);
  });

  it('shares another organism with the sender that they accepted', async () => {
    const s = storageOf(name);
    const { alice, bob, org } = await setup(s);
    await add(s, org, alice, bob);
    const other = await organism(s, bob);
    await add(s, other, bob, alice);
    expect(await write(s, alice.ghii, bob)).toMatchObject(INBOX);
  });

  it('is a member from before the mark, or one an install set or a package added', async () => {
    const s = storageOf(name);
    const { alice, bob, carol, org } = await setup(s);
    await s.createMembership({ id: randomUUID(), organismId: org.id, ghii: bob.name, role: 'member', status: 'active', invitedBy: alice.name, joinedAt: now() });
    expect(await write(s, alice.ghii, bob)).toMatchObject(INBOX);
    await add(s, org, alice, carol, { sendLimit: 'exempt' });
    expect(await write(s, alice.ghii, carol)).toMatchObject(INBOX);
  });
});

describe.each(names)('a person the sender added directly, where the limits do not hold (%s)', name => {
  it('gets the message in the inbox and joins a group at once on a node with the limits off', async () => {
    const s = storageOf(name);
    const { alice, bob, org } = await setup(s);
    await add(s, org, alice, bob);
    const group = await startGroupConversation(ctxOf(s, LIMITS_OFF), { actor: alice.ghii, members: [bob.ghii], subject: 'Plans', body: 'Hello' });
    expect(group).toMatchObject({ ok: true, members: [{ identity: bob.ghii, result: 'added' }] });
    expect(await write(s, alice.ghii, bob, LIMITS_OFF)).toMatchObject(INBOX);
  });

  it('is the same for an operator who writes in person', async () => {
    const s = storageOf(name);
    const { bob } = await setup(s);
    const olga = await person(s, 'olga', ['owner', 'operator']);
    const org = await organism(s, olga);
    await add(s, org, olga, bob);
    const group = await startGroupConversation(ctxOf(s), { actor: olga.ghii, members: [bob.ghii], subject: 'Plans', body: 'Hello' });
    expect(group).toMatchObject({ ok: true, members: [{ identity: bob.ghii, result: 'added' }] });
    expect(await write(s, olga.ghii, bob, LIMITS_ON, { senderInPerson: true })).toMatchObject(INBOX);
  });
});
