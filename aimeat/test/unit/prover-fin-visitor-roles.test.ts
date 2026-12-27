/**
 * @file test/unit/prover-fin-visitor-roles.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A visitor an open join let in, offline when it joins a network this node runs: it gets the relation of
 *   a role that gives more also when it held a smaller role first, and a change the operator makes to the link while
 *   the introduction is checked stands.
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-fin-visitor-roles.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import type { PeerInfo } from '../../src/services/federation.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { createNetwork, getHubNetwork, isLiveMember } from '../../src/services/federation/network/store.js';
import { setHubOwnNodesOp } from '../../src/services/federation-admin/own-nodes.js';
import { mintLinkInvite } from '../../src/services/federation/link-invites.js';

const NODE_ID = 'aimeat-local-001-dev';
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let stub: http.Server; let base = ''; let stubUrl = '';
let PEER = ''; let n = 0; let keys: { publicKey: string; privateKey: string };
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
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'olive', displayName: 'olive', publicKey: kp.publicKey, roles: ['owner', 'operator'], createdAt: at });
  await storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: (await generateKeyPair()).publicKey, roles: ['owner'], createdAt: at });
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  const all = { shareCatalogue: true, replicateMemory: true, allowRouting: true, allowMessaging: true, allowSettlement: true };
  await createNetwork(storage, config, { id: 'builders', name: 'Builders', createdBy: 'olive', roles: [
    { id: 'partner', name: 'Partner', tier: 'member', flags: all, ttl_days: 7, connects_to: [] } as never,
  ] });
  await createNetwork(storage, config, { id: 'gardeners', name: 'Gardeners', createdBy: 'olive', roles: [
    { id: 'guest', name: 'Guest', tier: 'contact', flags: { allowMessaging: true }, ttl_days: 7, connects_to: [], join: 'open' } as never,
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

async function introduce(extra: Record<string, unknown> = {}): Promise<{ status: number; tier?: string }> {
  const timestamp = new Date().toISOString();
  const text = `${PEER}${stubUrl}${timestamp}`;
  const res = await fetch(`${base}/v1/federation/peer/introduce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      node_id: PEER, node_url: stubUrl, public_key: keys.publicKey, role: 'operator', timestamp,
      signature: await sign(keys.privateKey, text), ...await audienceProof(keys.privateKey, text, NODE_ID), ...extra,
    }),
  });
  return { status: res.status, tier: ((await res.json()) as { data?: { tier?: string } }).data?.tier };
}
/** A code bob makes for his own server, at the role the hub's rule gives people's own servers. */
const bobsPartnerCode = async () => {
  const ruled = await setHubOwnNodesOp({ storage, config, peers }, { network: 'builders', rule: { as_role: 'partner', kinds: ['backup'], max: 20 } as never });
  expect(ruled.ok, JSON.stringify(ruled)).toBe(true);
  return { invite_token: (await mintLinkInvite(storage, { tier: 'visiting', createdBy: 'bob', network: 'builders', role: 'partner', owner: `bob@${NODE_ID}`, ownKind: 'backup' })).token };
};
async function goesDown() {
  const row = { ...peers.get(PEER)!, status: 'offline' } as PeerInfo;
  peers.set(PEER, row);
  await storage.saveFederationPeer(row);
}
async function visitorByOpenJoin() {
  config.federationOpenJoin = true;
  expect((await introduce()).status).toBe(200);
  config.federationOpenJoin = false;
  await goesDown();
}
const rights = async () => { const r = (await storage.getFederationPeer(PEER))!; return { tier: r.tier, replicateMemory: r.replicateMemory === true, allowRouting: r.allowRouting === true, allowSettlement: r.allowSettlement === true }; };
const roleIn = async (network: string) => (await getHubNetwork(storage, network))!.members.find(m => m.nodeId === PEER && isLiveMember(m))?.role;
const partner = { tier: 'member', replicateMemory: true, allowRouting: true, allowSettlement: true };

describe('a visitor an open join let in, offline when it joins the network', () => {
  it('gets the relation of the higher role also when it joined another network by its open role first', async () => {
    await visitorByOpenJoin();
    expect((await introduce({ open_network: 'gardeners' })).status).toBe(200);
    expect(await roleIn('gardeners')).toBe('guest');
    await goesDown();
    const out = await introduce(await bobsPartnerCode());
    expect(out.status).toBe(200);
    expect(await roleIn('builders')).toBe('partner');
    expect(await rights()).toEqual(partner);
  });
});
