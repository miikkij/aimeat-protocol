/**
 * @file test/unit/extension-script-patch-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PATCH /v1/extensions/:name/actions/:actionId holds the ceiling on the code an
 *   extension's actions store together (services/extension-record/manifest-bounds.ts storedCodeRefusal), as
 *   every install path holds it. The route asked only the per-script limit, so changing one script of
 *   an extension past the ceiling stored the whole set again (security review portion 26, the
 *   stored-code bound of fix agent FY1).
 *
 *   The route runs on a real storage behind express; the per-script limit is 1 kB, so the ceiling is
 *   128 kB, and the extension past it is written straight into storage, as one stored before the bound
 *   would be.
 *
 *   FAIL FIRST, 2026-12-17: "past the ceiling" was red on the old code (200, the script stored). The
 *   small extension's change was green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-script-patch-bounds.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 26).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { registerExtensionCrudRoutes } from '../../src/routes/extensions/crud.js';

const NODE_ID = 'aimeat-script-bounds-test';
const OWNER = 'alice';
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let token = '';

/** A script of about `bytes` bytes, different per `tag`. */
const script = (tag: string, bytes: number) => `export default async () => '${tag}${'x'.repeat(bytes)}';`;

function ext(name: string, actions: number, bytes: number): ExtensionRecord {
  return {
    name, version: '1.0.0', description: 'script bounds', author: OWNER, status: 'active', requiredApis: [],
    actions: Array.from({ length: actions }, (_, i) => ({ id: `a${i}`, method: 'POST', path: `/a${i}`, inputSchema: {}, outputSchema: {}, scriptContent: script(`s${i}`, bytes) })),
    config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
    installedBy: OWNER, installedAt: new Date().toISOString(),
  } as ExtensionRecord;
}

const patch = (name: string, scriptContent: string) => fetch(`${base}/v1/extensions/${name}/actions/a0`, {
  method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ scriptContent }),
}).then(async r => ({ status: r.status, body: await r.json() as any }));

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', extensionMaxCodeSizeKb: 1 };
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();
  const keys = await generateKeyPair();
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: keys.publicKey, roles: ['owner'], createdAt: new Date().toISOString() } as never);
  const now = new Date();
  await storage.createSession({ sessionId: 'sess-owner', gaii: OWNER, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
  token = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE_ID, roles: ['owner'] }, 3600, 'sess-owner');
  // 150 actions of about 0.9 kB: about 135 kB stored, past the 128 kB ceiling.
  await storage.createExtension(ext('big', 150, 900));
  await storage.createExtension(ext('small', 2, 100));

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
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

describe('PATCH of one action script asks the stored-code ceiling', () => {
  it('a change that leaves the actions past the ceiling is refused, and nothing is stored', async () => {
    const before = (await storage.getExtension('big'))!;
    const r = await patch('big', script('changed', 900));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('CODE_TOO_LARGE');
    const after = (await storage.getExtension('big'))!;
    expect(after.version).toBe(before.version);
    expect(after.actions[0].scriptContent).toBe(before.actions[0].scriptContent);
  });

  it('USE KEPT: a change within the ceiling is stored as a new version', async () => {
    const r = await patch('small', script('changed', 100));
    expect(r.status).toBe(200);
    const after = (await storage.getExtension('small'))!;
    expect(after.actions[0].scriptContent).toBe(script('changed', 100));
    expect(after.version).not.toBe('1.0.0');
  });
});
