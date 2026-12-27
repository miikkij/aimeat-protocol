/**
 * @file test/unit/prover-fu3-return-of-a-peer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run 3 on portion 47, unit FU: a server the operator is removing waits for the operator at an
 *   open join under another id too (routes/federation-peer/introduce.ts, peer/origin.ts removalOf), and the approval
 *   of a private peer that came back with an invite gives it the invite's tier (federation/decide-request.ts admit).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fu3-return-of-a-peer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { removePeer } from '../../src/services/federation/peer-remove.js';
import { decidePeeringRequest } from '../../src/services/federation/decide-request.js';
import { mintLinkInvite } from '../../src/services/federation/link-invites.js';
import { deriveTierFlags, type PeerTier } from '../../src/services/federation-record/tiers.js';
import { audienceProof } from '../../src/services/signed-node-request.js';

const NODE_ID = 'aimeat-local-001-dev';
type Keys = { publicKey: string; privateKey: string };
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let stub: http.Server; let base = ''; let stubUrl = '';
const peers = new Map<string, PeerInfo>();
const listen = async (app: express.Express): Promise<http.Server> => {
  const s = http.createServer(app);
  await new Promise<void>(resolve => { s.listen(0, '127.0.0.1', () => resolve()); });
  return s;
};
const urlOf = (s: http.Server): string => `http://127.0.0.1:${(s.address() as { port: number }).port}`;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const kp = await generateKeyPair();
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'http://127.0.0.1:1', federationIntroductionsPerHour: 0 } as AimeatConfig;
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  const far = express();
  far.use((_req, res) => { res.status(404).json({}); });
  stub = await listen(far);
  stubUrl = urlOf(stub);
  const app = express();
  app.use(express.json());
  const router = Router();
  registerIntroduceRoutes(router, config, storage, peers);
  app.use(router);
  server = await listen(app);
  base = urlOf(server);
});
afterAll(async () => {
  for (const s of [server, stub]) if (s) await new Promise<void>(resolve => { s.close(() => resolve()); });
  storage?.close?.();
});
beforeEach(() => { peers.clear(); config.federationOpenJoin = false; });

async function introduce(id: string, as: Keys, extra: Record<string, unknown> = {}): Promise<string> {
  const timestamp = new Date().toISOString();
  const text = `${id}${stubUrl}${timestamp}`;
  const res = await fetch(`${base}/v1/federation/peer/introduce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      node_id: id, node_url: stubUrl, public_key: as.publicKey, role: 'operator', timestamp,
      signature: await sign(as.privateKey, text), ...await audienceProof(as.privateKey, text, NODE_ID), ...extra,
    }),
  });
  const body = await res.json() as { data?: { status?: string }; error?: { code?: string } };
  return `${res.status} ${body.error?.code ?? body.data?.status}`;
}

describe('an open join, and a server whose removal is under way', () => {
  for (const emergency of [true, false]) {
    it(`does not let it in under another id with the same key (${emergency ? 'removed at once' : 'in the grace of an ordinary removal'})`, async () => {
      config.federationOpenJoin = true;
      const id = `spam-${emergency ? 'now' : 'grace'}`;
      const bad = await generateKeyPair();
      expect(await introduce(id, bad)).toBe('200 active');
      expect((await removePeer({ config, storage, peers }, id, { emergency })).ok).toBe(true);
      expect(await introduce(`${id}-two`, bad), 'the removed server waits for the operator').toBe('202 pending');
      expect(await storage.getFederationPeer(`${id}-two`)).toBeNull();
    });
  }

  it('does not let a server the operator parked in under another id with the same key', async () => {
    config.federationOpenJoin = true;
    const bad = await generateKeyPair();
    expect(await introduce('parked-one', bad)).toBe('200 active');
    peers.set('parked-one', { ...peers.get('parked-one')!, status: 'suspended' });
    expect(await introduce('parked-two', bad)).toBe('202 pending');
    expect(await introduce('newcomer', await generateKeyPair()), 'the open join stays open for others').toBe('200 active');
  });
});

describe('a contact link whose server was rebuilt with a new key', () => {
  it('keeps the link in use until the operator allows, also when the invite names the server', async () => {
    const old = await generateKeyPair(); const fresh = await generateKeyPair();
    const at = new Date().toISOString();
    const row = { nodeId: 'friend-named', url: stubUrl, publicKey: old.publicKey, status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('contact'), tier: 'contact' } as PeerInfo;
    peers.set(row.nodeId, row);
    await storage.saveFederationPeer(row);
    const { token } = await mintLinkInvite(storage, { tier: 'contact', createdBy: 'alice', nodeId: row.nodeId });
    expect(await introduce(row.nodeId, fresh, { invite_token: token })).toBe('202 pending');
    expect((await storage.getFederationPeer(row.nodeId))?.publicKey).toBe(old.publicKey);
    const req = (await storage.listPeeringRequests('pending')).find(r => r.fromNodeId === row.nodeId)!;
    expect(req.tier).toBe('contact');
    expect(await decidePeeringRequest({ storage, config, peers }, req.id, { decision: 'approve', replace_key: old.publicKey }, 'alice')).toMatchObject({ ok: true });
    expect(await storage.getFederationPeer(row.nodeId)).toMatchObject({ publicKey: fresh.publicKey, tier: 'contact' });
  });

  for (const status of ['offline', 'active'] as const) {
    it(`has the tier of the operator's invite after the approval (link ${status})`, async () => {
      const id = `friend-${status}`;
      const old = await generateKeyPair(); const fresh = await generateKeyPair();
      const at = new Date().toISOString();
      const row = { nodeId: id, url: stubUrl, publicKey: old.publicKey, status, addedAt: at, lastSeen: at, ...deriveTierFlags('contact'), tier: 'contact' } as PeerInfo;
      peers.set(id, row);
      await storage.saveFederationPeer(row);
      const { token } = await mintLinkInvite(storage, { tier: 'contact' as PeerTier, createdBy: 'alice' } as never);
      expect(await introduce(id, fresh, { invite_token: token })).toBe('202 pending');
      const req = (await storage.listPeeringRequests('pending')).find(r => r.fromNodeId === id)!;
      expect((await decidePeeringRequest({ storage, config, peers }, req.id, { decision: 'approve', replace_key: old.publicKey } as never, 'alice')).ok).toBe(true);
      const now = (await storage.getFederationPeer(id))!;
      expect(now.publicKey).toBe(fresh.publicKey);
      expect({ tier: now.tier, replicateMemory: now.replicateMemory, allowSettlement: now.allowSettlement, peerMode: now.peerMode }, 'messages only, as the invite says')
        .toEqual({ tier: 'contact', replicateMemory: false, allowSettlement: false, peerMode: 'private' });
    });
  }
});
