/**
 * @file test/unit/task-request-changes-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Asking for changes to a task's plan marks the plan it read outdated, so it writes only
 *   while the task is the version it read (security review portion 70, F-eb34792410). A plan the
 *   agent proposed between the read and the write leaves the task queued, so the status alone did not
 *   catch it: the request wrote the old plan over the new one. Now it answers 409 INVALID_STATE and the
 *   new plan stays; asking again on the task as it is works. Through the real agent-task router on the
 *   SQLite store, with real tokens, the setup of task-route-moves.test.ts.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-eb34792410).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentTaskRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { agentTasksRouter } from '../../src/routes/agent-tasks.js';

const NODE = 'aimeat-request-changes-version';
const OWNER = 'alice';
const AGENT = `worker#${OWNER}@${NODE}`;
let storage: Storage;
let server: http.Server;
let base = '';
let owner = '';
let seq = 0;

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE);
  const now = new Date();
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: now.toISOString() } as never);
  await storage.createAgent({ name: 'worker', owner: OWNER, gaii: AGENT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: ['task:read', 'task:write'], mode: 'task-runner', createdAt: now.toISOString(), lastSeen: now.toISOString() } as never);
  const later = new Date(now.getTime() + 3_600_000).toISOString();
  await storage.createSession({ sessionId: 's-owner', gaii: OWNER, owner: OWNER, issuedAt: now.toISOString(), expiresAt: later });
  owner = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE, roles: ['owner'] }, 3600, 's-owner');
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(agentTasksRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

afterEach(() => { vi.restoreAllMocks(); });

async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: text }; }
}

const todo = (id: string, order: number, status = 'pending') =>
  ({ id, order, title: `Step ${id}`, description: '', environment: 'agent', verification: '', status });

async function queuedTask(): Promise<AgentTaskRecord> {
  const now = new Date().toISOString();
  const rec = {
    id: `rcv-${++seq}`, agentGaii: AGENT, ownerGaii: `${OWNER}@${NODE}`, createdBy: `${OWNER}@${NODE}`, title: 'Weekly report',
    description: 'test', scope: [], rules: [], verification: { userExpects: 'a report', technicalChecks: [] },
    todos: [todo('a', 1)], status: 'queued', createdAt: now, updatedAt: now, lastEventAt: now,
  } as unknown as AgentTaskRecord;
  await storage.createAgentTask(rec);
  return (await storage.getAgentTask(rec.id))!;
}

/** The route reads `stale`, while the agent has proposed a new plan on the stored task: still queued. */
async function newPlanMeanwhile(stale: AgentTaskRecord): Promise<void> {
  await storage.updateAgentTask(stale.id, { todos: [todo('a', 1, 'outdated'), todo('b', 2)] as never, updatedAt: new Date(Date.now() + 5).toISOString() });
  const real = storage.getAgentTask.bind(storage);
  let first = true;
  vi.spyOn(storage, 'getAgentTask').mockImplementation(async (id: string) => {
    if (id === stale.id && first) { first = false; return { ...stale }; }
    return real(id);
  });
}

describe('request changes writes only on the plan it read', () => {
  it('a plan the agent proposed meanwhile answers 409 and the new plan stays', async () => {
    const t = await queuedTask();
    await newPlanMeanwhile(t);
    const r = await call('POST', `/v1/agents/worker/tasks/${t.id}/request-changes`, owner, { message: 'Shorter, please.' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INVALID_STATE');
    const after = await storage.getAgentTask(t.id);
    expect(after?.status).toBe('queued');
    expect(after?.todos.find(x => x.id === 'b')?.status).toBe('pending');
    expect((await storage.listTaskEvents(t.id, { perPage: 100 })).events.filter(e => e.type === 'revision_requested')).toHaveLength(0);
  });

  it('use kept: asking again on the task as it is now marks the new plan outdated', async () => {
    const t = await queuedTask();
    await newPlanMeanwhile(t);
    expect((await call('POST', `/v1/agents/worker/tasks/${t.id}/request-changes`, owner, { message: 'Shorter, please.' })).status).toBe(409);
    vi.restoreAllMocks();
    const again = await call('POST', `/v1/agents/worker/tasks/${t.id}/request-changes`, owner, { message: 'Shorter, please.' });
    expect(again.status).toBe(200);
    const after = await storage.getAgentTask(t.id);
    expect(after?.status).toBe('revision_requested');
    expect(after?.todos.map(x => x.status)).toEqual(['outdated', 'outdated']);
  });
});
