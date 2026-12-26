/**
 * @file test/unit/goals-work-moves.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a goal does to the tasks and records around a work that moves, a proposal that is
 *   declined and a goal that is removed (security review portion 71). With the real SQLite store:
 *   - a work rerouted, or given back by the owner or the coordinator, ends the holding agent's task
 *     (F-87c1fe357c, F-fc3d2ceb32); the agent that gives back its own work keeps its task;
 *   - a decline that meets an approve does not remove the approved goal (F-948fe4d915);
 *   - removing or declining a goal removes its model results, its jobs' records and its place in the
 *     parent's subgoals, and a job that finishes after the removal leaves no record (F-1349dee65f);
 *   - a work taken before UTC midnight and finished after it counts what it cost on both days
 *     (F-5d9615c533).
 * @usage cd aimeat && pnpm exec vitest run test/unit/goals-work-moves.test.ts
 * @version-history
 *   2026-12-26 -- Initial (security review portion 71).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { buildGoal } from '../../src/services/goals/internal/goals-create.js';
import { createGoalRecord, readGoal, updateGoal, type GoalAccess } from '../../src/services/goals/goals-store.js';
import { goalActionOp, workOp } from '../../src/services/goals/goals-ops.js';
import { claimWork, settleFromTask } from '../../src/services/goals/internal/goals-work.js';
import { GOALS_APP_ID, settleModelJob } from '../../src/services/goals/internal/goals-model.js';
import { resultsKey, runKey } from '../../src/services/goals/goals-types.js';
import { updateRecord } from '../../src/services/record-cas.js';
import { agentSessionCaller, callerFromAuth } from '../../src/services/caller-context.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const SQLITE_PATH = `./test/.goalmoves-${process.pid}.db`;
const NODE = 'aimeat-goal-moves';
const OWNER = 'erin';
const GHII = `${OWNER}@${NODE}`;
const BOB = `bob#${OWNER}@${NODE}`;
const CAROL = `carol#${OWNER}@${NODE}`;
const DAVE = `dave#${OWNER}@${NODE}`;
const BASE = ['task:write', 'task:read', 'memory:read', 'memory:write'];
let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };
let seq = 0;

async function agent(gaii: string): Promise<void> {
    await storage.createAgent({
        name: gaii.split('#')[0]!, owner: OWNER, gaii, capabilities: [], publicKey: 'pk', trustScore: 0, morselBalance: 0,
        createdAt: '2026-12-26T00:00:00.000Z', lastSeen: '2026-12-26T00:00:00.000Z', defaultScopes: BASE,
    } as never);
}

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    for (const a of [BOB, CAROL, DAVE]) await agent(a);
    deps = { storage, config: { nodeId: NODE, baseUrl: 'http://localhost' } as AimeatConfig };
}, 60_000);

afterAll(async () => {
    setThisNodeId(null);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const person: GoalAccess = { ownerGhii: GHII, ownerName: OWNER, person: true, agent: null, who: 'owner' };
const asAgent = (gaii: string): GoalAccess => ({ ownerGhii: GHII, ownerName: OWNER, person: false, agent: gaii.split('#')[0]!, who: gaii });
const ownerCaller = () => callerFromAuth({ sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] }, NODE, storage);
const agentCaller = (gaii: string) => agentSessionCaller(gaii, OWNER, BASE, NODE, storage);
const statusOf = async (id: string) => (await storage.getAgentTask(id))?.status;
const put = (key: string, value: unknown) => updateRecord(storage, GHII, key, v => v, () => value, { tag: 'test', visibility: 'owner' });

async function task(gaii: string, status = 'active'): Promise<string> {
    const id = `task-${process.pid}-${++seq}`;
    const now = new Date().toISOString();
    await storage.createAgentTask({ id, agentGaii: gaii, ownerGaii: GHII, title: 'Write the report', description: 'test',
        scope: [], rules: [], verification: { userExpects: 'a report', technicalChecks: [] }, todos: [], status,
        createdAt: now, updatedAt: now } as never);
    return id;
}

/** The owner's goal coordinated by carol, with one work bob took and his live task. */
async function takenByBob(taskStatus = 'active'): Promise<{ id: string; workId: string; taskId: string }> {
    const goal = buildGoal(person, { statement: 'Write the report.', mode: 'coordinator', coordinator: 'carol', works: [{ title: 'Write the report' }] } as never);
    const taskId = await task(BOB, taskStatus);
    goal.works[0] = { ...goal.works[0], status: 'claimed', claimedBy: 'bob', claimedAt: new Date().toISOString(), taskId } as never;
    await createGoalRecord(deps, GHII, goal);
    return { id: goal.id, workId: goal.works[0]!.id, taskId };
}

describe('a work moved away from its agent ends that agent\'s task', () => {
    it('a reroute ends the task of the agent that held the work', async () => {
        const g = await takenByBob();
        await workOp(deps, ownerCaller(), 'reroute', { goal_id: g.id, work_id: g.workId, agent: 'dave' });
        const w = (await readGoal(deps, GHII, g.id))!.works[0]!;
        expect(w.agent).toBe('dave');
        expect(w.taskId === g.taskId).toBe(false);
        expect(await statusOf(g.taskId)).toBe('failed');
    });

    it.each([['the owner', () => ownerCaller()], ['the coordinator', () => agentCaller(CAROL)]])('%s giving back the work ends the holder\'s task', async (_who, caller) => {
        const g = await takenByBob();
        await workOp(deps, caller(), 'release', { goal_id: g.id, work_id: g.workId, reason: 'bob is away' });
        expect((await readGoal(deps, GHII, g.id))!.works[0]!.status === 'claimed').toBe(false);
        expect(await statusOf(g.taskId)).toBe('failed');
    });

    it('usage: the agent that gives back its own work keeps its task, and a finished task keeps its result', async () => {
        const g = await takenByBob();
        await workOp(deps, agentCaller(BOB), 'release', { goal_id: g.id, work_id: g.workId, reason: 'I cannot do it' });
        expect(await statusOf(g.taskId)).toBe('active');
        const d = await takenByBob('done');
        await workOp(deps, ownerCaller(), 'reroute', { goal_id: d.id, work_id: d.workId, agent: 'dave' });
        expect(await statusOf(d.taskId)).toBe('done');
    });
});

describe('a decline and a removal', () => {
    async function proposedByBob(): Promise<string> {
        const goal = buildGoal(asAgent(BOB), { statement: 'Plan the launch.', propose: true, works: [{ title: 'Plan' }] } as never);
        await createGoalRecord(deps, GHII, goal);
        return goal.id;
    }

    it('a decline that meets an approve leaves the approved goal in place', async () => {
        const id = await proposedByBob();
        // The owner approves in the instant between the decline's read and its delete.
        let raced = false;
        const approve = async () => {
            if (raced) return;
            raced = true;
            await updateGoal(deps, GHII, id, cur => ({ ...cur, status: 'active', approvedAt: new Date().toISOString() }));
        };
        for (const m of ['deleteMemory', 'deleteMemoryIfVersion'] as const) {
            const real = (storage[m] as (...a: unknown[]) => Promise<boolean>).bind(storage);
            vi.spyOn(storage, m).mockImplementation((async (...a: unknown[]) => { await approve(); return real(...a); }) as never);
        }
        await expect(goalActionOp(deps, agentCaller(BOB), id, 'decline')).rejects.toMatchObject({ status: 409 });
        vi.restoreAllMocks();
        expect((await readGoal(deps, GHII, id))?.status).toBe('active');
    });

    it('usage: a decline alone removes the proposal', async () => {
        const id = await proposedByBob();
        await expect(goalActionOp(deps, agentCaller(BOB), id, 'decline')).resolves.toEqual({ deleted: id });
        expect(await readGoal(deps, GHII, id)).toBeNull();
    });

    it('removing a goal removes its results, its job records and its place in the parent', async () => {
        const parent = buildGoal(person, { statement: 'The quarter.', works: [{ title: 'Plan' }] } as never);
        await createGoalRecord(deps, GHII, parent);
        const goal = buildGoal(person, { statement: 'Summaries.', parent_goal_id: parent.id, works: [{ title: 'Summary', runner: 'model' }] } as never);
        await createGoalRecord(deps, GHII, { ...goal, status: 'stopped', settledAt: new Date().toISOString() });
        await updateGoal(deps, GHII, parent.id, cur => ({ ...cur, subgoals: [goal.id] }));
        await put(resultsKey(goal.id), { type: 'aimeat.goal-results', goal: goal.id, results: [{ work: 'w-1', title: 'Summary', answer: 'private text', at: new Date().toISOString() }] });
        await put(runKey(goal.id, goal.works[0]!.id), 'an answer of a job that finished late');
        await expect(goalActionOp(deps, ownerCaller(), goal.id, 'delete')).resolves.toEqual({ deleted: goal.id });
        expect(await readGoal(deps, GHII, goal.id)).toBeNull();
        expect(await storage.getMemory(GHII, resultsKey(goal.id))).toBeNull();
        expect(await storage.getMemory(GHII, runKey(goal.id, goal.works[0]!.id))).toBeNull();
        expect((await readGoal(deps, GHII, parent.id))!.subgoals).toEqual([]);
        // A job of the removed goal that finishes now leaves no record either.
        const late = runKey(goal.id, 'w-late');
        await put(late, 'late answer');
        expect(await settleModelJob(deps, { id: 'job-late', app_id: GOALS_APP_ID, owner: GHII, result_key: late, state: 'done' } as never)).toBeNull();
        expect(await storage.getMemory(GHII, late)).toBeNull();
    });

    it('declining a proposal removes its results too', async () => {
        const id = await proposedByBob();
        await put(resultsKey(id), { type: 'aimeat.goal-results', goal: id, results: [] });
        await goalActionOp(deps, ownerCaller(), id, 'decline');
        expect(await storage.getMemory(GHII, resultsKey(id))).toBeNull();
    });

    it('usage: a goal still running is not removed', async () => {
        const g = await takenByBob();
        await expect(goalActionOp(deps, ownerCaller(), g.id, 'delete')).rejects.toMatchObject({ status: 409 });
        expect((await readGoal(deps, GHII, g.id))?.status).toBe('active');
    });
});

describe('what a work cost', () => {
    const usageKey = (day: string) => `ai-usage.${GHII}.${day}`;
    const usage = (day: string, cost: number) => put(usageKey(day), { date: day, total_cost_usd: cost, total_calls: 1, total_tokens: 1, per_app: {}, per_agent: { dave: { cost_usd: cost, calls: 1, tokens: 1 } }, updated_at: `${day}T00:00:00.000Z` });

    async function daveTakes(at: string): Promise<{ id: string; workId: string; taskId: string }> {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(at));
        const goal = buildGoal(person, { statement: 'Translate.', agents: ['dave'], any_agent: false, works: [{ title: 'Translate', agent: 'dave' }] } as never);
        // The goal is made idle, so nothing else takes the work before dave does.
        await createGoalRecord(deps, GHII, goal);
        const out = await claimWork(deps, GHII, OWNER, goal.id, goal.works[0]!.id, 'dave', DAVE);
        return { id: goal.id, workId: goal.works[0]!.id, taskId: out.taskId };
    }

    it('a work taken before UTC midnight and finished after it counts the spend of both days', async () => {
        await usage('2026-11-20', 1);
        const g = await daveTakes('2026-11-20T23:50:00.000Z');
        await usage('2026-11-20', 1.5);
        vi.setSystemTime(new Date('2026-11-21T00:10:00.000Z'));
        await usage('2026-11-21', 0.25);
        await settleFromTask(deps, (await storage.getAgentTask(g.taskId))!, 'done', 'Translated.');
        const after = (await readGoal(deps, GHII, g.id))!;
        expect(after.spent.usd).toBe(0.75);
        expect(after.works[0]!.costUsd).toBe(0.75);
    });

    it('usage: a work done within one day counts that day\'s spend', async () => {
        await usage('2026-11-22', 2);
        const g = await daveTakes('2026-11-22T10:00:00.000Z');
        vi.setSystemTime(new Date('2026-11-22T10:30:00.000Z'));
        await usage('2026-11-22', 2.4);
        await settleFromTask(deps, (await storage.getAgentTask(g.taskId))!, 'done', 'Translated.');
        expect((await readGoal(deps, GHII, g.id))!.spent.usd).toBe(0.4);
    });
});
