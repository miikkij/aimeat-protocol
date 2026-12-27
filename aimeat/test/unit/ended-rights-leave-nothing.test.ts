/**
 * @file test/unit/ended-rights-leave-nothing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a deletion or an ended credential must take with it (security review portion 32), on
 *   SQLite and, when DATABASE_URL is set, on PostgreSQL: the notice of a deleted announcement, a reused
 *   name in a group with two erased members, an asker erased while the support thread is refreshed, the
 *   push device of an agent that was removed or changed hands, and of an app whose grant ended.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ended-rights-leave-nothing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { listen } from './credential-table-harness.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { federationSyncRouter } from '../../src/routes/federation-sync.js';
import { appGrantsManageRouter } from '../../src/routes/app-grants-manage.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { deleteOwnerMessage } from '../../src/services/message/direct-message-delete.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createGroupConversation } from '../../src/services/message-group/group.js';
import { refreshSupportParticipants, SUPPORT_ADDRESS } from '../../src/services/message/alias.js';
import { clearErasedGroupMembersOnce } from '../../src/services/conversation/erased-members.js';
import { receivingDevices, registerDevice } from '../../src/services/notifications/push-devices.js';
import { endAgentCredentials } from '../../src/services/agent/credential-cut.js';
import { endApprovalsOfPats } from '../../src/services/owner/pat-approvals.js';
import type { DeliveryCtx } from '../../src/services/message-delivery/delivery.js';

requirePostgresWhenAsked('ended-rights-leave-nothing');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const configOf = (nodeId = NODE): AimeatConfig => ({ ...loadConfig().config, nodeId });
const ctxOf = (s: TestStorage, nodeId = NODE): DeliveryCtx => ({ config: configOf(nodeId), storage: s, peers: new Map() }) as unknown as DeliveryCtx;
async function register(s: TestStorage, name: string, at = now(), node = NODE, roles = ['owner']): Promise<string> {
  const ghii = `${name}@${node}`;
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at });
  await s.createGHII({ ghii, username: name, nodeId: node, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return ghii;
}
const device = (ownerName: string, extra: object) => ({
  ownerName, endpoint: `https://push.example/${randomUUID()}`, keys: { p256dh: randomUUID(), auth: 'a' }, createdAt: now(), lastUsedAt: null, appId: null, registeredBy: null, ...extra,
});

describe.each(names)('portion 32: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('deleting an announcement of a linked node takes its notice', async () => {
    const s = storageOf(which);
    setThisNodeId(NODE);
    const bob = await register(s, `bob${randomUUID().slice(0, 8)}`);
    const peerId = `peer-${randomUUID().slice(0, 8)}`;
    const k = await generateKeyPair();
    const peer = { nodeId: peerId, url: `https://${peerId}.example`, publicKey: k.publicKey, status: 'active', addedAt: now(), lastSeen: now(), allowMessaging: true, allowBroadcast: true, peerMode: 'federation', tier: 'member' } as unknown as PeerInfo;
    const servers: Server[] = [];
    const app = express();
    app.use(express.json());
    app.use(federationSyncRouter(configOf(), s, new Map([[peerId, peer]])));
    const base = await listen(app, servers);
    try {
      const sender = `op@${peerId}`;
      await s.setContactState(bob, sender, 'accepted');
      const fields = { source_node: peerId, broadcast: { senderGhii: sender, body: 'The secret announcement', broadcastId: randomUUID() }, timestamp: now() };
      const signed = JSON.stringify(fields);
      const r = await fetch(`${base}/v1/federation/broadcast`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...fields, signature: await sign(k.privateKey, signed), ...await audienceProof(k.privateKey, signed, NODE) }),
      });
      expect(r.status, await r.clone().text()).toBe(200);
      const quoting = async () => (await s.listMemory(bob, { prefix: NOTIF_PREFIX })).filter(m => JSON.stringify(m.value).includes('The secret announcement'));
      expect(await quoting()).toHaveLength(1);
      const { messages } = await s.listInbox(bob, { page: 1, perPage: 10 } as never) as unknown as { messages: Array<{ id: string; body: string }> };
      const mine = messages.find(m => m.body === 'The secret announcement')!;
      expect(await deleteOwnerMessage(ctxOf(s), { owner: bob.split('@')[0] } as never, mine.id)).toBe(true);
      expect(await quoting()).toHaveLength(0);
    } finally { for (const x of servers) x.close(); }
  });

  it('the operator is asked about a reused name when another member of the group was erased too', async () => {
    const s = storageOf(which);
    const node = `prover-${randomUUID().slice(0, 8)}`;
    setThisNodeId(node);
    const ctx = ctxOf(s, node);
    const tag = randomUUID().slice(0, 8);
    const early = new Date(Date.now() - 10 * 24 * 3_600_000).toISOString();
    const carol = await register(s, `carol${tag}`, early, node);
    const gone = `alice${tag}@${node}`, reused = `dave${tag}@${node}`;
    const g = await createGroupConversation(ctx, { createdBy: gone, participants: [gone, reused, carol], subject: 'Plans' });
    if (!g.ok) throw new Error(g.message);
    const id = g.conversation.id;
    await s.updateConversation(id, { createdBy: 'erased:0123456789abcdef01234567' });
    await s.createDirectMessage({
      id: randomUUID(), ownerGhii: carol, conversationId: id, senderGhii: reused, recipientGhii: `group:${id}`, body: 'From the first dave.',
      status: 'delivered', direction: 'inbound', origin: 'local', originNodeId: node, createdAt: early, deliveredAt: early,
    } as never);
    await register(s, `dave${tag}`, now(), node);
    const ran = await clearErasedGroupMembersOnce(s, ctx.config);
    expect((await s.getConversation(id))!.participants).toEqual([reused, carol]);
    expect(ran?.asked).toBe(1);
  });

  it('an asker erased while the support thread is refreshed is not put back', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const ctx = ctxOf(s);
    await s.updateOwner(p.bob, { roles: ['owner', 'operator'] });
    const g = await createGroupConversation(ctx, { createdBy: p.aliceGhii, participants: [p.aliceGhii], subject: 'Help', alias: SUPPORT_ADDRESS });
    if (!g.ok) throw new Error(g.message);
    const held = holdFirst(s, 'listOwners', 'after');
    const refreshing = refreshSupportParticipants(ctx, ctx.config, (await s.getConversation(g.conversation.id))!);
    await held.began;
    await eraseOwner(s, NODE, p.alice, ctx.config);
    held.release();
    await refreshing;
    held.restore();
    expect((await s.getConversation(g.conversation.id))!.participants).not.toContain(p.aliceGhii);
  });

  it('a device of a removed agent does not receive for the next agent of the name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const d = device(p.alice, { registeredBy: p.star });
    await registerDevice(s, d as never);
    expect(await receivingDevices(s, p.alice)).toHaveLength(1);
    const agent = (await s.getAgent(p.star))!;
    await s.deleteAgent(p.star);
    await s.createAgent({ ...agent, publicKey: 'pk2', createdAt: now() });
    expect((await receivingDevices(s, p.alice)).map(x => x.endpoint)).toEqual([]);
  });

  it('a device the ended holder registered stops when the agent changes hands', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const d = device(p.alice, { registeredBy: p.star, registeredCredentialIssuedAt: new Date(Date.now() - 1000).toISOString() });
    await registerDevice(s, d as never);
    await endAgentCredentials(s, p.star, { key: 'pk2', holderChanged: true, tunnel: null, closeConnections: () => {} });
    expect((await receivingDevices(s, p.alice)).map(x => x.endpoint)).toEqual([]);
  });

  it('a grant ended with its access token takes the app\'s devices, as the owner\'s DELETE does', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const grant = async (app: string, pat: string | null) => {
      const grantId = `appgrant-${randomUUID()}`;
      await s.createAppGrant({ grantId, app, appName: app, appOrigin: 'https://x.example', owner: p.alice, gaii: p.aliceGhii, scopes: ['push:receive'], refreshTokenHash: randomUUID(), createdAt: now(), lastUsedAt: now(), revoked: false, approvedByPat: pat } as never);
      await registerDevice(s, device(p.alice, { appId: app }) as never);
      return grantId;
    };
    const devicesOf = async (app: string) => (await s.listPushSubscriptionsByOwner(p.alice)).filter(x => x.appId === app);
    const first = await grant(`${p.bob}/one.html`, null);
    const patId = randomUUID();
    const second = await grant(`${p.bob}/two.html`, patId);
    const app = express();
    app.use((req, _res, next) => { req.auth = { sub: p.aliceGhii, owner: p.alice, node: NODE, roles: ['owner'], scopes: ['*'] } as never; next(); });
    app.use(appGrantsManageRouter(configOf(), s));
    const servers: Server[] = [];
    const base = await listen(app, servers);
    try {
      const r = await fetch(`${base}/v1/app-grants/${first}`, { method: 'DELETE' });
      expect(r.status, await r.clone().text()).toBe(200);
    } finally { for (const x of servers) x.close(); }
    expect(await devicesOf(`${p.bob}/one.html`)).toHaveLength(0);
    expect((await endApprovalsOfPats(s, p.alice, new Set([patId]))).appGrants).toBe(1);
    expect((await s.getAppGrant(second))!.revoked).toBe(true);
    expect(await devicesOf(`${p.bob}/two.html`)).toHaveLength(0);
  });
});
