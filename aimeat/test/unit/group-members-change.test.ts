/**
 * @file test/unit/group-members-change.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Changing who is in a group thread (services/conversation/group-manage.ts), on SQLite and,
 *   when DATABASE_URL is set, on PostgreSQL:
 *     - removing a person takes their agents out too, and each is named in the answer; removing an
 *       agent leaves its person in;
 *     - two changes that cross each other both hold;
 *     - inviting takes the account's send limit, and one person is invited a bounded number of times;
 *     - a co-member of a closed organism joins directly, as their direct message needs no approval;
 *     - a member who blocked the writer keeps the copy and gets no notice of it.
 * @usage pnpm exec vitest run test/unit/group-members-change.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32: F-6fa58f7d09, F-53679ba314,
 *     F-9bb51bf44e, F-6bf89ca395, F-c53e4459bd, C4).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, holdFirst, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createGroupConversation, sendGroupMessage } from '../../src/services/message-group/group.js';
import { isParticipant } from '../../src/services/message-record/participant.js';
import { answerGroupInvitation, changeGroupMembers, leaveGroupConversation } from '../../src/services/conversation/group-manage.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import type { DeliveryCtx } from '../../src/services/message-delivery/delivery.js';
import type { OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('group-members-change');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const ctxOf = (s: TestStorage): DeliveryCtx => ({ config: { ...loadConfig().config, nodeId: NODE }, storage: s, peers: new Map() }) as unknown as DeliveryCtx;

async function person(s: TestStorage, base: string): Promise<string> {
  const name = `${base}${randomUUID().slice(0, 8)}`;
  const ghii = `${name}@${NODE}`;
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return ghii;
}

async function agentOf(s: TestStorage, ghii: string, name: string): Promise<string> {
  const gaii = `${name}#${ghii}`;
  await s.createAgent({
    name, owner: ghii.split('@')[0], gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: ['messages:send'], createdAt: now(), lastSeen: now(),
  } as never);
  return gaii;
}

async function group(ctx: DeliveryCtx, createdBy: string, participants: string[], invited: string[] = [], alias?: string): Promise<string> {
  const g = await createGroupConversation(ctx, { createdBy, participants, invited, subject: 'Plans', ...(alias ? { alias } : {}) });
  if (!g.ok) throw new Error(g.message);
  return g.conversation.id;
}

const noticesOf = async (s: TestStorage, ghii: string): Promise<string[]> =>
  (await s.listMemory(ghii, { prefix: NOTIF_PREFIX })).map(r => (r.value as { type: string }).type);

describe.each(names)('changing the members of a group: %s', name => {
  it('removing a person takes their agents out of the members and the invitations, and names each', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const [alice, bob, carol] = [await person(s, 'alice'), await person(s, 'bob'), await person(s, 'carol')];
    const [bot, scout] = [await agentOf(s, bob, 'bot'), await agentOf(s, bob, 'scout')];
    const id = await group(ctx, alice, [bob, bot, carol], [scout]);

    const r = await changeGroupMembers(ctx, { actor: alice, conversationId: id, remove: [bob] });
    if (!r.ok) throw new Error(r.message);
    const after = (await s.getConversation(id))!;
    expect(isParticipant(after, bob)).toBe(false);
    expect(after.participants).toEqual([alice, carol]);
    expect(after.invited ?? []).toEqual([]);
    expect(r.members).toEqual([bob, bot, scout].map(identity => ({ identity, result: 'removed' })));
  });

  it('removing an agent leaves its person in the group', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const [alice, bob] = [await person(s, 'alice'), await person(s, 'bob')];
    const bot = await agentOf(s, bob, 'bot');
    const id = await group(ctx, alice, [bob, bot]);
    const r = await changeGroupMembers(ctx, { actor: alice, conversationId: id, remove: [bot] });
    expect(r).toMatchObject({ ok: true, members: [{ identity: bot, result: 'removed' }] });
    expect((await s.getConversation(id))!.participants).toEqual([alice, bob]);
  });

  it('a member who leaves while the manager adds somebody stays out', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const [alice, bob, carol] = [await person(s, 'alice'), await person(s, 'bob'), await person(s, 'carol')];
    const id = await group(ctx, alice, [bob]);
    // The manager's change waits where it asks carol's contacts, after it has read the group.
    const held = holdFirst(s, 'getContact', 'after', args => args[0] === carol);
    const adding = changeGroupMembers(ctx, { actor: alice, conversationId: id, add: [carol] });
    await held.began;
    expect(await leaveGroupConversation(ctx, { actor: bob, conversationId: id })).toMatchObject({ ok: true });
    held.release();
    expect(await adding).toMatchObject({ ok: true, members: [{ identity: carol, result: 'invited' }] });
    held.restore();
    const after = (await s.getConversation(id))!;
    expect(after.participants).toEqual([alice]);
    expect(after.invited).toEqual([carol]);
  });

  it('a person whose account is erased while the manager adds them is not in the group', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const [alice, bob, carol] = [await person(s, 'alice'), await person(s, 'bob'), await person(s, 'carol')];
    const id = await group(ctx, alice, [bob]);
    const held = holdFirst(s, 'getContact', 'after', args => args[0] === carol);
    const adding = changeGroupMembers(ctx, { actor: alice, conversationId: id, add: [carol] });
    await held.began;
    await eraseOwner(s, NODE, carol.split('@')[0], ctx.config);
    held.release();
    expect(await adding).toMatchObject({ ok: true, members: [{ identity: carol, result: 'refused', code: 'NOT_FOUND' }] });
    held.restore();
    const after = (await s.getConversation(id))!;
    expect([...after.participants, ...(after.invited ?? [])]).toEqual([alice, bob]);
  });

  it('two people who accept at the same moment are both in', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const [alice, bob, carol] = [await person(s, 'alice'), await person(s, 'bob'), await person(s, 'carol')];
    const id = await group(ctx, alice, [], [bob, carol]);
    const both = await Promise.all([bob, carol].map(actor => answerGroupInvitation(ctx, { actor, conversationId: id, accept: true })));
    expect(both.map(b => b.ok)).toEqual([true, true]);
    const after = (await s.getConversation(id))!;
    expect([...after.participants].sort()).toEqual([alice, bob, carol].sort());
    expect(after.invited ?? []).toEqual([]);
  });

  it('a person invited again and again to a group is refused by name past the day\'s number, and a first invitation of somebody else goes', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const [alice, bob, carol] = [await person(s, 'alice'), await person(s, 'bob'), await person(s, 'carol')];
    const id = await group(ctx, alice, [await agentOf(s, alice, 'helper')]);
    const outcomes: string[] = [];
    for (let i = 0; i < 22; i++) {
      const r = await changeGroupMembers(ctx, { actor: alice, conversationId: id, add: [bob] });
      if (!r.ok) throw new Error(r.message);
      const o = r.members[0];
      outcomes.push(o.result === 'refused' ? o.code : o.result);
      // bob declines, or alice takes the invitation back: either way the next one is a new invitation.
      if (o.result === 'invited') {
        if (i % 2) await answerGroupInvitation(ctx, { actor: bob, conversationId: id, accept: false });
        else await changeGroupMembers(ctx, { actor: alice, conversationId: id, remove: [bob] });
      }
    }
    expect(outcomes).toEqual([...Array(20).fill('invited'), 'INVITED_TOO_OFTEN', 'INVITED_TOO_OFTEN']);
    expect((await noticesOf(s, bob)).filter(t => t === 'group_invitation')).toHaveLength(20);
    expect((await s.getConversation(id))!.invited ?? []).toEqual([]);
    expect(await changeGroupMembers(ctx, { actor: alice, conversationId: id, add: [carol] }))
      .toMatchObject({ ok: true, members: [{ identity: carol, result: 'invited' }] });
  });

  it('each change that adds somebody takes one send of the account; one that only removes takes none', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const alice = await person(s, 'alice');
    const people = [await person(s, 'bob'), await person(s, 'carol'), await person(s, 'dave'), await person(s, 'erin')];
    const id = await group(ctx, alice, [await agentOf(s, alice, 'helper')]);
    for (let i = 0; i < 30; i++) {
      const who = people[i % 4];
      expect(await changeGroupMembers(ctx, { actor: alice, conversationId: id, add: [who] })).toMatchObject({ ok: true });
      expect(await changeGroupMembers(ctx, { actor: alice, conversationId: id, remove: [who] })).toMatchObject({ ok: true });
    }
    const over = await changeGroupMembers(ctx, { actor: alice, conversationId: id, add: [people[0]] });
    expect(over).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect((over as { retryAfterSec?: number }).retryAfterSec).toBeGreaterThan(0);
    expect((await s.getConversation(id))!.invited ?? []).toEqual([]);
    expect(await changeGroupMembers(ctx, { actor: alice, conversationId: id, remove: [people[1]] })).toMatchObject({ ok: true });
  });

  it('a co-member of an invitation-only organism joins at once; a co-member of an open one is invited', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const [alice, bob, carol] = [await person(s, 'alice'), await person(s, 'bob'), await person(s, 'carol')];
    for (const [other, joinPolicy] of [[bob, 'invite_only'], [carol, 'open']] as const) {
      const orgId = randomUUID();
      const members = [alice, other].map(g => g.split('@')[0]);
      await s.createOrganism({
        id: orgId, name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: members[0], createdBy: members[0], owners: [members[0]],
        admins: [], members, agentGaiis: [], boardId: 'b1', joinPolicy, maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
        memoryNamespace: `organism.${orgId}`, createdAt: now(), updatedAt: now(),
      } as OrganismRecord);
      for (const m of members) await s.createMembership({ id: randomUUID(), organismId: orgId, ghii: m, role: 'member', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
    }
    const id = await group(ctx, alice, [await agentOf(s, alice, 'helper')]);
    expect(await changeGroupMembers(ctx, { actor: alice, conversationId: id, add: [bob, carol] }))
      .toMatchObject({ ok: true, members: [{ identity: bob, result: 'added' }, { identity: carol, result: 'invited' }] });
  });

  it('a member who blocked the writer keeps the copy of a group message and gets no notice; the others do', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const [alice, bob, carol] = [await person(s, 'alice'), await person(s, 'bob'), await person(s, 'carol')];
    const id = await group(ctx, alice, [bob, carol]);
    await s.setContactState(bob, carol, 'blocked');
    expect(await sendGroupMessage(ctx, { conversationId: id, senderGhii: carol, body: 'Hello all' })).toMatchObject({ ok: true, delivered: 2 });
    expect((await s.listConversation(bob, id)).messages.map(m => m.body)).toEqual(['Hello all']);
    expect(await noticesOf(s, bob)).toEqual([]);
    expect(await noticesOf(s, alice)).toEqual(['direct_message']);
    // Somebody bob did not block still rings bob's bell.
    await sendGroupMessage(ctx, { conversationId: id, senderGhii: alice, body: 'Hi' });
    expect(await noticesOf(s, bob)).toEqual(['direct_message']);
  });

  it('a support thread tells its operator whoever wrote, a blocked person too', async () => {
    const s = storageOf(name); const ctx = ctxOf(s);
    const [alice, bob] = [await person(s, 'alice'), await person(s, 'bob')];
    const id = await group(ctx, bob, [alice], [], 'support@operators');
    await s.setContactState(alice, bob, 'blocked');
    await sendGroupMessage(ctx, { conversationId: id, senderGhii: bob, body: 'I need help' });
    expect(await noticesOf(s, alice)).toEqual(['direct_message']);
  });
});
