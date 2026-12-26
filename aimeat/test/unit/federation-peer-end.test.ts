/**
 * @file test/unit/federation-peer-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The end of a peering (security review portion 46, F-cd8a81649a, F-a0b1eae3d8, F-01a432447d;
 *   decision of 2026-12-23): in the grace open work is delivered and settled, over the link and through a
 *   network's hub, and a new request is refused with its reason; the end is stored, and at it the open
 *   work, the morsels held for it, the copies and the row go once; an emergency removal that stopped part
 *   way gets no grace and is finished by the next heartbeat cycle.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-peer-end.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const sent: string[] = [];
vi.mock('../../src/utils/peer-fetch.js', () => ({
  PEER_ANSWER_MAX_BYTES: 4 * 1024 * 1024,
  peerFetch: vi.fn(async (url: string) => { sent.push(url); return { ok: false, reason: 'unreachable', message: 'no answer' }; }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { ActionRecord, MemoryRecord, Storage, WorkRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { encryptionBundle } from '../../src/auth/node-enc-key.js';
import { runHeartbeatCycle, type PeerInfo } from '../../src/services/federation.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { registerWorkFederationRoute } from '../../src/routes/federation-sync/work.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { signWorkStep, type WorkStep } from '../../src/services/federation/work/wire.js';
import { linkRefusal, sendWorkStep, workTransportText } from '../../src/services/federation/work/send.js';
import { saveMembership, type Membership } from '../../src/services/federation/network/store.js';
import { MEMBERSHIP_KIND, RULES_KIND, defaultRoles, signDocument, type MembershipCredential, type NetworkRules } from '../../src/services/federation/network/documents.js';
import { buildEnvelope } from '../../src/services/federation/network/internal/relay-envelope.js';
import { receiveRelayed } from '../../src/services/federation/network/relay-receive.js';

const HERE = 'aimeat-peerend-here';
const PEER = 'aimeat-peerend-peer';
const HUB = 'aimeat-peerend-hub';
const NET = 'endnet';
const paths = [HERE, PEER, HUB].map(n => `./test/.${n}-${process.pid}.db`);
const config = {
  ...loadConfig({}).config, nodeId: HERE, baseUrl: 'https://here.test', federationTimeoutMs: 200, depeeringGracePeriodHours: 72,
} as AimeatConfig;

let here: Storage; let there: Storage; let hub: Storage;
let peerPub = ''; let peerPriv = ''; let herePriv = '';
let membershipOfPeer: Membership;
const peers = new Map<string, PeerInfo>();
let server: Server; let base = '';

const close = async (s?: Storage): Promise<void> => { await (s as unknown as { close?: () => void | Promise<void> })?.close?.(); };
async function withKey(path: string): Promise<{ st: Storage; pub: string; priv: string }> {
  const st = await createStorage({ provider: 'sqlite', sqlitePath: path });
  const kp = await generateKeyPair();
  await st.setNodeKey(kp.publicKey, kp.privateKey);
  return { st, pub: kp.publicKey, priv: kp.privateKey };
}

beforeAll(async () => {
  const [a, b, c] = await Promise.all(paths.map(withKey));
  here = a!.st; there = b!.st; hub = c!.st;
  peerPub = b!.pub; peerPriv = b!.priv; herePriv = a!.priv;
  await initNodeKeys(a!.pub, a!.priv);
  const expires = new Date(Date.now() + 86_400_000).toISOString();
  const rules: NetworkRules = {
    kind: RULES_KIND, network: NET, hub: HUB, hub_url: 'https://hub.test', name: 'End', version: 1, issued_at: new Date().toISOString(), roles: defaultRoles(),
  };
  const membership = async (node: string, pub: string): Promise<Membership> => {
    const doc: MembershipCredential = {
      kind: MEMBERSHIP_KIND, network: NET, hub: HUB, node_id: node, node_url: `https://${node}.test`, public_key: pub,
      role: defaultRoles()[0]!.id, tags: [], serial: `serial-${node}`, rules_version: 1, issued_at: new Date().toISOString(), expires_at: expires,
    };
    return {
      network: NET, hub: HUB, hubUrl: 'https://hub.test', hubPublicKey: c!.pub, role: doc.role, serial: doc.serial, expiresAt: expires,
      credential: (await signDocument(hub, doc))!, rulesVersion: 1, rules: (await signDocument(hub, rules))!, revocationsVersion: 0,
      joinedAt: new Date().toISOString(),
    } as Membership;
  };
  await saveMembership(here, await membership(HERE, a!.pub));
  membershipOfPeer = await membership(PEER, peerPub);
  const now = new Date().toISOString();
  await here.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await here.createGHII({
    username: 'alice', nodeId: HERE, ghii: `alice@${HERE}`, displayName: 'alice', verificationLevel: 0, ownerName: 'alice',
    totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: now, updatedAt: now,
  } as never);
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerWorkFederationRoute(router, config, here, peers);
  app.use(router);
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await new Promise(r => { server.close(r); });
  for (const s of [here, there, hub]) await close(s);
  for (const p of paths) for (const x of ['', '-wal', '-shm']) if (existsSync(p + x)) { try { rmSync(p + x); } catch { /* scratch */ } }
});

beforeEach(async () => {
  sent.length = 0;
  // Work an earlier test left open, so a balance here counts this test's work only.
  for (const w of await here.listAllWork()) await here.transitionWorkStatus(w.trackingCode, ['pending', 'accepted', 'in_progress'], 'cancelled', new Date().toISOString());
  await here.deleteFederationPeer(PEER);
  peers.clear();
  const row = {
    nodeId: PEER, url: 'https://peer.test', publicKey: peerPub, status: 'active', addedAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
    shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowBroadcast: true, allowSettlement: true,
    peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [], tier: 'member',
  } as PeerInfo;
  peers.set(PEER, row);
  await here.saveFederationPeer(row);
});

let n = 0;
const code = (): string => `tc-1765000000${String(++n).padStart(3, '0')}-ccccccc1`;

/** Work alice here asked of dave on the peer, with 4 morsels held for it. */
async function openWork(status = 'in_progress'): Promise<string> {
  const tc = code();
  const now = new Date().toISOString();
  await here.createWork({
    trackingCode: tc, status, actionId: 'a', providerGaii: `dave@${PEER}`, requesterGaii: `alice@${HERE}`, input: { n: 1 },
    cost: { toll: 3, networkFee: 1, total: 4, inEscrow: 4 }, ttlExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    createdAt: now, updatedAt: now, federation: { side: 'requester', peerNode: PEER, via: 'peer', steps: [] },
  } as WorkRecord);
  return tc;
}
const balance = async (): Promise<number> => (await here.getGHII(`alice@${HERE}`))!.morselBalance!;
const statusOf = async (tc: string): Promise<string | undefined> => (await here.getWork(tc))?.status;
const stored = async (): Promise<PeerInfo | null> => await here.getFederationPeer(PEER) as PeerInfo | null;

const delivery = (tc: string): Omit<WorkStep, 'kind' | 'id' | 'from_node' | 'at'> => ({ step: 'status', tracking_code: tc, to_node: HERE, status: 'delivered', output: { done: true } });
const request = (): Omit<WorkStep, 'kind' | 'id' | 'from_node' | 'at'> => ({
  step: 'request', tracking_code: code(), to_node: HERE, action_id: 'none', requester: `dave@${PEER}`, provider: `alice@${HERE}`,
  input: {}, toll: 0, ttl_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
});

type Answer = { status: number; code?: string; message?: string };
const answerOf = (status: number, body: unknown): Answer => {
  const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
  return { status, ...(e ? { code: e.code, message: e.message } : {}) };
};
/** A step over the direct link, as the peer's server sends it. */
async function overLink(body: Omit<WorkStep, 'kind' | 'id' | 'from_node' | 'at'>): Promise<Answer> {
  const step = (await signWorkStep(there, PEER, body))!;
  const timestamp = new Date().toISOString();
  const text = workTransportText(PEER, step, timestamp);
  const res = await fetch(`${base}/v1/federation/work`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source_node: PEER, step, timestamp, signature: await sign(peerPriv, text), ...await audienceProof(peerPriv, text, HERE) }),
  });
  return answerOf(res.status, await res.json());
}
/** The same step through the hub of a network both servers are in. */
async function throughHub(body: Omit<WorkStep, 'kind' | 'id' | 'from_node' | 'at'>): Promise<Answer> {
  const step = (await signWorkStep(there, PEER, body))!;
  const envelope = await buildEnvelope(there, PEER, {
    membership: membershipOfPeer, type: 'work', toNode: HERE, toBundle: await encryptionBundle(HERE, herePriv), payload: { step },
  });
  const out = await receiveRelayed({ config, storage: here, peers }, envelope);
  return answerOf(out.status, out.body);
}
const stop = (emergency = false, storage: Storage = here) => removePeer({ config, storage, peers }, PEER, { emergency });
const cycle = (storage: Storage = here): Promise<void> => runHeartbeatCycle(config, storage, peers);
/** The stored end moved to the past, as 72 hours later. */
async function graceOver(): Promise<void> {
  const p = peers.get(PEER)!;
  p.depeerGraceEnd = new Date(Date.now() - 1000).toISOString();
  await here.saveFederationPeer(p);
}
/** This node's storage with one method that fails while `on` is true: a removal that stops part way. */
function failing(method: keyof Storage): { storage: Storage; on: boolean } {
  const f = { storage: here, on: true };
  f.storage = new Proxy(here, {
    get(t, k, r) {
      if (k === method && f.on) return async () => { throw new Error('the disk is gone'); };
      const v = Reflect.get(t, k, r) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  return f;
}

describe.each([['over the direct link', overLink], ['through a network\'s hub', throughHub]] as const)('a peer in its grace, %s', (_name, send) => {
  it('delivers work that was open, and the work is paid here', async () => {
    const tc = await openWork();
    expect((await stop()).ok).toBe(true);
    const out = await send(delivery(tc));
    expect(out, JSON.stringify(out)).toEqual({ status: 200 });
    expect(await statusOf(tc)).toBe('delivered');
  });

  it('gets the reason for a new request', async () => {
    expect((await stop()).ok).toBe(true);
    const out = await send(request());
    expect({ status: out.status, code: out.code }).toEqual({ status: 409, code: 'PEERING_STOPPED' });
    expect(out.message).toContain('has been stopped');
  });

  it('delivers nothing when the grace is over', async () => {
    const tc = await openWork();
    await stop();
    await graceOver();
    const out = await send(delivery(tc));
    expect({ status: out.status, code: out.code }).toEqual({ status: 403, code: 'FORBIDDEN' });
    expect(await statusOf(tc)).toBe('in_progress');
  });

  it('designed use: an active peer delivers, and its new request is read', async () => {
    const tc = await openWork();
    expect(await send(delivery(tc))).toEqual({ status: 200 });
    // The request reached the provider's own checks: alice publishes no such action.
    expect((await send(request())).code).toBe('ACTION_NOT_FOUND');
  });

  it('an emergency removal that stopped part way refuses a delivery, before and after a cycle, and the cycle finishes it', async () => {
    const tc = await openWork();
    const before = await balance();
    const f = failing('listAllWork');
    await expect(stop(true, f.storage)).rejects.toThrow('the disk is gone');
    expect((await send(delivery(tc))).status).toBe(403);
    // A cycle that stops at the same place gives the peer no grace.
    await cycle(f.storage);
    expect(peers.get(PEER)?.status).toBe('depeering');
    expect((await send(delivery(tc))).status).toBe(403);
    expect(await statusOf(tc)).toBe('in_progress');
    f.on = false;
    await cycle(f.storage);
    expect({ listed: peers.has(PEER), row: await stored(), work: await statusOf(tc), balance: await balance() })
      .toEqual({ listed: false, row: null, work: 'cancelled', balance: before + 4 });
    expect(await statusOf(tc), 'the delivery changes nothing after it').toBe('cancelled');
    if (send === overLink) expect((await send(delivery(tc))).status).toBe(403);
  });
});

describe('what this server sends a peer in its grace', () => {
  it('no new request, and every step of open work', async () => {
    await stop();
    const refused = linkRefusal({ storage: here, config, peers }, PEER);
    expect({ status: refused?.status, code: refused?.code }).toEqual({ status: 409, code: 'POLICY_DENIED' });
    const ask = await sendWorkStep({ storage: here, config, peers }, PEER, (await signWorkStep(here, HERE, { ...request(), to_node: PEER }))!);
    expect(ask).toMatchObject({ ok: false, notSent: true });
    expect(sent).toEqual([]);
    await sendWorkStep({ storage: here, config, peers }, PEER, (await signWorkStep(here, HERE, { step: 'status', tracking_code: code(), to_node: PEER, status: 'delivered' }))!);
    expect(sent).toEqual(['https://peer.test/v1/federation/work']);
  });
});

describe('the end of the grace', () => {
  const action = (tags: string[]): ActionRecord => ({
    id: `${PEER}:act`, providerGaii: `dave@${PEER}`, displayName: 'x', description: '', inputSchema: {}, outputSchema: {},
    pricing: { tollMorsels: 0 }, tags, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  } as unknown as ActionRecord);
  const copy = (owner: string): MemoryRecord => ({
    ownerGaii: owner, key: `replica:${PEER}:note`, value: 'x', visibility: 'public', tags: [`replica:${PEER}`],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), sizeBytes: 1, version: 1,
  } as unknown as MemoryRecord);

  it('is stored with the row, so a restart keeps it', async () => {
    const out = await stop();
    expect(out.ok).toBe(true);
    const end = (await stored())?.depeerGraceEnd;
    expect(Math.abs(Date.parse(end ?? '') - (Date.now() + 72 * 3_600_000))).toBeLessThan(60_000);
  });

  it('a peer with no stored end gets one from the first cycle and is not removed by it', async () => {
    const p = peers.get(PEER)!;
    p.status = 'depeering';
    await here.saveFederationPeer(p);
    await cycle();
    expect(peers.has(PEER)).toBe(true);
    expect(Date.parse((await stored())?.depeerGraceEnd ?? '')).toBeGreaterThan(Date.now() + 71 * 3_600_000);
  });

  it('before it, a cycle removes nothing', async () => {
    const tc = await openWork();
    await stop();
    await cycle();
    expect({ listed: peers.has(PEER), work: await statusOf(tc) }).toEqual({ listed: true, work: 'in_progress' });
  });

  it.each(['pending', 'accepted', 'in_progress'])('ends work that is %s, gives the held morsels back once, and deletes the copies and the row', async status => {
    const tc = await openWork(status);
    await here.createAction(action([`federated:${PEER}`]));
    await here.setMemory(copy(`dave@${PEER}`));
    const before = await balance();
    await stop();
    await graceOver();
    await cycle();
    await cycle();
    const left = await here.listAllMemoryMeta({ prefix: `expiring:${PEER}:`, limit: 10, offset: 0 });
    expect({
      work: await statusOf(tc), balance: await balance(), action: await here.getAction(`${PEER}:act`, `dave@${PEER}`) ?? null,
      copies: left.items.length, listed: peers.has(PEER), row: await stored(),
    }).toEqual({ work: 'cancelled', balance: before + 4, action: null, copies: 0, listed: false, row: null });
  });

  it('a copy the peer saved home for a person of this server keeps its own time', async () => {
    await here.setMemory(copy(`alice@${HERE}`));
    await stop();
    await graceOver();
    await cycle();
    expect((await here.listAllMemoryMeta({ prefix: `expiring:${PEER}:`, limit: 10, offset: 0 })).items.map(i => i.ownerGaii)).toEqual([`alice@${HERE}`]);
    await here.deleteMemory(`alice@${HERE}`, `expiring:${PEER}:note`);
  });

  it('an operator who takes the peer back in the grace keeps it', async () => {
    await stop();
    const p = peers.get(PEER)!;
    p.status = 'active';
    p.depeerGraceEnd = undefined;
    await here.saveFederationPeer(p);
    await cycle();
    expect((await stored())?.status).toBe('active');
  });

  it('a removed peer leaves the network directory with the next cycle', async () => {
    const directory = new Map([[PEER, { node_id: PEER }], ['aimeat-peerend-other', { node_id: 'aimeat-peerend-other' }]]) as never as Map<string, never>;
    peers.set('aimeat-peerend-other', { ...peers.get(PEER)!, nodeId: 'aimeat-peerend-other' });
    expect((await stop(true)).ok).toBe(true);
    await runHeartbeatCycle(config, here, peers, directory);
    expect([...directory.keys()]).toEqual(['aimeat-peerend-other']);
  });
});

describe('an emergency removal that stopped part way', () => {
  it('is finished at once by the operator\'s second call', async () => {
    const tc = await openWork();
    const f = failing('listAllWork');
    await expect(stop(true, f.storage)).rejects.toThrow('the disk is gone');
    const again = await stop(true);
    expect(again).toMatchObject({ ok: true, body: { deleted: true, cancelled_work_items: 1 } });
    expect({ work: await statusOf(tc), row: await stored() }).toEqual({ work: 'cancelled', row: null });
  });
});
