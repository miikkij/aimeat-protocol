/**
 * @file test/unit/message-arrival.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the arrival of a direct message writes and tells, for a message written here and
 *   one from another node (services/message/send.ts, services/message/federated-intake.ts):
 *     - the stored row, the notice's link, its reply button and the agent's wake name one conversation;
 *     - a request that waits goes to the inbox when the recipient has accepted an agent of the sender;
 *     - each live `messages` event names a mailbox the message concerns, and nobody else's;
 *     - an attachment of another node is stored as a reference, whatever its descriptor says.
 * @usage pnpm exec vitest run test/unit/message-arrival.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32: C3, C4, F-7d1c367048, F-1850acaffd,
 *     F-38226a335a, F-8ba736d6ee).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { twoProviders, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig } from '../../src/config.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { receiveFederatedMessage, type FederatedWireMessage } from '../../src/services/message/federated-intake.js';
import { deleteOwnerMessage } from '../../src/services/message/direct-message-delete.js';
import { archiveConversations } from '../../src/services/inbox-organize/record.js';
import { dismissConversationNotifications, NOTIF_PREFIX } from '../../src/services/notify.js';
import { conversationIdFor } from '../../src/utils/messaging.js';
import { onChangeEvent, offChangeEvent, onDeliveryEvent, offDeliveryEvent, type ChangeEvent } from '../../src/services/event-bus.js';
import type { DeliveryCtx } from '../../src/services/message-delivery/delivery.js';

const { storageOf } = twoProviders(['sqlite']);
const PEER = 'peer-node-x';
const ctxOf = (s: TestStorage): DeliveryCtx => ({ config: { ...loadConfig().config, nodeId: NODE }, storage: s, peers: new Map() }) as unknown as DeliveryCtx;

async function person(s: TestStorage, base: string, roles = ['owner']): Promise<string> {
  const name = `${base}${randomUUID().slice(0, 8)}`;
  const ghii = `${name}@${NODE}`;
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at });
  await s.createGHII({ ghii, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return ghii;
}

async function agentOf(s: TestStorage, ghii: string, name: string): Promise<string> {
  const gaii = `${name}#${ghii}`;
  await s.createAgent({
    name, owner: ghii.split('@')[0], gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: ['messages:read'], createdAt: now(), lastSeen: now(),
  } as never);
  return gaii;
}

const arrive = (s: TestStorage, message: Partial<FederatedWireMessage> & { senderGhii: string; recipientGhii: string }) =>
  receiveFederatedMessage(ctxOf(s), {
    sourceNode: PEER, peer: { nodeId: PEER, status: 'active' },
    message: { id: randomUUID(), body: 'Hello', createdAt: now(), ...message } as FederatedWireMessage,
  });

const notices = async (s: TestStorage, ghii: string) => (await s.listMemory(ghii, { prefix: NOTIF_PREFIX }))
  .map(r => r.value as { type: string; title: string; body?: string; link?: string; actions?: Array<{ conversationId?: string }> });

/** The mailboxes named by the `messages` events during `work`; a missing name is `everybody`. */
async function toldDuring(work: () => Promise<unknown>): Promise<string[]> {
  const told = new Set<string>();
  const on = (e: ChangeEvent) => { if (e.domain === 'messages') told.add(e.ownerGaii ?? 'everybody'); };
  onChangeEvent(on);
  try { await work(); } finally { offChangeEvent(on); }
  return [...told].sort();
}

describe('a message from another node', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => { for (const c of cleanups.splice(0)) c(); });

  it('names the stored conversation in the notice, the reply button and the agent wake when the peer sends no id', async () => {
    const s = storageOf('sqlite');
    const bob = await person(s, 'bob');
    const bot = await agentOf(s, bob, 'bot');
    const alice = `alice${randomUUID().slice(0, 8)}@${PEER}`;
    await s.setContactState(bob, alice, 'accepted');
    const woken: Array<{ target: string; conversationId: unknown }> = [];
    const on = (e: { target: string; kind: string; payload: unknown }) => { if (e.kind === 'dm.inbound') woken.push({ target: e.target, conversationId: (e.payload as { conversationId: unknown }).conversationId }); };
    onDeliveryEvent(on as never); cleanups.push(() => offDeliveryEvent(on as never));

    expect((await arrive(s, { senderGhii: alice, recipientGhii: bot, deliveryGhii: bob })).status).toBe(200);
    const id = conversationIdFor(alice, bot);
    expect((await s.listConversation(bob, id)).messages).toHaveLength(1);
    const [n] = await notices(s, bob);
    expect(n.link).toBe(`/v1/profile#inbox/${id}`);
    expect(n.actions?.[0].conversationId).toBe(id);
    expect(woken).toEqual([{ target: bot, conversationId: id }]);
    // Reading the thread takes its notice away.
    expect(await dismissConversationNotifications(s, bob, id)).toBe(1);
    expect(await notices(s, bob)).toEqual([]);
  });

  it('names the pair\'s own thread in the notice when the peer names a thread between other people', async () => {
    const s = storageOf('sqlite');
    const [bob, carol] = [await person(s, 'bob'), await person(s, 'carol')];
    const alice = `alice${randomUUID().slice(0, 8)}@${PEER}`;
    await s.setContactState(bob, alice, 'accepted');
    await s.setContactState(bob, carol, 'accepted');
    await sendDirectMessage(ctxOf(s), { senderGhii: carol, recipientGhii: bob, body: 'Between us' });
    await arrive(s, { senderGhii: alice, recipientGhii: bob, conversationId: conversationIdFor(bob, carol) });
    const own = conversationIdFor(alice, bob);
    expect((await s.listConversation(bob, own)).messages.map(m => m.senderGhii)).toEqual([alice]);
    const n = (await notices(s, bob)).find(x => x.title.includes(alice))!;
    expect(n.link).toBe(`/v1/profile#inbox/${own}`);
    expect(n.actions?.[0].conversationId).toBe(own);
  });

  it('names the file in the notice of a message without text, and the agent that sent it', async () => {
    const s = storageOf('sqlite');
    const bob = await person(s, 'bob');
    const alice = `alice${randomUUID().slice(0, 8)}@${PEER}`;
    await s.setContactState(bob, alice, 'accepted');
    await arrive(s, {
      senderGhii: alice, recipientGhii: bob, body: '', sentByAgent: `helper#${alice}`, sentByAgentName: 'Helper',
      attachments: [{ id: 'a1', storageKey: 'plan.pdf', ownerGhii: alice, originNodeId: PEER, mode: 'reference', mime: 'application/pdf', size: 3, name: 'plan.pdf', kind: 'file' }] as never,
    });
    const [n] = await notices(s, bob);
    expect(n.title).toBe(`New message from ${alice} (Helper)`);
    expect(n.body).toContain('plan.pdf');
  });

  it('goes to the inbox once the recipient has accepted an agent of the sender, a waiting request too', async () => {
    const s = storageOf('sqlite');
    const bob = await person(s, 'bob');
    const alice = `alice${randomUUID().slice(0, 8)}@${PEER}`;
    const first = await arrive(s, { senderGhii: alice, recipientGhii: bob });
    expect(first.body).toMatchObject({ data: { state: 'pending' } });
    await s.setContactState(bob, `helper#${alice}`, 'accepted');
    const second = await arrive(s, { senderGhii: alice, recipientGhii: bob });
    expect(second.body).toMatchObject({ data: { state: 'accepted' } });
    expect((await s.getContact(bob, alice))?.state).toBe('accepted');
  });

  it('stays a request from a stranger, and a block refuses', async () => {
    const s = storageOf('sqlite');
    const bob = await person(s, 'bob');
    const alice = `alice${randomUUID().slice(0, 8)}@${PEER}`;
    await arrive(s, { senderGhii: alice, recipientGhii: bob });
    expect((await arrive(s, { senderGhii: alice, recipientGhii: bob })).body).toMatchObject({ data: { state: 'pending' } });
    await s.setContactState(bob, alice, 'blocked');
    const refused = await arrive(s, { senderGhii: alice, recipientGhii: bob });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: { code: 'BLOCKED' } });
  });

  it('stores an attachment as a reference to the sender\'s file, whatever its descriptor says', async () => {
    const s = storageOf('sqlite');
    const bob = await person(s, 'bob');
    const alice = `alice${randomUUID().slice(0, 8)}@${PEER}`;
    const id = randomUUID();
    await arrive(s, {
      id, senderGhii: alice, recipientGhii: bob,
      attachments: [{ id: 'a1', storageKey: 'voice.webm', ownerGhii: bob, originNodeId: NODE, mode: 'duplicate', localKey: 'diary/monday.webm', mime: 'audio/webm', size: 3, name: 'voice.webm', kind: 'audio' }] as never,
    });
    const [att] = (await s.getDirectMessage(id, bob))!.attachments!;
    expect(att).toMatchObject({ mode: 'reference', ownerGhii: alice, originNodeId: PEER, storageKey: 'voice.webm', name: 'voice.webm' });
    expect(att.localKey).toBeUndefined();
  });
});

describe('the live messages event', () => {
  it('names the two mailboxes of a message written here', async () => {
    const s = storageOf('sqlite');
    const [alice, bob] = [await person(s, 'alice'), await person(s, 'bob')];
    expect(await toldDuring(() => sendDirectMessage(ctxOf(s), { senderGhii: alice, recipientGhii: bob, body: 'Hi' }))).toEqual([alice, bob].sort());
  });

  it('names the owner\'s mailbox of a message to an agent', async () => {
    const s = storageOf('sqlite');
    const [alice, bob] = [await person(s, 'alice'), await person(s, 'bob')];
    const bot = await agentOf(s, bob, 'bot');
    expect(await toldDuring(() => sendDirectMessage(ctxOf(s), { senderGhii: alice, recipientGhii: bot, body: 'Hi' }))).toEqual([alice, bob].sort());
  });

  it('names the person of a note to oneself, and the sender of a message to another node', async () => {
    const s = storageOf('sqlite');
    const alice = await person(s, 'alice');
    expect(await toldDuring(() => sendDirectMessage(ctxOf(s), { senderGhii: alice, recipientGhii: alice, body: 'Note' }))).toEqual([alice]);
    expect(await toldDuring(() => sendDirectMessage(ctxOf(s), { senderGhii: alice, recipientGhii: `bob@${PEER}`, body: 'Hi' }))).toContain(alice);
    expect(await toldDuring(() => sendDirectMessage(ctxOf(s), { senderGhii: alice, recipientGhii: `bob@${PEER}`, body: 'Hi' }))).not.toContain('everybody');
  });

  it('names the recipient of a message from another node', async () => {
    const s = storageOf('sqlite');
    const bob = await person(s, 'bob');
    expect(await toldDuring(() => arrive(s, { senderGhii: `alice@${PEER}`, recipientGhii: bob }))).toEqual([bob]);
  });

  it('names the operators of a support message from another node', async () => {
    const s = storageOf('sqlite');
    const op = await person(s, 'erin', ['owner', 'operator']);
    const told = await toldDuring(async () => {
      expect((await arrive(s, { senderGhii: `alice@${PEER}`, recipientGhii: `support@${NODE}`, conversationId: randomUUID(), subject: 'Help' })).status).toBe(200);
    });
    expect(told).toContain(op);
    expect(told).not.toContain('everybody');
  });

  it('names the owner whose message is deleted, or whose list is organised', async () => {
    const s = storageOf('sqlite');
    const [alice, bob] = [await person(s, 'alice'), await person(s, 'bob')];
    const sent = await sendDirectMessage(ctxOf(s), { senderGhii: alice, recipientGhii: bob, body: 'Hi' });
    if (!sent.ok) throw new Error(sent.code);
    expect(await toldDuring(() => archiveConversations(s, bob, [sent.message.conversationId], false))).toEqual([bob]);
    expect(await toldDuring(() => deleteOwnerMessage(ctxOf(s), { owner: bob.split('@')[0] }, sent.message.id))).toEqual([bob]);
  });
});
