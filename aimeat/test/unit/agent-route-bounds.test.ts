/**
 * @file test/unit/agent-route-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three agent routes whose work grew with data they did not need (security review
 *   portion 20), through the real routers on the real SQLite store with a real owner token:
 *   - F-c3e102841a: GET /v1/agents/:name/activity read every extension and every extension job on the
 *     node. It reads the agent's own extensions and their jobs, and lists the same jobs.
 *   - F-ca09224cdb: GET /v1/agents/:name/tasks with a bucket filter read the agent's whole history,
 *     page after page. It reads at most TASK_LIST_SCAN_CAP tasks and says `scan_capped`; a shorter
 *     history is read whole, with the same answer as before.
 *   - F-19ece15f24: PUT /v1/agents/:name/directives read the record, merged and wrote it all back, so
 *     two saves of different sections at once lost one. Both sections stay.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-route-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 20).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, ExtensionRecord, ScheduledJobRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { agentActivityRouter } from '../../src/routes/agent-activity.js';
import { agentTasksRouter } from '../../src/routes/agent-tasks.js';
import { agentDirectivesRouter } from '../../src/routes/agent-directives.js';

const NODE_ID = 'aimeat-route-bounds-test';
const OWNER = 'alice';
const OWNER_GHII = `${OWNER}@${NODE_ID}`;
const WORKER = `worker#${OWNER_GHII}`;
const HISTORY = 2201;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let ownerToken = '';
/** The size of each answer listExtensions and listScheduledJobs gave, and how many task pages were read. */
const reads = { extensions: [] as number[], jobs: [] as number[], taskPages: 0 };
/** While set, getAgentDirectives answers only after two reads are waiting, as two saves at once would. */
let pairDirectiveReads = false;

function ext(name: string, installedBy: string): ExtensionRecord {
  const now = new Date().toISOString();
  return {
    name, version: '1.0.0', description: 'bounds test', author: 'test', status: 'active',
    requiredApis: [], actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => 1;' }],
    config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] },
    installedBy, installedAt: now,
  } as ExtensionRecord;
}

function job(id: string, extensionName: string): ScheduledJobRecord {
  const now = new Date().toISOString();
  return { id, name: id, type: 'extension', extensionName, cron: '0 0 1 1 *', enabled: true, createdBy: OWNER_GHII, ownerScope: OWNER_GHII, createdAt: now, updatedAt: now } as ScheduledJobRecord;
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();

  const now = new Date().toISOString();
  const ownerKeys = await generateKeyPair();
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: ownerKeys.publicKey, roles: ['owner'], createdAt: now } as never);
  for (const name of ['worker', 'idle']) {
    const keys = await generateKeyPair();
    await storage.createAgent({
      name, owner: OWNER, gaii: `${name}#${OWNER_GHII}`, publicKey: keys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [],
      defaultScopes: ['task:read'], createdAt: now, lastSeen: now,
    } as never);
  }
  await storage.createSession({ sessionId: 'sess-owner', gaii: OWNER, owner: OWNER, issuedAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  ownerToken = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE_ID, roles: ['owner'] }, 3600, 'sess-owner');

  // The worker installed one extension with a job; the node holds twenty other extensions with a job each.
  await storage.createExtension(ext('mine', WORKER));
  await storage.createScheduledJob(job('job-mine', 'mine'));
  for (let i = 0; i < 20; i++) {
    await storage.createExtension(ext(`other${i}`, `someone${i}@${NODE_ID}`));
    await storage.createScheduledJob(job(`job-other${i}`, `other${i}`));
  }
  // The worker's long history.
  for (let i = 0; i < HISTORY; i++) {
    const at = new Date(Date.now() - (HISTORY - i) * 1000).toISOString();
    await storage.createAgentTask({ id: `t-${i}`, agentGaii: WORKER, ownerGaii: OWNER_GHII, title: `Report ${i}`, description: 'd',
      scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, todos: [], status: 'done',
      createdAt: at, updatedAt: at, completedAt: at } as never);
  }

  const listExtensions = storage.listExtensions.bind(storage);
  storage.listExtensions = (async (opts?: Parameters<Storage['listExtensions']>[0]) => {
    const r = await listExtensions(opts);
    reads.extensions.push(r.length);
    return r;
  }) as Storage['listExtensions'];
  const listJobs = storage.listScheduledJobs.bind(storage);
  storage.listScheduledJobs = (async (filter?: Parameters<Storage['listScheduledJobs']>[0]) => {
    const r = await listJobs(filter);
    reads.jobs.push(r.length);
    return r;
  }) as Storage['listScheduledJobs'];
  const byOwner = storage.listAgentTasksByOwner.bind(storage);
  storage.listAgentTasksByOwner = (async (...args: Parameters<Storage['listAgentTasksByOwner']>) => {
    reads.taskPages++;
    return byOwner(...args);
  }) as Storage['listAgentTasksByOwner'];
  const getDirectives = storage.getAgentDirectives.bind(storage);
  const waiting: Array<() => void> = [];
  storage.getAgentDirectives = (async (gaii: string) => {
    if (pairDirectiveReads) {
      // Hold the read until a second one arrives (or a short while passes), then answer both.
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length >= 2) { for (const w of waiting.splice(0)) w(); }
        else setTimeout(() => { const i = waiting.indexOf(resolve); if (i >= 0) { waiting.splice(i, 1); resolve(); } }, 500);
      });
    }
    return getDirectives(gaii);
  }) as Storage['getAgentDirectives'];

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(agentActivityRouter(config, storage));
  app.use(agentTasksRouter(config, storage));
  app.use(agentDirectivesRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json() as { data?: unknown };
  return { status: res.status, data: json.data };
}

describe('GET /v1/agents/:name/activity (F-c3e102841a)', () => {
  it('reads only the agent\'s own extensions and their jobs, and lists the same job', async () => {
    reads.extensions.length = 0;
    reads.jobs.length = 0;
    const r = await call('GET', '/v1/agents/worker/activity');
    expect(r.status).toBe(200);
    expect(r.data.scheduled_jobs.map((j: { id: string }) => j.id)).toEqual(['job-mine']);
    expect(Math.max(...reads.extensions)).toBe(1);
    expect(Math.max(...reads.jobs)).toBe(1);
  });

  it('an agent with no extension lists no job and reads no job list', async () => {
    reads.jobs.length = 0;
    const r = await call('GET', '/v1/agents/idle/activity');
    expect(r.status).toBe(200);
    expect(r.data.scheduled_jobs).toEqual([]);
    expect(reads.jobs).toEqual([]);
  });
});

describe('GET /v1/agents/:name/tasks with a bucket (F-ca09224cdb)', () => {
  it('reads at most ten pages of a long history and says so', async () => {
    reads.taskPages = 0;
    const r = await call('GET', '/v1/agents/worker/tasks?bucket=recent&per_page=5');
    expect(r.status).toBe(200);
    expect(reads.taskPages).toBeLessThanOrEqual(10);
    expect(r.data.scan_capped).toBe(true);
    // The newest tasks are the ones read, so the first page is the newest work.
    expect(r.data.tasks[0].id).toBe(`t-${HISTORY - 1}`);
  });

  it('a history under the cap is read whole, with no flag', async () => {
    const r = await call('GET', '/v1/agents/idle/tasks?bucket=recent');
    expect(r.status).toBe(200);
    expect(r.data.scan_capped).toBeUndefined();
    expect(r.data.total).toBe(0);
  });
});

describe('PUT /v1/agents/:name/directives (F-19ece15f24)', () => {
  it('two saves of different sections at once both stay', async () => {
    pairDirectiveReads = true;
    try {
      const [a, b] = await Promise.all([
        call('PUT', '/v1/agents/worker/directives', { purpose: 'Write the weekly report' }),
        call('PUT', '/v1/agents/worker/directives', { memory_areas: [{ key_prefix: 'reports.', description: 'the reports' }] }),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
    } finally {
      pairDirectiveReads = false;
    }
    const read = await call('GET', '/v1/agents/worker/directives');
    expect(read.status).toBe(200);
    expect(read.data.purpose).toBe('Write the weekly report');
    expect(read.data.memory_areas.map((m: { key_prefix: string }) => m.key_prefix)).toEqual(['reports.']);
  });

  it('a save of one section keeps the others, budget limits included', async () => {
    const set = await call('PUT', '/v1/agents/worker/directives', { rules: [{ id: 'r1', description: 'Be brief' }], budget_limits: { max_tasks_per_day: 3 } });
    expect(set.status).toBe(200);
    const purpose = await call('PUT', '/v1/agents/worker/directives', { purpose: 'Write the monthly report' });
    expect(purpose.status).toBe(200);
    // The answer is the whole record as stored, as it was when the route merged it.
    expect(purpose.data.directives.rules.length).toBe(1);
    expect(purpose.data.directives.memory_areas.length).toBe(1);
    expect(purpose.data.directives.budget_limits.max_tasks_per_day).toBe(3);
    const read = await call('GET', '/v1/agents/worker/directives');
    expect(read.data.purpose).toBe('Write the monthly report');
    // The node's own rules come first in the read; the agent's rule is kept after them.
    expect(read.data.rules.map((r: { id: string }) => r.id)).toContain('r1');
    expect(read.data.memory_areas.length).toBe(1);
    expect(read.data.budget_limits.max_tasks_per_day).toBe(3);
  });
});
