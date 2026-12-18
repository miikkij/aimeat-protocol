/**
 * @file test/unit/extension-install-foreign.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A visitor from another node does not install extension code here (security review
 *   portion 27, open item and coherence remark 6). A visitor's token carries the scopes the operator
 *   gave its home peer; with ext:write among them, POST /v1/extensions installed code under the
 *   visitor's home identity (`dave@home-node`), an account with no wallet, vault or erasure here. App
 *   writes, agent creation and app backups already refuse a session from another node, and the MCP
 *   endpoint admits none. The one install rule (canManageExtensionAs) now refuses it, and the REST
 *   install asks that rule instead of a copy of it, with a refusal that says what to do.
 *
 *   The route runs on a real storage behind express with real tokens. The use kept: a local owner in
 *   person installs, and the extension is stored under her name.
 *
 *   FAIL FIRST, 2026-12-17: "the visitor is refused" was red on the old code (201, the extension
 *   stored under dave@home-node), and so was the rule's own answer (true). The use-kept test was green
 *   before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-install-foreign.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 27, open item and remark 6).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { registerExtensionCrudRoutes } from '../../src/routes/extensions/crud.js';
import { canManageExtensionAs } from '../../src/services/extension-access/manage.js';

const NODE_ID = 'aimeat-install-foreign-test';
const VISITOR = 'dave@home-node';
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let ownerToken = '';
/** A visitor whose home peer the operator gave ext:write (federation_auth_scopes); see the middleware below. */
const visitorToken = 'visitor';

const manifest = (name: string) => JSON.stringify({
  metadata: { name, version: '1.0.0', description: 'foreign install', author: 'test' },
  actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'ping' }],
  limits: { timeout_ms: 5000, max_api_calls: 1 },
});
const install = (token: string, name: string) => fetch(`${base}/v1/extensions`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ manifest: manifest(name), scripts: { ping: 'export default async () => ({ pong: true })' } }),
}).then(async r => ({ status: r.status, body: await r.json() as { error?: { code?: string; message?: string } } }));

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', extInstallRole: 'owner' } as AimeatConfig;
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();
  const keys = await generateKeyPair();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: keys.publicKey, roles: ['owner'], createdAt: new Date().toISOString() } as never);
  const now = new Date();
  const until = new Date(now.getTime() + 3_600_000).toISOString();
  await storage.createSession({ sessionId: 'sess-alice', gaii: 'alice', owner: 'alice', issuedAt: now.toISOString(), expiresAt: until });
  ownerToken = await issueJWT({ sub: 'alice', owner: 'alice', node: NODE_ID, roles: ['owner'] }, 3600, 'sess-alice');

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(requestIdMiddleware());
  // The visitor's session as verifyJWT reads a token from another node (auth/jwt.ts asVisitor): role
  // `federated`, named by its home identity, with the scopes its home peer was given. Set here, as the
  // node's optionalAuth sets it, because minting a peer's token needs a peer.
  app.use((req, _res, next) => {
    if (req.headers.authorization === 'Bearer visitor') {
      req.auth = { sub: VISITOR, owner: VISITOR, node: NODE_ID, roles: ['federated'], scopes: ['ext:write'], federated: true, homeNode: 'home-node', exp: Math.floor(Date.now() / 1000) + 3600 } as never;
    }
    next();
  });
  const router = express.Router();
  registerExtensionCrudRoutes(router, config, storage);
  app.use(router);
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('a visitor from another node installing an extension', () => {
  it('the install rule refuses a foreign principal for an act that writes code', async () => {
    const visitor = { sub: VISITOR, owner: VISITOR, roles: ['federated'], scopes: ['ext:write'], federated: true };
    expect(await canManageExtensionAs(storage, config, visitor, VISITOR, { action: 'install', subject: 'visitor-ext' })).toBe(false);
  });

  it('POST /v1/extensions answers 403 with what to do, and nothing is stored', async () => {
    const r = await install(visitorToken, 'visitor-ext');
    expect(r.status).toBe(403);
    expect(r.body.error?.code).toBe('INSUFFICIENT_ROLE');
    expect(r.body.error?.message).toContain('home node');
    expect(await storage.getExtension('visitor-ext')).toBeNull();
  });
});

describe('USE KEPT', () => {
  it('a local owner installs, and the extension is stored under her name', async () => {
    const r = await install(ownerToken, 'alice-ext');
    expect(r.status).toBe(201);
    expect((await storage.getExtension('alice-ext'))?.installedBy).toBe('alice');
  });
});
