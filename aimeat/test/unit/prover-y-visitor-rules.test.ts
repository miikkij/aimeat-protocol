/**
 * @file test/unit/prover-y-visitor-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A visitor an open join let in, which the operator never touched, follows the rules of the role it
 *   joined with, as a member that came in by the network does (relations.ts plainVisitor, network/links.ts).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-y-visitor-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { createNetwork, getHubNetwork, isLiveMember } from '../../src/services/federation/network/store.js';
import { publishRolesOp } from '../../src/services/federation-admin/network-operations.js';
import { setHubOwnNodesOp } from '../../src/services/federation-admin/own-nodes.js';
import { mintLinkInvite } from '../../src/services/federation/link-invites.js';

const NODE_ID = 'aimeat-local-001-dev';
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let stub: http.Server; let base = ''; let stubUrl = '';
let PEER = ''; let n = 0; let keys: { publicKey: string; privateKey: string };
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
  await createNetwork(storage, config, { id: 'gardeners', name: 'Gardeners', createdBy: 'olive', roles: [
    { id: 'partner', name: 'Partner', tier: 'member', flags: all, ttl_days: 7, connects_to: [] } as never,
    { id: 'guest', name: 'Guest', tier: 'contact', flags: { allowMessaging: true }, ttl_days: 7, connects_to: [], join: 'open' } as never,
    { id: 'own', name: 'Own', tier: 'visiting', flags: { shareCatalogue: true, allowMessaging: true }, ttl_days: 7, connects_to: [] } as never,
  ] });
  const far = express();
  far.use((_req, res) => { res.status(404).json({}); });
  stub = await listen(far);
  stubUrl = urlOf(stub);
  const app = express();
  app.use(express.json());
  const router = Router();
  registerPeersRoutes(router, config, storage, peers);
  registerIntroduceRoutes(router, config, storage, peers);
  app.use(router);
  server = await listen(app);
  base = urlOf(server);
});
afterAll(async () => {
  for (const s of [server, stub]) if (s) await new Promise<void>(resolve => { s.close(() => resolve()); });
  storage?.close?.();
});
beforeEach(async () => { PEER = `garden-${++n}`; peers.clear(); keys = await generateKeyPair(); config.federationOpenJoin = false; });

async function introduce(extra: Record<string, unknown> = {}): Promise<number> {
  const timestamp = new Date().toISOString();
  const text = `${PEER}${stubUrl}${timestamp}`;
  const res = await fetch(`${base}/v1/federation/peer/introduce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      node_id: PEER, node_url: stubUrl, public_key: keys.publicKey, role: 'operator', timestamp,
      signature: await sign(keys.privateKey, text), ...await audienceProof(keys.privateKey, text, NODE_ID), ...extra,
    }),
  });
  return res.status;
}
/** A code bob makes for his own server, at the role the hub's rule gives people's own servers now. */
const bobsCode = async (role: 'partner') => {
  const ruled = await setHubOwnNodesOp({ storage, config, peers }, { network: 'gardeners', rule: { as_role: role, kinds: ['backup'], max: 20 } as never });
  expect(ruled.ok, JSON.stringify(ruled)).toBe(true);
  return { invite_token: (await mintLinkInvite(storage, { tier: 'visiting', createdBy: 'bob', network: 'gardeners', role, owner: `bob@${NODE_ID}`, ownKind: 'backup' })).token };
};
async function goesDown() {
  const row = { ...peers.get(PEER)!, status: 'offline' } as PeerInfo;
  peers.set(PEER, row);
  await storage.saveFederationPeer(row);
}
const rights = async () => { const r = (await storage.getFederationPeer(PEER))!; return { tier: r.tier, replicateMemory: r.replicateMemory === true, allowRouting: r.allowRouting === true, allowSettlement: r.allowSettlement === true }; };
const roleNow = async () => (await getHubNetwork(storage, 'gardeners'))!.members.find(m => m.nodeId === PEER && isLiveMember(m))?.role;


const role = (tier: string) => {
  const all = tier === 'member';
  return [{ id: 'partner', name: 'Partner', tier, flags: { shareCatalogue: true, replicateMemory: all, allowRouting: all, allowMessaging: true, allowBroadcast: true, allowSettlement: true }, ttl_days: 7, connects_to: [] }] as never;
};
const publish = async (r: never) => {
  const out = await publishRolesOp({ storage, config, peers }, { network: 'gardeners', roles: r });
  expect(out.ok, JSON.stringify(out)).toBe(true);
};

describe('the role of a member gives more by new rules', () => {
  it.each([['that came in by the network', false], ['an open join let in first', true]])('a server %s gets what the role gives now', async (_who, visitorFirst) => {
    await publish(role('visiting'));
    if (visitorFirst) {
      config.federationOpenJoin = true;
      expect(await introduce()).toBe(200);
      config.federationOpenJoin = false;
      await goesDown();
    }
    expect(await introduce(await bobsCode('partner'))).toBe(200);
    expect(await roleNow()).toBe('partner');
    expect(await rights()).toEqual({ tier: 'visiting', replicateMemory: false, allowRouting: false, allowSettlement: true });
    await publish(role('member'));
    expect(await rights()).toEqual({ tier: 'member', replicateMemory: true, allowRouting: true, allowSettlement: true });
  });
});
