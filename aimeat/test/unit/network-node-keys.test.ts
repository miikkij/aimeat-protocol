/**
 * @file test/unit/network-node-keys.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node in two networks: the hub of one network must not speak in the name of a member of
 *   the other (services/federation/network/node-keys.ts, security review portion 47). Each attack goes
 *   through the public functions, receiveRelayed and relaySend, and beside each attack stands the use
 *   that keeps working: a first message, a rebuilt node, a node that changed its network.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-node-keys.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** What a hub answers when it is asked for a member: a credential, "no such member", or nothing. */
type HubAnswer = { credential: unknown } | 'none' | 'silent';
const hubs = new Map<string, () => HubAnswer>();
/** Every outbound request; a POST is answered 200. */
const sent: Array<{ url: string; method: string; body: unknown }> = [];
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string, init: { method?: string; body?: string } = {}) => {
    sent.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (init.method === 'POST') return { ok: true, status: 200, json: { data: { ok: true } } };
    const answer = hubs.get(new URL(url).host)?.() ?? 'silent';
    if (answer === 'silent') return { ok: false, reason: 'timeout' };
    if (answer === 'none') return { ok: true, status: 404, json: { error: { code: 'NOT_FOUND' } } };
    return { ok: true, status: 200, json: { data: answer } };
  }),
}));
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: vi.fn(async () => ({ valid: true })),
}));
/** The cards of the nodes, by address: a hub that makes a member up also says where its card is. */
const cards = new Map<string, { nodeId: string; publicKey: string; encryption: unknown }>();
vi.mock('../../src/services/node/card.js', async (orig) => ({
  ...(await orig<typeof import('../../src/services/node/card.js')>()),
  readNodeCard: vi.fn(async (url: string) => (cards.has(url) ? { ok: true, pqPublicKey: null, ...cards.get(url)! } : { ok: false, reason: 'unreachable', detail: 'no card' })),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import express from 'express';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { encryptionBundle } from '../../src/auth/node-enc-key.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import { checkNodeKey } from '../../src/services/federation/network/node-keys.js';
import { mintLinkInvite } from '../../src/services/federation/link-invites.js';
import { acceptConnection } from '../../src/services/federation/network/member.js';
import { admitByHandover, joinByHandover } from '../../src/services/federation/network/agreement-handover.js';
import { putAgreement } from '../../src/services/federation/network/agreement.js';
import { NETWORK_GAII, createNetwork, dropMembership, getHubNetwork, getMembership, issueCredential, saveMembership, type Membership } from '../../src/services/federation/network/store.js';
import { MEMBERSHIP_KIND, RULES_KIND, defaultRoles, signDocument, type MembershipCredential, type NetworkRules, type SignedDocument } from '../../src/services/federation/network/documents.js';
import { buildEnvelope } from '../../src/services/federation/network/relay-envelope.js';
import { receiveRelayed } from '../../src/services/federation-intake/relay-receive.js';
import { relaySend } from '../../src/services/federation/network/relay-send.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { AimeatConfig } from '../../src/config.js';

const tag = `${process.pid}`;
const R = 'aimeat-keys-r';
const paths: string[] = [];
const stores: Storage[] = [];

async function node(name: string): Promise<{ st: Storage; pub: string; priv: string }> {
  const path = `./test/.node-keys-${name}-${tag}.db`;
  paths.push(path);
  const st = await createStorage({ provider: 'sqlite', sqlitePath: path });
  stores.push(st);
  const kp = await generateKeyPair();
  await st.setNodeKey(kp.publicKey, kp.privateKey);
  return { st, pub: kp.publicKey, priv: kp.privateKey };
}

interface Net { id: string; hub: string; host: string; st: Storage; pub: string; rules: SignedDocument }
interface Sender { st: Storage; pub: string; priv: string }
let r: { st: Storage; pub: string; priv: string };
let first: Net;   // the network the real member belongs to
let other: Net;   // another network R is also in
let real: Sender; // the key that is really that node's
let fake: Sender; // the key the other network's hub makes up
const config = { nodeId: R, baseUrl: 'https://r.test', federationTimeoutMs: 500 } as unknown as AimeatConfig;

async function net(id: string): Promise<Net> {
  const hub = `aimeat-keys-hub-${id}`;
  const h = await node(`hub-${id}`);
  const rules: NetworkRules = { kind: RULES_KIND, network: id, hub, hub_url: `https://${id}.test`, name: id, version: 1, issued_at: new Date().toISOString(), roles: defaultRoles() };
  return { id, hub, host: `${id}.test`, st: h.st, pub: h.pub, rules: (await signDocument(h.st, rules))! };
}

/** A credential the hub of `n` signs, whoever the key belongs to. */
async function credential(n: Net, nodeId: string, pub: string, issuedAt = new Date().toISOString(), url = `https://${nodeId}.test`): Promise<SignedDocument> {
  const doc: MembershipCredential = {
    kind: MEMBERSHIP_KIND, network: n.id, hub: n.hub, node_id: nodeId, node_url: url, public_key: pub,
    role: 'sisainen', tags: [], serial: randomUUID(), rules_version: 1, issued_at: issuedAt, expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };
  return (await signDocument(n.st, doc))!;
}

async function membership(n: Net, nodeId: string, pub: string, issuedAt?: string): Promise<Membership> {
  const cred = await credential(n, nodeId, pub, issuedAt);
  const doc = JSON.parse(cred.text) as MembershipCredential;
  return {
    network: n.id, hub: n.hub, hubUrl: `https://${n.host}`, hubPublicKey: n.pub, role: 'sisainen', serial: doc.serial, expiresAt: doc.expires_at,
    credential: cred, rulesVersion: 1, rules: n.rules, revocationsVersion: 0, joinedAt: new Date().toISOString(),
  };
}

/** A message `from` sends, handed to R through the hub of `n`, under a credential that hub signed for `key`. */
async function through(n: Net, from: string, key: Sender, opts: { peers?: Map<string, PeerInfo>; issuedAt?: string } = {}) {
  const envelope = await envelopeFrom(n, from, key, opts.issuedAt);
  return { envelope, ...(await deliver(envelope, opts.peers)) };
}
async function envelopeFrom(n: Net, from: string, key: Sender, issuedAt?: string) {
  const message = { id: randomUUID(), senderGhii: `alice@${from}`, recipientGhii: `bob@${R}`, body: 'hello', subject: null, conversationId: randomUUID(), createdAt: new Date().toISOString() };
  return (await buildEnvelope(key.st, from, { membership: await membership(n, from, key.pub, issuedAt), type: 'message', toNode: R, toBundle: await encryptionBundle(R, r.priv), payload: { message } }))!;
}
async function deliver(envelope: unknown, peers = new Map<string, PeerInfo>()) {
  const out = await receiveRelayed({ config, storage: r.st, peers }, envelope);
  return { status: out.status, code: (out.body as { error?: { code?: string } }).error?.code };
}

const codesOfIncidents = async (nodeId: string): Promise<string[]> => (await r.st.listAllMemory({ limit: 500 })).items
  .filter(i => i.key.startsWith('security.incident.') && JSON.stringify(i.value).includes(nodeId)).map(i => (i.value as { code: string }).code);

/** Let the once-a-minute rules pass: what the record says it did a moment ago, it did ten minutes ago. */
async function laterFor(nodeId: string): Promise<void> {
  const rec = (await r.st.getMemory(NETWORK_GAII, `nodekey.${nodeId}`))!;
  const before = new Date(Date.now() - 600_000).toISOString();
  const v = rec.value as { at: string; disputes?: Array<{ at: string }> };
  await r.st.setMemory({ ...rec, value: { ...v, at: before, ...(v.disputes ? { disputes: v.disputes.map(d => ({ ...d, at: before })) } : {}) }, version: rec.version + 1 });
}

/** A node id nobody used yet, so each test decides what this node knows. */
let n = 0;
const fresh = (): string => `aimeat-keys-member-${++n}`;

beforeAll(async () => {
  r = await node('r');
  first = await net('first');
  other = await net('other');
  real = await node('real');
  fake = await node('fake');
  await r.st.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
}, 60_000);

beforeEach(async () => {
  hubs.clear();
  sent.length = 0;
  hubs.set(first.host, () => 'none');
  hubs.set(other.host, () => 'none');
  await saveMembership(r.st, await membership(first, R, r.pub));
  await saveMembership(r.st, await membership(other, R, r.pub));
});

afterAll(async () => {
  for (const st of stores) await (st as unknown as { close?: () => void | Promise<void> })?.close?.();
  for (const p of paths) for (const x of ['', '-wal', '-shm']) if (existsSync(p + x)) { try { rmSync(p + x); } catch { /* scratch */ } }
});

describe('a relayed message in the name of a member of another network', () => {
  it('ATTACK: is refused while the first network names the real key, and the operator is told once', async () => {
    const bob = fresh();
    const cred = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: cred }));
    expect((await through(first, bob, real)).status).toBe(200);
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
    expect(await codesOfIncidents(bob)).toEqual(['NODE_KEY_DISPUTE']);
    // The real node still gets through.
    expect((await through(first, bob, real)).status).toBe(200);
  });

  it('ATTACK: is refused on the first contact too, when the two networks disagree', async () => {
    const bob = fresh();
    const cred = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: cred }));
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
    expect(await codesOfIncidents(bob)).toEqual(['NODE_KEY_DISPUTE']);
  });

  it('the operator settles it by leaving the network that names the wrong key', async () => {
    const bob = fresh();
    const [good, bad] = [await credential(first, bob, real.pub), await credential(other, bob, fake.pub)];
    hubs.set(first.host, () => ({ credential: good }));
    hubs.set(other.host, () => ({ credential: bad }));
    expect(await through(other, bob, fake)).toMatchObject({ status: 403 });
    await laterFor(bob);
    expect(await through(first, bob, real), 'the two still disagree').toMatchObject({ status: 403 });
    await dropMembership(r.st, { network: other.id, hub: other.hub });
    await laterFor(bob);
    expect((await through(first, bob, real)).status).toBe(200);
  });

  it('ATTACK: this node\'s own id is nobody else\'s', async () => {
    expect(await through(other, R, fake)).toMatchObject({ status: 400, code: 'OWN_NODE_ID' });
  });

  it('ATTACK: a node known from before by its encryption key is held to that key', async () => {
    const bob = fresh();
    const now = new Date().toISOString();
    const bundle = await encryptionBundle(bob, real.priv);
    await r.st.setMemory({ key: `enc.${bob}`, ownerGaii: NETWORK_GAII, value: { ...bundle, public_key: real.pub }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    const cred = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: cred }));
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
    expect((await through(first, bob, real)).status).toBe(200);
  });

  it('ATTACK: the key of a parked link still says whose id it is', async () => {
    const bob = fresh();
    const row = { nodeId: bob, url: `https://${bob}.test`, publicKey: real.pub, status: 'suspended', addedAt: new Date().toISOString(), lastSeen: new Date().toISOString(), allowMessaging: true, tier: 'member' } as unknown as PeerInfo;
    expect((await through(other, bob, fake, { peers: new Map([[bob, row]]) })).status).toBe(403);
  });
});

const hoursAgo = (h: number): string => new Date(Date.now() - h * 3_600_000).toISOString();

describe('a network that repeats the real key first', () => {
  it('ATTACK: does not become the one that may change it, whichever hub was away when the node was first seen', async () => {
    const bob = fresh();
    const cred = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: cred }));
    hubs.set(other.host, () => 'silent');
    expect((await through(first, bob, real)).status).toBe(200);
    await laterFor(bob);
    expect((await through(other, bob, real, { issuedAt: hoursAgo(1) })).status).toBe(200);
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
    expect(await codesOfIncidents(bob)).toEqual(['NODE_KEY_DISPUTE']);
    expect((await through(first, bob, real)).status).toBe(200);
  });

  it('ATTACK: nor does the network that was seen first, while another still names the key', async () => {
    const bob = fresh();
    const cred = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: cred }));
    expect((await through(other, bob, real, { issuedAt: hoursAgo(1) })).status).toBe(200);
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
    hubs.set(first.host, () => 'silent');
    await laterFor(bob);
    expect(await through(other, bob, fake)).toMatchObject({ status: 503, code: 'KEY_UNCONFIRMED' });
    expect((await through(first, bob, real)).status).toBe(200);
  });

  it('ATTACK: a key kept from before does not go to the first network that repeats it', async () => {
    const bob = fresh();
    const now = new Date().toISOString();
    const bundle = await encryptionBundle(bob, real.priv);
    await r.st.setMemory({ key: `enc.${bob}`, ownerGaii: NETWORK_GAII, value: { public_key: real.pub, encryption: bundle }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    hubs.set(first.host, () => 'silent');
    expect((await through(other, bob, real, { issuedAt: hoursAgo(1) })).status).toBe(200);
    expect(await through(other, bob, fake)).toMatchObject({ status: 503 });
    const good = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: good }));
    await laterFor(bob);
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
  });

  it('ATTACK: a dispute is not settled by one hub being away for a moment', async () => {
    const bob = fresh();
    const cred = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: cred }));
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
    await laterFor(bob);
    hubs.set(first.host, () => 'silent');
    expect(await through(other, bob, fake)).toMatchObject({ status: 503, code: 'KEY_UNCONFIRMED' });
  });

  it('ATTACK: a direct link through the second network is not made under the disputed key', async () => {
    const bob = fresh();
    const cred = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: cred }));
    const peers = new Map<string, PeerInfo>();
    const rules = JSON.parse(other.rules.text) as NetworkRules;
    const accept = async (key: string) => acceptConnection({ storage: r.st, config, peers }, {
      membership: (await getMembership(r.st, other.id, other.hub))!, rules, credential: JSON.parse((await credential(other, bob, key)).text) as MembershipCredential,
    });
    expect(await accept(fake.pub)).toMatchObject({ ok: false, status: 403, code: 'KEY_MISMATCH' });
    expect(peers.has(bob)).toBe(false);
    const carol = fresh();
    hubs.set(first.host, () => 'none');
    const theirs = JSON.parse((await credential(other, carol, real.pub)).text) as MembershipCredential;
    expect((await acceptConnection({ storage: r.st, config, peers }, { membership: (await getMembership(r.st, other.id, other.hub))!, rules, credential: theirs })).ok, 'the designed use').toBe(true);
    expect(peers.get(carol)).toMatchObject({ status: 'active', publicKey: real.pub });
  });
});

describe('the key before the present one', () => {
  it('ATTACK: a made-up key that was replaced does not come back with an old date on its credential', async () => {
    const bob = fresh();
    // The hub of `other` names a made-up key before bob is a member of `first`.
    expect((await through(other, bob, fake, { issuedAt: hoursAgo(2) })).status).toBe(200);
    // Bob joins `first`; asked, the hub of `other` says the real key too.
    const [good, says] = [await credential(first, bob, real.pub), await credential(other, bob, real.pub)];
    hubs.set(first.host, () => ({ credential: good }));
    hubs.set(other.host, () => ({ credential: says }));
    expect((await through(first, bob, real)).status).toBe(200);
    expect(await codesOfIncidents(bob)).toEqual(['NODE_KEY_REPLACED']);
    expect((await through(other, bob, fake)).status, 'with a present date').toBe(403);
    expect((await through(other, bob, fake, { issuedAt: hoursAgo(1) })).status, 'with an old date').toBe(403);
  });

  it('ATTACK: nor when the network that made it up brings the real key itself, and another names it later', async () => {
    const bob = fresh();
    hubs.set(first.host, () => 'none');
    expect((await through(other, bob, fake, { issuedAt: hoursAgo(2) })).status).toBe(200);
    expect((await through(other, bob, real)).status).toBe(200);
    const good = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: good }));
    expect((await through(first, bob, real)).status).toBe(200);
    expect((await through(other, bob, fake, { issuedAt: hoursAgo(1) })).status).toBe(403);
  });

  it('ATTACK: nor before the member\'s other network is heard, which is asked first', async () => {
    const bob = fresh();
    const early = hoursAgo(5);
    expect((await through(other, bob, fake, { issuedAt: early })).status, 'first sight, nobody disagrees').toBe(200);
    expect((await through(other, bob, real, { issuedAt: hoursAgo(3) })).status, 'other names the real key').toBe(200);
    const good = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: good }));
    await laterFor(bob);
    expect(await through(other, bob, fake, { issuedAt: early })).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
    hubs.set(first.host, () => 'silent');
    await laterFor(bob);
    expect(await through(other, bob, fake, { issuedAt: early }), 'the old key is forgotten').toMatchObject({ status: 503, code: 'KEY_UNCONFIRMED' });
  });

  it('ATTACK: nor when the member\'s other network carried the first one\'s word through an agreement', async () => {
    const bob = fresh();
    const [o, f] = [{ network: other.id, hub: other.hub }, { network: first.id, hub: first.hub }];
    const says = (key: Sender, via: typeof o, h: number) => checkNodeKey({ storage: r.st, config, peers: new Map() }, { node: bob, key: key.pub, voucher: o, via, issuedAt: hoursAgo(h) });
    // `other` names a made-up key, then the real one, to this node itself and through its agreement with `first`.
    for (const [key, h] of [[fake, 5], [real, 3]] as Array<[Sender, number]>) for (const via of [o, f]) expect(await says(key, via, h)).toEqual({ ok: true });
    // Bob joins `first` itself, which never named the made-up key.
    const good = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: good }));
    await laterFor(bob);
    expect(await says(fake, o, 5)).toMatchObject({ ok: false, status: 403, code: 'KEY_MISMATCH' });
  });

  it('the networks are asked once a minute about it, and one that is away makes the answer "try again"', async () => {
    const bob = fresh();
    const early = hoursAgo(5);
    expect((await through(other, bob, fake, { issuedAt: early })).status).toBe(200);
    expect((await through(other, bob, real, { issuedAt: hoursAgo(3) })).status).toBe(200);
    hubs.set(first.host, () => 'silent');
    expect(await through(other, bob, fake, { issuedAt: early })).toMatchObject({ status: 503, code: 'KEY_UNCONFIRMED' });
    hubs.set(first.host, () => 'none');
    await laterFor(bob);
    expect((await through(other, bob, fake, { issuedAt: early })).status, 'the network does not know the node').toBe(200);
    const asked = sent.length;
    expect((await through(other, bob, fake, { issuedAt: early })).status).toBe(200);
    expect(sent.length, 'no hub was asked again').toBe(asked);
  });
});

/** A live member of a network this node runs, under its real key; the link to it was removed. */
async function ownMember(): Promise<{ bob: string; net: string }> {
  const bob = fresh();
  const net = `own-${bob}`;
  const roles = defaultRoles().map((x, i) => (i === defaultRoles().length - 1 ? { ...x, join: 'open' as const } : x));
  await createNetwork(r.st, config, { id: net, name: 'own', createdBy: 'bob', roles } as never);
  await issueCredential(r.st, config, net, { nodeId: bob, nodeUrl: `https://${bob}.test`, publicKey: real.pub, role: 'sisainen' });
  return { bob, net };
}

describe('a member of a network this node itself runs', () => {
  it('ATTACK: the hub of another network does not speak in its name', async () => {
    const { bob } = await ownMember();
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
    expect((await through(other, bob, real)).status, 'the member itself').toBe(200);
  });
});

describe('a node that is being rebuilt', () => {
  it('ATTACK: another network cannot name a third key before the new one is heard', async () => {
    const bob = fresh();
    expect((await through(first, bob, real, { issuedAt: hoursAgo(2) })).status).toBe(200);
    expect((await through(other, bob, real, { issuedAt: hoursAgo(2) })).status).toBe(200);
    // Bob was rebuilt and joined `first` again: its hub names the new key. Nobody wrote to this node yet.
    const rebuilt = await generateKeyPair();
    const renewed = await credential(first, bob, rebuilt.publicKey);
    hubs.set(first.host, () => ({ credential: renewed }));
    expect(await through(other, bob, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
  });

  it('ATTACK: is not kept waiting by another network that repeats a made-up key', async () => {
    const bob = fresh();
    expect((await through(first, bob, real, { issuedAt: hoursAgo(2) })).status).toBe(200);
    const kp = await node('rebuilt');
    const current = await credential(first, bob, kp.pub);
    hubs.set(first.host, () => ({ credential: current }));
    expect((await through(other, bob, fake)).status).not.toBe(200);
    expect((await through(first, bob, kp)).status).toBe(200);
  });
});

describe('a link or an admission a network makes', () => {
  const connect = async (bob: string, key: string, peers: Map<string, PeerInfo>) => acceptConnection({ storage: r.st, config, peers }, {
    membership: (await getMembership(r.st, other.id, other.hub))!, rules: JSON.parse(other.rules.text) as NetworkRules,
    credential: JSON.parse((await credential(other, bob, key)).text) as MembershipCredential,
  });
  const knownInFirst = async (): Promise<string> => {
    const bob = fresh();
    const good = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: good }));
    return bob;
  };

  it('ATTACK: does not replace the link the operator made while the other hubs were asked', async () => {
    const bob = fresh();
    const peers = new Map<string, PeerInfo>();
    const own = { nodeId: bob, url: 'https://own.test', publicKey: real.pub, status: 'active', addedAt: hoursAgo(0), lastSeen: hoursAgo(0), allowMessaging: false, tier: 'contact' } as unknown as PeerInfo;
    hubs.set(first.host, () => { peers.set(bob, own); return 'none'; });
    await connect(bob, fake.pub, peers);
    expect(peers.get(bob)).toMatchObject({ publicKey: real.pub, tier: 'contact', url: 'https://own.test' });
  });

  it('ATTACK: a link the operator parks while a connect reads it stays parked', async () => {
    const bob = fresh();
    const peers = new Map<string, PeerInfo>();
    const rules = JSON.parse(other.rules.text) as NetworkRules;
    const by = async (st: Storage, from: Net) => acceptConnection({ storage: st, config, peers }, {
      membership: (await getMembership(r.st, from.id, from.hub))!, rules: { ...rules, network: from.id, hub: from.hub },
      credential: JSON.parse((await credential(from, bob, real.pub)).text) as MembershipCredential,
    });
    // `other` made the link, and it is down when Bob connects through `first`.
    expect((await by(r.st, other)).ok).toBe(true);
    peers.set(bob, { ...peers.get(bob)!, status: 'offline' });
    await r.st.saveFederationPeer(peers.get(bob)! as never);
    let parked = false;
    // The operator's Park lands while linkPeer reads who made the row (relations.ts networkMadeRow).
    const st = new Proxy(r.st, { get: (t, p) => {
      const v = (t as never as Record<string | symbol, unknown>)[p];
      if (typeof v !== 'function') return v;
      if (p !== 'getMemory') return v.bind(t);
      return async (...a: unknown[]) => {
        const stack = new Error().stack ?? '';
        const out = await (v as (...x: unknown[]) => unknown).apply(t, a);
        if (!parked && JSON.stringify(a).includes(bob) && stack.includes('networkMadeRow')) {
          parked = true;
          peers.set(bob, { ...peers.get(bob)!, status: 'suspended' });
          await r.st.saveFederationPeer(peers.get(bob)! as never);
        }
        return out;
      };
    } });
    await by(st, first);
    expect(parked, 'the operator parked it during the read').toBe(true);
    expect(peers.get(bob)?.status).toBe('suspended');
  });

  it('ATTACK: a handover does not admit a member of another network under another key', async () => {
    const bob = await knownInFirst();
    await createNetwork(r.st, config, { id: 'own-net', name: 'own', createdBy: 'bob' });
    const peers = new Map<string, PeerInfo>();
    // The admission reads the agreement as it is stored: active, with the partner's handover.
    await putAgreement(r.st, 'agr-keys', () => ({
      id: 'agr-keys', network: 'own-net', state: 'active', signed: { text: '{}', signatures: {} }, valid_until: hoursAgo(-24), proposed_at: hoursAgo(1),
      handover: { text: JSON.stringify({ from: { network: other.id, hub: other.hub } }), signature: 's' },
    }) as never);
    const admit = async (id: string, key: string) => admitByHandover({ storage: r.st, config, peers } as never, {
      agreement: { id: 'agr-keys', network: 'own-net' } as never, credential: JSON.parse((await credential(other, id, key)).text) as MembershipCredential,
      role: defaultRoles()[0]!.id, nodeUrl: `https://${id}.test`,
    });
    expect(await admit(bob, fake.pub)).toMatchObject({ ok: false, status: 403, code: 'KEY_MISMATCH' });
    expect(peers.has(bob)).toBe(false);
    expect((await getHubNetwork(r.st, 'own-net'))!.members).toEqual([]);
    hubs.set(first.host, () => 'none');
    const carol = fresh();
    expect(await admit(carol, real.pub), 'the designed use').toMatchObject({ ok: true });
    expect(peers.get(carol)).toMatchObject({ publicKey: real.pub, status: 'active' });
  });

  it('ATTACK: a handover does not lead to a new hub that takes the id of another network\'s member', async () => {
    const bob = await knownInFirst();
    const m = (await getMembership(r.st, other.id, other.hub))!;
    sent.length = 0;
    const to = { network: 'taken-over', hub: bob, hub_url: `https://made-up-${bob}.test`, keys: { publicKey: fake.pub, pqPublicKey: null } };
    expect(await joinByHandover({ storage: r.st, config, peers: new Map() } as never, m, { id: 'agr-keys', to })).toMatchObject({ ok: false, status: 403, code: 'KEY_MISMATCH' });
    expect(sent.filter(s => s.method === 'POST'), 'this node\'s credential went nowhere').toEqual([]);
  });

  it('ATTACK: the hub of a network this node is in is known by the key its membership was signed with', async () => {
    expect(await through(other, first.hub, fake)).toMatchObject({ status: 403, code: 'KEY_MISMATCH' });
  });

  it('ATTACK: a network that came first through an agreement counts when this node is a member of it too', async () => {
    const bob = fresh();
    expect((await through(first, bob, real, { issuedAt: hoursAgo(1) })).status).toBe(200);
    // The record as it is when `first` was reached through the network `other` before this node joined it.
    const rec = (await r.st.getMemory(NETWORK_GAII, `nodekey.${bob}`))!;
    const v = rec.value as { vouchers: unknown[] };
    await r.st.setMemory({ ...rec, value: { ...v, vouchers: [{ voucher: { network: first.id, hub: first.hub }, via: { network: other.id, hub: other.hub } }] }, version: rec.version + 1 });
    hubs.set(first.host, () => 'silent');
    expect(await through(other, bob, fake)).toMatchObject({ status: 503, code: 'KEY_UNCONFIRMED' });
  });
});

describe('a node that comes in under no network\'s word', () => {
  /** POST /v1/federation/peer/introduce on this node, signed with `key`. */
  async function introduce(nodeId: string, key: Sender, extra: Record<string, unknown>, own: Partial<AimeatConfig> = {}, peers = new Map<string, PeerInfo>(), st: Storage = r.st) {
    const app = express().use(express.json());
    const router = express.Router();
    registerIntroduceRoutes(router, { ...config, extensionHooks: {}, ...own } as AimeatConfig, st, peers);
    // A throw in the route answers its own message, so a broken fixture says what it lacks.
    app.use(router).use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(500).json({ error: { code: err.stack } }); });
    const server = app.listen(0);
    try {
      const url = `https://${nodeId}.test`;
      const timestamp = new Date().toISOString();
      const signed = `${nodeId}${url}${timestamp}`;
      const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1/federation/peer/introduce`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          node_id: nodeId, node_url: url, public_key: key.pub, role: 'contributor', timestamp, signature: await sign(key.priv, signed),
          ...(await audienceProof(key.priv, signed, R)), ...extra,
        }),
      });
      return { status: res.status, code: ((await res.json()) as { error?: { code?: string } }).error?.code, link: peers.get(nodeId)?.publicKey ?? null };
    } finally { await new Promise(done => server.close(done)); }
  }
  const memberOfFirst = async (): Promise<string> => {
    const bob = fresh();
    const good = await credential(first, bob, real.pub);
    hubs.set(first.host, () => ({ credential: good }));
    return bob;
  };

  it('ATTACK: an open join does not take the id of another network\'s member, and the member itself may join', async () => {
    const bob = await memberOfFirst();
    expect(await introduce(bob, fake, {}, { federationOpenJoin: true })).toEqual({ status: 409, code: 'PEER_KEY_MISMATCH', link: null });
    expect(await codesOfIncidents(bob)).toEqual(['NODE_KEY_DISPUTE']);
    expect(await introduce(bob, real, {}, { federationOpenJoin: true })).toMatchObject({ status: 200, link: real.pub });
  });

  it('ATTACK: nor does the open role of a network this node runs', async () => {
    const bob = await memberOfFirst();
    const net = `open-${bob}`;
    const roles = defaultRoles().map((x, i) => (i === defaultRoles().length - 1 ? { ...x, join: 'open' as const } : x));
    await createNetwork(r.st, config, { id: net, name: 'open', createdBy: 'bob', roles } as never);
    if (!(await getHubNetwork(r.st, net))!.roles.some(x => x.join === 'open')) throw new Error('the fixture network has no open role');
    expect(await introduce(bob, fake, { open_network: net })).toEqual({ status: 409, code: 'PEER_KEY_MISMATCH', link: null });
    expect((await getHubNetwork(r.st, net))!.members).toEqual([]);
    expect(await introduce(bob, real, { open_network: net })).toMatchObject({ status: 200, link: real.pub });
  });

  it('ATTACK: nor does a code that names no node, which stays unused; a code that names the node admits it', async () => {
    const bob = await memberOfFirst();
    const loose = await mintLinkInvite(r.st, { tier: 'contact', createdBy: 'bob', ttlHours: 1 });
    expect(await introduce(bob, fake, { invite_token: loose.token })).toEqual({ status: 409, code: 'PEER_KEY_MISMATCH', link: null });
    expect(await introduce(bob, real, { invite_token: loose.token }), 'the code was not used up').toMatchObject({ status: 200, link: real.pub });
    const carol = await memberOfFirst();
    const named = await mintLinkInvite(r.st, { tier: 'contact', createdBy: 'bob', ttlHours: 1, nodeId: carol });
    expect(await introduce(carol, fake, { invite_token: named.token }), 'the operator decided').toMatchObject({ status: 200, link: fake.pub });
  });

  it('ATTACK: nor does any of them take the id of a member of a network this node itself runs', async () => {
    const { bob, net } = await ownMember();
    expect(await introduce(bob, fake, {}, { federationOpenJoin: true })).toEqual({ status: 409, code: 'PEER_KEY_MISMATCH', link: null });
    const loose = await mintLinkInvite(r.st, { tier: 'contact', createdBy: 'bob', ttlHours: 1 });
    expect(await introduce(bob, fake, { invite_token: loose.token })).toEqual({ status: 409, code: 'PEER_KEY_MISMATCH', link: null });
    // The network's own open role answers by the network's own rule.
    expect(await introduce(bob, fake, { open_network: net })).toEqual({ status: 409, code: 'MEMBER_KEY_MISMATCH', link: null });
    expect(await introduce(bob, real, { invite_token: loose.token }), 'the member itself, and the code was not used up').toMatchObject({ status: 200, link: real.pub });
  });

  it('ATTACK: a link the operator makes while the hubs are asked is not replaced, by an open join, an open role or a code', async () => {
    const { net } = await ownMember();
    const loose = await mintLinkInvite(r.st, { tier: 'contact', createdBy: 'bob', ttlHours: 1 });
    for (const [extra, own] of [[{}, { federationOpenJoin: true }], [{ open_network: net }, {}], [{ invite_token: loose.token }, {}]] as Array<[Record<string, unknown>, Partial<AimeatConfig>]>) {
      const bob = fresh();
      const peers = new Map<string, PeerInfo>();
      const made = { nodeId: bob, url: `https://${bob}.test`, publicKey: real.pub, status: 'active', tier: 'partner', addedAt: hoursAgo(0), lastSeen: hoursAgo(0) } as unknown as PeerInfo;
      hubs.set(first.host, () => { peers.set(bob, made); return 'none'; });
      expect(await introduce(bob, fake, extra, own, peers)).toEqual({ status: 409, code: 'CONFLICT', link: real.pub });
      expect(peers.get(bob)).toBe(made);
      expect((await getHubNetwork(r.st, net))!.members.some(m => m.nodeId === bob)).toBe(false);
    }
    hubs.set(first.host, () => 'none');
    const carol = fresh();
    expect(await introduce(carol, real, { invite_token: loose.token }), 'the code was not used up').toMatchObject({ status: 200, link: real.pub });
  });

  /** This node's storage, which runs `then` once, right after the network `net` first lists `nodeId` as a member. */
  function afterIssue(net: string, nodeId: string, then: () => Promise<void> | void): Storage {
    let done = false;
    return new Proxy(r.st, { get: (t, p) => {
      const v = (t as never as Record<string | symbol, unknown>)[p];
      if (typeof v !== 'function') return v;
      if (p !== 'setMemoryIfVersion') return v.bind(t);
      return async (...a: unknown[]) => {
        const out = await (v as (...x: unknown[]) => unknown).apply(t, a);
        if (out && !done && (await getHubNetwork(r.st, net))?.members.some(m => m.nodeId === nodeId)) { done = true; await then(); }
        return out;
      };
    } });
  }
  const codeFor = async (nodeId: string, network: string) => (await mintLinkInvite(r.st, { tier: 'contact', createdBy: 'bob', ttlHours: 1, nodeId, network, role: 'sisainen' } as never)).token;

  it('ATTACK: an open join that loses to the member\'s own code does not withdraw the member', async () => {
    const { net } = await ownMember();
    const bob = fresh();
    const peers = new Map<string, PeerInfo>();
    const token = await codeFor(bob, net);
    let own: unknown = null;
    const st = afterIssue(net, bob, async () => { own = await introduce(bob, real, { invite_token: token }, {}, peers); });
    expect(await introduce(bob, fake, { open_network: net }, {}, peers, st)).toEqual({ status: 409, code: 'CONFLICT', link: real.pub });
    expect(own, 'the member joined with the code that names it').toMatchObject({ status: 200 });
    const entries = (await getHubNetwork(r.st, net))!.members.filter(m => m.nodeId === bob);
    expect(entries.map(m => [m.publicKey === real.pub, !m.revokedAt])).toEqual([[false, false], [true, true]]);
  });

  it('ATTACK: a credential issued to another key than the link the operator just made is withdrawn', async () => {
    const { net } = await ownMember();
    const bob = fresh();
    const peers = new Map<string, PeerInfo>();
    const made = { nodeId: bob, url: `https://${bob}.test`, publicKey: real.pub, status: 'active', tier: 'partner', addedAt: hoursAgo(0), lastSeen: hoursAgo(0) } as unknown as PeerInfo;
    const st = afterIssue(net, bob, () => { peers.set(bob, made); });
    expect(await introduce(bob, fake, { open_network: net }, {}, peers, st)).toEqual({ status: 409, code: 'CONFLICT', link: real.pub });
    expect((await getHubNetwork(r.st, net))!.members.filter(m => m.nodeId === bob).map(m => !!m.revokedAt)).toEqual([true]);
  });

  it('a member that comes back by the open role keeps its membership when the operator removes its link meanwhile', async () => {
    const { net } = await ownMember();
    const role = (await getHubNetwork(r.st, net))!.roles.find(x => x.join === 'open')!.id;
    const bob = fresh();
    const url = `https://${bob}.test`;
    await issueCredential(r.st, config, net, { nodeId: bob, nodeUrl: url, publicKey: real.pub, role });
    const peers = new Map<string, PeerInfo>([[bob, { nodeId: bob, url, publicKey: real.pub, status: 'offline', tier: 'contact', addedAt: hoursAgo(5), lastSeen: hoursAgo(2) } as unknown as PeerInfo]]);
    let removed = false;
    const st = new Proxy(r.st, { get: (t, p) => {
      const v = (t as never as Record<string | symbol, unknown>)[p];
      if (typeof v !== 'function') return v;
      if (p !== 'getMemory') return v.bind(t);
      return async (...a: unknown[]) => {
        const stack = new Error().stack ?? '';
        const out = await (v as (...x: unknown[]) => unknown).apply(t, a);
        if (!removed && stack.includes('issueCredential')) { removed = true; peers.delete(bob); }
        return out;
      };
    } });
    expect(await introduce(bob, real, { open_network: net }, {}, peers, st)).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(removed, 'the removal landed during the admission').toBe(true);
    expect((await getHubNetwork(r.st, net))!.members.filter(m => m.nodeId === bob).map(m => !!m.revokedAt)).toEqual([false]);
  });

  it('a node whose own link the heartbeat brings up meanwhile still joins with its code', async () => {
    const { net } = await ownMember();
    const bob = fresh();
    const peers = new Map<string, PeerInfo>([[bob, { nodeId: bob, url: `https://${bob}.test`, publicKey: real.pub, status: 'offline', tier: 'contact', addedAt: hoursAgo(5), lastSeen: hoursAgo(2) } as unknown as PeerInfo]]);
    await r.st.saveFederationPeer(peers.get(bob)! as never);
    const st = afterIssue(net, bob, () => { peers.get(bob)!.status = 'active'; });
    expect(await introduce(bob, real, { invite_token: await codeFor(bob, net) }, {}, peers, st)).toMatchObject({ status: 200, link: real.pub });
  });

  it('a new node joins as before while a hub is away', async () => {
    const bob = fresh();
    hubs.set(first.host, () => 'silent');
    expect(await introduce(bob, real, {}, { federationOpenJoin: true })).toMatchObject({ status: 200, link: real.pub });
  });
});

describe('how long a key is kept', () => {
  it('a key in use is kept past 90 days from the day it was first seen', async () => {
    const bob = fresh();
    const start = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const day = async (d: number) => {
        vi.setSystemTime(start + d * 86_400_000);
        await saveMembership(r.st, await membership(first, R, r.pub));
        await saveMembership(r.st, await membership(other, R, r.pub));
      };
      for (const d of [0, 30, 60, 89]) {
        await day(d);
        expect((await through(first, bob, real)).status, `day ${d}`).toBe(200);
      }
      await day(91);
      hubs.set(first.host, () => 'silent');
      expect(await through(other, bob, fake)).toMatchObject({ status: 503, code: 'KEY_UNCONFIRMED' });
    } finally { vi.useRealTimers(); }
  });
});

describe('what keeps working', () => {
  it('a rebuilt node of two networks is taken when it has joined again in both', async () => {
    const bob = fresh();
    const old = await credential(other, bob, real.pub, hoursAgo(2));
    hubs.set(other.host, () => ({ credential: old }));
    expect((await through(first, bob, real, { issuedAt: hoursAgo(2) })).status).toBe(200);
    expect(await through(first, bob, fake), 'the other network still names the old key').toMatchObject({ status: 403 });
    const renewed = await credential(other, bob, fake.pub);
    hubs.set(other.host, () => ({ credential: renewed }));
    await laterFor(bob);
    expect((await through(first, bob, fake)).status).toBe(200);
    expect((await through(other, bob, fake)).status).toBe(200);
  });

  it('what a rebuilt node sent before it was rebuilt still arrives', async () => {
    const bob = fresh();
    expect((await through(first, bob, real, { issuedAt: hoursAgo(2) })).status).toBe(200);
    const before = await envelopeFrom(first, bob, real, hoursAgo(2));
    expect((await through(first, bob, fake)).status).toBe(200);
    expect((await deliver(before)).status).toBe(200);
  });

  it('a first message through one network, with the other hub away', async () => {
    const bob = fresh();
    hubs.set(first.host, () => 'silent');
    expect((await through(other, bob, real)).status).toBe(200);
  });

  it('the same member through both networks under one key', async () => {
    const bob = fresh();
    expect((await through(first, bob, real)).status).toBe(200);
    expect((await through(other, bob, real)).status).toBe(200);
    expect(await codesOfIncidents(bob)).toEqual([]);
  });

  it('a rebuilt node that joined its own network again under a new key', async () => {
    const bob = fresh();
    expect((await through(first, bob, real, { issuedAt: new Date(Date.now() - 3_600_000).toISOString() })).status).toBe(200);
    expect((await through(first, bob, fake)).status).toBe(200);
    expect(await codesOfIncidents(bob)).toEqual([]);
  });

  it('a node that left the first network and joined the other with a new key: taken, and the operator is told', async () => {
    const bob = fresh();
    expect((await through(first, bob, real)).status).toBe(200);
    hubs.set(first.host, () => 'none');
    expect((await through(other, bob, fake)).status).toBe(200);
    expect(await codesOfIncidents(bob)).toEqual(['NODE_KEY_REPLACED']);
  });

  it('while the first hub is silent nothing is decided, and the same envelope passes when it answers again', async () => {
    const bob = fresh();
    expect((await through(first, bob, real)).status).toBe(200);
    hubs.set(first.host, () => 'silent');
    const envelope = await envelopeFrom(other, bob, fake);
    expect(await deliver(envelope)).toEqual({ status: 503, code: 'KEY_UNCONFIRMED' });
    hubs.set(first.host, () => 'none');
    await laterFor(bob);
    expect((await deliver(envelope)).status, 'the refusal did not use the envelope up').toBe(200);
  });
});

describe('sending', () => {
  const step = { hello: 'there' };

  /** Bob is known through the network `other`; the hub of `first`, which is asked first, names him with a key and address of its own. */
  async function knownThroughOther() {
    const bob = fresh();
    expect((await through(other, bob, real)).status).toBe(200);
    const [good, bad] = [await credential(other, bob, real.pub), await credential(first, bob, fake.pub, undefined, `https://made-up-${bob}.test`)];
    cards.set(`https://${bob}.test`, { nodeId: bob, publicKey: real.pub, encryption: await encryptionBundle(bob, real.priv) });
    cards.set(`https://made-up-${bob}.test`, { nodeId: bob, publicKey: fake.pub, encryption: await encryptionBundle(bob, fake.priv) });
    hubs.set(other.host, () => ({ credential: good }));
    hubs.set(first.host, () => ({ credential: bad }));
    sent.length = 0;
    return bob;
  }
  const posts = () => sent.filter(s => s.method === 'POST').map(s => new URL(s.url).host);

  it('ATTACK: a message goes to the real node, not to the one another network makes up', async () => {
    const bob = await knownThroughOther();
    const out = await relaySend({ storage: r.st, config, peers: new Map() } as never, 'message', bob, step);
    expect(out).toMatchObject({ route: true, ok: true, network: 'other', key: real.pub });
    expect(posts()).toEqual([other.host]);
  });

  it('ATTACK: while the first network is silent nothing goes out under the other key, and the reason says so', async () => {
    const bob = await knownThroughOther();
    hubs.set(other.host, () => 'silent');
    const out = await relaySend({ storage: r.st, config, peers: new Map() } as never, 'message', bob, step);
    expect(out).toMatchObject({ route: true, ok: false, message: 'key_unconfirmed' });
    expect(posts()).toEqual([]);
  });

  it('a member seen for the first time is sent to as before', async () => {
    const bob = fresh();
    const cred = await credential(first, bob, real.pub);
    cards.set(`https://${bob}.test`, { nodeId: bob, publicKey: real.pub, encryption: await encryptionBundle(bob, real.priv) });
    hubs.set(first.host, () => ({ credential: cred }));
    expect(await relaySend({ storage: r.st, config, peers: new Map() } as never, 'message', bob, step)).toMatchObject({ route: true, ok: true, network: 'first' });
  });

  it('a node no network knows has no route, as before', async () => {
    expect(await relaySend({ storage: r.st, config, peers: new Map() } as never, 'message', fresh(), step)).toEqual({ route: false, reason: 'no_network_knows_the_target' });
  });
});
