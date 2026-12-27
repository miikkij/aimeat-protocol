/**
 * @file test/unit/prover-fu6-allowed-code-again.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run 6 on portion 47, unit FU: the operator's Allow on a network code takes effect when the server
 *   shows the code again, also when the peer held under the id has no key (routes/federation-peer/introduce.ts
 *   operatorAllowed).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fu6-allowed-code-again.test.ts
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
async function allowed(id: string, status: string, keyless = false, extra: Record<string, unknown> = {}) {
  const old = keyless ? { publicKey: '', privateKey: '' } : await generateKeyPair(); const first = await generateKeyPair();
  await privatePeer(id, status, old.publicKey);
  const { token } = await mintLinkInvite(storage, { tier: 'member', createdBy: 'alice', network: 'gardeners', role: 'reader', ...extra });
  expect((await introduce(id, first, { invite_token: token })).brief).toBe('202 pending');
  await decide(id, first.publicKey, old.publicKey);
  return { old, first, token };
}

describe('a network code the operator allowed, shown again', () => {
  for (const keyless of [false, true]) {
    it(`lets the server in (the held peer has ${keyless ? 'no key' : 'a key'})`, async () => {
      const id = `friend-${keyless}`;
      const { first, token } = await allowed(id, 'active', keyless);
      expect((await introduce(id, first, { invite_token: token })).brief, 'the operator allowed it').toBe('200 active');
      expect((await storage.getFederationPeer(id))!.publicKey).toBe(first.publicKey);
    });
  }
});
