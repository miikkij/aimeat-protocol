/**
 * @file test/unit/network-policy-visiting-caps-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The visiting permission caps are no setting of the network policy any more
 *   (services/federation/network-policy.ts): the operator saved them, and nothing applied them. What must keep working
 *   is the signature between servers of two versions, because an earlier version signs and verifies the text
 *   with the four fields: a policy written here verifies there, one written there verifies here, and one that
 *   is stored with the field still loads and still decides who joins.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-policy-visiting-caps-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, decision U4-14).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { Router } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

let served: unknown;
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/utils/url-validator.js')>()),
  validateOutboundUrl: async () => ({ valid: true }),
  safeFetch: async () => new Response(JSON.stringify({ data: { policy: served } }), { status: 200, headers: { 'content-type': 'application/json' } }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { evaluateAutoAdmit, getActivePolicy, NETWORK_POLICY_GAII, NETWORK_POLICY_KEY } from '../../src/services/federation/network-policy.js';
import { registerPolicyBookRoutes } from '../../src/routes/federation-peer/policy-book.js';
import { generateKeyPair, sign, verify } from '../../src/auth/keypair.js';

const HERE = 'aimeat-unit-here';
const PRIMARY = 'aimeat-unit-primary';
const URL_OF_PRIMARY = 'https://primary.example';
const config = { ...loadConfig().config, nodeId: HERE, genesisUrl: URL_OF_PRIMARY } as AimeatConfig;
const servers: Server[] = [];
beforeEach(() => { served = undefined; });
afterAll(async () => { for (const s of servers) await new Promise<void>(r => s.close(() => r())); });

type Policy = Record<string, any>;
const CAPS = { share_catalogue: true, replicate_memory: false, allow_routing: false, allow_federated_auth: false };

/** The policy an earlier version signs: every field, the caps included, in its order. */
const oldPolicy = (caps: Policy, more: Policy = {}): Policy => ({
  policy_version: 3, issued_by: PRIMARY, issued_at: '2026-12-01T00:00:00.000Z',
  auto_admit: { enabled: true, require_signed_introduce: true, min_protocol_version: 'v1', domain_allow: [], domain_block: ['closed.example'] },
  visiting_permission_caps: caps,
  promotion_criteria: {
    require_signed_introduce: true, min_protocol_version: 'v1', min_availability_pct: 90, min_days_active: 7,
    min_successful_work: 3, max_active_flags: 0, domain_allow: [], domain_block: [],
  },
  ...more,
});
/** The text an earlier version verifies: what it received, with its own values where the caps are missing. */
const oldText = (p: Policy): string => JSON.stringify({
  policy_version: p.policy_version, issued_by: p.issued_by, issued_at: p.issued_at, auto_admit: p.auto_admit,
  visiting_permission_caps: { ...CAPS, ...(p.visiting_permission_caps ?? {}) }, promotion_criteria: p.promotion_criteria,
});

async function node() {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  await storage.createOwner({ name: 'opal', displayName: 'opal', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: new Date().toISOString() } as never);
  const keys = await generateKeyPair();
  await storage.setNodeKey(keys.publicKey, keys.privateKey);
  const primary = await generateKeyPair();
  const peers = new Map([[PRIMARY, { nodeId: PRIMARY, url: URL_OF_PRIMARY, publicKey: primary.publicKey, status: 'active', peerMode: 'federation' } as PeerInfo]]);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { auth: unknown }).auth = { sub: 'opal', owner: 'opal', role: 'owner', roles: ['owner', 'operator'], scopes: [] };
    next();
  });
  const router = Router();
  registerPolicyBookRoutes(router, config, storage, peers);
  app.use(router);
  const server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  servers.push(server);
  const send = async (method: string, path = '', body?: Policy) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/federation/network-policy${path}`, {
      method, headers: { 'content-type': 'application/json', authorization: 'Bearer stub' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() as any };
  };
  const signedByPrimary = async (p: Policy): Promise<Policy> => ({ ...p, signature: await sign(primary.privateKey, oldText(p)) });
  return { storage, keys, send, signedByPrimary };
}

describe('the policy an operator saves', () => {
  it('has no visiting caps, whether the body sends them or not, and the rest of the body is saved', async () => {
    const n = await node();
    const put = await n.send('PUT', '', { visiting_permission_caps: { ...CAPS, allow_routing: true }, auto_admit: { domain_block: ['closed.example'] } });
    expect(put.status).toBe(200);
    expect(put.body.data.policy).not.toHaveProperty('visiting_permission_caps');
    const read = (await n.send('GET')).body.data.policy;
    expect(read).not.toHaveProperty('visiting_permission_caps');
    expect(read.auto_admit.domain_block).toEqual(['closed.example']);
    expect((await n.send('PUT', '', {})).body.data.policy).not.toHaveProperty('visiting_permission_caps');
  });

  it('has a signature that a server of an earlier version verifies', async () => {
    const n = await node();
    await n.send('PUT', '', { visiting_permission_caps: { allow_routing: true }, promotion_criteria: { min_days_active: 2 } });
    const read = (await n.send('GET')).body.data.policy as Policy;
    expect(read.promotion_criteria.min_days_active).toBe(2);
    expect(await verify(n.keys.publicKey, oldText(read), read.signature)).toBe(true);
  });

  it('is the default without the caps before anything was saved', async () => {
    const n = await node();
    expect((await n.send('GET')).body.data.policy).toMatchObject({ policy_version: 0, auto_admit: { enabled: true } });
    expect((await n.send('GET')).body.data.policy).not.toHaveProperty('visiting_permission_caps');
  });
});

describe('a policy an earlier version signed', () => {
  it.each([
    ['its default caps', CAPS],
    ['caps of its own', { ...CAPS, share_catalogue: false, allow_routing: true }],
  ])('with %s is taken, and a third server still verifies it from here', async (_name, caps) => {
    const n = await node();
    served = await n.signedByPrimary(oldPolicy(caps));
    const pull = await n.send('POST', '/pull', {});
    expect([pull.status, pull.body.data?.applied], JSON.stringify(pull.body)).toEqual([200, true]);
    const policy = await getActivePolicy(n.storage);
    expect(evaluateAutoAdmit({ node_url: 'https://closed.example' }, policy).allowed).toBe(false);
    expect(evaluateAutoAdmit({ node_url: 'https://open.example' }, policy).allowed).toBe(true);
    // Served on, the signature is the primary's: an earlier version must still find its text in it.
    const read = (await n.send('GET')).body.data.policy as Policy;
    expect(oldText(read)).toBe(oldText(served as Policy));
  });

  it('is refused when its caps were changed on the way', async () => {
    const n = await node();
    served = { ...await n.signedByPrimary(oldPolicy(CAPS)), visiting_permission_caps: { ...CAPS, replicate_memory: true } };
    expect(await n.send('POST', '/pull', {})).toMatchObject({ status: 401, body: { error: { code: 'INVALID_SIGNATURE' } } });
    expect((await getActivePolicy(n.storage)).policy_version).toBe(0);
  });

  it('is loaded from the store with the field in it, and loses it when the operator saves it again', async () => {
    const n = await node();
    const at = new Date().toISOString();
    await n.storage.setMemory({
      key: NETWORK_POLICY_KEY, ownerGaii: NETWORK_POLICY_GAII, value: oldPolicy({ ...CAPS, allow_routing: true }),
      visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    });
    const stored = await getActivePolicy(n.storage);
    expect([stored.policy_version, stored.auto_admit.domain_block, stored.promotion_criteria.min_successful_work]).toEqual([3, ['closed.example'], 3]);
    const again = await n.send('PUT', '', (await n.send('GET')).body.data.policy);
    expect(again.body.data.policy).toMatchObject({ policy_version: 4, auto_admit: { domain_block: ['closed.example'] } });
    expect(again.body.data.policy).not.toHaveProperty('visiting_permission_caps');
  });
});
