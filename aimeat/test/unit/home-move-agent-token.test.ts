/**
 * @file test/unit/home-move-agent-token.test.ts
 * @author change-prover
 * SPDX-License-Identifier: MIT
 * @description change-prover proof (federation phase 4, 4.2): an agent that moved with its person
 *   is refused a key-signed token on the old home (AGENT_MOVED) only while the old home keeps the
 *   move record. When the new home never answers done, the agent row stays, the round drops the
 *   record after 90 days, and POST /v1/auth/token mints the moved agent a token on the old home again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-move-agent-token.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// The new home does not answer: no move message reaches it.
vi.mock('../../src/services/identity-record/move-wire.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/identity-record/move-wire.js')>();
  return { ...real, sendMove: async () => ({ ok: false, status: 502, code: 'NODE_UNREACHABLE', message: 'no answer' }) };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { authRouter } from '../../src/routes/auth.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { homeLogOf } from '../../src/services/identity-record/person-store.js';
import { confirmMoveOut, moveRound, receiveMoveRequest } from '../../src/services/identity/move-home.js';
import { getMoveOut } from '../../src/services/identity-record/move-store.js';

const H = 'aimeat-prv-old3';
const N = 'aimeat-prv-new3';
const PATH = `./test/.prover-move-token-${process.pid}.db`;
const AGENT = `helper#alice@${H}`;
let storage: Storage;
let server: http.Server;
let base = '';
let agentKey = '';
const peers = new Map<string, PeerInfo>();
const config = () => ({ ...loadConfig({}).config, nodeId: H, baseUrl: 'https://old.test', federationTimeoutMs: 200 });

async function agentToken(): Promise<{ status: number; code?: string }> {
  const timestamp = new Date().toISOString();
  const res = await fetch(`${base}/v1/auth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gaii: AGENT, timestamp, signature: await sign(agentKey, AGENT + timestamp) }),
  });
  const body = await res.json() as { error?: { code?: string } };
  return { status: res.status, code: body.error?.code };
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = await createStorage({ provider: 'sqlite', sqlitePath: PATH });
  const k = await generateKeyPair();
  await storage.setNodeKey(k.publicKey, k.privateKey);
  await initNodeKeys(k.publicKey, k.privateKey);
  initSessionAuth(storage, config());
  initRevocationStorage(storage, H);
  await initStats();
  const kn = await generateKeyPair();
  peers.set(N, { nodeId: N, url: 'https://new.test', publicKey: kn.publicKey, status: 'active', tier: 'member' } as PeerInfo);
  await provisionOwner(storage, config(), { via: 'provisioning', username: 'alice', displayName: 'alice', noWelcomeBonus: true });
  const ak = await generateKeyPair();
  agentKey = ak.privateKey;
  const now = new Date().toISOString();
  await storage.createAgent({ name: 'helper', owner: 'alice', gaii: AGENT, publicKey: ak.publicKey, trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(authRouter(config(), storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const id = (await homeLogOf(storage, config(), `alice@${H}`)).id;
  const deps = { storage, config: config(), peers };
  const asked = await receiveMoveRequest(deps, {
    node: N, kind: 'move-request',
    body: { request_id: 'mv-provertoken01', person_id: id, ghii: `alice@${H}`, to: { node_id: N, url: 'https://new.test', key: kn.publicKey, ghii: `fxalice@${N}` } },
  });
  expect(asked.ok).toBe(true);
  const confirmed = await confirmMoveOut(deps, `alice@${H}`, {});
  expect(confirmed.ok).toBe(true);
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(PATH + s)) { try { rmSync(PATH + s); } catch { /* scratch */ } }
});

describe('a moved agent on its old home', () => {
  it('is refused a token right after the confirmation', async () => {
    expect(await agentToken()).toMatchObject({ status: 403, code: 'AGENT_MOVED' });
  });

  it('is still refused a token after the old home stopped forwarding (90 days), the new home never said done', async () => {
    await moveRound({ storage, config: config(), peers }, Date.now() + 91 * 86_400_000);
    expect(await getMoveOut(storage, `alice@${H}`)).toBeNull();
    expect(await storage.getAgent(AGENT)).not.toBeNull();
    const out = await agentToken();
    expect(out.status, `POST /v1/auth/token for ${AGENT} answered ${out.status}`).not.toBe(200);
  });
});
