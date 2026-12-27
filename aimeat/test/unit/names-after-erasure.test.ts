/**
 * @file test/unit/names-after-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account is erased for real (eraseOwner) and the released name is registered again
 *   (security review portion 59: F-e8f33f27eb, F-29bd08f5de, F-1b581e15b8, C3 and the archive and
 *   invitation names): no card, mark, label, approval or archive entry of another person names the new
 *   holder, and everything else in those records stays. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/names-after-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { inviteEmailHash } from '../../src/services/invitations.js';
import { promoteContactsForVerifiedEmail } from '../../src/services/contact-record/verified-email.js';
import { ensureContact } from '../../src/services/outbound/outbound-service.js';
import { holdForApproval, type HoldSpec } from '../../src/services/place/held-approval.js';
import type { PendingApprovalRecord } from '../../src/storage/types/approvals.js';

requirePostgresWhenAsked('names-after-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

async function eraseAndRegisterAgain(s: TestStorage, p: People): Promise<void> {
  await eraseOwner(s, NODE, p.alice, { nodeId: NODE } as AimeatConfig);
  const at = now();
  await s.createOwner({ name: p.alice, displayName: 'Next', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Next', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
}
const spec = (orgId: string, principal: string): HoldSpec => ({
  orgId, principal, action: 'team.gate', kind: 'delete', parts: ['plan'], summary: `${principal} asks to delete plan`, approverRole: 'owner', decideUrl: '/x',
  codes: { required: 'R', declined: 'D' }, words: { required: () => 'wait', declined: () => 'no' },
});

describe.each(names)('another person\'s records after the name was registered again (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('contact book: the card, the address and the opt-out stay, the link goes, and a new proof links again', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const email = `${p.alice}@example.org`;
    const card = await ensureContact(s, p.bobGhii, { name: 'Alice', email });
    await s.updateGHII(p.aliceGhii, { emailHash: inviteEmailHash(email), emailVerifiedAt: now() });
    await promoteContactsForVerifiedEmail(s, inviteEmailHash(email), p.aliceGhii);
    const linked = await s.findOutboundContactByEmail(p.bobGhii, email);
    expect(linked?.ghii).toBe(p.aliceGhii);
    await eraseAndRegisterAgain(s, p);
    expect(await s.findOutboundContactByEmail(p.bobGhii, email)).toEqual({ ...linked, id: card.id, ghii: null });
    await s.updateGHII(p.aliceGhii, { emailHash: inviteEmailHash(email), emailVerifiedAt: now() });
    expect(await promoteContactsForVerifiedEmail(s, inviteEmailHash(email), p.aliceGhii)).toBe(1);
  }, 60_000);

  it('messages: the mark on another person\'s message goes, other people\'s marks stay', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const messageId = randomUUID();
    await s.addMessageReaction({ messageId, reaction: 'ok', reactorGhii: p.aliceGhii, byAgent: p.star, createdAt: now() });
    await s.addMessageReaction({ messageId, reaction: 'ok', reactorGhii: p.bobGhii, createdAt: now() });
    await eraseAndRegisterAgain(s, p);
    expect((await s.listMessageReactions([messageId])).map(r => r.reactorGhii)).toEqual([p.bobGhii]);
  }, 60_000);

  it('boards: the marks on another person\'s post go, other people\'s marks stay', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const boardId = `board-${randomUUID()}`, id = `post-${randomUUID()}`;
    await s.createBoard({ id: boardId, name: 'Garden', visibility: 'public', ownerGaii: p.bobGhii, allowedGaiis: [], createdAt: now() });
    await s.createPost({ id, boardId, authorGaii: p.bobGhii, title: 'Tulips', body: 'Up', tags: [], reactions: {}, createdAt: now() });
    for (const by of [p.aliceGhii, p.star, p.bobGhii]) await s.addReaction(boardId, id, 'thanks', by);
    await eraseAndRegisterAgain(s, p);
    expect((await s.getPost(boardId, id))?.reactions).toEqual({ thanks: [p.bobGhii] });
  }, 60_000);

  it('labels: the label and its history stay under a pseudonym', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const target = { kind: 'memory' as const, scope: `organism:${randomUUID()}`, key: 'plan' };
    await s.putContentLabel({
      id: randomUUID(), ...target, ownerGaii: null, label: 'secret', source: 'human', locked: true, suggestion: null, justification: null, humanSaid: null,
      history: [{ at: now(), by: p.star, source: 'ai', action: 'suggest', from: null, to: 'secret' }], setBy: p.aliceGhii, updatedAt: now(),
    });
    await eraseAndRegisterAgain(s, p);
    const label = await s.getContentLabel(target);
    expect(label).toMatchObject({ label: 'secret', locked: true, history: [{ action: 'suggest', to: 'secret' }] });
    expect(JSON.stringify(label)).not.toContain(p.alice);
    expect(label?.setBy).toMatch(/^erased:/);
  }, 60_000);

  it.each(['the person', 'an agent'])('approvals of %s: nothing names it, and the next holder asks anew', async kind => {
    const s = storageOf(which);
    const p = await people(s);
    const actor = kind === 'an agent' ? p.star : p.aliceGhii;
    const row = async (over: Partial<PendingApprovalRecord>): Promise<string> => {
      const id = randomUUID();
      await s.createPendingApproval({ id, organismId: `org-${randomUUID()}`, actor, action: 'egress', risk: 'high', approverRole: 'owner', status: 'pending', prompt: `${actor} asks`, createdAt: now(), updatedAt: now(), ...over });
      return id;
    };
    const waiting = await row({});
    const decided = [await row({ status: 'approved', decidedBy: p.bob, decidedAt: now() }), await row({ status: 'rejected', decidedBy: p.bob, decidedAt: now() })];
    const bobs = await row({ actor: p.bobGhii, prompt: 'bob asks' });
    const before = await s.getPendingApproval(bobs);
    const orgId = `org-${randomUUID()}`;
    const first = await holdForApproval(s, spec(orgId, actor));
    await s.updatePendingApproval(first!.details.approval_id, { status: 'approved', decidedBy: p.bob, decidedAt: now(), updatedAt: now() });
    await eraseAndRegisterAgain(s, p);
    expect(await s.getPendingApproval(waiting)).toBeNull();
    for (const id of decided) {
      const r = await s.getPendingApproval(id);
      expect(r).toMatchObject({ decidedBy: p.bob });
      expect(JSON.stringify(r)).not.toContain(p.alice);
    }
    expect(await s.getPendingApproval(bobs)).toEqual(before);
    const next = await holdForApproval(s, spec(orgId, actor));
    expect(next?.details.status, 'a new question is filed').toBe('pending');
    expect(next?.details.approval_id).not.toBe(first!.details.approval_id);
  }, 60_000);

  it('archive and invitation names: the entry stays, the name does not', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const orgId = randomUUID(), at = now();
    await s.createOrganism({
      id: orgId, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob], admins: [], members: [p.bob],
      agentGaiis: [], boardId: `b-${orgId}`, joinPolicy: 'invite', maxMembers: 100, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${orgId}`, createdAt: at, updatedAt: at,
    } as never);
    await s.updateOrganism(orgId, { archived: true, archivedAt: at, archivedBy: p.aliceGhii, updatedAt: at });
    await s.createMembership({ id: randomUUID(), organismId: orgId, ghii: p.bob, role: 'creator', status: 'active', invitedBy: p.aliceGhii, joinedAt: at, createdAt: at } as never);
    const key = `organism.${orgId}.w.ws-1.plan`;
    await s.setMemory({ key, ownerGaii: p.bobGhii, value: { a: 1 }, visibility: 'private', tags: [], version: 1, createdAt: at, updatedAt: at } as never);
    await s.archiveMemoryByKey(key, { archivedRoot: `rec:${key}`, archivedBy: p.aliceGhii, archivedAt: at, match: 'exact' });
    await eraseAndRegisterAgain(s, p);
    const org = await s.getOrganism(orgId);
    expect(org?.archived).toBe(true);
    expect(org?.archivedBy).toMatch(/^erased:/);
    expect((await s.listMembers(orgId, {})).find(m => m.ghii === p.bob)?.invitedBy).toMatch(/^erased:/);
    const row = await s.getMemory(p.bobGhii, key);
    expect(row?.archived).toBe(true);
    expect(row?.archivedBy).toMatch(/^erased:/);
  }, 60_000);
});
