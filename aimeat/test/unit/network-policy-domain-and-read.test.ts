/**
 * @file test/unit/network-policy-domain-and-read.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two rules of the federation network policy (src/services/federation/network-policy.ts):
 *   - a domain rule names a host, whatever port or final dot the peer's address has
 *     (security review portion 66, F-db88f50ee9);
 *   - a policy that could not be read is not "no policy stored": the open join admits nobody meanwhile and
 *     the introduction waits for the operator, a promotion needs `force`, and a write answers an error and
 *     changes nothing (F-b3dace63b9). A node with no stored policy keeps the default.
 *   The routes are the real ones, on real in-memory SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-policy-domain-and-read.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import { registerIntroduceRoutes } from '../../src/routes/federation-peer/introduce.js';
import { registerPolicyBookRoutes } from '../../src/routes/federation-peer/policy-book.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { audienceProof } from '../../src/services/signed-node-request.js';
import {
  coercePolicy, evaluateAutoAdmit, evaluatePromotion, NETWORK_POLICY_GAII, NETWORK_POLICY_KEY, type PromotionMetrics,
} from '../../src/services/federation/network-policy.js';

const admits = (rules: { domain_allow?: string[]; domain_block?: string[] }, node_url: string) =>
  evaluateAutoAdmit({ node_url }, coercePolicy({ auto_admit: rules })).allowed;
const promotes = (rules: { domain_allow?: string[]; domain_block?: string[] }, nodeUrl: string) =>
  !evaluatePromotion({ availabilityPct: 100, daysActive: 30, successfulWork: 10, activeFlags: 0, signedIntroduce: true, nodeUrl } as PromotionMetrics,
    coercePolicy({ promotion_criteria: rules })).failing.includes('domain');

describe('a domain rule', () => {
  for (const [gate, passes] of [['the open join', admits], ['the promotion', promotes]] as const) {
    it(`blocks the host at any port, with a final dot and in any case: ${gate}`, () => {
      const block = { domain_block: ['blocked.example'] };
      for (const url of ['https://blocked.example', 'https://blocked.example:8443', 'https://blocked.example.', 'https://sub.blocked.example.:8443/x', 'https://BLOCKED.example:444']) {
        expect(passes(block, url), url).toBe(false);
      }
      for (const url of ['https://notblocked.example', 'https://blocked.example.org']) expect(passes(block, url), url).toBe(true);
    });

    it(`reads an entry written with a final dot, capitals or a national name as the host it names: ${gate}`, () => {
      for (const [entry, url] of [['Blocked.Example.', 'https://blocked.example'], ['käyttö.example', 'https://xn--kytt-loa5i.example']]) {
        expect(passes({ domain_block: [entry] }, url), entry).toBe(false);
        expect(passes({ domain_allow: [entry] }, url), entry).toBe(true);
      }
    });

    it(`allows the host at any port, and nobody else: ${gate}`, () => {
      const allow = { domain_allow: ['partner.example'] };
      for (const url of ['https://partner.example', 'https://partner.example:8443', 'https://a.partner.example.']) expect(passes(allow, url), url).toBe(true);
      for (const url of ['https://other.example', 'https://partner.example.evil.example', 'not an address']) expect(passes(allow, url), url).toBe(false);
    });

    it(`keeps an entry that names a port for that port alone: ${gate}`, () => {
      const allow = { domain_allow: ['partner.example:8443'] };
      expect(passes(allow, 'https://partner.example:8443')).toBe(true);
      expect(passes(allow, 'https://a.partner.example:8443')).toBe(true);
      expect(passes(allow, 'https://partner.example')).toBe(false);
      expect(passes({ domain_block: ['partner.example:8443'] }, 'https://partner.example')).toBe(true);
    });
  }

  it('takes an address of an IPv6 host as before', () => {
    expect(admits({ domain_block: ['[2001:db8::1]'] }, 'https://[2001:db8::1]:8443')).toBe(false);
    expect(admits({}, 'https://[2001:db8::1]')).toBe(true);
  });
});

const NODE_ID = 'aimeat-local-001-dev';
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let far: http.Server;
let base = ''; let farUrl = ''; let token = ''; let n = 0;
const peers = new Map<string, PeerInfo>();
/** Whether reading the stored policy fails now, as a database that does not answer makes it. */
let unreadable = false;

const listen = async (app: express.Express) => {
  const s = http.createServer(app);
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  return s;
};
const urlOf = (s: http.Server) => `http://127.0.0.1:${(s.address() as { port: number }).port}`;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const read = storage.getMemory.bind(storage);
  storage.getMemory = async (owner: string, key: string) => {
    if (unreadable && owner === NETWORK_POLICY_GAII) throw new Error('the database did not answer');
    return read(owner, key);
  };
  const kp = await generateKeyPair();
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'http://127.0.0.1:1', federationOpenJoin: true, federationIntroductionsPerHour: 0 } as AimeatConfig;
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  await storage.createOwner({ name: 'olive', displayName: 'olive', publicKey: kp.publicKey, roles: ['owner', 'operator'], createdAt: new Date().toISOString() });
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  token = await issueJWT({ sub: `olive@${NODE_ID}`, owner: 'olive', node: NODE_ID, roles: ['owner', 'operator'], scopes: ['*'] }, 3600, generateSessionId());
  const farApp = express();
  farApp.use((_req, res) => { res.status(404).json({}); });
  far = await listen(farApp);
  farUrl = urlOf(far);
  const app = express();
  app.use(express.json());
  const router = Router();
  registerPeersRoutes(router, config, storage, peers);
  registerIntroduceRoutes(router, config, storage, peers);
  registerPolicyBookRoutes(router, config, storage, peers);
  app.use(router);
  app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(500).json({ error: { code: 'INTERNAL' } }); });
  server = await listen(app);
  base = urlOf(server);
}, 60_000);

afterAll(async () => {
  for (const s of [server, far]) await new Promise<void>((done) => s.close(() => done()));
  storage.close?.();
});
beforeEach(async () => {
  unreadable = false;
  peers.clear();
  await storage.deleteMemory(NETWORK_POLICY_GAII, NETWORK_POLICY_KEY);
});

async function call(method: string, path: string, body?: unknown, auth = true) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as { data?: Record<string, unknown>; error?: { code?: string; details?: Record<string, unknown> } };
  return { status: res.status, data: json.data, error: json.error };
}
async function introduce() {
  const id = `aimeat-policy-${++n}`;
  const keys = await generateKeyPair();
  const timestamp = new Date().toISOString();
  const text = `${id}${farUrl}${timestamp}`;
  const r = await call('POST', '/v1/federation/peer/introduce', {
    node_id: id, node_url: farUrl, public_key: keys.publicKey, role: 'operator', timestamp,
    signature: await sign(keys.privateKey, text), ...await audienceProof(keys.privateKey, text, NODE_ID),
  }, false);
  return { id, r };
}

describe('a policy the node could not read', () => {
  it('admits nobody by the open join, and the introduction waits for the operator', async () => {
    expect((await call('PUT', '/v1/federation/network-policy', { auto_admit: { enabled: false } })).status).toBe(200);
    unreadable = true;
    const { id, r } = await introduce();
    expect({ status: r.status, state: r.data?.status }).toEqual({ status: 202, state: 'pending' });
    expect(peers.has(id)).toBe(false);
    expect(await storage.getFederationPeer(id)).toBeNull();
    expect((await storage.listPeeringRequests('pending')).some((p) => p.fromNodeId === id)).toBe(true);
  });

  it('promotes nobody on the default criteria, and the operator still promotes with force', async () => {
    const now = new Date().toISOString();
    const row = { nodeId: 'aimeat-visitor', url: farUrl, publicKey: (await generateKeyPair()).publicKey, status: 'active', addedAt: '2026-01-01T00:00:00.000Z', lastSeen: now, availabilityPct: 100, ...deriveTierFlags('visiting'), tier: 'visiting' } as PeerInfo;
    peers.set(row.nodeId, row);
    await storage.saveFederationPeer(row);
    unreadable = true;
    const refused = await call('POST', '/v1/federation/peers/aimeat-visitor/promote', {});
    expect({ status: refused.status, code: refused.error?.code, failing: refused.error?.details?.failing }).toEqual({ status: 409, code: 'NOT_ELIGIBLE', failing: ['policy_unreadable'] });
    const list = await call('GET', '/v1/federation/peers');
    expect(list.status).toBe(200);
    expect((list.data!.peers as Array<Record<string, unknown>>)[0]).toMatchObject({ promotion_eligible: false, promotion_failing: ['policy_unreadable'] });
    expect((await call('POST', '/v1/federation/peers/aimeat-visitor/promote', { force: true })).status).toBe(200);
    expect((await storage.getFederationPeer('aimeat-visitor'))?.tier).toBe('member');
  });

  it('is neither published as the default nor replaced from version 1', async () => {
    for (let i = 0; i < 3; i++) await call('PUT', '/v1/federation/network-policy', { auto_admit: { domain_allow: ['partner.example'] } });
    unreadable = true;
    expect((await call('GET', '/v1/federation/network-policy', undefined, false)).status).toBe(500);
    expect((await call('PUT', '/v1/federation/network-policy', {})).status).toBe(500);
    unreadable = false;
    const kept = (await call('GET', '/v1/federation/network-policy', undefined, false)).data!.policy as { policy_version: number; auto_admit: { domain_allow: string[] } };
    expect(kept.policy_version).toBe(3);
    expect(kept.auto_admit.domain_allow).toEqual(['partner.example']);
  });
});

describe('a policy the node can read', () => {
  it('is the default when none is stored: the open join admits, as before', async () => {
    const { id, r } = await introduce();
    expect(r.status).toBe(200);
    expect(peers.get(id)?.tier).toBe('visiting');
  });

  it('that switches the open join off makes the introduction wait, as before', async () => {
    await call('PUT', '/v1/federation/network-policy', { auto_admit: { enabled: false } });
    expect((await introduce()).r.data?.status).toBe('pending');
  });
});
