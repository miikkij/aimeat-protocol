/**
 * @file test/unit/home-name-taken.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's home computer cannot take the node id of a server this node reaches through a
 *   network's hub. The network's credential names that server's key; a computer under another key that
 *   got the id received the messages for that server's people and stopped the ones they send here.
 *   The same for a server the federation's directory lists. The server's own computer may join.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-name-taken.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (found by the change-prover run on the home computers).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { DirectMessageRecord, Storage } from '../../src/storage/interface.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { encryptionBundle } from '../../src/auth/node-enc-key.js';
import { saveMembership, type Membership } from '../../src/services/federation/network/store.js';
import { MEMBERSHIP_KIND, RULES_KIND, defaultRoles, signDocument, type MembershipCredential, type NetworkRules } from '../../src/services/federation/network/documents.js';
import { buildEnvelope } from '../../src/services/federation/network/relay-envelope.js';
import { receiveRelayed } from '../../src/services/federation-intake/relay-receive.js';
import { deliverDirectMessage } from '../../src/services/message-delivery/delivery.js';
import { storeActiveBook } from '../../src/services/federation/book.js';
import { approveHomeComputer } from '../../src/services/home-link/ops.js';
import { homeComputers } from '../../src/services/home-link-record/store.js';
import { decidePeeringRequest } from '../../src/services/federation/decide-request.js';
import { encodeJoinRequest, joinRequestText } from '../../src/services/home-link-record/contract.js';
import { homeIdOf, setHomeTransport } from '../../src/utils/home-route.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { AimeatConfig } from '../../src/config.js';

const tag = `${process.pid}`;
const paths = { hub: `./test/.home-name-hub-${tag}.db`, r: `./test/.home-name-r-${tag}.db`, s: `./test/.home-name-s-${tag}.db` };
const HUB = 'aimeat-hnm-hub'; const R = 'aimeat-hnm-r'; const S = 'aimeat-hnm-s'; const NET = 'hnmnet';
let hub: Storage; let r: Storage; let s: Storage;
let rPriv = ''; let hubPub = ''; let mS: Membership; let sKeys = { publicKey: '', privateKey: '' };
const peers = new Map<string, PeerInfo>();
const config = { nodeId: R, baseUrl: 'https://r.test', federationTimeoutMs: 1000, homeComputersEnabled: true, homeComputersMaxPerAccount: 0 } as unknown as AimeatConfig;

async function storageWithKey(path: string): Promise<{ st: Storage; pub: string; priv: string }> {
  const st = await createStorage({ provider: 'sqlite', sqlitePath: path });
  const kp = await generateKeyPair();
  await st.setNodeKey(kp.publicKey, kp.privateKey);
  return { st, pub: kp.publicKey, priv: kp.privateKey };
}

async function membershipOf(node: string, pub: string, rules: NetworkRules): Promise<Membership> {
  const expires = new Date(Date.now() + 86_400_000).toISOString();
  const doc: MembershipCredential = {
    kind: MEMBERSHIP_KIND, network: NET, hub: HUB, node_id: node, node_url: `https://${node}.test`, public_key: pub,
    role: 'sisainen', tags: [], serial: `serial-${node}`, rules_version: 1, issued_at: new Date().toISOString(), expires_at: expires,
  };
  return {
    network: NET, hub: HUB, hubUrl: 'https://hub.test', hubPublicKey: hubPub, role: 'sisainen', serial: doc.serial, expiresAt: expires,
    credential: (await signDocument(hub, doc))!, rulesVersion: 1, rules: (await signDocument(hub, rules))!, revocationsVersion: 0,
    joinedAt: new Date().toISOString(),
  };
}

beforeAll(async () => {
  const h = await storageWithKey(paths.hub); hub = h.st; hubPub = h.pub;
  const rr = await storageWithKey(paths.r); r = rr.st; rPriv = rr.priv;
  const ss = await storageWithKey(paths.s); s = ss.st; sKeys = { publicKey: ss.pub, privateKey: ss.priv };
  const rules: NetworkRules = { kind: RULES_KIND, network: NET, hub: HUB, hub_url: 'https://hub.test', name: 'Relay', version: 1, issued_at: new Date().toISOString(), roles: defaultRoles() };
  await saveMembership(r, await membershipOf(R, rr.pub, rules));
  mS = await membershipOf(S, ss.pub, rules);
  for (const name of ['bob', 'carol']) await r.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  // What the hub answers when R asks for the member S (services/federation/network/relay-send.ts lookup).
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).endsWith(`/members/${S}`)
    ? new Response(JSON.stringify({ data: { credential: mS.credential } }), { status: 200, headers: { 'content-type': 'application/json' } })
    : new Response('{}', { status: String(url).endsWith('/members/aimeat-hub-down') ? 503 : 404 }))));
}, 60_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  for (const st of [hub, r, s]) await (st as unknown as { close?: () => void | Promise<void> })?.close?.();
  for (const p of Object.values(paths)) for (const x of ['', '-wal', '-shm']) if (existsSync(p + x)) { try { rmSync(p + x); } catch { /* the test's own scratch file */ } }
});

async function relayed(text: string) {
  const message = { id: randomUUID(), senderGhii: `alice@${S}`, recipientGhii: `bob@${R}`, body: text, subject: null, conversationId: randomUUID(), createdAt: new Date().toISOString() };
  const envelope = await buildEnvelope(s, S, { membership: mS, type: 'message', toNode: R, toBundle: await encryptionBundle(R, rPriv), payload: { message } });
  return receiveRelayed({ config, storage: r, peers }, envelope);
}

/** carol, an ordinary account holder of R, allows a computer that calls itself S and holds a key of its own. */
async function carolJoinsAs(nodeId: string, held?: { publicKey: string; privateKey: string }) {
  const keys = held ?? await generateKeyPair();
  const rq = { to: R, node_id: nodeId, public_key: keys.publicKey, name: 'Laptop', at: new Date().toISOString() };
  const carol = { isPerson: true, via: 'session', kind: 'owner', visitor: false, anonymous: false, owner: 'carol', ownerGhii: `carol@${R}` } as unknown as CallerContext;
  return approveHomeComputer({ config, storage: r, peers }, carol, encodeJoinRequest({ ...rq, signature: await sign(keys.privateKey, joinRequestText(rq)) }));
}

describe('a home computer that names itself as another server of this node\'s network', () => {
  it('does not get the messages of that server\'s people, and theirs still arrive here', async () => {
    const before = await relayed('before');
    expect(before.status, JSON.stringify(before.body)).toBe(200);

    const joined = await carolJoinsAs(S);
    const got: string[] = [];
    const peer = peers.get(S);
    if (peer) {
      // What HomeHub.attach does when the computer connects (services/home-link/internal/hub.ts).
      peer.status = 'active';
      setHomeTransport(homeIdOf(peer.url)!, async (q) => { got.push(`${q.method} ${q.path} ${Buffer.from(q.body).toString('utf8')}`); return new Response('{}', { status: 200 }); });
    }
    const at = new Date().toISOString();
    await deliverDirectMessage({ config, storage: r, peers }, {
      id: randomUUID(), ownerGhii: `bob@${R}`, senderGhii: `bob@${R}`, recipientGhii: `alice@${S}`, body: 'for alice only', subject: null,
      conversationId: randomUUID(), createdAt: at, updatedAt: at, status: 'queued', direction: 'outbound', attachments: [],
    } as never);
    const after = await relayed('after');

    expect({
      joined: joined.ok, carolsComputerRead: got.some(x => x.includes('for alice only')), realServersMessage: after.status,
    }).toEqual({ joined: false, carolsComputerRead: false, realServersMessage: 200 });
    expect(joined).toMatchObject({ status: 409, code: 'ALREADY_PEER' });
  });

  it('is refused while a network cannot say whether the name is one of its servers, and a free name joins', async () => {
    expect(await carolJoinsAs('aimeat-hub-down')).toMatchObject({ ok: false, status: 503, code: 'NETWORK_UNANSWERED' });
    expect(peers.has('aimeat-hub-down')).toBe(false);
    expect(await carolJoinsAs('carols-laptop')).toMatchObject({ ok: true, status: 201 });
  });

  it('does not get a message that was written before it joined, and the sender is told; a new one goes', async () => {
    const got: string[] = [];
    const peer = peers.get('carols-laptop')!;
    peer.status = 'active';
    setHomeTransport(homeIdOf(peer.url)!, async (q) => { got.push(Buffer.from(q.body).toString('utf8')); return new Response('{}', { status: 200 }); });
    const write = async (body: string, at: string) => {
      const m = {
        id: randomUUID(), ownerGhii: `bob@${R}`, senderGhii: `bob@${R}`, recipientGhii: 'dave@carols-laptop', body, subject: null,
        conversationId: randomUUID(), createdAt: at, updatedAt: at, status: 'queued', direction: 'outbound', origin: 'local', originNodeId: R, attachments: [],
      } as never as DirectMessageRecord;
      await r.createDirectMessage(m);
      return { outcome: await deliverDirectMessage({ config, storage: r, peers }, m), stored: await r.getDirectMessage(m.id, `bob@${R}`) };
    };
    // The message is newer than bob's account, which the notice requires, and older than the join.
    const joined = peer.addedAt;
    peer.addedAt = new Date(Date.now() + 60_000).toISOString();
    const old = await write('written before', new Date().toISOString());
    peer.addedAt = joined;
    expect(old).toMatchObject({ outcome: 'undeliverable', stored: { status: 'undeliverable', error: 'written_before_join' } });
    expect(got.join()).not.toContain('written before');
    const bell = await r.listMemory(`bob@${R}`, { prefix: 'notif.' });
    expect(JSON.stringify(bell.map(b => b.value))).toContain('message_not_delivered');
    expect((await write('written after', new Date().toISOString())).outcome).toBe('delivered');
    expect(got.join()).toContain('written after');
  });

  it('may be a server the directory lists only when that entry is a computer with no public address', async () => {
    const card = (node_id: string, url: string) => ({ node_id, url, listed: true });
    await storeActiveBook(r, { book_version: 1, issued_by: HUB, issued_at: new Date().toISOString(), nodes: [card('aimeat-listed', 'https://listed.example'), card('carols-desktop', 'http://localhost:41050')] });
    expect(await carolJoinsAs('aimeat-listed')).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PEER' });
    expect(peers.has('aimeat-listed')).toBe(false);
    expect(await carolJoinsAs('carols-desktop')).toMatchObject({ ok: true, status: 201 });
  });

  it('becomes a server of its own when the operator approves its request: the join ends whole', async () => {
    const at = new Date().toISOString();
    const kp = await generateKeyPair();
    expect(await carolJoinsAs('carols-server', kp)).toMatchObject({ ok: true, status: 201 });
    await r.createPeeringRequest({
      id: 'req-carols-server', fromNodeUrl: 'https://carols.example', fromNodeId: 'carols-server', targetUrl: 'https://carols.example',
      publicKey: kp.publicKey, message: '', status: 'pending', tier: 'visiting', createdAt: at, updatedAt: at,
    });
    expect(await decidePeeringRequest({ storage: r, config, peers }, 'req-carols-server', { decision: 'approve' }, 'bob')).toMatchObject({ ok: true });
    expect(peers.get('carols-server')).toMatchObject({ url: 'https://carols.example', tier: 'visiting', status: 'approved' });
    expect(await r.getFederationPeer('carols-server')).toMatchObject({ url: 'https://carols.example', tier: 'visiting' });
    expect((await homeComputers(r).list(`carol@${R}`)).map(c => c.value.node_id)).not.toContain('carols-server');
  });

  it('may be the network\'s member itself, under the key the network names', async () => {
    expect(await carolJoinsAs(S, sKeys)).toMatchObject({ ok: true, status: 201 });
  });
});
