/**
 * @file test/unit/goals-held-step-spend.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who asked for a model work stays known when the work waits at the goal's chain limit
 *   first, and when somebody changes only the time of the rounds (security review 2026-12, part H,
 *   finding H-4 and the goal rounds' author). With the real SQLite store and a recording AI job service:
 *   - a reaction, and a next work left by an agent, that ask for AIMEAT's model past the chain limit:
 *     the owner's yes to continue makes the work, and the work then waits for the answer about the
 *     owner's AI allowance when the agent that asked for it holds no ai:use;
 *   - the rounds: the works an agent wrote stay that agent's when the owner changes the time, and the
 *     works the owner wrote stay the owner's when the coordinator changes the time;
 *   - the uses kept: the owner's own held work runs after the yes, and so does that of an agent with ai:use.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/goals-held-step-spend.test.ts
 * @version-history
 *   2026-12-29 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { buildGoal } from '../../src/services/goals/internal/goals-create.js';
import { createGoalRecord, readGoal, updateGoal, type GoalAccess } from '../../src/services/goals/goals-store.js';
import { answerOp, patchOp, startRound, workOp } from '../../src/services/goals/goals-ops.js';
import { setActiveAiJobService, type AiJobService } from '../../src/services/ai-jobs/service.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { agentSessionCaller, callerFromAuth } from '../../src/services/caller-context.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'aimeat-goal-held';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const BOB = `bob#${OWNER}@${NODE}`;
const CAROL = `carol#${OWNER}@${NODE}`;
const BASE = ['task:write', 'task:read', 'memory:read', 'memory:write'];
const SCOPES: Record<string, string[]> = { [BOB]: BASE, [CAROL]: [...BASE, 'ai:use'] };

let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };
let started: unknown[];

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    deps = { storage, config: { nodeId: NODE, baseUrl: 'http://localhost' } as AimeatConfig };
    started = [];
    const at = '2026-12-26T00:00:00.000Z';
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    for (const [gaii, scopes] of Object.entries(SCOPES)) {
        await storage.createAgent({
            name: gaii.split('#')[0]!, owner: OWNER, gaii, capabilities: [], publicKey: 'pk', trustScore: 0, morselBalance: 0,
            createdAt: at, lastSeen: at, defaultScopes: scopes,
        } as never);
    }
    setActiveAiJobService({
        startJob: async (input: unknown) => { started.push(input); return { job_id: `job-${started.length}` }; },
    } as unknown as AiJobService);
});
afterEach(() => { setThisNodeId(null); (storage as unknown as SqliteStorage).close(); });

const person: GoalAccess = { ownerGhii: GHII, ownerName: OWNER, person: true, agent: null, who: 'owner' };
const ownerCaller = () => callerFromAuth({ sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] }, NODE, storage);
const agentCaller = (gaii: string) => agentSessionCaller(gaii, OWNER, SCOPES[gaii]!, NODE, storage);

/** The owner's goal whose chain may be one pass long, with a person's step that already stands at pass one. */
async function goalAtTheLimit(coordinator: string): Promise<{ id: string; stepId: string }> {
    const goal = buildGoal(person, {
        statement: 'Write the weekly summary.', mode: 'coordinator', coordinator, limits: { hops: 1 },
        works: [{ title: 'Tell what happened', kind: 'human', human_kind: 'answer' }],
    } as never);
    goal.works[0]!.hop = 1;
    await createGoalRecord(deps, GHII, goal);
    return { id: goal.id, stepId: goal.works[0]!.id };
}
const worksOf = async (id: string) => (await readGoal(deps, GHII, id))!.works;
const modelWorks = async (id: string) => (await worksOf(id)).filter(w => w.runner === 'model');
const reaction = (stepId: string) => ({ reactions: [{ when: { works: [stepId] }, then: { title: 'Summary', runner: 'model' } }] });

/** The owner's yes to the step that holds a work at the chain limit. */
async function letItContinue(id: string): Promise<void> {
    const step = (await worksOf(id)).find(w => w.held && w.status === 'open');
    expect(step, 'the work waits at the chain limit').toBeDefined();
    expect(started).toHaveLength(0);
    await answerOp(deps, ownerCaller(), id, step!.id, { approve: true });
}

describe('a model work that waited at the chain limit spends on the permission of who asked for it', () => {
    it('a reaction an agent without ai:use wrote waits for the answer about the AI allowance, and runs on the owner\'s yes', async () => {
        const g = await goalAtTheLimit('bob');
        await patchOp(deps, agentCaller(BOB), g.id, reaction(g.stepId));
        await answerOp(deps, ownerCaller(), g.id, g.stepId, { text: 'Two releases.' });
        await letItContinue(g.id);
        expect(started).toHaveLength(0);
        const [w] = await modelWorks(g.id);
        expect(w?.spendAsk?.agent).toBe(BOB);
        expect((await decidePublishRequest(deps, { caller: ownerCaller() }, w!.spendAsk!.requestId, 'approve')).ok).toBe(true);
        for (let i = 0; i < 100 && started.length < 1; i++) await new Promise(r => setTimeout(r, 20));
        expect(started).toHaveLength(1);
    });

    it('a next work an agent without ai:use left from its own work waits for the same answer', async () => {
        const goal = buildGoal(person, { statement: 'Write the weekly summary.', limits: { hops: 1 }, works: [{ title: 'Research', agent: 'bob' }] } as never);
        await createGoalRecord(deps, GHII, goal);
        await updateGoal(deps, GHII, goal.id, cur => ({ ...cur, works: cur.works.map(w => ({ ...w, hop: 1, status: 'claimed' as const, claimedBy: 'bob' })) }));
        await workOp(deps, agentCaller(BOB), 'leave', { goal_id: goal.id, work: { title: 'Summary', runner: 'model' } });
        await letItContinue(goal.id);
        expect(started).toHaveLength(0);
        expect((await modelWorks(goal.id))[0]?.spendAsk?.agent).toBe(BOB);
    });

    it('usage: the owner\'s own reaction runs as soon as the owner lets the chain continue', async () => {
        const g = await goalAtTheLimit('bob');
        await patchOp(deps, ownerCaller(), g.id, reaction(g.stepId));
        await answerOp(deps, ownerCaller(), g.id, g.stepId, { text: 'Two releases.' });
        await letItContinue(g.id);
        expect(started).toHaveLength(1);
    });

    it('usage: a reaction made with the owner\'s goal runs too', async () => {
        const goal = buildGoal(person, {
            statement: 'Write the weekly summary.', limits: { hops: 1 },
            works: [{ title: 'Tell what happened', kind: 'human', human_kind: 'answer', wants: ['news'] }],
            reactions: [{ when: { wants: 'news' }, then: { title: 'Summary', runner: 'model' } }],
        } as never);
        goal.works[0]!.hop = 1;
        await createGoalRecord(deps, GHII, goal);
        await answerOp(deps, ownerCaller(), goal.id, goal.works[0]!.id, { text: 'Two releases.' });
        await letItContinue(goal.id);
        expect(started).toHaveLength(1);
    });

    it('usage: an agent that holds ai:use is asked nothing more', async () => {
        const g = await goalAtTheLimit('carol');
        await patchOp(deps, agentCaller(CAROL), g.id, reaction(g.stepId));
        await answerOp(deps, ownerCaller(), g.id, g.stepId, { text: 'Two releases.' });
        await letItContinue(g.id);
        expect(started).toHaveLength(1);
    });
});

describe('the works in the rounds belong to who wrote them, whoever changes the time', () => {
    const works = [{ title: 'Round summary', runner: 'model' }];
    const daily = { rounds: { trigger: 'clock', cron: '0 6 * * *' } };
    const weekly = { rounds: { trigger: 'clock', cron: '0 6 * * 1' } };

    it('works an agent without ai:use wrote wait for the owner after the owner changed only the time', async () => {
        const g = await goalAtTheLimit('bob');
        await patchOp(deps, agentCaller(BOB), g.id, { rounds: { ...daily.rounds, works } });
        await patchOp(deps, ownerCaller(), g.id, weekly);
        await startRound(deps, GHII, g.id, 'node');
        expect(started).toHaveLength(0);
        expect((await modelWorks(g.id))[0]?.spendAsk?.agent).toBe(BOB);
    });

    it('works the owner wrote run after the coordinator changed only the time', async () => {
        const g = await goalAtTheLimit('bob');
        await patchOp(deps, ownerCaller(), g.id, { rounds: { ...daily.rounds, works } });
        await patchOp(deps, agentCaller(BOB), g.id, weekly);
        await startRound(deps, GHII, g.id, 'node');
        expect(started).toHaveLength(1);
        expect((await readGoal(deps, GHII, g.id))!.rounds?.cron).toBe('0 6 * * 1');
    });

    it('works made with the owner\'s goal run after the coordinator changed only the time', async () => {
        const goal = buildGoal(person, { statement: 'Write the summary.', mode: 'coordinator', coordinator: 'bob', rounds: { ...daily.rounds, works } } as never);
        await createGoalRecord(deps, GHII, goal);
        await patchOp(deps, agentCaller(BOB), goal.id, weekly);
        await startRound(deps, GHII, goal.id, 'node');
        expect(started).toHaveLength(1);
    });

    it('usage: the owner who writes the works anew owns them', async () => {
        const g = await goalAtTheLimit('bob');
        await patchOp(deps, agentCaller(BOB), g.id, { rounds: { ...daily.rounds, works } });
        await patchOp(deps, ownerCaller(), g.id, { rounds: { ...daily.rounds, works } });
        await startRound(deps, GHII, g.id, 'node');
        expect(started).toHaveLength(1);
    });
});
