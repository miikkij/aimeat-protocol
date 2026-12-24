/**
 * @file test/unit/session-end-push-failure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Signing one device out (DELETE /v1/auth/sessions/:id) ends the session although its push device
 *   could not be removed, as the other sign-outs do.
 * @usage cd aimeat && pnpm exec vitest run test/unit/session-end-push-failure.test.ts
 * @version-history
 *   2026-12-24 — Initial (security review, item 32.1).
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { authRouter } from '../../src/routes/auth.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';

const NODE = 'aimeat-test-session-end-push';
const PATH = `./test/.session-end-push-${process.pid}.db`;
let storage: Storage;
let server: http.Server;
let base = '';

beforeAll(async () => {
  const config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'https://n.test' };
  storage = await createStorage({ provider: 'sqlite', sqlitePath: PATH });
  const k = await generateKeyPair();
  await storage.setNodeKey(k.publicKey, k.privateKey);
  await initNodeKeys(k.publicKey, k.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE);
  await initStats();
  await provisionOwner(storage, config, { via: 'provisioning', username: 'alice', displayName: 'alice', noWelcomeBonus: true });
  // The push rows cannot be read; everything else of the store answers.
  const failing = new Proxy(storage, { get: (t, key) => {
    if (key === 'listPushSubscriptionsByOwner') return async () => { throw new Error('push rows unreadable'); };
    const v = (t as never as Record<PropertyKey, unknown>)[key];
    return typeof v === 'function' ? v.bind(t) : v;
  } });
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(authRouter(config, failing));
  app.use((_e: unknown, _q: express.Request, res: express.Response, _n: express.NextFunction) => { res.status(500).json({ ok: false }); });
  server = await new Promise<http.Server>(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server?.closeAllConnections();
  await new Promise(r => server.close(() => r(null)));
  await (storage as unknown as { close?: () => unknown }).close?.();
  setThisNodeId(null);
  for (const p of [PATH, `${PATH}-wal`, `${PATH}-shm`]) if (existsSync(p)) rmSync(p, { force: true });
});

async function signIn(): Promise<{ sessionId: string; token: string }> {
  const sessionId = randomUUID();
  await storage.createSession({ sessionId, gaii: 'alice', owner: 'alice', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  return { sessionId, token: await issueJWT({ sub: 'alice', owner: 'alice', node: NODE, roles: ['owner'] }, 900, sessionId) };
}
const active = async () => (await storage.listActiveSessions('alice')).map(s => s.sessionId);

it.each([
  ['POST /v1/auth/revoke', async (_here: string, other: { sessionId: string; token: string }) => fetch(`${base}/v1/auth/revoke`, { method: 'POST', headers: { Authorization: `Bearer ${other.token}` } })],
  ['DELETE /v1/auth/sessions/others', async (here: string) => fetch(`${base}/v1/auth/sessions/others`, { method: 'DELETE', headers: { Authorization: `Bearer ${here}` } })],
  ['DELETE /v1/auth/sessions/:id', async (here: string, other: { sessionId: string }) => fetch(`${base}/v1/auth/sessions/${other.sessionId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${here}` } })],
])('%s ends the session although the push devices could not be read', async (_n, end) => {
  const here = await signIn();
  const lost = await signIn();
  const res = await end(here.token, lost);
  expect({ status: res.status, stillOpen: (await active()).includes(lost.sessionId) }).toEqual({ status: 200, stillOpen: false });
});
