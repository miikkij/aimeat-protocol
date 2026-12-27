/**
 * @file test/unit/prover-fu5-allowed-code.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run 5 on portion 47, unit FU: the operator's Allow on a network code is about the peer the
 *   question named, so it does not outlast that peer (federation/replace-ask.ts, routes/federation-peer/introduce.ts
 *   operatorAllowed), and a waiting Allow lets nobody in by a key exchange (routes/federation-peer/lifecycle.ts).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fu5-allowed-code.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import { registerLifecycleRoutes } from '../../src/routes/federation-peer/lifecycle.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { createNetwork } from '../../src/services/federation/network/store.js';
import { decidePeeringRequest } from '../../src/services/federation/decide-request.js';
import { mintLinkInvite } from '../../src/services/federation/link-invites.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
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
  await createNetwork(storage, config, { id: 'gardeners', name: 'Gardeners', createdBy: 'alice', roles: [
    { id: 'reader', name: 'Reader', tier: 'member', flags: { allowMessaging: true }, ttl_days: 7, connects_to: [] } as never,
  ] });
  const far = express();
  far.use((_req, res) => { res.status(404).json({}); });
  stub = await listen(far);
  stubUrl = urlOf(stub);
  const app = express();
  app.use(express.json());
  const router = Router();
  registerLifecycleRoutes(router, config, storage, peers);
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

async function introduce(id: string, as: Keys, extra: Record<string, unknown> = {}): Promise<{ brief: string; message: string }> {
  const timestamp = new Date().toISOString();
  const text = `${id}${stubUrl}${timestamp}`;
  const res = await fetch(`${base}/v1/federation/peer/introduce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      node_id: id, node_url: stubUrl, public_key: as.publicKey, role: 'operator', timestamp,
      signature: await sign(as.privateKey, text), ...await audienceProof(as.privateKey, text, NODE_ID), ...extra,
    }),
  });
  const body = await res.json() as { data?: { status?: string }; error?: { code?: string; message?: string } };
  return { brief: `${res.status} ${body.error?.code ?? body.data?.status}`, message: body.error?.message ?? '' };
}

async function privatePeer(id: string, status: string, publicKey: string): Promise<void> {
  const at = new Date().toISOString();
  const row = { nodeId: id, url: stubUrl, publicKey, status, addedAt: at, lastSeen: at, ...deriveTierFlags('contact'), tier: 'contact' } as PeerInfo;
  peers.set(id, row);
  await storage.saveFederationPeer(row);
}

const decide = async (id: string, publicKey: string, replace_key: string) => {
  const req = (await storage.listPeeringRequests('pending')).find(r => r.fromNodeId === id && r.publicKey === publicKey)!;
  expect(await decidePeeringRequest({ storage, config, peers }, req.id, { decision: 'approve', replace_key }, 'alice')).toMatchObject({ ok: true });
};
/** A private peer, and a rebuilt server the operator allowed to take its id with a network code. */
async function allowed(id: string, status: string) {
  const old = await generateKeyPair(); const first = await generateKeyPair();
  await privatePeer(id, status, old.publicKey);
  const { token } = await mintLinkInvite(storage, { tier: 'member', createdBy: 'alice', network: 'gardeners', role: 'reader' });
  expect((await introduce(id, first, { invite_token: token })).brief).toBe('202 pending');
  await decide(id, first.publicKey, old.publicKey);
  return { old, first, token };
}

describe('a network code the operator allowed for a held id', () => {
  it('does not replace the peer the operator put there after the Allow', async () => {
    const { old, first, token } = await allowed('friend-a', 'active');
    // The operator learns which server is the right one, and lets it in under its own key.
    const right = await generateKeyPair();
    expect((await introduce('friend-a', right)).brief).toBe('202 pending');
    await decide('friend-a', right.publicKey, old.publicKey);
    expect((await storage.getFederationPeer('friend-a'))!.publicKey).toBe(right.publicKey);
    const again = (await introduce('friend-a', first, { invite_token: token })).brief;
    expect({ again, rightStands: (await storage.getFederationPeer('friend-a'))!.publicKey === right.publicKey }).toMatchObject({ rightStands: true });
  });

  it('does not bring back the server itself after the operator suspended it', async () => {
    const { old, first, token } = await allowed('friend-b', 'active');
    // It asked once more without the code, and the operator approved that; the code is still unused.
    expect((await introduce('friend-b', first)).brief).toBe('202 pending');
    await decide('friend-b', first.publicKey, old.publicKey);
    const parked = { ...peers.get('friend-b')!, status: 'suspended' } as PeerInfo;
    peers.set('friend-b', parked);
    await storage.saveFederationPeer(parked);
    expect((await introduce('friend-b', first, { invite_token: token })).brief, 'the operator parked it').toBe('409 CONFLICT');
    expect((await storage.getFederationPeer('friend-b'))!.status).toBe('suspended');
  });

  it('makes no ordinary peer by a key exchange before the code is shown again', async () => {
    const { first } = await allowed('friend-c', 'pending');
    const res = await fetch(`${base}/v1/federation/key-exchange`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ node_id: 'friend-c', node_url: stubUrl, node_public_key: first.publicKey, timestamp: new Date().toISOString() }),
    });
    const row = (await storage.getFederationPeer('friend-c'))!;
    expect({ letIn: row.publicKey === first.publicKey, allowSettlement: row.allowSettlement, replicateMemory: row.replicateMemory }, `key exchange answered ${res.status}`)
      .toEqual({ letIn: false, allowSettlement: false, replicateMemory: false });
  });
});
