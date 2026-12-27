/**
 * @file test/unit/prover-end-return-role.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member of a network this node runs was only offline and comes back with a role of its own that
 *   gives less than the one it had. The link gets the new role's relation, also when the operator had tightened one
 *   switch of it by hand: such a change stands and the network's relation only tightens it (network/links.ts).
 * @usage node node_modules/vitest/vitest.mjs run test/unit/prover-end-return-role.test.ts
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
const partnerCode = async () => ({ invite_token: (await mintLinkInvite(storage, { tier: 'member', createdBy: 'olive', network: 'gardeners', role: 'partner' })).token });
/** A code bob makes for his own server, at the role the hub's rule gives people's own servers now. */
const bobsCode = async (role: 'partner' | 'own') => {
  const ruled = await setHubOwnNodesOp({ storage, config, peers }, { network: 'gardeners', rule: { as_role: role, kinds: ['backup'], max: 20 } as never });
  expect(ruled.ok, JSON.stringify(ruled)).toBe(true);
  return { invite_token: (await mintLinkInvite(storage, { tier: 'visiting', createdBy: 'bob', network: 'gardeners', role, owner: `bob@${NODE_ID}`, ownKind: 'backup' })).token };
};
const ownCode = () => bobsCode('own');
const openRole = async () => ({ open_network: 'gardeners' });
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
const none = { replicateMemory: false, allowRouting: false, allowSettlement: false };

describe('a visitor an open join let in, offline when it joins the network', () => {
  for (const raisedByHand of [false, true]) {
    it(raisedByHand ? 'keeps what the operator set, when they changed the link' : 'gets the relation of its role', async () => {
      config.federationOpenJoin = true;
      expect(await introduce()).toBe(200);
      expect((await rights()).tier).toBe('visiting');
      if (raisedByHand) await operatorSets({ tier: 'member', replicate_memory: false, allow_settlement: false });
      const before = await rights();
      await goesDown();
      expect(await introduce(await bobsCode('partner'))).toBe(200);
      expect(await roleNow()).toBe('partner');
      expect(await rights()).toEqual(raisedByHand ? before : { tier: 'member', replicateMemory: true, allowRouting: true, allowSettlement: true });
    });
  }
});

describe('a link the operator made themselves', () => {
  it('keeps its rights when its server joins a network and later comes back with a lower role', async () => {
    config.federationOpenJoin = true;
    expect(await introduce()).toBe(200);
    config.federationOpenJoin = false;
    await operatorSets({ tier: 'member', replicate_memory: true, allow_routing: true, allow_settlement: false });
    const own = await rights();
    expect(own.tier).toBe('member');
    for (const [code, role] of [[await bobsCode('partner'), 'partner'], [await openRole(), 'guest']] as const) {
      await goesDown();
      expect(await introduce(code)).toBe(200);
      expect(await roleNow()).toBe(role);
      expect(await rights()).toEqual(own);
    }
  });
});

describe('a member that was only offline comes back with a role that gives less', () => {
  for (const [how, first, code, role, tier] of [['an open role', partnerCode, openRole, 'guest', 'contact'], ['a code a person made for their own server', () => bobsCode('partner'), ownCode, 'own', 'visiting']] as const) {
    for (const byHand of [false, true]) {
      it(`by ${how}${byHand ? ', and the operator had switched one permission off by hand' : ''}`, async () => {
        expect(await introduce(await first())).toBe(200);
        expect(await rights()).toEqual({ tier: 'member', replicateMemory: true, allowRouting: true, allowSettlement: true });
        if (byHand) await operatorSets({ allow_settlement: false });
        await goesDown();
        expect(await introduce(await code())).toBe(200);
        expect(await roleNow()).toBe(role);
        expect(await rights()).toEqual({ tier, ...none });
      });
    }
  }
});
