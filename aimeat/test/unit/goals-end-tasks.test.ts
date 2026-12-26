/**
 * @file test/unit/goals-end-tasks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A goal that ends ends the tasks it still holds open (goals-work.ts endTasks). With the
 *   real SQLite store: a goal past its end date, a stopped goal and a goal marked done each cancel the
 *   taken work and mark its task and the coordinator's wake task failed, so a runtime's ended-status
 *   check skips them and a re-run does not do the work again. Before, the work stayed taken and its
 *   task active after the goal ended, and a runtime that woke the agent ran it again (an organisation
 *   node's report, 2026-12-12: one status-report task given 76 times, 22 of them after expiry).
 *   The usage cases: a pause keeps the taken work and its task, and a task that already finished
 *   keeps its result.
 * @usage cd aimeat && pnpm exec vitest run test/unit/goals-end-tasks.test.ts
 * @version-history
 *   v1.1.0 -- 2026-12-12 -- A task its agent completes at the moment the goal ends keeps its result
 *     (wish-tavoitteen-teht-v-n-p-tt-minen-ei-kumoa-juuri-valmistunutta-).
 *   v1.0.0 -- 2026-12-12 -- Initial (wish-tavoitteen-vanheneminen-pys-ytys-ja-valmistuminen-p-tt-v-t-o).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { buildGoal } from '../../src/services/goals/internal/goals-create.js';
import { createGoalRecord, readGoal, type GoalAccess } from '../../src/services/goals/goals-store.js';
import { sweepOne } from '../../src/services/goals/goals-sweep.js';
import { goalActionOp } from '../../src/services/goals/goals-ops.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const SQLITE_PATH = `./test/.goalend-${process.pid}.db`;
const NODE = 'aimeat-goal-end';
const OWNER = 'goalender';
const GHII = `${OWNER}@${NODE}`;
const AGENT = `worker#${OWNER}@${NODE}`;
let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };
let seq = 0;

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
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

const person: GoalAccess = { ownerGhii: GHII, ownerName: OWNER, person: true, agent: null, who: 'owner' };
const ownerCaller = { visitor: false, anonymous: false, kind: 'owner', has: () => true, principal: GHII, owner: OWNER, ownerGhii: GHII, inPerson: true } as never;

async function task(status: string): Promise<string> {
    const id = `task-${process.pid}-${++seq}`;
    const now = new Date().toISOString();
    await storage.createAgentTask({ id, agentGaii: AGENT, ownerGaii: GHII, title: 'Status report', description: 'test',
        scope: [], rules: [], verification: { userExpects: 'a report', technicalChecks: [] }, todos: [], status,
        createdAt: now, updatedAt: now } as never);
    return id;
}

/** A goal with one work the agent took, its task in `workStatus`, and a live coordinator wake task. */
async function goalWithTakenWork(opts: { endsAt?: string; workStatus?: string } = {}) {
    const goal = buildGoal(person, { statement: 'Report the status.', works: [{ title: 'Write the status report' }], ...(opts.endsAt ? { ends_at: opts.endsAt } : {}) } as never);
    const workTask = await task(opts.workStatus ?? 'active');
    const wakeTask = await task('queued');
    goal.works[0] = { ...goal.works[0], status: 'claimed', claimedBy: 'worker', claimedAt: new Date().toISOString(), taskId: workTask } as never;
    goal.wake = { at: new Date().toISOString(), taskId: wakeTask };
    await createGoalRecord(deps, GHII, goal);
    return { id: goal.id, workTask, wakeTask };
}

const statusOf = async (id: string) => (await storage.getAgentTask(id))?.status;

describe('a goal that ends ends its open tasks', () => {
    it('a goal past its end date cancels the taken work and ends its task and the wake task', async () => {
        const g = await goalWithTakenWork({ endsAt: '2026-01-01T00:00:00.000Z' });
        await sweepOne(deps, GHII, (await readGoal(deps, GHII, g.id))!);
        const after = await readGoal(deps, GHII, g.id);
        expect(after?.status).toBe('expired');
        expect(after?.works[0].status).toBe('cancelled');
        expect(await statusOf(g.workTask)).toBe('failed');
        expect(await statusOf(g.wakeTask)).toBe('failed');
    });

    it('a stopped goal cancels the taken work and ends its task and the wake task', async () => {
        const g = await goalWithTakenWork();
        await goalActionOp(deps, ownerCaller, g.id, 'stop');
        expect((await readGoal(deps, GHII, g.id))?.works[0].status).toBe('cancelled');
        expect(await statusOf(g.workTask)).toBe('failed');
        expect(await statusOf(g.wakeTask)).toBe('failed');
    });

    it('a goal marked done cancels the taken work and ends its task and the wake task', async () => {
        const g = await goalWithTakenWork();
        await goalActionOp(deps, ownerCaller, g.id, 'done');
        expect((await readGoal(deps, GHII, g.id))?.works[0].status).toBe('cancelled');
        expect(await statusOf(g.workTask)).toBe('failed');
        expect(await statusOf(g.wakeTask)).toBe('failed');
    });

    it('usage: a pause keeps the taken work and its task', async () => {
        const g = await goalWithTakenWork();
        await goalActionOp(deps, ownerCaller, g.id, 'pause');
        expect((await readGoal(deps, GHII, g.id))?.works[0].status).toBe('claimed');
        expect(await statusOf(g.workTask)).toBe('active');
    });

    it('usage: a task that already finished keeps its result when the goal ends', async () => {
        const g = await goalWithTakenWork({ workStatus: 'done' });
        await goalActionOp(deps, ownerCaller, g.id, 'stop');
        expect(await statusOf(g.workTask)).toBe('done');
    });

    it('a task its agent completes at the moment the goal ends keeps its result and gets no failed event', async () => {
        const g = await goalWithTakenWork();
        // The agent completes the task in the instant between the node's read of the task and its write.
        const complete = () => storage.updateAgentTask(g.workTask, { status: 'done', completedAt: new Date().toISOString() });
        const realGet = storage.getAgentTask.bind(storage);
        const realEnd = storage.endAgentTaskUnlessEnded.bind(storage);
        const getSpy = vi.spyOn(storage, 'getAgentTask').mockImplementation(async (id: string) => {
            const t = await realGet(id);
            if (id === g.workTask && t?.status === 'active') await complete();
            return t;
        });
        const endSpy = vi.spyOn(storage, 'endAgentTaskUnlessEnded').mockImplementation(async (id, status, at) => {
            if (id === g.workTask && (await realGet(id))?.status === 'active') await complete();
            return realEnd(id, status, at);
        });
        try {
            await goalActionOp(deps, ownerCaller, g.id, 'stop');
        } finally {
            getSpy.mockRestore();
            endSpy.mockRestore();
        }
        expect(await statusOf(g.workTask)).toBe('done');
        const { events } = await storage.listTaskEvents(g.workTask);
        expect(events.some(e => e.type === 'failed')).toBe(false);
    });
});
