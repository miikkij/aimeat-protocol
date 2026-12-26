/**
 * @file test/unit/goals-end-tasks-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A goal change ends only the tasks of the works it removes (goals-ops.ts patchOp, goals-work.ts
 *   endTasks). Real SQLite store, the interleaving forced by a storage wrapper: the owner removes agent
 *   bob from a goal; between patchOp's first read and its write, bob gives his work back and carol, who
 *   stays on the goal, takes it. The change must not end carol's task.
 * @usage cd aimeat && pnpm exec vitest run test/unit/goals-end-tasks-race.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-12 -- Initial (change-prover run, session cc-jouni-aot-review).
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
import { createGoalRecord, readGoal, updateGoal, type GoalAccess } from '../../src/services/goals/goals-store.js';
import { patchOp } from '../../src/services/goals/goals-ops.js';
import { goalKey } from '../../src/services/goals/goals-types.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const SQLITE_PATH = `./test/.goalrace-${process.pid}.db`;
const NODE = 'aimeat-goal-race';
const OWNER = 'goalracer';
const GHII = `${OWNER}@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
let seq = 0;

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    config = { nodeId: NODE, baseUrl: 'http://localhost' } as AimeatConfig;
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

async function task(agent: string, status: string): Promise<string> {
    const id = `task-${process.pid}-${++seq}`;
    const now = new Date().toISOString();
    await storage.createAgentTask({ id, agentGaii: `${agent}#${OWNER}@${NODE}`, ownerGaii: GHII, title: 'Report', description: 'test',
        scope: [], rules: [], verification: { userExpects: 'a report', technicalChecks: [] }, todos: [], status,
        createdAt: now, updatedAt: now } as never);
    return id;
}

describe('a goal change under a concurrent claim', () => {
    it('removing bob from a goal does not end carol\'s task on a work she took after bob gave it back', async () => {
        const goal = buildGoal(person, { statement: 'Report.', works: [{ title: 'Write the report' }], agents: ['bob', 'carol'] } as never);
        const bobTask = await task('bob', 'active');
        const now = new Date().toISOString();
        goal.works[0] = { ...goal.works[0], status: 'claimed', claimedBy: 'bob', claimedAt: now, taskId: bobTask } as never;
        await createGoalRecord({ storage, config }, GHII, goal);
        const carolTask = await task('carol', 'active');

        let once = false;
        const raced = new Proxy(storage, {
            get(target, prop, recv) {
                if (prop === 'getMemory') {
                    return async (owner: string, key: string) => {
                        const read = await target.getMemory(owner, key);
                        if (!once && key === goalKey(goal.id)) {
                            once = true;
                            // patchOp's first read is done. Now bob gives the work back and carol takes it.
                            await updateGoal({ storage: target, config }, GHII, goal.id, cur => ({
                                ...cur, works: cur.works.map(w => ({ ...w, status: 'claimed' as const, claimedBy: 'carol', claimedAt: new Date().toISOString(), taskId: carolTask })),
                            }));
                        }
                        return read;
                    };
                }
                const v = Reflect.get(target, prop, recv);
                return typeof v === 'function' ? v.bind(target) : v;
            },
        });
        await patchOp({ storage: raced, config }, ownerCaller, goal.id, { agents: ['carol'] });
        const after = await readGoal({ storage, config }, GHII, goal.id);
        expect(after?.participants.agents).toEqual(['carol']);
        expect(await storage.getAgentTask(carolTask).then(t => t?.status)).toBe('active');
    });
});
