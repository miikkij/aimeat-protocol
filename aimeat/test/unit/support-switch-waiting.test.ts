/**
 * @file test/unit/support-switch-waiting.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A change of the support server answers how many messages still wait for another one
 *   (services/federation-admin/support-switch.ts), on both routes that make the change, and the Federation
 *   overview, which the page and aimeat_admin_federation read, says it too. The messages stay addressed
 *   to the server they were written to.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/support-switch-waiting.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { registerPeersRoutes } from '../../src/routes/federation-peer/peers.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { buildFederationOverview } from '../../src/services/federation-admin/overview.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { DirectMessageRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, generateSessionId } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { deriveTierFlags } from '../../src/services/federation-record/tiers.js';

const NODE_ID = 'aimeat-local-001-dev';
const OLD = 'aimeat-support-old';
const NEW = 'aimeat-support-new';
const WROTE = '2026-12-24T08:00:00.000Z';
let storage: SqliteStorage; let config: AimeatConfig;
let server: http.Server; let base = ''; let opToken = ''; let bobToken = '';
const peers = new Map<string, PeerInfo>();

async function owner(name: string, roles: string[]): Promise<string> {
  const kp = await generateKeyPair();
  await storage.createOwner({ name, displayName: name, publicKey: kp.publicKey, roles, createdAt: new Date().toISOString() });
  return issueJWT({ sub: `${name}@${NODE_ID}`, owner: name, node: NODE_ID, roles, scopes: ['*'] }, 3600, generateSessionId());
}

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID, messageRetryTtlHours: 168 } as AimeatConfig;
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  await storage.setNodeKey(kp.publicKey, kp.privateKey);
  opToken = await owner('alice', ['owner', 'operator']);
  bobToken = await owner('bob', ['owner']);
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
let n = 0;
const message = (to: string, status: string, createdAt = WROTE) => storage.createDirectMessage({
  id: `m-${n++}`, ownerGhii: `bob@${NODE_ID}`, conversationId: `c-${n}`, senderGhii: `bob@${NODE_ID}`, recipientGhii: to,
  body: 'help', createdAt, direction: 'outbound', status, origin: 'local', originNodeId: NODE_ID,
} as DirectMessageRecord);

interface Answer { data?: Record<string, unknown> & { support_waiting?: Array<Record<string, unknown>> }; error?: { code?: string; message?: string } }
async function put(path: string, body: unknown, token = opToken): Promise<{ status: number } & Answer> {
  const res = await fetch(`${base}/v1/federation/peers/${path}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  });
  return { status: res.status, ...(await res.json() as Answer) };
}

describe('changing the support server says what waits for the old one', () => {
  beforeAll(async () => {
    await message(`support@${OLD}`, 'queued');
    await message(`support@${OLD}`, 'failed', '2026-12-24T09:00:00.000Z');
    // Not counted: delivered, given up, to a person there, and to this node's own support.
    await message(`support@${OLD}`, 'delivered');
    await message(`support@${OLD}`, 'undeliverable');
    await message(`carol@${OLD}`, 'queued');
    await message(`support@${NODE_ID}`, 'queued');
  });
  beforeEach(async () => {
    peers.clear();
    await seed(OLD, { supportUpstream: true, status: 'offline' as never });
    await seed(NEW, {});
  });
  const TWO = { node_id: OLD, messages: 2, oldest_at: WROTE, oldest_given_up_at: '2026-12-31T08:00:00.000Z' };

  it('PUT /peers/:nodeId support_upstream: moving away from a server that is down answers two, and names it', async () => {
    const out = await put(NEW, { support_upstream: true });
    expect(out.status).toBe(200);
    expect(out.data).toMatchObject({ support_upstream: true, support_answered_by: NEW, support_waiting: [TWO] });
    expect(out.data?.support_waiting_note).toContain(`2 messages to support still wait for ${OLD}`);
  });

  it('two steps, off and then on: each answer has the count', async () => {
    peers.get(OLD)!.status = 'active';
    const held = await put(`${NEW}/support`, { support: true });
    expect({ status: held.status, code: held.error?.code }).toEqual({ status: 409, code: 'ONE_UPSTREAM_ONLY' });
    const off = await put(`${OLD}/support`, { support: false });
    expect(off.data).toMatchObject({ node_id: OLD, support_upstream: false, support_answered_by: null, support_waiting: [TWO] });
    const on = await put(`${NEW}/support`, { support: true });
    expect(on.data).toMatchObject({ node_id: NEW, support_upstream: true, support_answered_by: NEW, support_waiting: [TWO] });
    expect((await storage.listFederationPeers()).find(p => p.nodeId === NEW)?.supportUpstream).toBe(true);
  });

  it('a change of another setting says nothing about support, and a message for the server that answers now is not counted', async () => {
    expect((await put(NEW, { share_catalogue: true })).data).not.toHaveProperty('support_waiting');
    const overview = await buildFederationOverview(config, storage, peers);
    expect(overview.support).toEqual({ support_answered_by: OLD, support_waiting: [], support_waiting_note: null });
  });

  it('the overview the page and the tool read says it after the change', async () => {
    await put(`${NEW}/support`, { support: true });
    expect((await buildFederationOverview(config, storage, peers)).support).toMatchObject({ support_answered_by: NEW, support_waiting: [TWO] });
  });

  it('refused: a person who is no operator, a word that is no true or false, a node that is no peer', async () => {
    expect((await put(`${NEW}/support`, { support: true }, bobToken)).status).toBe(403);
    const noWord = await put(`${NEW}/support`, {});
    expect({ status: noWord.status, code: noWord.error?.code }).toEqual({ status: 400, code: 'VALIDATION_ERROR' });
    expect((await put('aimeat-none-001/support', { support: true })).status).toBe(404);
    expect(peers.get(OLD)?.supportUpstream).toBe(true);
  });
});
