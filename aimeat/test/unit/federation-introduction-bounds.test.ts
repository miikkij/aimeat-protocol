/**
 * @file test/unit/federation-introduction-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The introduction of a new peer, its approval and a key rotation (security review portion 47):
 *   the body is checked before anything is stored (F-d522c09859), an approval that would replace a peer held
 *   under another key asks for that key (F-dae0e7737d), an admission reads the stored row again
 *   (F-afc1b5c417), an open join has the bounds of the waiting requests (F-80fe108851), a stranger learns
 *   nothing of a private peer (F-a507e22679), a rotation passes in time and once (F-2ecd38fa96), a presence
 *   push is bounded (F-d75698f53e), a removed node's key verifies nothing, and a server the operator removed
 *   waits for the operator while one that was only down keeps its rights. Beside each stands the designed use.
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-introduction-bounds.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-24 — A key exchange with a very long address is answered at once.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { securityIncidentsOfType } from '../../src/services/security-incident.js';
import express, { Router } from 'express';
import http from 'node:http';
import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import { registerLifecycleRoutes } from '../../src/routes/federation-peer/lifecycle.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { peerKeyCache } from '../../src/services/federation/helpers.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { forgetPeer, removedByOperator } from '../../src/services/peer/origin.js';
import { deriveTierFlags, type PeerTier } from '../../src/services/federation-record/tiers.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { mintLinkInvite } from '../../src/services/federation/link-invites.js';
import { createNetwork } from '../../src/services/federation/network/store.js';
import { presence, presenceSignString, type PresenceUpdate } from '../../src/services/contact/presence.js';
import { cpuMsAsync } from '../helpers/thread-cpu.js';

const NODE_ID = 'aimeat-local-001-dev';
type Keys = { publicKey: string; privateKey: string };
type Body = { data?: Record<string, unknown>; error?: { code?: string; message?: string; details?: Record<string, unknown> } };

let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let stub: http.Server;
let base = ''; let stubUrl = ''; let opToken = '';
let PEER = ''; let n = 0;
let keys: Keys; let stranger: Keys;
const peers = new Map<string, PeerInfo>();

const listen = async (app: express.Express): Promise<http.Server> => {
  const s = http.createServer(app);
  await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
  return s;
};
const urlOf = (s: http.Server): string => `http://127.0.0.1:${(s.address() as { port: number }).port}`;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const kp = await generateKeyPair();
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'http://127.0.0.1:1', federationOpenJoin: false } as AimeatConfig;
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  await storage.createOwner({ name: 'olive', displayName: 'olive', publicKey: kp.publicKey, roles: ['owner', 'operator'], createdAt: new Date().toISOString() });
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  opToken = await issueJWT({ sub: `olive@${NODE_ID}`, owner: 'olive', node: NODE_ID, roles: ['owner', 'operator'], scopes: ['*'] }, 3600, generateSessionId());
  await createNetwork(storage, config, { id: 'gardeners', name: 'Gardeners', createdBy: 'olive', roles: [
    { id: 'guest', name: 'Guest', tier: 'member', flags: { shareCatalogue: true, allowMessaging: true, allowSettlement: true, allowBroadcast: true, allowRouting: true, replicateMemory: true }, ttl_days: 7, connects_to: [], join: 'open' } as never,
  ] });
  // The far end only has to be an address this node may call.
  const far = express();
  far.use((_req, res) => { res.status(404).json({}); });
  stub = await listen(far);
  stubUrl = urlOf(stub);
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  const router = Router();
  registerPeersRoutes(router, config, storage, peers);
  registerLifecycleRoutes(router, config, storage, peers);
  registerIntroduceRoutes(router, config, storage, peers);
  app.use(router);
  server = await listen(app);
  base = urlOf(server);
});

afterAll(async () => {
  for (const s of [server, stub]) if (s) await new Promise<void>(resolve => s.close(() => resolve()));
  storage?.close?.();
});

beforeEach(async () => {
  PEER = `aimeat-intro-${++n}`;
  peers.clear();
  keys = await generateKeyPair();
  stranger = await generateKeyPair();
  config.federationOpenJoin = false;
  config.federationIntroductionsPerHour = 0;
});

async function seed(extra: Partial<PeerInfo> = {}, tier: PeerTier = 'member'): Promise<PeerInfo> {
  const now = new Date().toISOString();
  const row = { nodeId: PEER, url: stubUrl, publicKey: keys.publicKey, status: 'active', addedAt: now, lastSeen: now, ...deriveTierFlags(tier), tier, ...extra } as PeerInfo;
  peers.set(PEER, row);
  await storage.saveFederationPeer(row);
  return row;
}
const stored = () => storage.getFederationPeer(PEER);
const pendingFor = async (id = PEER) => (await storage.listPeeringRequests('pending')).filter(r => r.fromNodeId === id);

async function call(method: string, path: string, body?: unknown, token: string | null = opToken): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() as Body };
}
const brief = (r: { status: number; body: Body }) => ({ status: r.status, code: r.body.error?.code ?? r.body.data?.status });

async function introduce(as: Keys, extra: Record<string, unknown> = {}, id = PEER, url = stubUrl) {
  const timestamp = new Date().toISOString();
  const text = `${id}${url}${timestamp}`;
  return call('POST', '/v1/federation/peer/introduce', {
    node_id: id, node_url: url, public_key: as.publicKey, role: 'operator', timestamp,
    signature: await sign(as.privateKey, text), ...await audienceProof(as.privateKey, text, NODE_ID), ...extra,
  }, null);
}

describe('the body of an introduction', () => {
  it('is refused before anything is stored when a field has a wrong kind or length', async () => {
    const wrong: Array<[string, Record<string, unknown>]> = [
      ['a note that is an object', { message: { text: 'x'.repeat(50_000) } }],
      ['an invite that is an object', { invite_token: { a: 1 } }],
      ['a very long audience', { audience: 'a'.repeat(5_000) }],
      ['a signature that is a list', { signature: ['x'] }],
    ];
    for (const [what, extra] of wrong) expect(brief(await introduce(keys, extra)), what).toEqual({ status: 400, code: 'INVALID_INPUT' });
    for (const id of [`alice@${PEER}`, `eco:news#alice`, '../up', 'a'.repeat(101)]) {
      expect(brief(await introduce(keys, {}, id)), id).toEqual({ status: 400, code: 'INVALID_INPUT' });
      expect(await pendingFor(id), id).toEqual([]);
    }
    expect(await pendingFor()).toEqual([]);
  });

  it('designed use: every node id the setup takes is taken, and a long note is cut', async () => {
    for (const id of ['Acme.Garden_01', '7', 'aimeat-hub-001', 'a'.repeat(100)]) {
      expect(brief(await introduce(await generateKeyPair(), { message: 'n'.repeat(12_000) }, id)), id).toEqual({ status: 202, code: 'pending' });
      expect((await pendingFor(id))[0].message, id).toHaveLength(10_000);
    }
  });
});

describe('an approval for a node id that is held', () => {
  const decide = (id: string, body: Record<string, unknown>) => call('PUT', `/v1/admin/peering/requests/${id}`, { decision: 'approve', ...body });

  it('under another key says so with both keys, marks nothing, and replaces only when the held key is named', async () => {
    await seed({ status: 'offline' });
    expect(brief(await introduce(stranger))).toEqual({ status: 202, code: 'pending' });
    const [request] = await pendingFor();

    const list = (await call('GET', '/v1/admin/peering/requests')).body.data!.requests as Array<Record<string, unknown>>;
    expect(list.find(r => r.id === request.id)).toMatchObject({
      public_key: stranger.publicKey, replaces_held_peer: true, held_peer: { node_id: PEER, public_key: keys.publicKey, status: 'offline', url: stubUrl },
    });

    const plain = await decide(request.id, {});
    expect(brief(plain)).toEqual({ status: 409, code: 'PEER_KEY_MISMATCH' });
    expect(plain.body.error?.details).toMatchObject({ held_peer: { public_key: keys.publicKey }, request: { public_key: stranger.publicKey } });
    expect(brief(await decide(request.id, { replace_key: stranger.publicKey }))).toEqual({ status: 409, code: 'PEER_KEY_MISMATCH' });
    expect({ key: (await stored())?.publicKey, live: peers.get(PEER)?.publicKey, request: (await storage.getPeeringRequest(request.id))?.status })
      .toEqual({ key: keys.publicKey, live: keys.publicKey, request: 'pending' });

    expect(brief(await decide(request.id, { replace_key: keys.publicKey }))).toEqual({ status: 200, code: 'approved' });
    expect({ key: (await stored())?.publicKey, live: peers.get(PEER)?.publicKey }).toEqual({ key: stranger.publicKey, live: stranger.publicKey });
  });

  it('under the same key updates the address and keeps the tier and the rights the operator set', async () => {
    await seed({ status: 'offline', url: 'http://127.0.0.1:9', allowBroadcast: false }, 'visiting');
    expect(brief(await introduce(keys))).toEqual({ status: 202, code: 'pending' });
    expect(brief(await decide((await pendingFor())[0].id, {}))).toEqual({ status: 200, code: 'approved' });
    expect(await stored()).toMatchObject({ url: stubUrl, tier: 'visiting', allowBroadcast: false, publicKey: keys.publicKey });
    expect(peers.get(PEER)).toMatchObject({ url: stubUrl, tier: 'visiting', allowBroadcast: false });
  });

  it('designed use: a new node is approved in one step, and a stopped peer is brought back', async () => {
    await introduce(keys);
    expect(brief(await decide((await pendingFor())[0].id, {}))).toEqual({ status: 200, code: 'approved' });
    expect(await stored()).toMatchObject({ status: 'approved', tier: 'member', publicKey: keys.publicKey });
    await seed({ status: 'depeering' });
    await introduce(keys);
    expect(brief(await decide((await pendingFor())[0].id, {}))).toEqual({ status: 200, code: 'approved' });
    expect((await stored())?.status).toBe('approved');
  });
});

describe('an open join', () => {
  beforeEach(() => { config.federationOpenJoin = true; });

  it('does not write over a row another process of this node stored meanwhile', async () => {
    await seed({ publicKey: stranger.publicKey });
    peers.delete(PEER);
    expect(brief(await introduce(keys))).toEqual({ status: 409, code: 'CONFLICT' });
    expect((await stored())?.publicKey).toBe(stranger.publicKey);
  });

  it('takes as many new nodes from one address in an hour as the setting says', async () => {
    config.federationIntroductionsPerHour = 2;
    const ids = ['a', 'b', 'c'].map(x => `${PEER}-${x}`);
    const out: unknown[] = [];
    for (const id of ids) out.push(brief(await introduce(await generateKeyPair(), {}, id)));
    expect(out).toEqual([{ status: 200, code: 'active' }, { status: 200, code: 'active' }, { status: 429, code: 'TOO_MANY_INTRODUCTIONS' }]);
    expect(peers.has(ids[2])).toBe(false);
    // A peer it already has, back after a break, is not a new node.
    const row = peers.get(ids[0])!;
    row.status = 'offline';
    await storage.saveFederationPeer(row);
  });

  it('takes 200 new nodes in a day', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const now = new Date().toISOString();
    const key = `openjoin.${day}`;
    await storage.setMemory({ key, ownerGaii: 'federation-peer-origin', value: 200 as never, visibility: 'private', tags: [], ttlHours: 48, version: 1, createdAt: now, updatedAt: now });
    expect(brief(await introduce(keys))).toEqual({ status: 429, code: 'OPEN_JOIN_LIMIT' });
    expect(await stored()).toBeNull();
    await storage.deleteMemory('federation-peer-origin', key);
    expect(brief(await introduce(keys))).toEqual({ status: 200, code: 'active' });
  });

  it('leaves the tier and the rights of a peer that was only down as the operator set them', async () => {
    for (const extra of [{}, { open_network: 'gardeners' }]) {
      await seed({ status: 'offline', allowBroadcast: false, allowFederatedAuth: false, url: 'http://127.0.0.1:9' }, 'visiting');
      const out = await introduce(keys, extra);
      expect(brief(out), JSON.stringify(out.body)).toEqual({ status: 200, code: 'active' });
      expect(out.body.data?.tier).toBe('visiting');
      expect(await stored()).toMatchObject({ status: 'active', tier: 'visiting', allowBroadcast: false, url: stubUrl, publicKey: keys.publicKey });
    }
    // The row the operator raised keeps its height too.
    PEER = `${PEER}-full`;
    await seed({ status: 'offline' });
    expect((await introduce(keys)).body.data?.tier).toBe('member');
    expect(await stored()).toMatchObject({ status: 'active', tier: 'member', allowSettlement: true });
  });

  it('does not bring back a server the operator removed, by the open join or by an open role', async () => {
    await seed();
    expect((await removePeer({ config, storage, peers }, PEER, { emergency: true })).ok).toBe(true);
    expect(brief(await introduce(keys))).toEqual({ status: 202, code: 'pending' });
    expect(brief(await introduce(keys, { open_network: 'gardeners' }))).toEqual({ status: 409, code: 'CONFLICT' });
    // The same server under another id is the same server.
    expect(brief(await introduce(keys, {}, `${PEER}-again`))).toEqual({ status: 202, code: 'pending' });
    expect(await stored()).toBeNull();
    const list = (await call('GET', '/v1/admin/peering/requests')).body.data!.requests as Array<Record<string, unknown>>;
    expect(typeof list.find(r => r.from_node_id === PEER && r.status === 'pending')?.removed_before).toBe('string');
  });

  it('designed use: the operator\'s invite brings a removed server back at once, and the approval does too', async () => {
    await seed();
    await removePeer({ config, storage, peers }, PEER, { emergency: true });
    const { token } = await mintLinkInvite(storage, { tier: 'visiting', createdBy: 'olive' } as never);
    expect(brief(await introduce(keys, { invite_token: token }))).toEqual({ status: 200, code: 'active' });
    await removePeer({ config, storage, peers }, PEER, { emergency: true });
    await introduce(keys);
    expect(brief(await call('PUT', `/v1/admin/peering/requests/${(await pendingFor())[0].id}`, { decision: 'approve' }))).toEqual({ status: 200, code: 'approved' });
    expect((await stored())?.publicKey).toBe(keys.publicKey);
  });

  it('designed use: a peer this node\'s own cleanup removed comes in again', async () => {
    await seed({}, 'contact');
    await removePeer({ config, storage, peers }, PEER, { emergency: true, automatic: true } as never);
    expect(brief(await introduce(keys))).toEqual({ status: 200, code: 'active' });
  });

  it('designed use: a peer the operator approved and this node\'s cleanup removed comes in again; one the operator then removed does not', async () => {
    config.federationOpenJoin = false;
    await introduce(keys);
    expect(brief(await call('PUT', `/v1/admin/peering/requests/${(await pendingFor())[0].id}`, { decision: 'approve' }))).toEqual({ status: 200, code: 'approved' });
    config.federationOpenJoin = true;
    await removePeer({ config, storage, peers }, PEER, { emergency: true, automatic: true } as never);
    expect(brief(await introduce(keys))).toEqual({ status: 200, code: 'active' });
    await removePeer({ config, storage, peers }, PEER, { emergency: true });
    expect(brief(await introduce(keys))).toEqual({ status: 202, code: 'pending' });
    expect(await stored()).toBeNull();
  });
});

describe('a removal, and a request of the same server under another id', () => {
  const day = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
  /** A store with one server in it: `let in` at a time, and ended by the operator or by a cleanup now. */
  async function world() {
    const s = new SqliteStorage(':memory:');
    const join = async (id: string, key: string, at: string, reqId = `r-${id}`) => {
      await s.saveFederationPeer({ nodeId: id, url: stubUrl, publicKey: key, status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('visiting'), tier: 'visiting' } as never);
      await s.createPeeringRequest({ id: reqId, fromNodeId: id, fromNodeUrl: stubUrl, targetUrl: stubUrl, publicKey: key, message: '', status: 'approved', tier: 'visiting', createdAt: at, updatedAt: at });
    };
    const end = async (id: string, byOperator: boolean) => { await new Promise(r => setTimeout(r, 5)); await forgetPeer(s, id, { byOperator }); await s.deleteFederationPeer(id); await new Promise(r => setTimeout(r, 5)); };
    return { s, join, end, removed: (id: string, key: string) => removedByOperator(s, { nodeId: id, publicKey: key }) };
  }

  it('designed use: an id the operator approved after the removal comes in, also after a cleanup ended it', async () => {
    const w = await world();
    await w.join('one', 'k1', day(9)); await w.end('one', true);
    expect(await w.removed('two', 'k1')).toBe(true);
    await w.join('two', 'k1', new Date().toISOString());
    expect(await w.removed('two', 'k1')).toBe(false);
    await w.end('two', false);
    expect(await w.removed('two', 'k1')).toBe(false);
    expect(await w.removed('one', 'k1'), 'the removed id itself still waits').toBe(true);
  });

  it('a second removal of one id has its own time: an approval between the two does not outlast it', async () => {
    const w = await world();
    await w.join('one', 'k1', day(9)); await w.end('one', true);
    await w.join('two', 'k1', new Date().toISOString()); await w.end('two', false);
    // Let in again with no request of its own, as a peer added by hand.
    await w.s.saveFederationPeer({ nodeId: 'one', url: stubUrl, publicKey: 'k1', status: 'active', addedAt: day(0), lastSeen: day(0), ...deriveTierFlags('visiting'), tier: 'visiting' } as never);
    await w.end('one', true);
    expect(await w.removed('two', 'k1')).toBe(true);
  });

  it('the removed id given to another server does not let the removed one in under a new id', async () => {
    const w = await world();
    await w.join('one', 'k1', day(9)); await w.end('one', true);
    await w.join('one', 'k2', new Date().toISOString(), 'r-again');
    expect(await w.removed('three', 'k1')).toBe(true);
    expect(await w.removed('one', 'k2')).toBe(false);
  });
});

describe('what a stranger learns of a private peer', () => {
  const exchange = (as: Keys, extra: Record<string, unknown> = {}, id = PEER) =>
    call('POST', '/v1/federation/key-exchange', { node_id: id, node_url: 'http://127.0.0.1:9', node_public_key: as.publicKey, timestamp: new Date().toISOString(), ...extra }, null);

  it('is what they learn of a node this one does not hold', async () => {
    for (const status of ['active', 'offline', 'suspended', 'depeering'] as const) {
      PEER = `${PEER}-${status}`;
      await seed({ status, peerMode: 'private' } as Partial<PeerInfo>, 'contact');
      const intro = await introduce(stranger);
      const unknown = await introduce(stranger, {}, `${PEER}-nobody`);
      expect(brief(intro), status).toEqual(brief(unknown));
      expect(intro.body.data?.message, status).toBe(unknown.body.data?.message);
      const known = await exchange(stranger);
      const none = await exchange(stranger, {}, `${PEER}-nobody`);
      expect(brief(known), status).toEqual({ status: 403, code: 'FORBIDDEN' });
      expect(known.body.error?.message?.replaceAll(PEER, ''), status).toBe(none.body.error?.message?.replaceAll(`${PEER}-nobody`, ''));
      expect((await stored())?.publicKey, status).toBe(keys.publicKey);
    }
  });

  it('is the same on a node with an open join: the introduction waits for the operator', async () => {
    config.federationOpenJoin = true;
    await seed({ peerMode: 'private' } as Partial<PeerInfo>, 'contact');
    expect(brief(await introduce(stranger))).toEqual({ status: 202, code: 'pending' });
    expect(peers.get(PEER)?.publicKey).toBe(keys.publicKey);
  });

  it('is not that the operator hears nothing: the introduction under another key is on the Security page', async () => {
    await seed({ peerMode: 'private' } as Partial<PeerInfo>, 'contact');
    expect(brief(await introduce(stranger))).toEqual({ status: 202, code: 'pending' });
    await vi.waitFor(async () => {
      const rows = (await securityIncidentsOfType(storage, config, 'federation_peer')) as Array<{ value: { code?: string; detail?: unknown } }>;
      expect(rows.some(r => r.value.code === 'PEER_ID_HELD' && String(r.value.detail).includes(PEER))).toBe(true);
    });
  });

  it('is answered at once however long the address in the request is, and the incident keeps 500 characters of it', async () => {
    await seed({ peerMode: 'private' } as Partial<PeerInfo>, 'contact');
    const ms = await cpuMsAsync(async () => {
      expect(brief(await exchange(stranger, { node_url: `http://127.0.0.1:9${'/'.repeat(300_000)}x` }))).toEqual({ status: 403, code: 'FORBIDDEN' });
    });
    // The slow comparison took over ten seconds of this thread's own time.
    expect(ms).toBeLessThan(5_000);
    await vi.waitFor(async () => {
      const rows = (await securityIncidentsOfType(storage, config, 'federation_peer')) as Array<{ value: { detail?: unknown } }>;
      const detail = rows.map(r => String(r.value.detail)).find(d => d.includes(PEER));
      expect(detail).toBeDefined();
      expect(detail!.length).toBeLessThan(2_000);
    });
    // The peer's own address with a slash more is still its address.
    expect(brief(await exchange(stranger, { node_url: `${stubUrl}//` }))).toEqual({ status: 409, code: 'KEY_ROTATION_DENIED' });
  }, 60_000);

  it('designed use: the holder of an id that a package grant registered hears that the id is held', async () => {
    await seed({ peerMode: 'private', allowMessaging: false } as Partial<PeerInfo>, 'contact');
    expect(brief(await introduce(stranger))).toEqual({ status: 409, code: 'CONFLICT' });
  });

  it('designed use: a peer in the directory is named as before, and the private peer itself is answered', async () => {
    await seed();
    expect(brief(await introduce(stranger))).toEqual({ status: 409, code: 'CONFLICT' });
    expect(brief(await exchange(stranger))).toEqual({ status: 409, code: 'KEY_ROTATION_DENIED' });
    await seed({ peerMode: 'private' } as Partial<PeerInfo>, 'contact');
    expect(brief(await introduce(keys))).toEqual({ status: 409, code: 'CONFLICT' });
    expect((await exchange(keys)).status).toBe(200);
    // From the address this node holds for it, a new key is answered with what the change needs.
    expect(brief(await exchange(stranger, { node_url: stubUrl }))).toEqual({ status: 409, code: 'KEY_ROTATION_DENIED' });
  });
});

describe('a key rotation', () => {
  const rotate = async (from: Keys, to: Keys, at: string, audience?: string) => {
    const text = `${PEER}:${to.publicKey}:${at}`;
    return { node_id: PEER, node_public_key: to.publicKey, timestamp: at, signature: await sign(from.privateKey, text), ...(audience ? await audienceProof(from.privateKey, text, audience) : {}) };
  };
  const send = (body: unknown) => call('POST', '/v1/federation/key-exchange', body, null);

  it('is refused when it is old, when it was used, and when it names another node', async () => {
    await seed();
    const old = await rotate(keys, stranger, new Date(Date.now() - 3_600_000).toISOString());
    expect(brief(await send(old))).toEqual({ status: 400, code: 'STALE_TIMESTAMP' });
    expect(brief(await send(await rotate(keys, stranger, new Date().toISOString(), 'aimeat-elsewhere')))).toEqual({ status: 401, code: 'WRONG_AUDIENCE' });
    expect(peers.get(PEER)?.publicKey).toBe(keys.publicKey);

    const good = await rotate(keys, stranger, new Date().toISOString());
    expect((await send(good)).status).toBe(200);
    // Back to the first key, by the operator; the captured message does not move it again.
    await seed();
    expect(brief(await send(good))).toEqual({ status: 401, code: 'REPLAYED' });
    expect((await stored())?.publicKey).toBe(keys.publicKey);
  });

  it('designed use: a sender that names no node passes as before, and one that names this node too', async () => {
    await seed();
    expect((await send(await rotate(keys, stranger, new Date().toISOString()))).status).toBe(200);
    expect(peers.get(PEER)?.publicKey).toBe(stranger.publicKey);
    const next = await generateKeyPair();
    expect((await send(await rotate(stranger, next, new Date().toISOString(), NODE_ID))).status).toBe(200);
    expect((await stored())?.publicKey).toBe(next.publicKey);
  });
});

describe('after an emergency removal', () => {
  it('the removed node\'s key verifies nothing: not from the cache, not on a signed push', async () => {
    await seed();
    expect((await call('POST', '/v1/federation/key-exchange', { node_id: PEER, node_public_key: keys.publicKey }, null)).status).toBe(200);
    expect(peerKeyCache.get(PEER)?.publicKey).toBe(keys.publicKey);
    await removePeer({ config, storage, peers }, PEER, { emergency: true });
    expect(peerKeyCache.get(PEER)).toBeUndefined();
    const timestamp = new Date().toISOString();
    const updates: PresenceUpdate[] = [{ ghii: `bob@${PEER}`, status: 'available', since: null }];
    const push = await call('POST', '/v1/federation/presence', { from_node_id: PEER, timestamp, updates, signature: await sign(keys.privateKey, presenceSignString(PEER, timestamp, updates)) }, null);
    expect(brief(push)).toEqual({ status: 403, code: 'FORBIDDEN' });
  });
});

describe('what a peer says about itself', () => {
  const push = async (updates: PresenceUpdate[]) => {
    const timestamp = new Date(Date.now() - n).toISOString();
    const text = presenceSignString(PEER, timestamp, updates);
    return call('POST', '/v1/federation/presence', { from_node_id: PEER, timestamp, updates, signature: await sign(keys.privateKey, text), ...await audienceProof(keys.privateKey, text, NODE_ID) }, null);
  };
  const held = () => [...(presence as unknown as { remote: Map<string, { since: string | null; node: string }> }).remote].filter(([, e]) => e.node === PEER);

  it('is bounded: a presence push past 10 000 people, a long id and a text for a time are left out, and the answer says how many', async () => {
    await seed();
    const updates = Array.from({ length: 10_050 }, (_, i) => ({ ghii: `p${i}@${PEER}`, status: 'busy' as const, since: null }));
    const out = await push(updates);
    expect(out.body.data, JSON.stringify(out.body.error)).toMatchObject({ accepted: true, count: 10_050, left_out: 50 });
    expect(held()).toHaveLength(10_000);
    expect((await push([{ ghii: `late@${PEER}`, status: 'busy', since: null }])).body.data).toMatchObject({ left_out: 1 });

    PEER = `${PEER}-b`;
    await seed();
    expect((await push([
      { ghii: `${'x'.repeat(400)}@${PEER}`, status: 'busy', since: null },
      { ghii: `carol@${PEER}`, status: 'busy', since: 'z'.repeat(9_000) },
      { ghii: `dave@${PEER}`, status: 'busy', since: '2026-12-23T10:00:00.000Z' },
    ])).body.data).toMatchObject({ count: 3, left_out: 1 });
    expect(Object.fromEntries(held().map(([g, e]) => [g, e.since]))).toEqual({ [`carol@${PEER}`]: null, [`dave@${PEER}`]: '2026-12-23T10:00:00.000Z' });
  });

  it('is bounded: the version of a signed ping is kept at 64 characters', async () => {
    await seed();
    const body = { node_id: PEER, timestamp: new Date().toISOString(), version: 'v1', software_version: '4.9.0'.padEnd(5_000, 'x'), stats: {} };
    const text = JSON.stringify(body);
    expect((await call('POST', '/v1/federation/ping', { ...body, signature: await sign(keys.privateKey, text), ...await audienceProof(keys.privateKey, text, NODE_ID) }, null)).status).toBe(200);
    expect(peers.get(PEER)?.softwareVersion).toHaveLength(64);
  });
});
