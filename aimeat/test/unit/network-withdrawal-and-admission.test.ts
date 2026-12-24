/**
 * @file test/unit/network-withdrawal-and-admission.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is a member of a network, and what a withdrawal reaches (security review portion 47):
 *   a withdrawal reaches a link that is down for the moment, an operator's own link stays theirs while it
 *   is down, an open join and a handover never take a live member's place, and a long list of withdrawals
 *   is still read. Beside each refusal stands the use that keeps working.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-withdrawal-and-admission.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
/** What the hub answers a sync with; null is a hub that does not answer. */
let hubDocuments: (() => unknown) | null = null;
vi.mock('../../src/utils/peer-fetch-named.js', async () => ({ peerFetchNamed: (await import('../../src/utils/peer-fetch.js')).peerFetch }));
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string) => (hubDocuments && url.includes('/documents')
    ? { ok: true, status: 200, json: { data: hubDocuments() } }
    : { ok: false, reason: 'unreachable', message: 'no answer' })),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import {
  createNetwork, getHubNetwork, getMembership, issueCredential, NETWORK_GAII, publishRoles, renewCredential, revokeMember, saveMembership,
  type HubNetwork, type Membership,
} from '../../src/services/federation/network/store.js';
import {
  MEMBERSHIP_KIND, REVOCATIONS_KIND, RULES_KIND, defaultRoles, readSignedDocument, signDocument,
  type MembershipCredential, type NetworkRevocations, type NetworkRules, type SignedDocument,
} from '../../src/services/federation/network/documents.js';
import { admitToNetwork, hubSideFlags, openJoinInvite } from '../../src/services/federation/network/admission.js';
import { acceptConnection, syncMemberships } from '../../src/services/federation/network/member.js';
import { appliedOf, applyRelation } from '../../src/services/federation/network/links.js';
import { AGREEMENT_KIND, getAgreement, putAgreement, type AgreementRecord, type NetworkAgreement } from '../../src/services/federation/network/agreement.js';
import { admitByHandover, HANDOVER_KIND, handOver, handoverJoinRefusal, receiveHandover } from '../../src/services/federation/network/agreement-handover.js';
import type { PeerInfo } from '../../src/services/federation.js';

const SQLITE_PATH = `./test/.network-admission-${process.pid}.db`;
const HUB = 'aimeat-unit-adm-hub';
const PARTNER = 'aimeat-unit-adm-partner';
const config = { nodeId: HUB, baseUrl: 'https://hub.test', federationTimeoutMs: 100, federationUnvouchedNetworkTier: 'member' as const };
const roles = defaultRoles();
const relation = hubSideFlags(roles[0]!);
const DAY = 86_400_000;
let storage: Storage;
let hubPub = '';
let partnerKeys: { publicKey: string; privateKey: string };

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kp = await generateKeyPair();
  hubPub = kp.publicKey;
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  await initNodeKeys(kp.publicKey, kp.privateKey);
  partnerKeys = await generateKeyPair();
}, 60_000);
beforeEach(() => { hubDocuments = null; });
afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

let n = 0;
const fresh = (what: string): string => `${what}-${++n}`;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

const row = (nodeId: string, status: string, over: Partial<PeerInfo> = {}): PeerInfo => ({
  nodeId, url: `https://${nodeId}.test`, publicKey: `k-${nodeId}`, status, addedAt: ago(DAY), lastSeen: ago(3_600_000), ...relation.flags, tier: relation.tier, ...over,
} as unknown as PeerInfo);

const credentialDoc = (network: string, nodeId: string): MembershipCredential => ({
  kind: MEMBERSHIP_KIND, network, hub: HUB, node_id: nodeId, node_url: `https://${nodeId}.test`, public_key: `k-${nodeId}`,
  role: roles[0]!.id, tags: [], serial: `s-${nodeId}`, rules_version: 1, issued_at: new Date().toISOString(), expires_at: new Date(Date.now() + DAY).toISOString(),
});

/** This node as a member of a network, with or without a link the network made. */
async function memberOf(network: string, connections: Membership['connections'] = []): Promise<{ m: Membership; rules: NetworkRules }> {
  const rules: NetworkRules = { kind: RULES_KIND, network, hub: HUB, hub_url: config.baseUrl, name: network, version: 1, issued_at: new Date().toISOString(), roles };
  const mine = credentialDoc(network, 'aimeat-self');
  const m: Membership = {
    network, hub: HUB, hubUrl: config.baseUrl, hubPublicKey: hubPub, role: mine.role, serial: mine.serial, expiresAt: new Date(Date.now() + 20 * DAY).toISOString(),
    credential: (await signDocument(storage, mine))!, rulesVersion: 1, rules: (await signDocument(storage, rules))!, revocationsVersion: 1, joinedAt: ago(DAY), connections,
  };
  await saveMembership(storage, m);
  return { m, rules };
}
const madeLink = (nodeId: string, over: Partial<NonNullable<Membership['connections']>[number]> = {}) => ({
  nodeId, nodeUrl: `https://${nodeId}.test`, role: roles[0]!.id, serial: `s-${nodeId}`, expiresAt: new Date(Date.now() + DAY).toISOString(), at: ago(DAY), madeByNetwork: true, applied: appliedOf(relation), ...over,
});

describe('a withdrawal and a link that is down', () => {
  for (const status of ['degraded', 'offline', 'unreachable']) {
    it(`ATTACK: a withdrawn relation parks a link that is ${status}, so it does not come back with its rights`, async () => {
      const id = fresh('aimeat-down');
      const peers = new Map([[id, row(id, status)]]);
      await storage.saveFederationPeer(peers.get(id)!);
      expect((await applyRelation({ storage, peers }, id, appliedOf(relation), null)).outcome).toBe('parked');
      expect(peers.get(id)?.status).toBe('suspended');
      expect((await storage.getFederationPeer(id) as PeerInfo).status).toBe('suspended');
    });
  }

  it('a link an operator parked is left alone', async () => {
    const id = fresh('aimeat-parked');
    const peers = new Map([[id, row(id, 'depeering')]]);
    expect((await applyRelation({ storage, peers }, id, appliedOf(relation), null)).outcome).toBe('no-link');
    expect(peers.get(id)?.status).toBe('depeering');
  });

  /** The links that were down are read once on a node: let the next round be the first one again. */
  const firstRound = () => storage.deleteMemory(NETWORK_GAII, 'downlinks.read');

  it('a link withdrawn earlier, while it was down, is parked at the first round, and one brought back later is not', async () => {
    await firstRound();
    const id = fresh('aimeat-late');
    await memberOf(fresh('late'), [madeLink(id, { droppedAt: ago(600_000), droppedWhy: 'revoked' } as never)]);
    const peers = new Map([[id, row(id, 'offline')]]);
    await storage.saveFederationPeer(peers.get(id)!);
    await syncMemberships({ storage, config, peers });
    expect(peers.get(id)?.status).toBe('suspended');
    // The operator brings the link back; the node is still down, so the heartbeat marks it so.
    peers.set(id, row(id, 'degraded'));
    await syncMemberships({ storage, config, peers });
    expect(peers.get(id)?.status).toBe('degraded');
  });

  it('the first round leaves alone a row that was up after the withdrawal, one the operator changed, and one another network still gives', async () => {
    await firstRound();
    const [up, changed, given] = [fresh('aimeat-up'), fresh('aimeat-changed'), fresh('aimeat-given')];
    const dropped = { droppedAt: ago(600_000), droppedWhy: 'revoked' } as never;
    await memberOf(fresh('leave'), [madeLink(up, dropped), madeLink(changed, dropped), madeLink(given, dropped)]);
    await memberOf(fresh('gives'), [madeLink(given)]);
    const peers = new Map([
      [up, row(up, 'offline', { lastSeen: ago(60_000) })],
      [changed, row(changed, 'offline', { tier: 'contact' })],
      [given, row(given, 'offline')],
    ]);
    await syncMemberships({ storage, config, peers });
    expect([...peers.values()].map(p => p.status)).toEqual(['offline', 'offline', 'offline']);
  });
});

describe('a member connects while the link is down', () => {
  it('ATTACK: an operator\'s own link that is offline keeps the operator\'s tier and switches', async () => {
    const id = fresh('aimeat-own');
    const { m, rules } = await memberOf(fresh('own'));
    const mine = row(id, 'offline', { tier: 'contact', allowMessaging: false, allowRouting: false });
    const peers = new Map([[id, { ...mine }]]);
    await storage.saveFederationPeer(mine);
    await acceptConnection({ storage, config, peers }, { membership: m, rules, credential: credentialDoc(m.network, id) });
    expect(peers.get(id)).toMatchObject({ tier: 'contact',allowMessaging: false, allowRouting: false });
  });

  it('a link the network made comes up again, at the address the member answered from', async () => {
    const id = fresh('aimeat-made');
    const { m, rules } = await memberOf(fresh('made'), [madeLink(id)]);
    const peers = new Map([[id, row(id, 'offline', { url: 'https://old.test' })]]);
    await storage.saveFederationPeer(peers.get(id)!);
    await acceptConnection({ storage, config, peers }, { membership: m, rules, credential: credentialDoc(m.network, id) });
    expect(peers.get(id)).toMatchObject({ status: 'active', url: `https://${id}.test`, tier: relation.tier });
  });
});

const node = (nodeId: string, publicKey: string) => ({ nodeId, nodeUrl: `https://${nodeId}.test`, publicKey });
const live = (net: HubNetwork | null, nodeId: string) => net!.members.filter(x => x.nodeId === nodeId && !x.revokedAt && !x.supersededAt);

/** Rewrite the hub's record as an earlier day left it. */
async function rewrite(id: string, change: (cur: HubNetwork) => HubNetwork): Promise<void> {
  const rec = (await storage.getMemory(NETWORK_GAII, `network.hub.${id}`))!;
  await storage.setMemory({ ...rec, value: change(rec.value as HubNetwork), version: rec.version + 1 });
}

describe('joining a network with no operator in between', () => {
  async function openNetwork(): Promise<string> {
    const id = fresh('open');
    await createNetwork(storage, config, { id, name: id, createdBy: 'alice', roles: roles.map((r, i) => (i === 0 ? { ...r, join: 'open' } : r)) as never });
    return id;
  }
  async function join(id: string, who: ReturnType<typeof node>) {
    const invite = await openJoinInvite(storage, id);
    if (!invite.ok) throw new Error(invite.code);
    return admitToNetwork(storage, config, invite.invite, who);
  }

  it('ATTACK: an open join under another key does not take a live member\'s place', async () => {
    const id = await openNetwork();
    expect((await join(id, node('aimeat-bob', 'kb'))).ok).toBe(true);
    expect(await join(id, node('aimeat-bob', 'k-mallory'))).toMatchObject({ ok: false, status: 409, code: 'MEMBER_KEY_MISMATCH' });
    expect(live(await getHubNetwork(storage, id), 'aimeat-bob').map(x => x.publicKey)).toEqual(['kb']);
  });

  it('ATTACK: nobody joins under the hub\'s own id', async () => {
    expect(await join(await openNetwork(), node(HUB, 'k-mallory'))).toMatchObject({ ok: false, status: 409, code: 'OWN_NODE_ID' });
  });

  it('the member that asks again gets the credential it has, and no new entry', async () => {
    const id = await openNetwork();
    await join(id, node('aimeat-bob', 'kb'));
    const before = (await getHubNetwork(storage, id))!.members;
    expect((await join(id, node('aimeat-bob', 'kb'))).ok).toBe(true);
    expect((await getHubNetwork(storage, id))!.members).toEqual(before);
  });

  it('an operator\'s code still gives a rebuilt node its place under a new key', async () => {
    const id = await openNetwork();
    await join(id, node('aimeat-bob', 'kb'));
    expect((await admitToNetwork(storage, config, { network: id, role: roles[0]!.id }, node('aimeat-bob', 'k-new'))).ok).toBe(true);
    expect(live(await getHubNetwork(storage, id), 'aimeat-bob').map(x => x.publicKey)).toEqual(['k-new']);
  });
});

describe('a handover from a partner network', () => {
  const PEERS = new Map<string, PeerInfo>();
  /** This hub's network with an agreement whose partner handed its members over; `at` is when, `validFor` the term left. */
  async function handedOver(opts: { at?: string; validFor?: number; handover?: boolean } = {}): Promise<{ net: string; rec: AgreementRecord; handover: { text: string; signature: string }; storageDeps: { storage: Storage; config: typeof config; peers: Map<string, PeerInfo> } }> {
    const net = fresh('ho');
    const id = `agr-unithandover${String(n).padStart(4, '0')}`;
    await createNetwork(storage, config, { id: net, name: net, createdBy: 'alice' });
    const map = { [roles[0]!.id]: roles[0]!.id };
    const doc: NetworkAgreement = {
      kind: AGREEMENT_KIND, id, version: 1, valid_until: new Date(Date.now() + (opts.validFor ?? 30 * DAY)).toISOString(), at: ago(2 * DAY),
      sides: [
        { network: 'partnernet', hub: PARTNER, hub_url: 'https://partner.test', hub_key: partnerKeys.publicKey, hub_pq_key: null, map },
        { network: net, hub: HUB, hub_url: config.baseUrl, hub_key: hubPub, hub_pq_key: null, map },
      ],
    };
    const text = JSON.stringify(doc);
    const own = (await signDocument(storage, doc as never))!;
    const hoText = JSON.stringify({ kind: HANDOVER_KIND, id, from: { network: 'partnernet', hub: PARTNER }, to: { network: net, hub: HUB }, at: opts.at ?? ago(DAY) });
    const handover = { text: hoText, signature: await sign(partnerKeys.privateKey, hoText) };
    const rec: AgreementRecord = {
      id, network: net, outgoing: false, state: 'active', our_map: map, their_map: map,
      partner: { network: 'partnernet', hub: PARTNER, hub_url: 'https://partner.test', hub_key: partnerKeys.publicKey, hub_pq_key: null },
      valid_until: doc.valid_until, proposed_at: doc.at,
      signed: { text, signatures: { [PARTNER]: { signature: await sign(partnerKeys.privateKey, text) }, [HUB]: { signature: own.signature } } },
      ...(opts.handover === false ? {} : { handover }),
    };
    await putAgreement(storage, id, () => rec);
    return { net, rec, handover, storageDeps: { storage, config, peers: PEERS } };
  }
  const joinOf = (rec: AgreementRecord, nodeId: string, publicKey: string) => ({
    agreement: rec, role: roles[0]!.id, nodeUrl: `https://${nodeId}.test`,
    credential: { ...credentialDoc('partnernet', nodeId), hub: PARTNER, public_key: publicKey },
  });

  it('a member of the handed-over network comes in, and coming twice changes nothing', async () => {
    const { net, rec, storageDeps } = await handedOver();
    const id = fresh('aimeat-carol');
    expect(await admitByHandover(storageDeps as never, joinOf(rec, id, 'kc'))).toMatchObject({ ok: true, network: net });
    const before = (await getHubNetwork(storage, net))!.members;
    expect((await admitByHandover(storageDeps as never, joinOf(rec, id, 'kc'))).ok).toBe(true);
    expect((await getHubNetwork(storage, net))!.members).toEqual(before);
  });

  it('ATTACK: the partner cannot put its own key in a live member\'s place', async () => {
    const { net, rec, storageDeps } = await handedOver();
    const id = fresh('aimeat-bob');
    await issueCredential(storage, config, net, { ...node(id, 'kb'), role: roles[0]!.id });
    expect(await admitByHandover(storageDeps as never, joinOf(rec, id, 'k-mallory'))).toMatchObject({ ok: false, status: 409, code: 'MEMBER_KEY_MISMATCH' });
    expect(live(await getHubNetwork(storage, net), id).map(x => x.publicKey)).toEqual(['kb']);
  });

  it('ATTACK: nor name a node this hub links to under another key, nor the hub itself', async () => {
    const { net, rec, storageDeps } = await handedOver();
    const id = fresh('aimeat-peer');
    await storage.saveFederationPeer(row(id, 'active'));
    expect(await admitByHandover(storageDeps as never, joinOf(rec, id, 'k-mallory'))).toMatchObject({ ok: false, status: 409, code: 'PEER_KEY_MISMATCH' });
    expect(await admitByHandover(storageDeps as never, joinOf(rec, HUB, 'k-mallory'))).toMatchObject({ ok: false, status: 409 });
    expect((await getHubNetwork(storage, net))!.members).toEqual([]);
  });

  it('ATTACK: a member this network withdrew after the handover does not come back by it', async () => {
    const { net, rec, storageDeps } = await handedOver();
    const id = fresh('aimeat-out');
    await issueCredential(storage, config, net, { ...node(id, 'ko'), role: roles[0]!.id });
    await revokeMember(storage, config, net, id);
    expect(await admitByHandover(storageDeps as never, joinOf(rec, id, 'ko'))).toMatchObject({ ok: false, status: 403, code: 'MEMBER_WITHDRAWN' });
    // The operator's own code lets it back.
    expect((await admitToNetwork(storage, config, { network: net, role: roles[0]!.id }, node(id, 'ko'))).ok).toBe(true);
  });

  it('ATTACK: a handover sent again, or dated in the future, does not move the time it counts from', async () => {
    const { net, rec, handover, storageDeps } = await handedOver({ handover: false, at: new Date(Date.now() + 10 * DAY).toISOString() });
    const msg = async () => ({ kind: 'handover', record: await getAgreement(storage, rec.id), body: { handover } });
    expect((await receiveHandover(storageDeps as never, await msg() as never)).ok).toBe(true);
    const first = (await getAgreement(storage, rec.id))!;
    const id = fresh('aimeat-again');
    await issueCredential(storage, config, net, { ...node(id, 'ka'), role: roles[0]!.id });
    await new Promise(r => { setTimeout(r, 5); });
    await revokeMember(storage, config, net, id);
    expect((await receiveHandover(storageDeps as never, await msg() as never)).ok).toBe(true);
    const second = (await getAgreement(storage, rec.id))!;
    expect(second.handover_received_at).toBe(first.handover_received_at);
    expect(await admitByHandover(storageDeps as never, joinOf(second, id, 'ka'))).toMatchObject({ ok: false, code: 'MEMBER_WITHDRAWN' });
  });

  it('ATTACK: an agreement whose term ran out hands nobody over', async () => {
    const { rec, handover, storageDeps } = await handedOver({ validFor: -60_000 });
    expect(await handOver(storageDeps as never, rec.id, 'alice')).toMatchObject({ ok: false, status: 404 });
    expect(await handoverJoinRefusal(storageDeps as never, {}, { agreement: rec.id, credential: null })).toMatchObject({ ok: false, code: 'NO_HANDOVER' });
    expect(await receiveHandover(storageDeps as never, { kind: 'handover', record: rec, body: { handover } } as never)).toMatchObject({ ok: false, code: 'AGREEMENT_NOT_ACTIVE' });
  });
});

describe('the list of withdrawals', () => {
  const signedList = async (network: string, count: number): Promise<SignedDocument> => (await signDocument(storage, {
    kind: REVOCATIONS_KIND, network, hub: HUB, version: 2, issued_at: new Date().toISOString(), serials: Array.from({ length: count }, () => randomUUID()),
  } as unknown as NetworkRevocations))!;

  it('ATTACK: a member cannot make it grow by renewing again and again', async () => {
    const id = fresh('renew');
    await createNetwork(storage, config, { id, name: id, createdBy: 'alice' });
    await issueCredential(storage, config, id, { ...node('aimeat-bob', 'kb'), role: roles[0]!.id });
    for (let i = 0; i < 12; i++) await renewCredential(storage, config, id, 'aimeat-bob', 'kb');
    const net = (await getHubNetwork(storage, id))!;
    expect(net.members.filter(m => m.nodeId === 'aimeat-bob').length).toBeLessThanOrEqual(4);
    expect(live(net, 'aimeat-bob')).toHaveLength(1);
    // The answer to an early renewal is the credential that holds.
    const again = await renewCredential(storage, config, id, 'aimeat-bob', 'kb');
    expect(again.member.serial).toBe(live(net, 'aimeat-bob')[0]!.serial);
  });

  it('a renewal when half the term is gone gives a new credential, however many went before', async () => {
    const id = fresh('due');
    await createNetwork(storage, config, { id, name: id, createdBy: 'alice' });
    await issueCredential(storage, config, id, { ...node('aimeat-bob', 'kb'), role: roles[0]!.id });
    for (let i = 0; i < 6; i++) await renewCredential(storage, config, id, 'aimeat-bob', 'kb');
    await rewrite(id, cur => ({ ...cur, members: cur.members.map(m => ({ ...m, issuedAt: ago(60 * DAY) })) }));
    const before = live(await getHubNetwork(storage, id), 'aimeat-bob')[0]!.serial;
    expect((await renewCredential(storage, config, id, 'aimeat-bob', 'kb')).member.serial).not.toBe(before);
  });

  it('entries long expired are dropped at the next write; the newest of each node stays', async () => {
    const id = fresh('prune');
    await createNetwork(storage, config, { id, name: id, createdBy: 'alice' });
    await issueCredential(storage, config, id, { ...node('aimeat-bob', 'kb'), role: roles[0]!.id });
    await rewrite(id, cur => {
      const m = cur.members[0]!;
      const old = (nodeId: string, days: number) => ({ ...m, nodeId, serial: `${nodeId}-${days}`, issuedAt: ago((days + 90) * DAY), expiresAt: ago(days * DAY), supersededAt: ago(days * DAY) });
      return { ...cur, members: [old('aimeat-bob', 400), old('aimeat-bob', 5), old('aimeat-gone', 500), old('aimeat-gone', 300), ...cur.members] };
    });
    await publishRoles(storage, config, id, roles);
    const serials = (await getHubNetwork(storage, id))!.members.map(m => m.serial);
    expect(serials).toContain('aimeat-bob-5');
    expect(serials).toContain('aimeat-gone-300');
    expect(serials).not.toContain('aimeat-bob-400');
    expect(serials).not.toContain('aimeat-gone-500');
  });

  it('ATTACK: a list longer than 65,536 characters still reaches the member', async () => {
    const id = fresh('long');
    const { m } = await memberOf(id);
    const long = await signedList(id, 3000);
    expect(long.text.length).toBeGreaterThan(65_536);
    hubDocuments = () => ({ revocations: long });
    await syncMemberships({ storage, config, peers: new Map() });
    const held = (await getMembership(storage, id, HUB))!;
    expect(held.revocationsVersion).toBe(2);
    expect(held.documentRefusals).toBeUndefined();
    expect(m.revocationsVersion).toBe(1);
  });

  it('a list this node cannot take is shown to the operator until it takes one', async () => {
    const id = fresh('refused');
    await memberOf(id);
    const good = await signedList(id, 2);
    hubDocuments = () => ({ revocations: { ...good, signature: 'bm90LWEtc2lnbmF0dXJl' } });
    await syncMemberships({ storage, config, peers: new Map() });
    const refused = (await getMembership(storage, id, HUB))!;
    expect(refused.documentRefusals?.revocations?.code).toBe('INVALID_SIGNATURE');
    expect(refused.revocationsVersion).toBe(1);
    hubDocuments = () => ({ revocations: good });
    await syncMemberships({ storage, config, peers: new Map() });
    const taken = (await getMembership(storage, id, HUB))!;
    expect(taken.documentRefusals).toBeUndefined();
    expect(taken.revocationsVersion).toBe(2);
  });

  it('a document far past every bound is refused with a code of its own', async () => {
    const huge = await signedList(fresh('huge'), 30_000);
    expect(await readSignedDocument(huge, REVOCATIONS_KIND, { publicKey: hubPub })).toMatchObject({ ok: false, status: 413, code: 'DOCUMENT_TOO_LONG' });
  });
});
