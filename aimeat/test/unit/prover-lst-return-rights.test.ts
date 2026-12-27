/**
 * @file test/unit/prover-lst-return-rights.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A peer that was only offline comes back by an open join or an open role and keeps the tier and the
 *   permissions the operator set (openapi.yaml, POST /v1/federation/peer/introduce, "AN EXISTING PEER";
 *   docs/operations/federation.md), also when its own heartbeat arrives during the introduction, when it comes
 *   back a second time, and when the operator promoted a peer that the open role made.
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-lst-return-rights.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import { registerLifecycleRoutes } from '../../src/routes/federation-peer/lifecycle.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { createNetwork } from '../../src/services/federation/network/store.js';

const NODE_ID = 'aimeat-local-001-dev';
type Keys = { publicKey: string; privateKey: string };
type Body = { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let stub: http.Server; let base = ''; let stubUrl = ''; let opToken = '';
let PEER = ''; let n = 0; let keys: Keys;
/** Runs once, at the first read of the peer's stored row while an introduction is checked. */
let duringCheck: (() => Promise<void>) | null = null;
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
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'http://127.0.0.1:1', federationOpenJoin: false, federationIntroductionsPerHour: 0 } as AimeatConfig;
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  await storage.createOwner({ name: 'olive', displayName: 'olive', publicKey: kp.publicKey, roles: ['owner', 'operator'], createdAt: new Date().toISOString() });
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  opToken = await issueJWT({ sub: `olive@${NODE_ID}`, owner: 'olive', node: NODE_ID, roles: ['owner', 'operator'], scopes: ['*'] }, 3600, generateSessionId());
  await createNetwork(storage, config, { id: 'gardeners', name: 'Gardeners', createdBy: 'olive', roles: [
    { id: 'guest', name: 'Guest', tier: 'visiting', flags: { shareCatalogue: true, allowMessaging: true }, ttl_days: 7, connects_to: [], join: 'open' } as never,
  ] });
  const far = express();
  far.use((_req, res) => { res.status(404).json({}); });
  stub = await listen(far);
  stubUrl = urlOf(stub);
  const watched = new Proxy(storage, { get: (t, p) => {
    const v = (t as never as Record<string | symbol, unknown>)[p];
    if (typeof v !== 'function') return v;
    if (p !== 'getFederationPeer') return v.bind(t);
    return async (...a: unknown[]) => {
      const then = duringCheck; duringCheck = null;
      if (then) await then();
      return (v as (...x: unknown[]) => unknown).apply(t, a);
    };
  } }) as unknown as Storage;
  const app = express();
  app.use(express.json());
  const router = Router();
  registerPeersRoutes(router, config, storage, peers);
  registerLifecycleRoutes(router, config, storage, peers);
  registerIntroduceRoutes(router, config, watched, peers);
  app.use(router);
  server = await listen(app);
  base = urlOf(server);
});
afterAll(async () => {
  for (const s of [server, stub]) if (s) await new Promise<void>(resolve => { s.close(() => resolve()); });
  storage?.close?.();
});
beforeEach(async () => { PEER = `garden-${++n}`; peers.clear(); keys = await generateKeyPair(); config.federationOpenJoin = false; duringCheck = null; });

async function call(path: string, body: unknown, token?: string): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as Body };
}
async function introduce(extra: Record<string, unknown> = {}) {
  const timestamp = new Date().toISOString();
  const text = `${PEER}${stubUrl}${timestamp}`;
  const out = await call('/v1/federation/peer/introduce', {
    node_id: PEER, node_url: stubUrl, public_key: keys.publicKey, role: 'operator', timestamp,
    signature: await sign(keys.privateKey, text), ...await audienceProof(keys.privateKey, text, NODE_ID), ...extra,
  });
  expect(out.status, JSON.stringify(out.body)).toBe(200);
}
/** The server's own signed heartbeat, as services/federation.ts sends it. */
async function heartbeat() {
  const payload = { node_id: PEER, timestamp: new Date().toISOString(), version: 'v1', software_version: '4.10.0', stats: { uptime_hours: 0 } };
  const text = JSON.stringify(payload);
  const out = await call('/v1/federation/ping', { ...payload, signature: await sign(keys.privateKey, text), ...await audienceProof(keys.privateKey, text, NODE_ID) });
  expect(out.status, JSON.stringify(out.body)).toBe(200);
}
/** The operator's own link at the member tier. */
async function ownLink() {
  const at = new Date().toISOString();
  const row = { nodeId: PEER, url: stubUrl, publicKey: keys.publicKey, status: 'active', addedAt: at, lastSeen: at, ...deriveTierFlags('member'), tier: 'member' } as PeerInfo;
  peers.set(PEER, row);
  await storage.saveFederationPeer(row);
}
async function goesDown() {
  const row = peers.get(PEER)!;
  row.status = 'offline';
  await storage.saveFederationPeer(row);
}
const rights = async () => { const r = (await storage.getFederationPeer(PEER))!; return { status: r.status, tier: r.tier, replicateMemory: r.replicateMemory, allowSettlement: r.allowSettlement }; };
const MEMBER = { status: 'active', tier: 'member', replicateMemory: true, allowSettlement: true };

describe('a peer that was only offline comes back and keeps what the operator set', () => {
  for (const [how, extra, open] of [['an open join', {}, true], ['an open role', { open_network: 'gardeners' }, false]] as const) {
    it(`by ${how}`, async () => {
      config.federationOpenJoin = open;
      await ownLink(); await goesDown();
      await introduce(extra);
      expect(await rights()).toEqual(MEMBER);
    });

    it(`by ${how}, when its own heartbeat arrives while the introduction is checked`, async () => {
      config.federationOpenJoin = open;
      await ownLink(); await goesDown();
      duringCheck = heartbeat;
      await introduce(extra);
      expect(duringCheck, 'the heartbeat came').toBeNull();
      expect(await rights()).toEqual(MEMBER);
    });

    it(`by ${how}, a second time`, async () => {
      config.federationOpenJoin = open;
      await ownLink(); await goesDown();
      await introduce(extra);
      await goesDown();
      await introduce(extra);
      expect(await rights()).toEqual(MEMBER);
    });
  }

  it('by an open role, when the role made the link and the operator promoted it', async () => {
    await introduce({ open_network: 'gardeners' });
    expect((await rights()).tier).toBe('visiting');
    expect((await call(`/v1/federation/peers/${PEER}/promote`, { force: true }, opToken)).status).toBe(200);
    expect(await rights()).toEqual(MEMBER);
    await goesDown();
    await introduce({ open_network: 'gardeners' });
    expect(await rights()).toEqual(MEMBER);
  });
});
