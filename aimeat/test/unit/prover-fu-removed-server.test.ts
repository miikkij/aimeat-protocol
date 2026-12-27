/**
 * @file test/unit/prover-fu-removed-server.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof run on portion 47, unit FU: a server the operator removed waits for the operator at an open
 *   join (Jouni, 2026-12-23), and one this node's own cleanup removed does not (services/federation/peer-remove.ts
 *   `automatic`).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fu-removed-server.test.ts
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
import { cleanupPackagePeers } from '../../src/services/packages/peer/package-peer-limits.js';
import { recordPeerOrigin } from '../../src/services/peer/origin.js';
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
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'http://127.0.0.1:1', federationOpenJoin: true, federationIntroductionsPerHour: 0 } as AimeatConfig;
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
beforeEach(() => { peers.clear(); });

/** An introduction with no code; the status of the answer and what it says. */
async function introduce(id: string, as: Keys): Promise<string> {
  const timestamp = new Date().toISOString();
  const text = `${id}${stubUrl}${timestamp}`;
  const res = await fetch(`${base}/v1/federation/peer/introduce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      node_id: id, node_url: stubUrl, public_key: as.publicKey, role: 'operator', timestamp,
      signature: await sign(as.privateKey, text), ...await audienceProof(as.privateKey, text, NODE_ID),
    }),
  });
  const body = await res.json() as { data?: { status?: string }; error?: { code?: string } };
  return `${res.status} ${body.error?.code ?? body.data?.status}`;
}

describe('an open join and a server that is gone', () => {
  it('a server the operator removed does not come back under its id by joining once under another name first', async () => {
    const bad = await generateKeyPair();
    expect(await introduce('spam-server', bad)).toBe('200 active');
    expect((await removePeer({ config, storage, peers }, 'spam-server', { emergency: true })).ok).toBe(true);
    const fresh = await generateKeyPair();
    // With a new key alone the id waits for the operator, as it should.
    expect(await introduce('spam-server', fresh)).toBe('202 pending');
    // One join under another name with that key, and the removed id is let in with nobody asked.
    expect(await introduce('spam-server-two', fresh)).toBe('200 active');
    expect(await introduce('spam-server', fresh), 'the removed server waits for the operator').toBe('202 pending');
    expect(await storage.getFederationPeer('spam-server')).toBeNull();
  });

  it('a server this node\'s own cleanup removed comes in again, also when it once came back by an open join', async () => {
    const shop = await generateKeyPair();
    const old = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const row = {
      nodeId: 'shop-server', url: stubUrl, publicKey: shop.publicKey, status: 'offline', addedAt: old, lastSeen: old,
      ...deriveTierFlags('contact'), allowMessaging: false, tier: 'contact', peerMode: 'private',
    } as unknown as PeerInfo;
    peers.set('shop-server', row);
    await storage.saveFederationPeer(row);
    await recordPeerOrigin(storage, { nodeId: 'shop-server', source: 'package-grant', by: 'alice', url: stubUrl, publicKey: shop.publicKey, proof: 'node-card', requestedAt: old, provenAt: old });
    expect(await introduce('shop-server', shop), 'back after a break').toBe('200 active');
    expect(await cleanupPackagePeers({ storage, config, peers }), 'nothing uses it').toEqual(['shop-server']);
    expect(await introduce('shop-server', shop), 'no operator removed it').toBe('200 active');
  });
});
