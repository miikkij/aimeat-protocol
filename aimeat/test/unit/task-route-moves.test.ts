/**
 * @file test/unit/task-route-moves.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The task lifecycle routes move a task only from the status they read, and an agent's
 *   PATCH of a running plan keeps the rules a proposed plan keeps (security review portion 19, C3, C4).
 *   Through the real agent-task router on the SQLite store, with real tokens:
 *   - pause, queue, request-changes and PATCH, each handed the task as it was before another writer
 *     changed it, answer 409 INVALID_STATE and leave the stored task as the other writer left it;
 *   - the task's agent PATCHing a running plan keeps the steps already done, writes a plan event, and
 *     a plan that declares it will spend sends a task the node started on its own back to wait.
 *   The usage cases: the owner pauses a running task, and the agent marks a step done through PATCH
 *   (test 9 of e2e-agent-tasks).
 * @usage cd aimeat && pnpm exec vitest run test/unit/task-route-moves.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 19, FY2).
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
import { autoStartEvent } from '../../src/services/agent/task-rules.js';

const NODE = 'aimeat-route-moves';
const OWNER = 'alice';
const AGENT = `worker#${OWNER}@${NODE}`;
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
    const now = new Date();
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: now.toISOString() } as never);
    await storage.createAgent({ name: 'worker', owner: OWNER, gaii: AGENT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
        defaultScopes: ['task:read', 'task:write'], mode: 'task-runner', createdAt: now.toISOString(), lastSeen: now.toISOString() } as never);
    const later = new Date(now.getTime() + 3_600_000).toISOString();
    await storage.createSession({ sessionId: 's-owner', gaii: OWNER, owner: OWNER, issuedAt: now.toISOString(), expiresAt: later });
    await storage.createSession({ sessionId: 's-agent', gaii: AGENT, owner: OWNER, issuedAt: now.toISOString(), expiresAt: later });
    owner = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE, roles: ['owner'] }, 3600, 's-owner');
    agent = await issueJWT({ sub: AGENT, owner: OWNER, node: NODE, roles: ['agent'], scopes: ['task:read', 'task:write'] }, 3600, 's-agent');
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

async function task(status: AgentTaskRecord['status'], extra: Partial<AgentTaskRecord> = {}): Promise<AgentTaskRecord> {
    const now = new Date().toISOString();
    const rec = {
        id: `rt-${++seq}`, agentGaii: AGENT, ownerGaii: `${OWNER}@${NODE}`, createdBy: `${OWNER}@${NODE}`, title: 'Weekly report',
        description: 'test', scope: [], rules: [], verification: { userExpects: 'a report', technicalChecks: [] }, todos: [], status,
        createdAt: now, updatedAt: now, lastEventAt: now, ...extra,
    } as AgentTaskRecord;
    await storage.createAgentTask(rec);
    return (await storage.getAgentTask(rec.id))!;
}

/** The route reads `stale` (the task as it was), while the stored task is already `now`. */
async function readsStale(stale: AgentTaskRecord, now: Partial<AgentTaskRecord>): Promise<void> {
    await storage.updateAgentTask(stale.id, { ...now, updatedAt: new Date(Date.now() + 5).toISOString() });
    const real = storage.getAgentTask.bind(storage);
    let first = true;
    vi.spyOn(storage, 'getAgentTask').mockImplementation(async (id: string) => {
        if (id === stale.id && first) { first = false; return { ...stale }; }
        return real(id);
    });
}

const todo = (id: string, order: number, status = 'pending', extra: Record<string, unknown> = {}) =>
    ({ id, order, title: `Step ${id}`, description: '', environment: 'agent', verification: '', status, ...extra });
const statusOf = async (id: string) => (await storage.getAgentTask(id))?.status;
const eventsOf = async (id: string) => (await storage.listTaskEvents(id, { perPage: 100 })).events;

describe('the lifecycle routes move a task only from the status they read', () => {
    it('pause of a task its agent completed meanwhile answers 409 and the task stays done', async () => {
        const t = await task('active');
        await readsStale(t, { status: 'done' });
        const r = await call('POST', `/v1/agents/worker/tasks/${t.id}/pause`, owner);
        expect(r.status).toBe(409);
        expect(r.body.error.code).toBe('INVALID_STATE');
        expect(await statusOf(t.id)).toBe('done');
        expect((await eventsOf(t.id)).filter(e => e.message === 'Task paused by owner')).toHaveLength(0);
    });

    it('queue of a draft the owner declined meanwhile answers 409 and the task stays declined', async () => {
        const t = await task('draft');
        await readsStale(t, { status: 'declined' });
        const r = await call('POST', `/v1/agents/worker/tasks/${t.id}/queue`, owner);
        expect(r.status).toBe(409);
        expect(await statusOf(t.id)).toBe('declined');
    });

    it('request-changes on a plan the owner started meanwhile answers 409 and the task keeps running', async () => {
        const t = await task('queued', { todos: [todo('a', 1)] as never });
        await readsStale(t, { status: 'active' });
        const r = await call('POST', `/v1/agents/worker/tasks/${t.id}/request-changes`, owner, { message: 'Shorter, please.' });
        expect(r.status).toBe(409);
        const after = await storage.getAgentTask(t.id);
        expect(after?.status).toBe('active');
        expect(after?.todos[0].status).toBe('pending');
    });

    it('the owner\'s PATCH of a task that started meanwhile answers 409 and changes nothing', async () => {
        const t = await task('queued');
        await readsStale(t, { status: 'active' });
        const r = await call('PATCH', `/v1/agents/worker/tasks/${t.id}`, owner, { title: 'Renamed' });
        expect(r.status).toBe(409);
        expect((await storage.getAgentTask(t.id))?.title).toBe('Weekly report');
    });

    it('usage: the owner pauses a running task', async () => {
        const t = await task('active');
        const r = await call('POST', `/v1/agents/worker/tasks/${t.id}/pause`, owner);
        expect(r.status).toBe(200);
        expect(await statusOf(t.id)).toBe('paused');
    });
});

describe('an agent\'s PATCH of a running plan keeps the plan rules', () => {
    it('keeps the steps already done, with their times, and writes a plan event', async () => {
        const doneAt = '2026-12-16T08:00:00.000Z';
        const t = await task('active', { todos: [todo('a', 1, 'done', { completedAt: doneAt }), todo('b', 2)] as never });
        const r = await call('PATCH', `/v1/agents/worker/tasks/${t.id}`, agent, { todos: [todo('c', 3)] });
        expect(r.status).toBe(200);
        const after = await storage.getAgentTask(t.id);
        const a = after?.todos.find(x => x.id === 'a');
        expect(a?.status).toBe('done');
        expect(a?.completedAt).toBe(doneAt);
        expect(after?.todos.some(x => x.id === 'c')).toBe(true);
        expect((await eventsOf(t.id)).some(e => e.type === 'progress' && /plan/i.test(e.message))).toBe(true);
    });

    it('a plan that declares it will spend sends a task the node started on its own back to wait for the owner', async () => {
        const t = await task('active');
        await storage.appendTaskEvent({ id: `ev-${t.id}`, taskId: t.id, type: 'started', ...autoStartEvent({ source: 'mode' }), timestamp: new Date().toISOString() });
        const r = await call('PATCH', `/v1/agents/worker/tasks/${t.id}`, agent, { todos: [todo('pay', 1, 'pending', { effects: ['spend'] })] });
        expect(r.status).toBe(200);
        expect(await statusOf(t.id)).toBe('queued');
        expect((await eventsOf(t.id)).some(e => e.type === 'message' && /owner's OK/.test(e.message))).toBe(true);
    });

    it('a todo tick that lands between the PATCH\'s read and its write is kept', async () => {
        const t = await task('active', { todos: [todo('a', 1), todo('b', 2)] as never });
        const realIf = storage.updateAgentTaskIf.bind(storage);
        let ticked = false;
        vi.spyOn(storage, 'updateAgentTaskIf').mockImplementation(async (id, when, updates) => {
            if (id === t.id && !ticked) {
                ticked = true;   // the agent's own tick of b, from another request, at this moment
                const cur = (await storage.getAgentTask(id))!;
                await storage.updateAgentTask(id, {
                    todos: cur.todos.map(x => x.id === 'b' ? { ...x, status: 'done', completedAt: '2026-12-16T10:00:00.000Z' } : x),
                    updatedAt: new Date(Date.now() + 5).toISOString(),
                });
            }
            return realIf(id, when, updates);
        });
        const r = await call('PATCH', `/v1/agents/worker/tasks/${t.id}`, agent, { todos: [todo('a', 1), todo('b', 2), todo('c', 3)] });
        expect(r.status).toBe(200);
        const after = await storage.getAgentTask(t.id);
        expect(after?.todos.find(x => x.id === 'b')?.status).toBe('done');
        expect(after?.todos.some(x => x.id === 'c')).toBe(true);
    });

    it('usage: the agent marks a step done through PATCH, sending the whole plan', async () => {
        const t = await task('active', { todos: [todo('a', 1), todo('b', 2)] as never });
        const r = await call('PATCH', `/v1/agents/worker/tasks/${t.id}`, agent,
            { todos: [todo('a', 1, 'done', { completed_at: '2026-12-16T09:00:00.000Z' }), todo('b', 2)] });
        expect(r.status).toBe(200);
        const after = await storage.getAgentTask(t.id);
        expect(after?.status).toBe('active');
        expect(after?.todos.map(x => x.status)).toEqual(['done', 'pending']);
    });
});
