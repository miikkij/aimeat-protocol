/**
 * @file test/unit/support-switch-home-computer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's home computer (tier `home`) never answers this node's support@operators.
 *   PUT /v1/federation/peers/:nodeId refuses `support_upstream: true` for one (409 HOME_COMPUTER); the
 *   route and the MCP tool that change only the support setting (services/federation-admin/support-switch.ts)
 *   give the same answer.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/support-switch-home-computer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { resolveSupportRoute } from '../../src/services/message-record/support-route.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';

const NODE_ID = 'aimeat-local-001-dev';
const HOME = 'aimeat-bob-home';
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let base = ''; let opToken = '';
const peers = new Map<string, PeerInfo>();

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID } as AimeatConfig;
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  const roles = ['owner', 'operator'];
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: kp.publicKey, roles, createdAt: new Date().toISOString() });
  opToken = await issueJWT({ sub: `alice@${NODE_ID}`, owner: 'alice', node: NODE_ID, roles, scopes: ['*'] }, 3600, generateSessionId());
  const app = express();
  app.use(express.json());
  const router = Router();
  registerPeersRoutes(router, config, storage, peers);
  app.use(router);
  server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  storage?.close?.();
});
beforeEach(async () => {
  const now = new Date().toISOString();
  const row = {
    nodeId: HOME, url: `https://${HOME}.test`, publicKey: (await generateKeyPair()).publicKey, status: 'active',
    addedAt: now, lastSeen: now, ...deriveTierFlags('home'), tier: 'home',
  } as PeerInfo;
  peers.clear();
  peers.set(HOME, row);
  await storage.saveFederationPeer(row);
});

async function put(path: string, body: unknown): Promise<{ status: number; code?: string; route: string }> {
  const res = await fetch(`${base}/v1/federation/peers/${path}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opToken}` }, body: JSON.stringify(body),
  });
  const out = await res.json() as { error?: { code?: string } };
  return { status: res.status, code: out.error?.code, route: resolveSupportRoute(peers.values()).kind };
}

describe('a home computer does not answer support for the node', () => {
  const REFUSED = { status: 409, code: 'HOME_COMPUTER', route: 'local' };

  it('PUT /peers/:nodeId support_upstream', async () => {
    expect(await put(HOME, { support_upstream: true })).toEqual(REFUSED);
  });

  it('PUT /peers/:nodeId/support', async () => {
    expect(await put(`${HOME}/support`, { support: true })).toEqual(REFUSED);
  });

  it('switching it off is not refused', async () => {
    expect(await put(`${HOME}/support`, { support: false })).toEqual({ status: 200, code: undefined, route: 'local' });
  });
});
