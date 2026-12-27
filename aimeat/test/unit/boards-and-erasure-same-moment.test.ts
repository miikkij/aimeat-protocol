/**
 * @file test/unit/boards-and-erasure-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure beside another change (security review portion 32): the removal of an
 *   agent that shares a board with the person, the delete of an organism they wrote in, a support
 *   thread's refresh, a contact accepted before the commit, and a next holder of the name. And a subscription to a board that is deleted at the same moment. On SQLite and, when
 *   DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/boards-and-erasure-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createGroupConversation, sendGroupMessage } from '../../src/services/message-group/group.js';
import { changeGroupMembers, readGroupFor } from '../../src/services/conversation/group-manage.js';
import { createBoardPost } from '../../src/services/boards/post.js';
import { refreshSupportParticipants, SUPPORT_ADDRESS } from '../../src/services/message/alias.js';
import { subscribeToBoard } from '../../src/services/boards/subscriptions.js';
import type { DeliveryCtx } from '../../src/services/message-delivery/delivery.js';

requirePostgresWhenAsked('boards-and-erasure-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE });
const ctxOf = (s: TestStorage): DeliveryCtx => ({ config: configOf(), storage: s, peers: new Map() }) as unknown as DeliveryCtx;

beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });

describe.each(names)('boards and erasure: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  // The control beside it: the same two boards, where only alice's place on bob's board differs.
  it.each([['is not', false], ['is', true]])('an agent is removed while a person who %s on the same shared board is erased', async (_who, admitted) => {
    const s = storageOf(which);
    const errors: string[] = [];
    const p = await people(s);
    const helper = `helper#${p.bobGhii}`;
    await s.createAgent({
      name: 'helper', owner: p.bob, gaii: helper, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
      defaultScopes: ['*'], createdAt: now(), lastSeen: now(),
    } as never);
    const board = (first: string, ownerGaii: string, allowedGaiis: string[]) => s.createBoard({ id: `board-${first}-${randomUUID()}`, name: 'Talk', visibility: 'shared', ownerGaii, allowedGaiis, createdAt: now() });
    await board('a', p.aliceGhii, [helper]);
    await board('b', p.bobGhii, admitted ? [p.aliceGhii, helper] : [helper]);
    const tell = (what: string) => (e: unknown) => { errors.push(`${what}: ${String((e as Error).message)}`); };
    // The erasure has taken alice off the reader lists (clearGrantsToIdentity) and now goes to lock the boards.
    const held = holdFirst(s, 'deleteOwner', 'before');
    const erasing = eraseOwner(s, NODE, p.alice, configOf()).catch(tell('the erasure of alice'));
    await held.began;
    const removing = s.deleteAgent(helper).catch(tell('the removal of the agent'));
    await new Promise(r => setTimeout(r, 200));
    held.release();
    await Promise.all([erasing, removing]);
    held.restore();
    expect(errors).toEqual([]);
  }, 60_000);

  it('an operator appointed after the thread opened and erased while it is refreshed is not in it', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const q = await people(s);
    const ctx = ctxOf(s);
    await s.updateOwner(q.bob, { roles: ['owner', 'operator'] });
    const g = await createGroupConversation(ctx, { createdBy: p.aliceGhii, participants: [p.aliceGhii, q.bobGhii], subject: 'Help', alias: SUPPORT_ADDRESS });
    if (!g.ok) throw new Error(g.message);
    await s.updateOwner(p.bob, { roles: ['owner', 'operator'] });
    const held = holdFirst(s, 'deleteOwner', 'after', a => a[0] === p.bob); // the erasure is one transaction, still open here
    const erasing = eraseOwner(s, NODE, p.bob, ctx.config);
    await held.began;
    const refreshing = refreshSupportParticipants(ctx, ctx.config, g.conversation);
    await settledOrWaiting(refreshing);
    held.release();
    await Promise.all([erasing, refreshing]);
    held.restore();
    expect(await s.getOwner(p.bob)).toBeNull();
    expect((await s.getConversation(g.conversation.id))!.participants).not.toContain(p.bobGhii);
  }, 60_000);

  it('a contact accepted and a group invitation written before the commit of an erasure go with the account', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const q = await people(s);
    const g = await createGroupConversation(ctxOf(s), { createdBy: p.aliceGhii, participants: [p.aliceGhii, q.aliceGhii], subject: 'Trip' });
    if (!g.ok) throw new Error(g.message);
    const held = holdFirst(s, 'deleteOwner', 'after', a => a[0] === p.bob); // the erasure is one transaction, still open here
    const erasing = eraseOwner(s, NODE, p.bob, configOf());
    await held.began;
    const writes = [
      s.setContactState(p.aliceGhii, p.bobGhii, 'accepted'),
      s.setContactState(p.aliceGhii, q.bobGhii, 'accepted'),
      s.changeConversation(g.conversation.id, () => ({ invited: [`helper#${p.bobGhii}`, p.bobGhii, q.bobGhii] })),
    ];
    await settledOrWaiting(Promise.all(writes));
    held.release();
    await Promise.all([erasing, ...writes]);
    held.restore();
    // SQLite holds the three writes back until the commit, where no account is left to name.
    if (which === 'sqlite') return;
    expect((await s.getConversation(g.conversation.id))!.invited, 'only the other person is still invited').toEqual([q.bobGhii]);
    expect(await s.getContact(p.aliceGhii, p.bobGhii)).toBeNull();
    expect((await s.getContact(p.aliceGhii, q.bobGhii))?.state).toBe('accepted');
  }, 60_000);

  it('the sweep after the commit leaves what was written after a new holder registered', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const earlier = new Date(Date.now() - 60_000).toISOString();
    const g = await createGroupConversation(ctxOf(s), { createdBy: p.aliceGhii, participants: [p.aliceGhii, p.bobGhii], subject: 'New' });
    if (!g.ok) throw new Error(g.message);
    await s.setContactState(p.aliceGhii, p.bobGhii, 'accepted');
    expect(await s.eraseNamedPlaces(p.bob, p.bobGhii, async () => earlier)).toBe(0);
    expect((await s.getConversation(g.conversation.id))!.participants).toContain(p.bobGhii);
    expect((await s.getContact(p.aliceGhii, p.bobGhii))?.state).toBe('accepted');
    expect(await s.eraseNamedPlaces(p.bob, p.bobGhii, async () => null)).toBe(2);
    expect((await s.getConversation(g.conversation.id))!.participants).toEqual([p.aliceGhii]);
    expect(await s.getContact(p.aliceGhii, p.bobGhii)).toBeNull();
  });

  it.each([['opened after they registered', true], ['opened before they registered', false]])('the next holder of the name stays in a group %s that they were added to', async (_what, fresh) => {
    const s = storageOf(which);
    const p = await people(s);
    const q = await people(s);
    const ctx = ctxOf(s);
    const open = async () => {
      const g = await createGroupConversation(ctx, { createdBy: p.aliceGhii, participants: [p.aliceGhii, q.aliceGhii], subject: 'Trip' });
      if (!g.ok) throw new Error(g.message);
      return g.conversation.id;
    };
    const old = await open(); // bob is not in it
    await new Promise(r => setTimeout(r, 20));
    // Past the commit: the sweeps have begun, and the name is free.
    const held = holdFirst(s, 'deleteMemorySubtree', 'before', a => a[0] === p.bobGhii && a[1] === 'signals.visibility.month' && !!a[2]);
    const erasing = eraseOwner(s, NODE, p.bob, ctx.config);
    await held.began;
    expect(await s.getOwner(p.bob)).toBeNull();
    const at = now();
    await s.createOwner({ name: p.bob, displayName: 'New Bob', publicKey: 'pk2', roles: ['owner'], createdAt: at });
    await s.createGHII({ ghii: p.bobGhii, username: p.bob, nodeId: NODE, ownerName: p.bob, displayName: 'New Bob', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    await new Promise(r => setTimeout(r, 20));
    const id = fresh ? await open() : old;
    const added = await changeGroupMembers(ctx, { actor: p.aliceGhii, conversationId: id, add: [p.bobGhii] });
    expect(added).toMatchObject({ ok: true, members: [{ identity: p.bobGhii, result: 'invited' }] });
    held.release();
    const r = await erasing;
    held.restore();
    expect({ invited: (await s.getConversation(id))!.invited, log: r.deletionLog.filter(l => l.startsWith('named_places')) })
      .toEqual({ invited: [p.bobGhii], log: [] });
  }, 60_000);

  it.each([['no message', false], ['a message', true]])('%s in a group while the sweep starts: the next holder of the name is not in it', async (_what, message) => {
    if (which === 'sqlite') return; // the change of the group waits for the erasure's commit there
    const s = storageOf(which);
    const p = await people(s);
    const q = await people(s);
    const ctx = ctxOf(s);
    const g = await createGroupConversation(ctx, { createdBy: p.aliceGhii, participants: [p.aliceGhii, q.aliceGhii], subject: 'Trip' });
    if (!g.ok) throw new Error(g.message);
    const id = g.conversation.id;
    await s.setContactState(p.bobGhii, p.aliceGhii, 'accepted');
    const sweep = holdFirst(s, 'eraseNamedPlaces', 'before', a => a[0] === p.bob);
    // The erasure is one transaction, still open here: bob is there for every other connection.
    const open = holdFirst(s, 'deleteOwner', 'after', a => a[0] === p.bob);
    const erasing = eraseOwner(s, NODE, p.bob, ctx.config);
    await open.began;
    const added = await changeGroupMembers(ctx, { actor: p.aliceGhii, conversationId: id, add: [p.bobGhii] });
    expect(added).toMatchObject({ ok: true, members: [{ identity: p.bobGhii, result: 'added' }] });
    open.release();
    await sweep.began;
    expect(await s.getOwner(p.bob), 'nobody has the name').toBeNull();
    await new Promise(r => setTimeout(r, 5));
    if (message) expect(await sendGroupMessage(ctx, { conversationId: id, senderGhii: q.aliceGhii, body: 'Hello' })).toMatchObject({ ok: true });
    sweep.release();
    await erasing;
    sweep.restore(); open.restore();
    expect({ participants: (await s.getConversation(id))!.participants, bobReads: await readGroupFor(ctx, id, p.bobGhii) })
      .toEqual({ participants: [p.aliceGhii, q.aliceGhii], bobReads: null });
  }, 60_000);

  // The control beside it: a member who never wrote on the board.
  // 'writes meanwhile': the erasure did not hold the board, and the post brings it among the boards it needs.
  it.each([['never wrote', 'no'], ['wrote', 'before'], ['writes meanwhile', 'during']])('an organism is deleted while a member who %s on its board is erased', async (_what, wrote) => {
    const s = storageOf(which);
    const p = await people(s);
    const id = randomUUID();
    const boardId = `org-${id}`;
    await s.createBoard({ id: boardId, name: 'Talk', visibility: `organism:${id}`, ownerGaii: p.aliceGhii, allowedGaiis: [], createdAt: now() });
    await s.createOrganism({
      id, name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: p.alice, createdBy: p.alice, owners: [p.alice],
      admins: [p.alice], members: [p.alice, p.bob], agentGaiis: [], boardId, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
    } as never);
    for (const [name, role] of [[p.alice, 'creator'], [p.bob, 'member']]) {
      await s.createMembership({ id: randomUUID(), organismId: id, ghii: name, role, status: 'active', joinedAt: now() } as never);
    }
    if (wrote === 'before') await s.createPost({ id: `post-${randomUUID()}`, boardId, authorGaii: p.bobGhii, title: 'Hi', body: 'Hi', tags: [], reactions: {}, createdAt: now() } as never);
    const errors: string[] = [];
    const tell = (what: string) => (e: unknown) => { errors.push(`${what}: ${String((e as Error).message)}`); return null; };
    // The erasure holds its boards; it has not come to the memberships yet, or has just deleted them.
    const held = wrote === 'during' ? holdFirst(s, 'eraseJoinRequestsOfAccount', 'before') : holdFirst(s, 'listConsents', 'before', a => a[0] === p.bobGhii);
    const erasing = eraseOwner(s, NODE, p.bob, configOf()).catch(tell('the erasure of bob'));
    await held.began;
    let posting: Promise<unknown> = Promise.resolve();
    if (wrote === 'during') {
      const auth = { sub: p.bobGhii, owner: p.bob, roles: ['owner'], scopes: ['social:read', 'social:write'] };
      posting = createBoardPost({ storage: s, config: configOf() }, { gaii: p.bobGhii, roles: ['owner'], scopes: auth.scopes, auth } as never,
        { boardId, title: 'Hi', body: 'Hi', pipeline: 'test' } as never);
      await settledOrWaiting(posting);
    }
    const deleting = s.deleteOrganism(id).catch(tell('the delete of the organism'));
    await settledOrWaiting(deleting);
    held.release();
    const [erased, gone] = await Promise.all([erasing, deleting, posting]);
    held.restore();
    expect({ errors, reservedFor: erased?.nameReservedFor ?? null, gone }).toEqual({ errors: [], reservedFor: null, gone: true });
  }, 60_000);

  it.each([['with a callback address', 'https://example.com/hook'], ['without one', undefined]])('a subscription %s made while its board is deleted is refused and not stored', async (_what, callbackUrl) => {
    const s = storageOf(which);
    const p = await people(s);
    const as = { gaii: p.bobGhii, roles: ['owner'], auth: { sub: p.bobGhii, owner: p.bob, roles: ['owner'], scopes: ['social:read', 'social:write'] } };
    const board = async () => { const id = `board-${randomUUID()}`; await s.createBoard({ id, name: 'Talk', visibility: 'public', ownerGaii: p.aliceGhii, allowedGaiis: [], createdAt: now() }); return id; };
    const follow = (boardId: string) => subscribeToBoard({ storage: s, config: configOf() }, as as never, { boardId, ...(callbackUrl ? { callbackUrl } : {}) });
    expect(await follow(await board()), 'a board that stays is followed').toMatchObject({ ok: true });
    const id = await board();
    // The board was read, and is deleted before the row is written.
    const held = holdFirst(s, 'getBoardSubscription', 'after');
    const following = follow(id);
    await held.began;
    await s.deleteBoard(id);
    held.release();
    const answer = await following;
    held.restore();
    expect(answer).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await s.listBoardSubscriptions(id)).toEqual([]);
  });
});
