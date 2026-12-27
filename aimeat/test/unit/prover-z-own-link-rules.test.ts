/**
 * @file test/unit/prover-z-own-link-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A link the operator made themselves, whose server later joins a network this node runs, is only
 *   tightened by a later change of the network's rules (introduce.ts, network/links.ts).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-z-own-link-rules.test.ts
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
import { initNodeKeys, issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import { createNetwork, getHubNetwork, isLiveMember } from '../../src/services/federation/network/store.js';
import { setHubOwnNodesOp } from '../../src/services/federation-admin/own-nodes.js';
import { publishRolesOp } from '../../src/services/federation-admin/network-operations.js';
import { mintLinkInvite } from '../../src/services/federation/link-invites.js';

const NODE_ID = 'aimeat-local-001-dev';
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let stub: http.Server; let base = ''; let stubUrl = ''; let opToken = '';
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
  opToken = await issueJWT({ sub: `olive@${NODE_ID}`, owner: 'olive', node: NODE_ID, roles: ['owner', 'operator'], scopes: ['*'] }, 3600, generateSessionId());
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
async function operatorSets(body: Record<string, unknown>) {
  const res = await fetch(`${base}/v1/federation/peers/${PEER}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opToken}` }, body: JSON.stringify(body),
  });
  expect(res.status, await res.text()).toBe(200);
}
async function goesDown() {
  const row = { ...peers.get(PEER)!, status: 'offline' } as PeerInfo;
  peers.set(PEER, row);
  await storage.saveFederationPeer(row);
}
const rights = async () => { const r = (await storage.getFederationPeer(PEER))!; return { tier: r.tier, replicateMemory: r.replicateMemory === true, allowRouting: r.allowRouting === true, allowSettlement: r.allowSettlement === true }; };
const roleNow = async () => (await getHubNetwork(storage, 'gardeners'))!.members.find(m => m.nodeId === PEER && isLiveMember(m))?.role;


const roles = (settles: boolean, tier = 'member') => [
  { id: 'partner', name: 'Partner', tier, flags: { shareCatalogue: true, replicateMemory: tier === 'member', allowRouting: tier === 'member', allowMessaging: true, allowSettlement: settles }, ttl_days: 7, connects_to: [] },
] as never;
const publish = async (r: never) => {
  const out = await publishRolesOp({ storage, config, peers }, { network: 'gardeners', roles: r });
  expect(out.ok, JSON.stringify(out)).toBe(true);
};
/** The operator raises a visitor to the member tier with no settlement and no broadcast; it then joins as a partner. */
async function ownLinkJoins() {
  config.federationOpenJoin = true;
  expect(await introduce()).toBe(200);
  config.federationOpenJoin = false;
  await operatorSets({ tier: 'member', replicate_memory: true, allow_routing: true, allow_settlement: false, allow_broadcast: false });
  await goesDown();
  expect(await introduce(await bobsCode('partner'))).toBe(200);
  expect(await roleNow()).toBe('partner');
}

describe('a link the operator made, whose server joined a network this node runs', () => {
  it('does not get settlement from new rules when the role gave just what the link had', async () => {
    await publish(roles(false));
    await ownLinkJoins();
    const own = await rights();
    expect(own.allowSettlement).toBe(false);
    await publish(roles(true));
    expect(await rights()).toEqual(own);
  });

  it('does not get settlement when the rules are tightened and loosened again', async () => {
    await publish(roles(true));
    await ownLinkJoins();
    expect((await rights()).allowSettlement).toBe(false);
    await publish(roles(false, 'visiting'));
    await publish(roles(true));
    expect((await rights()).allowSettlement).toBe(false);
  });
});
