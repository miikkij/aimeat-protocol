/**
 * @file test/unit/deletes-at-the-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a deleted message, a replaced outside app key, an erased operator, a deleted board
 *   and two deletes at the same moment leave behind (security review portion 32), on SQLite and, when
 *   DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/deletes-at-the-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { listen } from './credential-table-harness.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { federationSyncRouter } from '../../src/routes/federation-sync.js';
import { ecosystemAppsRouter } from '../../src/routes/ecosystem-apps.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { deleteOwnerMessage } from '../../src/services/message/direct-message-delete.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createGroupConversation } from '../../src/services/message-group/group.js';
import { refreshSupportParticipants, SUPPORT_ADDRESS } from '../../src/services/message/alias.js';
import { receivingDevices, registerDevice } from '../../src/services/notifications/push-devices.js';
import { createBoardPost, createBoardReply, deleteBoardPost } from '../../src/services/boards/post.js';
import type { DeliveryCtx } from '../../src/services/message-delivery/delivery.js';

requirePostgresWhenAsked('deletes-at-the-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE });
const ctxOf = (s: TestStorage): DeliveryCtx => ({ config: configOf(), storage: s, peers: new Map() }) as unknown as DeliveryCtx;
const as = (gaii: string) => ({ gaii, roles: ['owner'], auth: { sub: gaii, owner: gaii.split('@')[0]!, roles: ['owner'], scopes: ['social:read', 'social:write'] } });

beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });

describe.each(names)('deletes at the same moment: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('deleting one announcement leaves the notice of a later one that opens with the same words', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const peerId = `peer-${randomUUID().slice(0, 8)}`;
    const k = await generateKeyPair();
    const peer = { nodeId: peerId, url: `https://${peerId}.example`, publicKey: k.publicKey, status: 'active', addedAt: now(), lastSeen: now(), allowMessaging: true, allowBroadcast: true, peerMode: 'federation', tier: 'member' } as unknown as PeerInfo;
    const servers: Server[] = [];
    const app = express();
    app.use(express.json());
    app.use(federationSyncRouter(configOf(), s, new Map([[peerId, peer]])));
    const base = await listen(app, servers);
    const opening = 'Weekly maintenance notice from the operators of this server. The server restarts for its updates and is away for a short while, as it is every week. This time: ';
    try {
      const sender = `op@${peerId}`;
      await s.setContactState(p.bobGhii, sender, 'accepted');
      for (const when of ['Monday at 06.00.', 'Tuesday at 21.00.']) {
        const fields = { source_node: peerId, broadcast: { senderGhii: sender, body: opening + when, broadcastId: randomUUID() }, timestamp: now() };
        const signed = JSON.stringify(fields);
        const r = await fetch(`${base}/v1/federation/broadcast`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...fields, signature: await sign(k.privateKey, signed), ...await audienceProof(k.privateKey, signed, NODE) }),
        });
        expect(r.status, await r.clone().text()).toBe(200);
      }
      const notices = async () => (await s.listMemory(p.bobGhii, { prefix: NOTIF_PREFIX })).filter(m => JSON.stringify(m.value).includes('Weekly maintenance'));
      expect(await notices()).toHaveLength(2);
      const { messages } = await s.listInbox(p.bobGhii, { page: 1, perPage: 10 } as never) as unknown as { messages: Array<{ id: string; body: string }> };
      const monday = messages.find(m => m.body.endsWith('Monday at 06.00.'))!;
      expect(await deleteOwnerMessage(ctxOf(s), { owner: p.bob } as never, monday.id)).toBe(true);
      expect(await notices(), 'the notice of Tuesday stays').toHaveLength(1);
    } finally { for (const x of servers) x.close(); }
  });

  it('a notice stored before it named its message goes with the message that arrived with it, and no other', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const thread = `dm-${randomUUID()}`;
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const [first, second] = [randomUUID(), randomUUID()];
    for (const [id, when] of [[first, at(60)], [second, at(5)]] as const) {
      await s.createDirectMessage({ id, conversationId: thread, senderGhii: p.aliceGhii, recipientGhii: p.bobGhii, ownerGhii: p.bobGhii, direction: 'inbound', body: 'Hello there', status: 'delivered', origin: 'local', originNodeId: NODE, createdAt: when, deliveredAt: when } as never);
      await s.setMemory({ key: `${NOTIF_PREFIX}${id}`, ownerGaii: p.bobGhii, visibility: 'private', tags: [], version: 1, createdAt: when, updatedAt: when,
        value: { type: 'direct_message_request', title: 'x', link: `/v1/profile#inbox/req:${thread}`, i18n: { key: 'direct_message_request', vars: { preview: 'Hello there' } } } } as never);
    }
    expect(await deleteOwnerMessage(ctxOf(s), { owner: p.bob } as never, first)).toBe(true);
    expect((await s.listMemory(p.bobGhii, { prefix: NOTIF_PREFIX })).map(m => m.key)).toEqual([`${NOTIF_PREFIX}${second}`]);
  });

  it('a device an outside app registered under its old key ends when the owner approves a new key', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const servers: Server[] = [];
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = { sub: p.aliceGhii, owner: p.alice, node: NODE, roles: ['owner'], scopes: ['*'] } as never; next(); });
    app.use(ecosystemAppsRouter(configOf(), s, { } as never));
    const base = await listen(app, servers);
    const approve = async (publicKey: string) => {
      const userCode = randomUUID().slice(0, 8).toUpperCase();
      await s.createEcoAuth({
        deviceCode: randomUUID(), userCode, app: 'feed', ownerName: p.alice, publicKey, scopes: ['push:manage'], dataAreas: [], status: 'pending', pollInterval: 5,
        createdAt: now(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
      } as never);
      const r = await fetch(`${base}/v1/ecosystem-apps/${userCode}/approve`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve', scopes: ['push:manage'] }),
      });
      expect(r.status, await r.clone().text()).toBe(200);
      return ((await r.json()) as { data: { geai: string } }).data.geai;
    };
    try {
      const geai = await approve('old-key');
      const old = (await s.listActiveSessions(p.alice)).find(x => x.gaii === geai)!;
      await registerDevice(s, { ownerName: p.alice, endpoint: `https://push.example/${randomUUID()}`, keys: { p256dh: 'k', auth: 'a' }, createdAt: now(), lastUsedAt: null, appId: null, registeredBy: geai, registeredCredentialIssuedAt: now() });
      expect(await receivingDevices(s, p.alice)).toHaveLength(1);
      await new Promise(r => setTimeout(r, 10));
      await approve('new-key');
      expect(await s.isSessionRevoked(old.sessionId), 'the credential that registered it ended').toBe(true);
      expect(await receivingDevices(s, p.alice), 'and its device with it').toHaveLength(0);
    } finally { for (const x of servers) x.close(); }
  });

  it('an operator erased while the support thread is refreshed is not put back', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const ctx = ctxOf(s);
    await s.updateOwner(p.bob, { roles: ['owner', 'operator'] });
    const g = await createGroupConversation(ctx, { createdBy: p.aliceGhii, participants: [p.aliceGhii], subject: 'Help', alias: SUPPORT_ADDRESS });
    if (!g.ok) throw new Error(g.message);
    const q = await people(s); // another operator stays, and a new one makes the refresh write
    await s.updateOwner(q.bob, { roles: ['owner', 'operator'] });
    const held = holdFirst(s, 'listOwners', 'after');
    const refreshing = refreshSupportParticipants(ctx, ctx.config, (await s.getConversation(g.conversation.id))!);
    await held.began;
    await eraseOwner(s, NODE, p.bob, ctx.config);
    held.release();
    await refreshing;
    held.restore();
    expect(await s.getOwner(p.bob)).toBeNull();
    expect((await s.getConversation(g.conversation.id))!.participants).not.toContain(p.bobGhii);
  });

  it('a reply stored while its board is deleted does not stay behind', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const id = `board-${randomUUID()}`;
    await s.createBoard({ id, name: 'Gone', visibility: 'public', ownerGaii: p.aliceGhii, allowedGaiis: [], createdAt: now() });
    await s.createPost({ id: `post-${id}`, boardId: id, authorGaii: p.aliceGhii, title: 'A notice', body: 'x', tags: [], reactions: {}, createdAt: now() });
    const held = holdFirst(s, 'createPost', 'after');
    const reply = createBoardReply({ storage: s, config: configOf() }, as(p.bobGhii), { boardId: id, postId: `post-${id}`, body: 'an answer', pipeline: 'test' });
    await held.began;
    const deleted = s.deleteBoard(id);
    await settledOrWaiting(deleted);
    held.release();
    await Promise.all([reply, deleted]);
    held.restore();
    expect(await s.getBoard(id)).toBeNull();
    expect((await s.listReplies(id, `post-${id}`)).map(r => r.body)).toEqual([]);
  });

  it('a post written while its board is deleted is refused, costs nothing and is not stored', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const id = `board-${randomUUID()}`;
    await s.createBoard({ id, name: 'Gone', visibility: 'public', ownerGaii: p.aliceGhii, allowedGaiis: [], rules: { postCost: 0 }, createdAt: now() } as never);
    const held = holdFirst(s, 'holdBoard', 'before');
    const posting = createBoardPost({ storage: s, config: configOf() }, { ...as(p.bobGhii), scopes: ['social:write'] } as never, { boardId: id, title: 'Late', body: 'x', pipeline: 'test' } as never);
    await held.began;
    const deleted = s.deleteBoard(id);
    await settledOrWaiting(deleted);
    held.release();
    const [answer] = await Promise.all([posting, deleted]);
    held.restore();
    // SQLite holds the delete back until the post is in, and the delete then takes it; PostgreSQL refuses it.
    if (!answer.ok) expect(answer).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(await s.getBoard(id)).toBeNull();
    expect(await s.listPosts(id)).toEqual([]);
  });

  it('a person who takes down their replies while the author of the thread is erased meets no error', async () => {
    const s = storageOf(which);
    const errors: string[] = [];
    for (let round = 0; round < 10; round++) {
      const p = await people(s);
      const id = `board-${randomUUID()}`;
      const post = (postId: string, authorGaii: string, replyTo?: string) => s.createPost({ id: `${postId}-${id}`, boardId: id, authorGaii, title: 'T', body: 'x', tags: [], reactions: {}, createdAt: now(), ...(replyTo ? { replyTo: `${replyTo}-${id}` } : {}) });
      await s.createBoard({ id, name: 'Talk', visibility: 'public', ownerGaii: 'keeper@elsewhere', allowedGaiis: [], createdAt: now() });
      await post('notice', p.aliceGhii);
      const N = 40;
      for (let i = 0; i < N; i++) { await post(`bob${i}`, p.bobGhii, 'notice'); await post(`alice${i}`, p.aliceGhii, `bob${i}`); }
      const tell = (who: string) => (e: unknown) => { errors.push(`${who}: ${String((e as Error).message)}`); };
      const bobs = (async () => {
        for (let i = N - 1; i >= 0; i--) await deleteBoardPost({ storage: s, config: configOf() }, as(p.bobGhii), { boardId: id, postId: `bob${i}-${id}` }).catch(tell('bob deletes his reply'));
      })();
      await Promise.all([s.deleteOwner(p.alice).catch(tell('the erasure of alice')), bobs]);
      await s.deleteBoard(id);
    }
    expect(errors).toEqual([]);
  }, 120_000);

  // The control beside it: the same number of posts with no answers, so only the replies differ.
  it.each([['who wrote on one board', false], ['who answered each other', true]])('two people %s are erased at the same moment', async (_who, answered) => {
    const s = storageOf(which);
    const errors: string[] = [];
    for (let round = 0; round < 20; round++) {
      const p = await people(s);
      const id = `board-${randomUUID()}`;
      const post = (postId: string, authorGaii: string, replyTo?: string) => s.createPost({ id: `${postId}-${id}`, boardId: id, authorGaii, title: 'T', body: 'x', tags: [], reactions: {}, createdAt: now(), ...(replyTo ? { replyTo: `${replyTo}-${id}` } : {}) });
      await s.createBoard({ id, name: 'Talk', visibility: 'public', ownerGaii: 'keeper@elsewhere', allowedGaiis: [], createdAt: now() });
      await post('a', p.aliceGhii); await post('b', p.bobGhii);
      await post('b2', p.bobGhii, answered ? 'a' : undefined); await post('a2', p.aliceGhii, answered ? 'b' : undefined);
      for (const a of [p.star, p.scout]) await s.deleteAgent(a);
      const tell = (e: unknown) => { errors.push(String((e as Error).message)); };
      await Promise.all([s.deleteOwner(p.alice).catch(tell), s.deleteOwner(p.bob).catch(tell)]);
      await s.deleteBoard(id);
    }
    expect(errors).toEqual([]);
  }, 120_000);
});
