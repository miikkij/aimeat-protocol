/**
 * @file test/unit/extension-activate-schedule-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/extensions/:name/activate says which of the manifest's schedules were not
 *   registered because the owner keeps schedules.max_per_owner schedules already
 *   (services/extension/schedules.ts registerExtensionSchedules; F-e713dd366c). Such a job was only
 *   logged, so the person who switched the extension on was told it worked and its clock never ran.
 *
 *   The route runs on a real storage behind express, with schedules.max_per_owner 2 and a manifest
 *   declaring three schedules; the scheduler is a recorder.
 *
 *   FAIL FIRST, 2026-12-17: "names the schedule" was red on the old code (no warnings in the answer).
 *   The extension under the limit was answered without warnings before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-activate-schedule-limit.test.ts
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
import type { Scheduler } from '../../src/services/scheduler.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { registerExtensionCrudRoutes } from '../../src/routes/extensions/crud.js';

const NODE_ID = 'aimeat-activate-limit-test';
const OWNER = 'alice';
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let token = '';
const added: string[] = [];

function ext(name: string, schedules: number): ExtensionRecord {
  return {
    name, version: '1.0.0', description: 'activate limit', author: OWNER, status: 'inactive', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => ({})' }],
    config: { __schedules: Array.from({ length: schedules }, (_, i) => ({ id: `s${i}`, action: 'run', cron: '0 6 * * *' })) },
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
    installedBy: OWNER, installedAt: new Date().toISOString(),
  } as ExtensionRecord;
}

const activate = (name: string) => fetch(`${base}/v1/extensions/${name}/activate`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}',
}).then(async r => ({ status: r.status, body: await r.json() as any }));

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', scheduleMaxPerOwner: 2 };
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
  await storage.createExtension(ext('small', 1));
  await storage.createExtension(ext('clocked', 3));

  const scheduler = { addJob: (j: { id: string }) => { added.push(j.id); }, removeJob: () => {}, runActivateJobs: async () => {} } as unknown as Scheduler;
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  const router = express.Router();
  registerExtensionCrudRoutes(router, config, storage, scheduler);
  app.use(router);
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('activate and schedules.max_per_owner', () => {
  it('USE KEPT: under the limit, the schedule is registered and the answer carries no warning', async () => {
    const r = await activate('small');
    expect(r.status).toBe(200);
    expect(r.body.data.warnings).toBeUndefined();
    expect(added).toContain('ext:small:s0');
  });

  it('the answer names the schedule left out at the limit, and only the ones under it are registered', async () => {
    const r = await activate('clocked');
    expect(r.status).toBe(200);
    expect(r.body.data.extension.status).toBe('active');
    expect(r.body.data.warnings).toHaveLength(1);
    expect(r.body.data.warnings[0].code).toBe('SCHEDULE_LIMIT');
    expect(r.body.data.warnings[0].message).toContain('s1');
    expect(r.body.data.warnings[0].message).toContain('s2');
    const jobs = (await storage.listScheduledJobs({ ownerScope: `${OWNER}@${NODE_ID}` })).map(j => j.id).sort();
    expect(jobs).toEqual(['ext:clocked:s0', 'ext:small:s0']);
  });
});
