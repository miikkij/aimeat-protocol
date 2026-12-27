/**
 * @file test/unit/prover-fr-support-second-server.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The support server went down and the operator points support at another server
 *   (PUT /v1/federation/peers/:nodeId support_upstream; openapi.yaml: "Point this node's
 *   `support@operators` at this peer. 409 ONE_UPSTREAM_ONLY when another active peer already has it").
 *   A support message then goes to the server the operator chose, not to the one that is down.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fr-support-second-server.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 46, fix group FR).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';
import { resolveGroupTarget } from '../../src/services/message/alias.js';

const NODE_ID = 'aimeat-local-001-dev';
const OLD = 'aimeat-support-old';
const NEW = 'aimeat-support-new';
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let base = ''; let opToken = '';
const peers = new Map<string, PeerInfo>();

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID } as AimeatConfig;
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  await storage.createOwner({ name: 'olive', displayName: 'olive', publicKey: kp.publicKey, roles: ['owner', 'operator'], createdAt: new Date().toISOString() });
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  opToken = await issueJWT({ sub: `olive@${NODE_ID}`, owner: 'olive', node: NODE_ID, roles: ['owner', 'operator'], scopes: ['*'] }, 3600, generateSessionId());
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

async function seed(nodeId: string, extra: Partial<PeerInfo>): Promise<void> {
  const now = new Date().toISOString();
  const row = { nodeId, url: `https://${nodeId}.test`, publicKey: (await generateKeyPair()).publicKey, status: 'active', addedAt: now, lastSeen: now, ...deriveTierFlags('member'), tier: 'member', ...extra } as PeerInfo;
  peers.set(nodeId, row);
  await storage.saveFederationPeer(row);
}
const pointAt = (nodeId: string) => fetch(`${base}/v1/federation/peers/${nodeId}`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opToken}` }, body: JSON.stringify({ support_upstream: true }),
});
const ask = () => resolveGroupTarget({ config, storage, peers }, config, `bob@${NODE_ID}`, { to: 'support@operators' });

describe('the operator points support at another server while the first one is down', () => {
  beforeEach(async () => {
    peers.clear();
    await seed(OLD, { supportUpstream: true, status: 'offline' as never });
    await seed(NEW, {});
  });

  it('the choice is taken, and a new support message goes to the server that was chosen', async () => {
    const put = await pointAt(NEW);
    const answer = await put.json() as { data?: { support_upstream?: boolean } };
    expect({ status: put.status, on: answer.data?.support_upstream }).toEqual({ status: 200, on: true });
    const target = await ask();
    expect(target).toMatchObject({ kind: 'redirect', to: `support@${NEW}` });
    expect((target as { waitNote?: string }).waitNote).toBeUndefined();
  });
});
