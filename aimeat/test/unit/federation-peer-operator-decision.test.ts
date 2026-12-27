/**
 * @file test/unit/federation-peer-operator-decision.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A peer the operator removed, parked or stopped comes back only by the operator's act
 *   (security review portion 46, F-e5a98c4c2a, F-14f2e8edd6, F-720664c656, F-5c6dd3b028): what waited for
 *   the other node meanwhile (an activation, a key exchange, a pin, a relay note, a join, an Allow) writes
 *   nothing over that decision, and an open join does not let a stopped peer in again. A copy of an action
 *   of a stopped peer stays listed as that peer's (F-01a432447d).
 * @usage cd aimeat && pnpm exec vitest run test/unit/federation-peer-operator-decision.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import { registerLifecycleRoutes } from '../../src/routes/federation-peer/lifecycle.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import { catalogueRouter } from '../../src/routes/catalogue.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { ActionRecord } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { audienceProof, federationPeerProofPin } from '../../src/services/signed-node-request.js';
import { noteRelay } from '../../src/services/federation/relay-claim-policy.js';
import { completeJoin } from '../../src/services/federation/join.js';
import { askPeerReplacement, decidePeerReplacement } from '../../src/services/federation/replace-ask.js';
import { mintLinkInvite, peekInviteNetwork } from '../../src/services/federation/link-invites.js';

const NODE_ID = 'aimeat-local-001-dev';
const PEER = 'aimeat-decided-peer';

let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let stub: http.Server;
let base = ''; let stubUrl = ''; let opToken = '';
let keys: { publicKey: string; privateKey: string };
const peers = new Map<string, PeerInfo>();
/** What the operator does while the other node is asked. */
let whileAsked: () => Promise<void> = async () => {};

const listen = async (app: express.Express): Promise<http.Server> => {
  const s = http.createServer(app);
  await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve));
  return s;
};
const urlOf = (s: http.Server): string => `http://127.0.0.1:${(s.address() as { port: number }).port}`;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID, federationOpenJoin: true } as AimeatConfig;
  const kp = await generateKeyPair();
  keys = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  await storage.createOwner({ name: 'olive', displayName: 'olive', publicKey: kp.publicKey, roles: ['owner', 'operator'], createdAt: new Date().toISOString() });
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  opToken = await issueJWT({ sub: `olive@${NODE_ID}`, owner: 'olive', node: NODE_ID, roles: ['owner', 'operator'], scopes: ['*'] }, 3600, generateSessionId());

  const far = express();
  far.use(express.json());
  far.post('/v1/federation/key-exchange', async (_req, res) => {
    await whileAsked();
    res.json({ ok: true, data: { node_id: PEER, node_public_key: keys.publicKey, agent_keys: [] } });
  });
  far.get('/.well-known/aimeat', async (_req, res) => {
    await whileAsked();
    res.json({ ok: true, data: { node_id: PEER, protocol: 'aimeat', public_key: keys.publicKey } });
  });
  stub = await listen(far);
  stubUrl = urlOf(stub);

  const app = express();
  app.use(express.json());
  const router = Router();
  registerPeersRoutes(router, config, storage, peers);
  registerLifecycleRoutes(router, config, storage, peers);
  registerIntroduceRoutes(router, config, storage, peers);
  app.use(router);
  app.use(catalogueRouter(config, storage));
  server = await listen(app);
  base = urlOf(server);
});

afterAll(async () => {
  for (const s of [server, stub]) if (s) await new Promise<void>(resolve => s.close(() => resolve()));
  storage?.close?.();
});

beforeEach(async () => {
  whileAsked = async () => {};
  peers.clear();
  await storage.deleteFederationPeer(PEER);
});

async function seed(extra: Partial<PeerInfo> = {}): Promise<PeerInfo> {
  const now = new Date().toISOString();
  const row = { nodeId: PEER, url: stubUrl, publicKey: keys.publicKey, status: 'active', addedAt: now, lastSeen: now, ...deriveTierFlags('member'), tier: 'member', ...extra } as PeerInfo;
  peers.set(PEER, row);
  await storage.saveFederationPeer(row);
  return row;
}
const stored = async (): Promise<string> => (await storage.getFederationPeer(PEER))?.status ?? 'no row';
const remove = async (): Promise<void> => { expect((await removePeer({ config, storage, peers }, PEER, { emergency: true })).ok).toBe(true); };
const stop = async (): Promise<void> => { expect((await removePeer({ config, storage, peers }, PEER, { emergency: false })).ok).toBe(true); };

type Body = { data?: Record<string, unknown>; error?: { code?: string } };
async function call(method: string, path: string, body?: unknown, token: string | null = opToken): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() as Body };
}

describe('an activation that waits for the other node', () => {
  it('does not bring back a peer the operator removed meanwhile', async () => {
    await seed({ status: 'approved' as never });
    whileAsked = async () => { if (peers.has(PEER)) await remove(); };
    const out = await call('POST', '/v1/federation/peer/activate', { peer_node_id: PEER });
    expect({ status: out.status, code: out.body.error?.code }).toEqual({ status: 409, code: 'PEER_CHANGED' });
    expect({ listed: peers.has(PEER), row: await stored() }).toEqual({ listed: false, row: 'no row' });
  });

  it('does not lift a peering the operator stopped meanwhile', async () => {
    await seed({ status: 'approved' as never });
    whileAsked = async () => { if (peers.get(PEER)?.status !== 'depeering') await stop(); };
    const out = await call('POST', '/v1/federation/peer/activate', { peer_node_id: PEER });
    expect(out.status).toBe(409);
    expect({ map: peers.get(PEER)?.status, row: await stored() }).toEqual({ map: 'depeering', row: 'depeering' });
  });

  it('designed use: the operator\'s own activation brings a stopped peer back, with no end left on the row', async () => {
    await seed();
    await stop();
    const out = await call('POST', '/v1/federation/peer/activate', { peer_node_id: PEER });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(await stored()).toBe('active');
    expect((await storage.getFederationPeer(PEER))?.depeerGraceEnd ?? null).toBeNull();
  });
});

describe('what a peer\'s own request records after the operator removed it', () => {
  it('the delivery proof and a relay note write no row back', async () => {
    const row = await seed();
    const pin = await federationPeerProofPin(storage, row);
    await remove();
    await pin.set(new Date().toISOString());
    noteRelay(storage, row, true);
    await new Promise(r => { setTimeout(r, 20); });
    expect(await stored()).toBe('no row');
  });

  it('designed use: a peer that is still there gets its proof time and its relay note', async () => {
    const row = await seed();
    const at = new Date().toISOString();
    await (await federationPeerProofPin(storage, row)).set(at);
    noteRelay(storage, row, true);
    await new Promise(r => { setTimeout(r, 20); });
    const now = await storage.getFederationPeer(PEER);
    expect({ proof: now?.deliveryProofAt, claimed: !!now?.relayClaimAt }).toEqual({ proof: at, claimed: true });
  });
});

describe('a stop the operator asks for again', () => {
  it('starts a grace of its own: the end of an earlier one does not count', async () => {
    await seed();
    await stop();
    for (const status of ['active', 'depeering']) {
      expect((await call('PUT', `/v1/federation/peers/${PEER}`, { status })).status).toBe(200);
      expect((await storage.getFederationPeer(PEER))?.depeerGraceEnd ?? null, status).toBeNull();
    }
  });
});

describe('a join this node began', () => {
  const request = async (status: 'approved' | 'rejected'): Promise<string> => {
    const now = new Date().toISOString();
    const id = `peer-req-${Math.random().toString(16).slice(2)}`;
    await storage.createPeeringRequest({ id, fromNodeUrl: stubUrl, fromNodeId: PEER, toNodeId: NODE_ID, targetUrl: stubUrl, publicKey: keys.publicKey, status, createdAt: now, updatedAt: now });
    return id;
  };

  it('saves no peer when the operator took the request back while the keys were exchanged', async () => {
    const id = await request('approved');
    whileAsked = async () => { await storage.updatePeeringRequest(id, { status: 'rejected', updatedAt: new Date().toISOString() }); };
    expect(await completeJoin({ config, storage, peers }, stubUrl, PEER, 'member', id)).toBe(false);
    expect({ listed: peers.has(PEER), row: await stored() }).toEqual({ listed: false, row: 'no row' });
  });

  it('designed use: saves the peer while the request stands', async () => {
    expect(await completeJoin({ config, storage, peers }, stubUrl, PEER, 'member', await request('approved'))).toBe(true);
    expect(await stored()).toBe('active');
  });
});

describe('an Allow for a peer that is another one by now', () => {
  async function ask(): Promise<{ id: string; token: string }> {
    const held = await seed({ publicKey: 'the-key-asked-about' });
    const { token, invite } = await mintLinkInvite(storage, { tier: 'member', createdBy: 'olive' } as never);
    const all = await storage.listAllMemory({ limit: 100, offset: 0 });
    const inviteKey = all.items.find(m => (m.value as { id?: string }).id === invite.id)!.key;
    const waiting = await askPeerReplacement({ storage, config }, { inviteKey, invite, nodeId: PEER, nodeUrl: stubUrl, publicKey: keys.publicKey, held, message: '' });
    return { id: waiting.requestId, token };
  }

  it('replaces nothing, closes the question and leaves the invite unused', async () => {
    const { id, token } = await ask();
    await remove();
    const out = await decidePeerReplacement({ storage, config, peers }, id, 'approve', 'olive');
    expect(out).toMatchObject({ ok: false, status: 409, code: 'PEER_CHANGED' });
    expect({ row: await stored(), request: (await storage.getPeeringRequest(id))?.status }).toEqual({ row: 'no row', request: 'rejected' });
    // The invite still opens: a peek reads only an unused one, and this one names no network.
    expect(await peekInviteNetwork(storage, token)).toBeNull();
    expect((await storage.listAllMemory({ limit: 100, offset: 0 })).items.some(m => (m.value as { usedBy?: string }).usedBy === PEER)).toBe(false);
  });

  it('designed use: replaces the peer the question was about', async () => {
    const { id } = await ask();
    expect(await decidePeerReplacement({ storage, config, peers }, id, 'approve', 'olive')).toEqual({ ok: true, status: 'approved' });
    expect((await storage.getFederationPeer(PEER))?.publicKey).toBe(keys.publicKey);
  });
});

describe('an introduction on a node with an open join', () => {
  async function introduce(extra: Record<string, unknown> = {}): Promise<{ status: number; body: Body }> {
    const timestamp = new Date().toISOString();
    const text = `${PEER}${stubUrl}${timestamp}`;
    return call('POST', '/v1/federation/peer/introduce', {
      node_id: PEER, node_url: stubUrl, public_key: keys.publicKey, role: 'operator', timestamp,
      signature: await sign(keys.privateKey, text), ...await audienceProof(keys.privateKey, text, NODE_ID), ...extra,
    }, null);
  }

  it('from a peer the operator stopped waits for the operator, and the peer stays stopped', async () => {
    await seed();
    await stop();
    const out = await introduce();
    expect({ status: out.status, answer: out.body.data?.status }).toEqual({ status: 202, answer: 'pending' });
    expect({ map: peers.get(PEER)?.status, row: await stored() }).toEqual({ map: 'depeering', row: 'depeering' });
  });

  it('for an open network role is refused from a stopped peer', async () => {
    await seed();
    await stop();
    const out = await introduce({ open_network: 'gardeners' });
    expect({ status: out.status, code: out.body.error?.code }).toEqual({ status: 409, code: 'CONFLICT' });
    expect(await stored()).toBe('depeering');
  });

  it('designed use: a node this server does not hold is let in as a visitor', async () => {
    const out = await introduce();
    expect({ status: out.status, tier: out.body.data?.tier }, JSON.stringify(out.body)).toEqual({ status: 200, tier: 'visiting' });
  });

  it('designed use: the operator\'s invite brings a stopped peer back', async () => {
    await seed();
    await stop();
    const { token } = await mintLinkInvite(storage, { tier: 'member', createdBy: 'olive' } as never);
    const out = await introduce({ invite_token: token });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(await stored()).toBe('active');
  });
});

describe('the catalogue in the grace', () => {
  it('lists a copy of a stopped peer\'s action as that peer\'s, and leaves it out of this server\'s own', async () => {
    const now = new Date().toISOString();
    const action = (id: string, provider: string, tags: string[]): ActionRecord => ({
      id, providerGaii: provider, displayName: id, description: '', inputSchema: {}, outputSchema: {}, pricing: { tollMorsels: 0 }, tags, createdAt: now, updatedAt: now,
    } as unknown as ActionRecord);
    await storage.createAction(action(`${PEER}:cut`, `dave@${PEER}`, [`expiring:${PEER}`]));
    await storage.createAction(action('own', `olive@${NODE_ID}`, []));
    type Row = { id: string; source_node: string };
    for (const path of ['/v1/catalogue', '/v1/catalogue/actions']) {
      const all = (await call('GET', path, undefined, null)).body.data!.actions as Row[];
      expect(Object.fromEntries(all.map(a => [a.id, a.source_node])), path).toEqual({ [`${PEER}:cut`]: PEER, own: NODE_ID });
      const own = (await call('GET', `${path}?include_federated=false`, undefined, null)).body.data!.actions as Row[];
      expect(own.map(a => a.id), path).toEqual(['own']);
    }
    expect((await call('GET', `/v1/catalogue/${encodeURIComponent(`${PEER}:cut`)}`, undefined, null)).body.data?.source_node).toBe(PEER);
  });
});
