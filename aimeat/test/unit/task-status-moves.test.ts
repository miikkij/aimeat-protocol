/**
 * @file test/unit/task-status-moves.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A classic task's status moves only from the status its writer read (security review
 *   portion 19, F-71e42000c5, F-2549d462f9, coherence C3). With the real SQLite store, each writer is
 *   handed the copy it read while another writer changed the stored task in between: completion,
 *   failure, decline, a plan proposal, an event, a todo tick, the stall detector, a start, the release
 *   on an agent's start. Before, each wrote over the change (a paused task ended done, a done task went
 *   back to active or stalled, two completions both ran the completion's events). The usage cases: a
 *   single completion, plan, event, todo tick, start and stall move the task as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/task-status-moves.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 19, FY2).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentTaskRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { completeTask, failTask, declineTask } from '../../src/services/agent/task-fanout.js';
import { applyProposedPlan, recordTaskEvent, setTodoStatus } from '../../src/services/agent/task-write.js';
import { detectStalledTasks } from '../../src/services/task/stall-detector.js';
import { startWaitingTask } from '../../src/services/task/start-op.js';
import { releaseWaitingTasks } from '../../src/services/agent/stop.js';

const NODE = 'aimeat-moves';
const OWNER = `alice@${NODE}`;
const AGENT = `worker#alice@${NODE}`;
let s: Storage;
let deps: { storage: Storage; config: AimeatConfig };
let seq = 0;

beforeEach(async () => {
    s = new SqliteStorage(':memory:') as unknown as Storage;
    deps = { storage: s, config: { nodeId: NODE, baseUrl: 'http://localhost', taskStallThresholdMinutes: 30 } as AimeatConfig };
    const now = new Date().toISOString();
    await s.createAgent({ name: 'worker', owner: 'alice', gaii: AGENT, publicKey: 'pk', trustScore: 50, morselBalance: 0,
        capabilities: [], createdAt: now, lastSeen: now, defaultScopes: ['memory:read', 'memory:write'], mode: 'task-runner' } as never);
});

async function task(status: AgentTaskRecord['status'], extra: Partial<AgentTaskRecord> = {}): Promise<AgentTaskRecord> {
    const now = new Date().toISOString();
    const rec = {
        id: `t-${++seq}`, agentGaii: AGENT, ownerGaii: OWNER, createdBy: OWNER, title: 'Weekly report', description: 'test',
        scope: [], rules: [], verification: { userExpects: 'a report', technicalChecks: [] }, todos: [], status,
        createdAt: now, updatedAt: now, lastEventAt: now, ...extra,
    } as AgentTaskRecord;
    await s.createAgentTask(rec);
    return (await s.getAgentTask(rec.id))!;
}

const statusOf = async (id: string) => (await s.getAgentTask(id))?.status;
const eventsOf = async (id: string, type: string) => (await s.listTaskEvents(id, { perPage: 100 })).events.filter(e => e.type === type);
/** Another writer changes the stored task after the copy was read. */
const meanwhile = (id: string, updates: Partial<AgentTaskRecord>) => s.updateAgentTask(id, { ...updates, updatedAt: new Date(Date.now() + 5).toISOString() });
const todo = (id: string, status: 'pending' | 'done' = 'pending') => ({ id, order: 1, title: `Step ${id}`, description: '', environment: 'agent' as const, verification: '', status });

describe('completion, failure and decline move the task only from the status they read', () => {
    it('two completions at the same moment: one completes, the other answers 409 and writes no second completed event', async () => {
        const t = await task('active');
        const [a, b] = await Promise.all([
            completeTask(deps, { ...t }, { message: 'first', pipeline: 'rest.task_complete' }, AGENT),
            completeTask(deps, { ...t }, { message: 'second', pipeline: 'rest.task_complete' }, AGENT),
        ]);
        expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
        const lost = (a.ok ? b : a) as { ok: false; status: number; code: string };
        expect(lost.status).toBe(409);
        expect(lost.code).toBe('INVALID_STATE');
        expect(await eventsOf(t.id, 'completed')).toHaveLength(1);
        expect(await statusOf(t.id)).toBe('done');
    });

    it('a completion from a copy read before the owner paused the task leaves it paused', async () => {
        const t = await task('active');
        await meanwhile(t.id, { status: 'paused' });
        const out = await completeTask(deps, t, { message: 'done', pipeline: 'rest.task_complete' }, AGENT);
        expect(out.ok).toBe(false);
        expect((out as { status: number }).status).toBe(409);
        expect(await statusOf(t.id)).toBe('paused');
        expect(await eventsOf(t.id, 'completed')).toHaveLength(0);
    });

    it('a failure and a decline from a copy read before the task was completed leave it done', async () => {
        const t = await task('active');
        await meanwhile(t.id, { status: 'done' });
        const failed = await failTask(deps, t, 'broke', AGENT);
        const declined = await declineTask(deps, t, 'not mine', AGENT);
        expect([failed.ok, declined.ok]).toEqual([false, false]);
        expect((failed as { status: number }).status).toBe(409);
        expect((declined as { status: number }).status).toBe(409);
        expect(await statusOf(t.id)).toBe('done');
        expect(await eventsOf(t.id, 'failed')).toHaveLength(0);
        expect(await eventsOf(t.id, 'declined')).toHaveLength(0);
    });

    it('usage: one completion, one failure and one decline each move their task and write their event', async () => {
        const a = await task('active');
        const b = await task('stalled');
        const c = await task('queued');
        expect((await completeTask(deps, a, { message: 'ok', pipeline: 'rest.task_complete' }, AGENT)).ok).toBe(true);
        expect((await failTask(deps, b, 'broke', AGENT)).ok).toBe(true);
        expect((await declineTask(deps, c, 'not mine', AGENT)).ok).toBe(true);
        expect([await statusOf(a.id), await statusOf(b.id), await statusOf(c.id)]).toEqual(['done', 'failed', 'declined']);
        expect(await eventsOf(a.id, 'completed')).toHaveLength(1);
        expect(await eventsOf(b.id, 'failed')).toHaveLength(1);
        expect(await eventsOf(c.id, 'declined')).toHaveLength(1);
    });
});

describe('a plan, an event and a todo tick write over no change they did not read', () => {
    it('a plan proposed from a copy read before the owner paused the task leaves it paused', async () => {
        const t = await task('active');
        await meanwhile(t.id, { status: 'paused' });
        const out = await applyProposedPlan(deps, t, [{ title: 'Read the data' }], AGENT);
        expect(out.ok).toBe(false);
        expect((out as { status: number }).status).toBe(409);
        const after = await s.getAgentTask(t.id);
        expect(after?.status).toBe('paused');
        expect(after?.todos).toEqual([]);
    });

    it('an event from a stalled copy of a task that was completed meanwhile does not bring it back', async () => {
        const t = await task('stalled');
        await meanwhile(t.id, { status: 'done' });
        const out = await recordTaskEvent(deps, t, { type: 'progress', message: 'still here' }, AGENT);
        expect(out.ok).toBe(false);
        expect((out as { status: number }).status).toBe(409);
        expect(await statusOf(t.id)).toBe('done');
        expect(await eventsOf(t.id, 'progress')).toHaveLength(0);
    });

    it('two todo ticks at the same moment both hold', async () => {
        const t = await task('active', { todos: [todo('a'), { ...todo('b'), order: 2 }] });
        const [x, y] = await Promise.all([
            setTodoStatus(deps, { ...t }, 'a', { status: 'done' }, AGENT),
            setTodoStatus(deps, { ...t }, 'b', { status: 'done' }, AGENT),
        ]);
        expect([x.ok, y.ok]).toEqual([true, true]);
        const after = await s.getAgentTask(t.id);
        expect(after?.todos.map(td => td.status)).toEqual(['done', 'done']);
    });

    it('two events with telemetry at the same moment are both counted', async () => {
        const t = await task('active');
        const tel = { type: 'progress', message: 'step', details: { telemetry: { ai_calls: 1, tokens_in: 10 } } };
        const [x, y] = await Promise.all([recordTaskEvent(deps, { ...t }, tel, AGENT), recordTaskEvent(deps, { ...t }, tel, AGENT)]);
        expect([x.ok, y.ok]).toEqual([true, true]);
        const after = await s.getAgentTask(t.id);
        expect(after?.telemetry?.aiCalls).toBe(2);
        expect(after?.telemetry?.tokensIn).toBe(20);
    });

    it('usage: a plan, an event and a todo tick each land', async () => {
        const t = await task('queued');
        const plan = await applyProposedPlan(deps, t, [{ title: 'Read the data' }], AGENT);
        expect(plan.ok).toBe(true);
        const active = (await s.getAgentTask(t.id))!;
        expect(active.status).toBe('active');   // the task-runner's plan starts the task
        expect((await recordTaskEvent(deps, active, { type: 'progress', message: 'half way' }, AGENT)).ok).toBe(true);
        const tick = await setTodoStatus(deps, (await s.getAgentTask(t.id))!, active.todos[0].id, { status: 'done' }, AGENT);
        expect(tick.ok).toBe(true);
        expect((await s.getAgentTask(t.id))?.todos[0].status).toBe('done');
        expect(await eventsOf(t.id, 'progress')).toHaveLength(2);   // the plan's and the agent's
    });
});

describe('the node\'s own moves: the stall detector, a start and the release on an agent\'s start', () => {
    it('a task completed between the stall detector\'s read and its write stays done and gets no stalled event', async () => {
        const old = new Date(Date.now() - 3 * 3600_000).toISOString();
        const t = await task('active', { lastEventAt: old, updatedAt: old });
        const find = s.findStalledTasks.bind(s);
        vi.spyOn(s, 'findStalledTasks').mockImplementation(async (m: number) => {
            const out = await find(m);
            await meanwhile(t.id, { status: 'done', completedAt: new Date().toISOString() });
            return out;
        });
        await detectStalledTasks(s, deps.config);
        expect(await statusOf(t.id)).toBe('done');
        expect((await eventsOf(t.id, 'failed')).filter(e => e.message.startsWith('Task stalled'))).toHaveLength(0);
    });

    it('usage: a quiet active task is marked stalled', async () => {
        const old = new Date(Date.now() - 3 * 3600_000).toISOString();
        const t = await task('active', { lastEventAt: old, updatedAt: old });
        expect(await detectStalledTasks(s, deps.config)).toBe(1);
        expect(await statusOf(t.id)).toBe('stalled');
    });

    it('two starts of one waiting task at the same moment: one starts it, the other answers 409', async () => {
        const t = await task('queued');
        const owner = { ownerInPerson: true, app: false, principal: OWNER, scopes: [] };
        const [a, b] = await Promise.all([
            startWaitingTask(deps, owner, 'alice', t.id),
            startWaitingTask(deps, owner, 'alice', t.id),
        ]);
        expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
        expect(((a.ok ? b : a) as { status: number }).status).toBe(409);
        expect(await eventsOf(t.id, 'started')).toHaveLength(1);
        expect(await statusOf(t.id)).toBe('active');
    });

    it('the release on an agent\'s start leaves a task the owner deleted or ended meanwhile as it is', async () => {
        const t = await task('queued');
        const list = s.listAgentTasks.bind(s);
        vi.spyOn(s, 'listAgentTasks').mockImplementation(async (g, o) => {
            const out = await list(g, o);
            await meanwhile(t.id, { status: 'declined' });
            return out;
        });
        const agent = (await s.getAgent(AGENT))!;
        const started = await releaseWaitingTasks({ storage: s, config: deps.config } as never, agent);
        expect(started).toHaveLength(0);
        expect(await statusOf(t.id)).toBe('declined');
        expect(await eventsOf(t.id, 'started')).toHaveLength(0);
    });

    it('usage: the release starts a waiting task of a task-runner', async () => {
        const t = await task('queued');
        const started = await releaseWaitingTasks({ storage: s, config: deps.config } as never, (await s.getAgent(AGENT))!);
        expect(started.map(x => x.id)).toEqual([t.id]);
        expect(await statusOf(t.id)).toBe('active');
    });
});
