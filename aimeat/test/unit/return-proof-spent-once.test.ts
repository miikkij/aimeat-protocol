/**
 * @file test/unit/return-proof-spent-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A return proof is taken once, for an agent (POST /v1/agents/device-authorize) and for an
 *   ecosystem app (POST /v1/ecosystem-apps/hello), by services/sign-in/device-return-proof.ts.
 *   - The proof is spent by its signature bytes: the same signature written in another base64 form does
 *     not count as a second return.
 *   - An ecosystem app's proof may name this node (`aimeat-eco-hello:v2`), and one that names another
 *     node proves nothing here. A proof that names no node (v1) is accepted as before, once.
 *   The uses that stay: a first proof of either version is a proven return, a new proof by the same key is
 *   one again, and a request with a spent proof or none is still written for the owner to decide on.
 *   Real routes on in-memory SQLite.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/return-proof-spent-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 53, F-cd67065d6a, F-7c859a0b0a).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { agentsRouter } from '../../src/routes/agents.js';
import { ecosystemAppsRouter } from '../../src/routes/ecosystem-apps.js';
import { returnProofMessageV2, returnProven } from '../../src/services/sign-in/device-return-proof.js';

const NODE_ID = 'aimeat-return-once-test';
const OWNER_GHII = `alice@${NODE_ID}`;
const GAII = `scout#${OWNER_GHII}`;
const GEAI = `eco:deskapp#${OWNER_GHII}`;

let storage: Storage;
let server: http.Server;
let base = '';
let agentKeys: { publicKey: string; privateKey: string };
let appKeys: { publicKey: string; privateKey: string };
let tick = 0;

interface Proof { signed_at: string; signature: string }
/** A signed_at no other proof of this file has. */
const signedNow = () => new Date(Date.now() - 60_000 + (tick++)).toISOString();
/** The same signature bytes in the URL alphabet without padding, which decodes to the same signature. */
const otherSpelling = (p: Proof): Proof => ({ ...p, signature: Buffer.from(p.signature, 'base64').toString('base64url') });

async function post(path: string, body: unknown): Promise<{ user_code: string; return_proof?: string }> {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  expect(res.status, text).toBe(200);
  return (JSON.parse(text) as { data: { user_code: string; return_proof?: string } }).data;
}
/** Say hello as the connected app, and answer whether the owner sees it as proven. */
async function hello(proof: Proof): Promise<boolean> {
  const { user_code } = await post('/v1/ecosystem-apps/hello', { owner: 'alice', app: 'deskapp', public_key: appKeys.publicKey, proof });
  expect((await storage.getEcoAuthByUserCode(user_code))?.status).toBe('pending');
  return returnProven(storage, OWNER_GHII, user_code, GEAI);
}
const v1Text = (at: string) => `aimeat-eco-hello:v1\nalice\ndeskapp\n${at}`;
const v2Text = (node: string, at: string) => `aimeat-eco-hello:v2\n${node}\nalice\ndeskapp\n${at}`;
async function appProof(text: (at: string) => string): Promise<Proof> {
  const signed_at = signedNow();
  return { signed_at, signature: await sign(appKeys.privateKey, text(signed_at)) };
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: (await generateKeyPair()).publicKey, roles: ['owner'], createdAt: now } as never);
  agentKeys = await generateKeyPair();
  appKeys = await generateKeyPair();
  await storage.createAgent({
    name: 'scout', owner: 'alice', gaii: GAII, publicKey: agentKeys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: ['memory:read'], createdAt: now, lastSeen: now,
  } as never);
  await storage.createEcosystemApp({
    geai: GEAI, owner: 'alice', app: 'deskapp', nodeId: NODE_ID, displayName: 'Desk app', publicKey: appKeys.publicKey,
    scopes: ['memory:read'], dataAreas: [], status: 'active', createdAt: now, updatedAt: now, lastSeen: now,
  } as never);
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(agentsRouter(config, storage));
  app.use(ecosystemAppsRouter(config, storage, {} as never)); // no route of this test schedules anything
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('an agent coming back', () => {
  it('is a proven return once, whatever form the signature is written in', async () => {
    const signed_at = signedNow();
    const proof = { signed_at, signature: await sign(agentKeys.privateKey, returnProofMessageV2(NODE_ID, 'alice', 'scout', signed_at)) };
    const authorize = (p: Proof) => post('/v1/agents/device-authorize', { owner: 'alice', agent_name: 'scout', proof: p });
    expect((await authorize(proof)).return_proof).toBe('verified');
    for (const again of [otherSpelling(proof), { ...proof, signature: ` ${proof.signature}` }, proof]) {
      const { user_code, return_proof } = await authorize(again);
      expect(return_proof).not.toBe('verified');
      expect(await returnProven(storage, OWNER_GHII, user_code, GAII)).toBe(false);
    }
  });
});

describe('an ecosystem app coming back', () => {
  it('with a proof that names this node is proven, once', async () => {
    const proof = await appProof(at => v2Text(NODE_ID, at));
    expect(await hello(proof)).toBe(true);
    expect(await hello(proof)).toBe(false);
    expect(await hello(otherSpelling(proof))).toBe(false);
  });

  it('with a proof that names another node is not proven here', async () => {
    expect(await hello(await appProof(at => v2Text('aimeat-other-node', at)))).toBe(false);
  });

  it('with a proof that names no node is proven as before, once, and again with a new one', async () => {
    const proof = await appProof(v1Text);
    expect(await hello(proof)).toBe(true);
    expect(await hello(proof)).toBe(false);
    expect(await hello(await appProof(v1Text))).toBe(true);
  });
});
