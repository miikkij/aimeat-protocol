/**
 * @file test/unit/agent-key-sign-in.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three routes where an agent signs in with its own key answer the same account rules
 *   (services/identity/key-sign-in.ts): POST /v1/auth/token, POST /v1/agents/v2/token and the signature
 *   path of GET /v1/mcp/authorize.
 *   - An agent whose ML-DSA-65 key is pinned is refused with its Ed25519 signature alone, 401
 *     PQ_SIGNATURE_REQUIRED (Core 2026-12 §13.1, PQ-09), and nothing is pinned, minted or spent.
 *   - An agent that moved with its person is refused, 403 AGENT_MOVED, with its new identifier.
 *   - A new key for the `app` agent (POST /v1/ghii/verify-email) clears the old key's pin, so the key the
 *     person is given signs in, and a permission the owner changed at the same moment stays changed.
 *   The uses that stay: an agent with no pinned key signs in on all three as before, an agent with one
 *   gets its token at /v1/agents/v2/token with both signatures, and an agent of a moved person that did
 *   not move with them still signs in.
 *   Real routes on in-memory SQLite.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/agent-key-sign-in.test.ts
 * @version-history
 *   2026-12-25 — The new key ends the old program's sign-ins (security review, decisions of portions 53 and 54).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 53, F-b486fc7b04, C3).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { deriveNodeMlDsaKey, mlDsaJws } from '../../src/auth/node-pq-key.js';
import { provisionOwner, emailHashOf } from '../../src/services/owner/provisioning.js';
import { generateAgentKey, signCompact, AGENT_KEY_GRANT, type AgentKey } from '../../src/cli/connect/agent-key.js';
import { putMoveOut } from '../../src/services/identity-record/move-store.js';
import { authRouter } from '../../src/routes/auth.js';
import { registerAgentV2TokenRoute } from '../../src/routes/agents-v2/token.js';
import { registerOAuthRoutes } from '../../src/mcp/oauth.js';
import { registerWebVerifyRoutes } from '../../src/routes/ghii/web-verify.js';

const NODE_ID = 'aimeat-agent-key-sign-in';
const NEW_HOME = 'aimeat-new-home';
const CLIENT = 'key-sign-in-client';
const PINNED_AT = '2026-12-20T10:00:00.000Z';

let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

const b64 = (b64url: string) => Buffer.from(b64url, 'base64url').toString('base64');
interface Answer { status: number; code: string; text: string; body: any }
async function read(r: Response): Promise<Answer> {
  const text = await r.text();
  const body = JSON.parse(text);
  return { status: r.status, code: typeof body.error === 'string' ? body.error : body.error?.code ?? 'ok', text, body };
}
const post = async (path: string, body: unknown) =>
  read(await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

/** An agent of `owner` with a fresh key, and its ML-DSA-65 key pinned when asked. */
async function agent(owner: string, name: string, opts: { pinned?: boolean } = {}): Promise<{ gaii: string; key: AgentKey }> {
  const gaii = `${name}#${owner}@${NODE_ID}`;
  const key = await generateAgentKey();
  const now = new Date().toISOString();
  await storage.createAgent({
    name, owner, gaii, publicKey: b64(key.publicKey), identityVersion: 2, trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: ['memory:read'], createdAt: now, lastSeen: now,
    ...(opts.pinned ? { pqPublicKey: deriveNodeMlDsaKey(b64(key.privateKey)).publicKey, pqPinnedAt: PINNED_AT } : {}),
  } as never);
  return { gaii, key };
}

const v1 = async (gaii: string, key: AgentKey) => {
  const timestamp = new Date().toISOString();
  return post('/v1/auth/token', { gaii, timestamp, signature: await sign(b64(key.privateKey), gaii + timestamp) });
};
const mcp = async (gaii: string, key: AgentKey) => {
  const timestamp = new Date().toISOString();
  const q = new URLSearchParams({
    response_type: 'code', client_id: CLIENT, gaii, timestamp, signature: await sign(b64(key.privateKey), gaii + NODE_ID + timestamp),
    code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'), code_challenge_method: 'S256',
  });
  return read(await fetch(`${base}/v1/mcp/authorize?${q}`, { redirect: 'manual' }));
};
async function v2Body(gaii: string, key: AgentKey, both: boolean) {
  const now = Math.floor(Date.now() / 1000);
  const assertion = await signCompact({ sub: gaii, aud: NODE_ID, iat: now, exp: now + 60, jti: randomUUID() }, key.privateKey, key.publicKey, key.kid);
  const pq = deriveNodeMlDsaKey(b64(key.privateKey));
  return { grant_type: AGENT_KEY_GRANT, assertion, ...(both ? { assertion_pq: mlDsaJws(pq, { kid: pq.kid, pub: pq.publicJwk.pub }, assertion.split('.')[1]) } : {}) };
}
const v2 = async (gaii: string, key: AgentKey, both = false) => post('/v1/agents/v2/token', await v2Body(gaii, key, both));

async function person(name: string): Promise<void> {
  await provisionOwner(storage as never, config, { via: 'provisioning', username: name, displayName: name, noWelcomeBonus: true });
}
/** The person confirmed a move to another node, with these agents. */
async function moveAway(owner: string, agents: string[]): Promise<void> {
  const ghii = `${owner}@${NODE_ID}`;
  await putMoveOut(storage as never, ghii, () => ({
    request_id: `mv-${owner}`, person_id: 'p1', ghii, to: { node_id: NEW_HOME, url: 'https://new.example', key: 'k', ghii: `${owner}@${NEW_HOME}` },
    state: 'confirmed', asked_at: PINNED_AT, confirmed_at: PINNED_AT,
    agents: agents.map(n => ({ from: `${n}#${owner}@${NODE_ID}`, to: `${n}#${owner}@${NEW_HOME}` })),
  }));
  await storage.updateOwner(owner, { managedBy: `federation:${NEW_HOME}` });
}

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID, loginRateLimitMax: 1000, loginTarpitEnabled: false} as AimeatConfig;
  const k = await generateKeyPair();
  await initNodeKeys(k.publicKey, k.privateKey);
  initSessionAuth(storage as never, config);
  initRevocationStorage(storage as never, NODE_ID);
  await initStats();
  await storage.createOAuthClient({ clientId: CLIENT, clientSecret: 'x', clientName: 'Key client', redirectUris: [], createdAt: new Date().toISOString() });
  const app = express();
  app.use(express.json());
  app.use(authRouter(config, storage as never));
  const router = Router();
  registerAgentV2TokenRoute(router, config, storage as never);
  registerOAuthRoutes(router, config, storage as never);
  registerWebVerifyRoutes(router, config, storage as never, undefined, undefined, (_q, _s, next) => next());
  app.use(router);
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.baseUrl = base;
  for (const n of ['operator', 'alice', 'bob', 'carol', 'dave']) await person(n);
}, 60_000);
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); storage.close(); });

const sessions = async (gaii: string) => (await storage.getAgent(gaii))!;

describe('an agent whose post-quantum key is pinned', () => {
  it('is refused with its Ed25519 signature alone on every route, and signs in with both', async () => {
    const { gaii, key } = await agent('alice', 'pinned', { pinned: true });
    const old = await v1(gaii, key);
    expect([old.status, old.code]).toEqual([401, 'PQ_SIGNATURE_REQUIRED']);
    expect(old.text).toContain('/v1/agents/v2/token');
    const viaMcp = await mcp(gaii, key);
    expect([viaMcp.status, viaMcp.code]).toEqual([401, 'access_denied']);
    expect(viaMcp.body.error_description).toContain('/v1/agents/v2/token');
    expect(viaMcp.body.code).toBeUndefined();
    const alone = await v2(gaii, key);
    expect([alone.status, alone.code]).toEqual([401, 'PQ_SIGNATURE_REQUIRED']);
    const both = await v2(gaii, key, true);
    expect(both.status).toBe(200);
    expect(both.body.gaii).toBe(gaii);
    expect((await sessions(gaii)).pqPinnedAt).toBe(PINNED_AT);
  });

  it('a signature that is not the agent\'s learns nothing about the pin', async () => {
    const { gaii } = await agent('alice', 'quiet', { pinned: true });
    const stranger = await generateAgentKey();
    expect((await v1(gaii, stranger)).code).toBe('AUTH_REQUIRED');
    expect((await mcp(gaii, stranger)).body.error_description).toBe('Invalid signature');
  });
});

describe('an agent that moved with its person', () => {
  it('is refused on every route with its new identifier, and its assertion pins and spends nothing', async () => {
    const moved = await agent('bob', 'helper');
    const stayed = await agent('bob', 'stays');
    await moveAway('bob', ['helper']);
    const to = `helper#bob@${NEW_HOME}`;
    const a = await v1(moved.gaii, moved.key);
    expect([a.status, a.code]).toEqual([403, 'AGENT_MOVED']);
    expect(a.text).toContain(to);
    const body = await v2Body(moved.gaii, moved.key, true);
    for (let n = 0; n < 2; n++) {
      const b = await post('/v1/agents/v2/token', body);
      expect([b.status, b.code]).toEqual([403, 'AGENT_MOVED']);
      expect(b.text).toContain(to);
    }
    expect((await storage.getAgent(moved.gaii))!.pqPublicKey ?? null).toBeNull();
    const c = await mcp(moved.gaii, moved.key);
    expect([c.status, c.code]).toEqual([403, 'access_denied']);
    expect(c.body.error_description).toContain(to);
    // Use kept: an agent that did not move with the person still signs in here.
    expect((await v1(stayed.gaii, stayed.key)).status).toBe(200);
    expect((await v2(stayed.gaii, stayed.key)).status).toBe(200);
    expect((await mcp(stayed.gaii, stayed.key)).status).toBe(200);
  });

  it('a deactivated account is still answered as deactivated', async () => {
    const { gaii, key } = await agent('carol', 'helper');
    await moveAway('carol', ['helper']);
    await storage.updateOwner('carol', { disabledAt: new Date().toISOString() });
    expect((await v1(gaii, key)).code).toBe('ACCOUNT_DISABLED');
    expect((await v2(gaii, key)).code).toBe('ACCOUNT_DISABLED');
    expect((await mcp(gaii, key)).body.error_description).toBe('The account this agent acts for has been deactivated');
  });
});

describe('use kept: an agent with no pinned key', () => {
  it('signs in on all three routes with its Ed25519 key', async () => {
    const { gaii, key } = await agent('alice', 'plain');
    expect((await v1(gaii, key)).status).toBe(200);
    const code = await mcp(gaii, key);
    expect(code.status).toBe(200);
    expect(typeof code.body.code).toBe('string');
    expect((await v2(gaii, key)).status).toBe(200);
  });
});

describe('a new key for the app agent', () => {
  async function verifyEmail(owner: string): Promise<{ token: string; privateKey: string }> {
    const email = `${owner}@example.test`;
    await storage.updateGHII(`${owner}@${NODE_ID}`, { notificationEmail: email });
    const id = randomBytes(16).toString('hex');
    await storage.createEmailVerification({
      id, ownerName: owner, emailHash: emailHashOf(email), code: createHash('sha256').update('614203').digest('hex'), purpose: 'registration',
      status: 'pending', attempts: 0, expiresAt: new Date(Date.now() + 600_000).toISOString(), createdAt: new Date().toISOString(), verifiedAt: null,
    });
    const r = await post('/v1/ghii/verify-email', { verification_id: id, code: '614203' });
    expect(r.status, r.text).toBe(200);
    return { token: r.body.data.token, privateKey: r.body.data.agent_private_key };
  }
  const signIn = async (gaii: string, privateKey: string) => {
    const timestamp = new Date().toISOString();
    return post('/v1/auth/token', { gaii, timestamp, signature: await sign(privateKey, gaii + timestamp) });
  };

  it('clears the pin of the old key, so the key the person is given signs in', async () => {
    const { gaii } = await agent('alice', 'app', { pinned: true });
    const { privateKey } = await verifyEmail('alice');
    const now = (await storage.getAgent(gaii))!;
    expect([now.pqPublicKey ?? null, now.pqPinnedAt ?? null]).toEqual([null, null]);
    expect((await signIn(gaii, privateKey)).status).toBe(200);
  });

  it('ends the sign-ins of the program that held the old key, and keeps the agent, its permissions and its data', async () => {
    const { gaii, key } = await agent('dave', 'app');
    await storage.updateAgent(gaii, { defaultScopes: ['memory:read', 'boards:read'] });
    const old = await v1(gaii, key);
    expect(old.status, old.text).toBe(200);
    const at = new Date().toISOString();
    await storage.createOAuthRefreshToken({ tokenHash: 'old-program', clientId: CLIENT, gaii, owner: 'dave', roles: ['agent'], createdAt: at } as never);
    await storage.createOAuthRefreshToken({ tokenHash: 'another-agent', clientId: CLIENT, gaii: `other#dave@${NODE_ID}`, owner: 'dave', roles: ['agent'], createdAt: at } as never);
    await storage.setMemory({ key: 'kept', ownerGaii: gaii, value: 1, visibility: 'private', tags: [], version: 1, createdAt: at, updatedAt: at } as never);
    const who = async (token: string) => (await fetch(`${base}/v1/auth/sessions`, { headers: { Authorization: `Bearer ${token}` } })).status;
    expect(await who(old.body.data.token)).not.toBe(401);

    const { token, privateKey } = await verifyEmail('dave');

    expect(await who(old.body.data.token), 'the old program\'s token').toBe(401);
    expect(await storage.getOAuthRefreshToken('old-program') ?? null, 'and its MCP refresh token').toBe(null);
    expect((await v1(gaii, key)).status, 'and its key').toBe(401);
    expect(await who(token), 'the new program\'s token').not.toBe(401);
    expect((await signIn(gaii, privateKey)).status).toBe(200);
    expect((await storage.getAgent(gaii))!.defaultScopes).toEqual(['memory:read', 'boards:read']);
    expect((await storage.getMemory(gaii, 'kept'))?.value).toBe(1);
    expect(await storage.getOAuthRefreshToken('another-agent') ?? null, 'another agent of the person').not.toBe(null);
  });

  it('a permission the owner takes away while the key is made stays away, also from the token', async () => {
    const gaii = `app#alice@${NODE_ID}`;
    await storage.updateAgent(gaii, { defaultScopes: ['memory:read', 'memory:write'] });
    // The owner narrows the list right after the route read the agent.
    const list = storage.getAgentsByOwner.bind(storage);
    storage.getAgentsByOwner = async (owner: string) => {
      const rows = await list(owner);
      await storage.updateAgent(gaii, { defaultScopes: ['memory:read'] });
      return rows;
    };
    let token: string;
    try { token = (await verifyEmail('alice')).token; } finally { storage.getAgentsByOwner = list; }
    expect((await storage.getAgent(gaii))!.defaultScopes).toEqual(['memory:read']);
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { scopes: string[] };
    expect(claims.scopes).toEqual(['memory:read']);
  });
});
