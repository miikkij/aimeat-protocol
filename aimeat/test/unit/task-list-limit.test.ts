/**
 * @file test/unit/task-list-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A task's lists have one limit on every endpoint: a new plan of more than 200 steps is refused
 *   where it is proposed, and a longer list stored before the limit is sent back with PATCH as long as it does
 *   not grow (models/agent-task-schemas.ts taskListRefusal, services/agent/task-write.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/task-list-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U8, one rule for the proposal and the PATCH).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentTaskRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { agentTasksRouter } from '../../src/routes/agent-tasks.js';

const NODE = 'aimeat-task-lists';
const AGENT = `worker#alice@${NODE}`;
let storage: Storage;
let server: http.Server;
let base = '';
let owner = '';
let agent = '';
let seq = 0;

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE);
  const now = new Date().toISOString();
  const later = new Date(Date.now() + 3_600_000).toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createAgent({ name: 'worker', owner: 'alice', gaii: AGENT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: ['task:read', 'task:write'], mode: 'task-runner', createdAt: now, lastSeen: now } as never);
  await storage.createSession({ sessionId: 's-owner', gaii: 'alice', owner: 'alice', issuedAt: now, expiresAt: later });
  await storage.createSession({ sessionId: 's-agent', gaii: AGENT, owner: 'alice', issuedAt: now, expiresAt: later });
  owner = await issueJWT({ sub: 'alice', owner: 'alice', node: NODE, roles: ['owner'] }, 3600, 's-owner');
  agent = await issueJWT({ sub: AGENT, owner: 'alice', node: NODE, roles: ['agent'], scopes: ['task:read', 'task:write'] }, 3600, 's-agent');
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(agentTasksRouter(config, storage));
  server = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise(r => server.close(() => r(null)));
  setThisNodeId(null);
});

async function call(method: string, path: string, token: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}/v1/agents/worker/tasks/${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, text: (await res.text()).slice(0, 400) };
}
const words = (n: number) => Array.from({ length: n }, (_, i) => `word ${i}`);
const steps = (n: number, done = 0) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, order: i + 1, title: `Step ${i}`, description: '', environment: 'agent', verification: '', status: i < done ? 'done' : 'pending' }));

async function task(status: AgentTaskRecord['status'], extra: object = {}): Promise<string> {
  const now = new Date().toISOString();
  const id = `task-${++seq}`;
  await storage.createAgentTask({
    id, agentGaii: AGENT, ownerGaii: `alice@${NODE}`, createdBy: `alice@${NODE}`, title: 'Weekly report', description: 'test', scope: [], rules: [],
    verification: { userExpects: 'a report', technicalChecks: [] }, todos: [], status, createdAt: now, updatedAt: now, lastEventAt: now, ...extra,
  } as AgentTaskRecord);
  return id;
}

describe('a new plan', () => {
  const plan = (n: number) => ({ todos: Array.from({ length: n }, (_, i) => ({ title: `Step ${i}`, environment: 'agent' })) });
  it('of more than 200 steps is refused with the limit, and nothing is stored', async () => {
    const id = await task('active');
    const r = await call('POST', `${id}/propose-todos`, agent, plan(201));
    expect(r.status, r.text).toBe(400);
    expect(r.text).toMatch(/200/);
    expect((await storage.getAgentTask(id))!.todos).toEqual([]);
  });
  it('of 200 steps is stored, and its agent marks a step done with PATCH', async () => {
    const id = await task('active');
    const p = await call('POST', `${id}/propose-todos`, agent, plan(200));
    expect(p.status, p.text).toBe(200);
    const stored = (await storage.getAgentTask(id))!.todos;
    const r = await call('PATCH', id, agent, { todos: steps(200, 1).map((s, i) => ({ ...s, id: stored[i]!.id, order: stored[i]!.order })) });
    expect(r.status, r.text).toBe(200);
  });
});

describe('a list stored before the limit', () => {
  it('a plan of 230 steps goes back with one step done, and does not grow', async () => {
    const id = await task('active', { todos: steps(230) });
    const same = await call('PATCH', id, agent, { todos: steps(230, 1) });
    expect(same.status, same.text).toBe(200);
    const after = (await storage.getAgentTask(id))!.todos;
    expect(after).toHaveLength(230);
    expect(after[0]).toMatchObject({ id: 't0', status: 'done' });
    const grown = await call('PATCH', id, agent, { todos: steps(231, 1) });
    expect(grown.status, grown.text).toBe(400);
    expect(grown.text).toMatch(/todos.*200/);
  });

  it('the other lists of a waiting task follow the same rule', async () => {
    const scope = words(230).map(name => ({ name, value: 'v', type: 'text' }));
    const id = await task('queued', {
      rules: words(230), scope, verification: { userExpects: 'a report', technicalChecks: words(230) },
      resources: { knowledgePackages: words(230), memoryKeys: words(230), memoryPrefixes: words(230) },
    });
    const all = (n: number) => ({
      rules: words(n), scope: Array.from({ length: n }, (_, i) => ({ name: `word ${i}`, value: 'v', type: 'text' })), verification: { user_expects: 'a report', technical_checks: words(n) },
      resources: { knowledge_packages: words(n), memory_keys: words(n), memory_prefixes: words(n) },
    });
    const same = await call('PATCH', id, owner, { title: 'Monthly report', ...all(230) });
    expect(same.status, same.text).toBe(200);
    for (const [field, body] of Object.entries(all(231))) {
      const r = await call('PATCH', id, owner, { [field]: body });
      expect(r.status, `${field}: ${r.text}`).toBe(400);
      expect(r.text).toMatch(/200/);
    }
    expect((await storage.getAgentTask(id))).toMatchObject({ title: 'Monthly report', rules: words(230) });
  });
});
