/**
 * @file test/unit/conversation-members-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is in a group thread after an account is erased (security review portion 32,
 *   F-6630317ae2), on SQLite and, when DATABASE_URL is set, on PostgreSQL. An account name is released
 *   for reuse, so a name left in a member list or an invitation belonged to whoever registered it next.
 *   Also the once-per-node step that cleans what earlier erasures left.
 * @usage pnpm exec vitest run test/unit/conversation-members-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createGroupConversation, sendGroupMessage } from '../../src/services/message-group/group.js';
import { isParticipant } from '../../src/services/message-record/participant.js';
import { answerGroupInvitation, changeGroupMembers, listGroupInvitations } from '../../src/services/conversation/group-manage.js';
import { acceptedAlready, settleFirstContact } from '../../src/services/contact/acceptance.js';
import { refreshSupportParticipants, SUPPORT_ADDRESS } from '../../src/services/message/alias.js';
import { clearErasedGroupMembersOnce, ERASED_GROUP_MEMBERS_INCIDENT_TYPE } from '../../src/services/conversation/erased-members.js';
import { decideIncidentCase } from '../../src/services/incident-acts/decisions.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import type { DeliveryCtx } from '../../src/services/message-delivery/delivery.js';

requirePostgresWhenAsked('conversation-members-erasure');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const configOf = (nodeId: string): AimeatConfig => ({ ...loadConfig().config, nodeId });
const ctxOf = (s: TestStorage, nodeId = NODE): DeliveryCtx => ({ config: configOf(nodeId), storage: s, peers: new Map() }) as unknown as DeliveryCtx;

async function register(s: TestStorage, name: string, at = now(), node = NODE): Promise<string> {
  const ghii = `${name}@${node}`;
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii, username: name, nodeId: node, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return ghii;
}

async function groupOf(ctx: DeliveryCtx, createdBy: string, participants: string[], invited: string[] = [], extra: { alias?: string } = {}): Promise<string> {
  const g = await createGroupConversation(ctx, { createdBy, participants, invited, subject: 'Plans', ...extra });
  if (!g.ok) throw new Error(g.message);
  return g.conversation.id;
}

describe.each(names)('an erased account in a group thread: %s', name => {
  it('leaves the member lists and the invitations, and the next person manages the group it managed', async () => {
    const s = storageOf(name);
    const ctx = ctxOf(s);
    const p = await people(s);
    const carol = await register(s, `carol${randomUUID().slice(0, 8)}`);
    const managed = await groupOf(ctx, p.aliceGhii, [p.star, p.bobGhii, carol]);
    const invited = await groupOf(ctx, p.bobGhii, [carol], [p.aliceGhii, p.scout]);

    await eraseOwner(s, NODE, p.alice, ctx.config);

    const a = (await s.getConversation(managed))!;
    expect(a.participants).toEqual([p.bobGhii, carol]);
    expect(a.createdBy).toBe(p.bobGhii);
    const b = (await s.getConversation(invited))!;
    expect(b.invited ?? []).toEqual([]);
    expect(b.createdBy).toBe(p.bobGhii);

    // The next holder of the name is in neither group and gets nothing written there.
    const next = await register(s, p.alice);
    expect(isParticipant(a, next)).toBe(false);
    expect(await listGroupInvitations(ctx, next)).toEqual([]);
    const answer = await answerGroupInvitation(ctx, { actor: next, conversationId: invited, accept: true });
    expect(answer).toMatchObject({ ok: false, code: 'NOT_INVITED' });
    const sent = await sendGroupMessage(ctx, { conversationId: managed, senderGhii: carol, body: 'Still here.' });
    expect(sent).toMatchObject({ ok: true, delivered: 1 });
    expect((await s.listConversation(next, managed)).messages).toEqual([]);
    expect((await s.listConversation(p.bobGhii, managed)).messages.map(m => m.body)).toEqual(['Still here.']);

    // And the group can be managed: the new manager invites and removes.
    const change = await changeGroupMembers(ctx, { actor: p.bobGhii, conversationId: managed, remove: [carol] });
    expect(change).toMatchObject({ ok: true, members: [{ identity: carol, result: 'removed' }] });
  });

  it('keeps an account whose name only ends or starts the same way', async () => {
    const s = storageOf(name);
    const ctx = ctxOf(s);
    const p = await people(s);
    const longer = await register(s, `x${p.alice}`);
    const id = await groupOf(ctx, p.bobGhii, [longer, p.aliceGhii]);
    await eraseOwner(s, NODE, p.alice, ctx.config);
    expect((await s.getConversation(id))!.participants).toEqual([p.bobGhii, longer]);
  });

  it('is not added back to a support thread it asked in', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const ctx = ctxOf(s);
    const id = await groupOf(ctx, p.aliceGhii, [p.bobGhii], [], { alias: SUPPORT_ADDRESS });
    await eraseOwner(s, NODE, p.alice, ctx.config);
    await s.updateOwner(p.bob, { roles: ['owner', 'operator'] });
    const fresh = await refreshSupportParticipants(ctx, ctx.config, (await s.getConversation(id))!);
    expect(fresh.participants).toContain(p.bobGhii);
    expect(fresh.participants.filter(x => x.startsWith('erased:') || x.includes(p.alice))).toEqual([]);
  });

  it('is nobody\'s accepted contact any more, and a waiting request and a block stay', async () => {
    const s = storageOf(name);
    const ctx = ctxOf(s);
    const p = await people(s);
    const carol = await register(s, `carol${randomUUID().slice(0, 8)}`);
    const dave = await register(s, `dave${randomUUID().slice(0, 8)}`);
    const longer = await register(s, `x${p.alice}`);
    await s.setContactState(p.bobGhii, p.aliceGhii, 'accepted', undefined, 'saved');
    await s.setContactState(p.bobGhii, `old-agent#${p.aliceGhii}`, 'accepted');
    await s.setContactState(p.bobGhii, longer, 'accepted');
    await s.setContactState(carol, p.aliceGhii, 'blocked');
    await s.setContactState(dave, p.aliceGhii, 'pending');

    await eraseOwner(s, NODE, p.alice, ctx.config);
    const next = await register(s, p.alice);

    expect((await s.listContacts(p.bobGhii)).map(c => c.contactId)).toEqual([longer]);
    expect(await acceptedAlready(ctx, p.bobGhii, next)).toBeNull();
    expect(await settleFirstContact(ctx, { mailboxGhii: p.bobGhii, senderGhii: next, messageId: randomUUID() })).toBe('pending');
    expect((await s.getContact(carol, next))?.state).toBe('blocked');
    expect((await s.getContact(dave, next))?.state).toBe('pending');
  });

  it('an acceptance older than the account that has the name is cleared once, and a later one stays', async () => {
    const s = storageOf(name);
    const node = `erased-contacts-${randomUUID().slice(0, 8)}`;
    const ctx = ctxOf(s, node);
    const tag = randomUUID().slice(0, 8);
    const early = new Date(Date.now() - 10 * 24 * 3_600_000).toISOString();
    const later = new Date(Date.now() + 60_000).toISOString();
    const bob = await register(s, `bob${tag}`, early, node);
    const carol = await register(s, `carol${tag}`, early, node);
    const taken = `dave${tag}@${node}`;
    const gone = `gone${tag}@${node}`;
    for (const id of [carol, taken, `bot#${taken}`, gone, 'erin@another-node']) await s.setContactState(bob, id, 'accepted');
    await s.setContactState(carol, taken, 'blocked');
    await register(s, `dave${tag}`, later, node);

    const ran = await clearErasedGroupMembersOnce(s, ctx.config);
    expect(ran?.contacts).toBe(3);
    expect((await s.listContacts(bob)).map(c => c.contactId).sort()).toEqual([carol, 'erin@another-node'].sort());
    expect((await s.getContact(carol, taken))?.state).toBe('blocked');
  });

  it('left by an earlier erasure is cleared once, a name taken again is asked of the operator, and the living stay', async () => {
    const s = storageOf(name);
    const node = `erased-members-${randomUUID().slice(0, 8)}`;
    const ctx = ctxOf(s, node);
    const tag = randomUUID().slice(0, 8);
    const early = new Date(Date.now() - 10 * 24 * 3_600_000).toISOString();
    const bob = await register(s, `bob${tag}`, early, node);
    const carol = await register(s, `carol${tag}`, early, node);
    const gone = `gone${tag}@${node}`;
    const taken = `dave${tag}@${node}`;
    const cleared = await groupOf(ctx, bob, [gone, `bot#${gone}`, carol], [`other${tag}@${node}`]);
    await s.updateConversation(cleared, { createdBy: 'erased:0123456789abcdef01234567' });
    // The earlier holder of dave's name wrote in this group; the account that has the name now came later.
    const reused = await groupOf(ctx, bob, [taken, carol]);
    await s.createDirectMessage({
      id: randomUUID(), ownerGhii: bob, conversationId: reused, senderGhii: taken, recipientGhii: `group:${reused}`, body: 'From the first dave.',
      status: 'delivered', direction: 'inbound', origin: 'local', originNodeId: node, createdAt: early, deliveredAt: early,
    } as never);
    await register(s, `dave${tag}`, now(), node);
    const later = await register(s, `erin${tag}`, now(), node);
    const living = await groupOf(ctx, bob, [carol, later]);

    const ran = await clearErasedGroupMembersOnce(s, ctx.config);
    expect(ran?.cleared).toBeGreaterThanOrEqual(1);
    const c = (await s.getConversation(cleared))!;
    expect(c.participants).toEqual([bob, carol]);
    expect(c.invited ?? []).toEqual([]);
    expect(c.createdBy).toBe(bob);
    expect((await s.getConversation(living))!.participants).toEqual([bob, carol, later]);
    // Not decided by the step: it stays as it was until the operator decides the case.
    expect((await s.getConversation(reused))!.participants).toEqual([bob, taken, carol]);
    const incident = (await listSecurityIncidents(s, ctx.config)).items.find(i => i.type === ERASED_GROUP_MEMBERS_INCIDENT_TYPE)!;
    expect(incident.entries?.map(e => e.id)).toEqual([`${reused}/dave${tag}`]);
    const decided = await decideIncidentCase(ctx.config, s, {
      incidentId: incident.id, name: `${reused}/dave${tag}`, resolution: 'delete', by: { principal: bob, kind: 'human' },
    });
    expect(decided).toMatchObject({ ok: true });
    expect((await s.getConversation(reused))!.participants).toEqual([bob, carol]);
    expect(await clearErasedGroupMembersOnce(s, ctx.config)).toBeNull();
  });
});
