/**
 * @file test/unit/message-cleanup-receipts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On SQLite and, when DATABASE_URL is set, on PostgreSQL:
 *     - deleting a message removes its notice, the copies of its files and, with the last copy of the
 *       message, its reactions; the other messages' notices and the owner's own files stay;
 *     - the read receipts of a thread hold the reader at most one request timeout, and stop for a node
 *       that does not answer; a sender on this node is told before the read answers;
 *     - a block takes an address or a bare account name, refuses any other text, and has a limit;
 *     - the summary of a broadcast reads its recipients' threads a few at a time.
 * @usage pnpm exec vitest run test/unit/message-cleanup-receipts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32: F-22213d976a, F-6de19a768c, F-0b28f73b62).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { blockContact, MAX_BLOCKED_CONTACTS } from '../../src/services/contact/block.js';
import { deleteOwnerMessage } from '../../src/services/message/direct-message-delete.js';
import { broadcastSummary } from '../../src/services/message/broadcast.js';
import { sendReadReceipts, type DeliveryCtx } from '../../src/services/message-delivery/delivery.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { DirectMessageRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('message-cleanup-receipts');
const { names: providers, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const ctxOf = (s: TestStorage, over: object = {}, peers = new Map<string, PeerInfo>()): DeliveryCtx =>
  ({ config: { ...loadConfig().config, nodeId: NODE, ...over }, storage: s, peers }) as unknown as DeliveryCtx;

async function person(s: TestStorage, base: string): Promise<string> {
  const name = `${base}${randomUUID().slice(0, 8)}`;
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  return `${name}@${NODE}`;
}
const file = (s: TestStorage, owner: string, key: string) => s.createStorageFile({
  key, ownerGaii: owner, visibility: 'private', mimeType: 'text/plain', size: 5, data: Buffer.from('bytes'), tags: [], createdAt: now(),
} as never);
const notices = async (s: TestStorage, ghii: string) => (await s.listMemory(ghii, { prefix: NOTIF_PREFIX }))
  .map(r => r.value as { type: string; body?: string; actions?: Array<{ replyTo?: string }> });
const as = (ghii: string) => ({ owner: ghii.split('@')[0] });

/** alice writes to bob with one attached file. Accepted, bob has a copy of the file. */
async function sendWithFile(s: TestStorage, alice: string, bob: string, body: string): Promise<DirectMessageRecord> {
  const key = `dm-out/${randomUUID()}.txt`;
  await file(s, alice, key);
  const sent = await sendDirectMessage(ctxOf(s), {
    senderGhii: alice, recipientGhii: bob, body,
    attachments: [{ id: 'at0', ownerGhii: alice, originNodeId: NODE, storageKey: key, mime: 'text/plain', size: 5, name: 'note.txt', kind: 'file', mode: 'reference' }] as never,
  });
  if (!sent.ok) throw new Error(sent.code);
  return sent.message;
}

describe.each(providers)('deleting a message (%s)', (which) => {
  it('takes its notice, its copied file and at last its reactions, and nothing of another message', async () => {
    const s = storageOf(which);
    const [alice, bob] = [await person(s, 'alice'), await person(s, 'bob')];
    await s.setContactState(bob, alice, 'accepted');
    const gone = await sendWithFile(s, alice, bob, 'The one to delete');
    const kept = await sendWithFile(s, alice, bob, 'The one to keep');
    const localKey = async (id: string) => (await s.getDirectMessage(id, bob))!.attachments![0].localKey!;
    const [goneKey, keptKey] = [await localKey(gone.id), await localKey(kept.id)];
    expect(await s.getStorageFileMeta(bob, goneKey)).toBeTruthy();
    await s.addMessageReaction({ messageId: gone.id, reaction: 'ok', reactorGhii: bob, createdAt: now() });

    expect(await deleteOwnerMessage(ctxOf(s), as(bob), gone.id)).toBe(true);

    expect((await notices(s, bob)).map(n => n.body)).toEqual(['The one to keep']);
    expect(await s.getStorageFileMeta(bob, goneKey)).toBeFalsy();
    expect(await s.getStorageFileMeta(bob, keptKey)).toBeTruthy();
    // Alice still has the message, so its reaction is still hers to see.
    expect(await s.listMessageReactions([gone.id])).toHaveLength(1);

    // Alice deletes what she sent: her own file stays hers, and the last copy takes the reaction with it.
    expect(await deleteOwnerMessage(ctxOf(s), as(alice), gone.id)).toBe(true);
    expect(await s.getStorageFileMeta(alice, gone.attachments![0].storageKey)).toBeTruthy();
    expect(await s.listMessageReactions([gone.id])).toHaveLength(0);
    expect(await deleteOwnerMessage(ctxOf(s), as(alice), gone.id)).toBe(false);
  });

  it('takes the notice of a contact request, whose text is the message', async () => {
    const s = storageOf(which);
    const [alice, bob] = [await person(s, 'alice'), await person(s, 'bob')];
    const sent = await sendDirectMessage(ctxOf(s), { senderGhii: alice, recipientGhii: bob, body: 'Hello from a stranger' });
    if (!sent.ok) throw new Error(sent.code);
    expect((await notices(s, bob)).map(n => n.type)).toEqual(['direct_message_request']);
    expect(await deleteOwnerMessage(ctxOf(s), as(bob), sent.message.id)).toBe(true);
    expect(await notices(s, bob)).toEqual([]);
  });
});

describe.each(providers)('blocking by name (%s)', (which) => {
  it('completes a bare account name, and the person is blocked', async () => {
    const s = storageOf(which);
    const [alice, bob] = [await person(s, 'alice'), await person(s, 'bob')];
    const r = await blockContact(ctxOf(s), alice, bob.split('@')[0]);
    expect(r).toMatchObject({ ok: true, contact: { contactId: bob, state: 'blocked' } });
    expect(await sendDirectMessage(ctxOf(s), { senderGhii: bob, recipientGhii: alice, body: 'Hi' })).toMatchObject({ ok: false, code: 'BLOCKED' });
  });

  it('refuses a name nobody has and a text that is no address, and writes no row', async () => {
    const s = storageOf(which);
    const alice = await person(s, 'alice');
    expect(await blockContact(ctxOf(s), alice, `nobody${randomUUID().slice(0, 8)}`)).toMatchObject({ ok: false, status: 404, code: 'RECIPIENT_NOT_FOUND' });
    expect(await blockContact(ctxOf(s), alice, 'bob@mail.example.com')).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    expect(await blockContact(ctxOf(s), alice, '@')).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    expect(await s.listContacts(alice)).toEqual([]);
  });

  it('blocks a person of another node, and a contact whose account is gone', async () => {
    const s = storageOf(which);
    const alice = await person(s, 'alice');
    expect(await blockContact(ctxOf(s), alice, 'bob@other-node')).toMatchObject({ ok: true, contact: { contactId: 'bob@other-node' } });
    const left = `carol${randomUUID().slice(0, 8)}@${NODE}`;
    await s.setContactState(alice, left, 'accepted');
    expect(await blockContact(ctxOf(s), alice, left)).toMatchObject({ ok: true, contact: { state: 'blocked' } });
  });

  it('refuses one more new sender at the limit, and still blocks a known one', async () => {
    const s = storageOf(which);
    const alice = await person(s, 'alice');
    await s.setContactState(alice, 'dave@other-node', 'pending');
    const full = new Proxy(s, {
      get: (t, k) => k === 'listContacts' ? async () => Array.from({ length: MAX_BLOCKED_CONTACTS }, () => ({})) : (typeof (t as never)[k] === 'function' ? ((t as never)[k] as (...a: unknown[]) => unknown).bind(t) : (t as never)[k]),
    });
    expect(await blockContact(ctxOf(full), alice, 'erin@other-node')).toMatchObject({ ok: false, status: 409, code: 'TOO_MANY_BLOCKED' });
    expect(await blockContact(ctxOf(full), alice, 'dave@other-node')).toMatchObject({ ok: true, contact: { state: 'blocked' } });
  });
});

describe('read receipts to another node', () => {
  let server: Server | null = null;
  afterEach(async () => { server?.closeAllConnections(); await new Promise<void>(done => (server ? server.close(() => done()) : done())); server = null; });

  /** A peer that takes a receipt and answers after `ms` (never: null). Counts what it got. */
  async function peerNode(ms: number | null): Promise<{ peers: Map<string, PeerInfo>; got: () => number }> {
    let got = 0;
    server = createServer((_req, res) => { got++; if (ms !== null) setTimeout(() => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); }, ms); });
    await new Promise<void>(done => server!.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    return { peers: new Map([['peer-node-x', { nodeId: 'peer-node-x', url, status: 'active' } as unknown as PeerInfo]]), got: () => got };
  }
  const unread = (n: number, sender: string): DirectMessageRecord[] => Array.from({ length: n }, () => ({
    id: randomUUID(), ownerGhii: `bob@${NODE}`, conversationId: 'c', senderGhii: sender, recipientGhii: `bob@${NODE}`, body: 'x', status: 'delivered', direction: 'inbound', createdAt: now(),
  }) as unknown as DirectMessageRecord);
  const withNodeKey = async (s: TestStorage) => {
    if (await s.getNodeKey()) return;
    const k = await generateKeyPair();
    await s.setNodeKey(k.publicKey, k.privateKey);
  };

  it('holds the reader at most one timeout, and stops for a node that does not answer', async () => {
    const s = storageOf('sqlite');
    await withNodeKey(s);
    const { peers, got } = await peerNode(null);
    await sendReadReceipts(ctxOf(s, { federationTimeoutMs: 300 }, peers), unread(200, 'alice@peer-node-x'), now());
    // Counted, not timed: the call returns while the first unanswered receipt ends (the next may have left).
    expect(got()).toBeLessThanOrEqual(2);
    await new Promise(r => setTimeout(r, 1500));
    expect(got()).toBe(3);
  });

  it('delivers every receipt to a node that answers, and tells a sender here before it returns', async () => {
    const s = storageOf('sqlite');
    await withNodeKey(s);
    const { peers, got } = await peerNode(0);
    const [alice, bob] = [await person(s, 'alice'), await person(s, 'bob')];
    const sent = await sendDirectMessage(ctxOf(s), { senderGhii: alice, recipientGhii: bob, body: 'Hi' });
    if (!sent.ok) throw new Error(sent.code);
    const here = (await s.getDirectMessage(sent.message.id, bob))!;
    await sendReadReceipts(ctxOf(s, { federationTimeoutMs: 5000 }, peers), [here, ...unread(12, 'alice@peer-node-x')], now());
    expect((await s.getDirectMessage(sent.message.id, alice))!.status).toBe('read');
    expect(got()).toBe(12);
  });
});

describe('the summary of a broadcast', () => {
  it('reads the recipients\' threads a few at a time, and answers for each of them', async () => {
    const s = storageOf('sqlite');
    const alice = await person(s, 'alice');
    const broadcastId = randomUUID();
    for (let i = 0; i < 130; i++) {
      await s.createDirectMessage({
        id: randomUUID(), ownerGhii: alice, conversationId: randomUUID(), senderGhii: alice, recipientGhii: `bob${i}@${NODE}`, body: 'News', broadcastId,
        status: 'delivered', direction: 'outbound', origin: 'local', originNodeId: NODE, createdAt: now(),
      } as never);
    }
    let open = 0; let most = 0;
    const counted = new Proxy(s, {
      get: (t, k) => {
        const v = (t as never)[k] as unknown;
        if (typeof v !== 'function') return v;
        if (k !== 'listConversation') return (v as (...a: unknown[]) => unknown).bind(t);
        return async (...a: unknown[]) => {
          most = Math.max(most, ++open);
          await new Promise(r => setTimeout(r, 1));
          try { return await (v as (...x: unknown[]) => unknown).apply(t, a); } finally { open--; }
        };
      },
    });
    const r = await broadcastSummary(counted, alice, broadcastId);
    expect(r).toMatchObject({ total: 130, delivered: 130 });
    expect(most).toBeLessThanOrEqual(20);
  });
});
