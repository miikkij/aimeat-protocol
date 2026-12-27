/**
 * @file test/unit/goals-template-spend.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A model work the node makes from a reaction or from the rounds spends the owner's AI
 *   allowance on the permission of whoever wrote that reaction or those rounds (security review portion
 *   71, F-0f319fa536). With the real SQLite store and a recording AI job service:
 *   - the attack: the coordinator of the owner's goal, without ai:use, writes a reaction or rounds whose
 *     work runs on AIMEAT's model; the node made the work, so it ran on the owner's allowance unasked.
 *     Now the work waits for the owner's one press;
 *   - the goal permission own_ai off: the coordinator's model works wait for the owner even when it holds
 *     ai:use, and the owner's yes lets them run;
 *   - the uses kept: the owner's own reaction and rounds run, a coordinator holding ai:use runs, and
 *     own_ai left on changes nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/goals-template-spend.test.ts
 * @version-history
 *   2026-12-26 -- Initial (security review portion 71, F-0f319fa536).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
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
import { answerOp, patchOp, startRound, workOp } from '../../src/services/goals/goals-ops.js';
import { setActiveAiJobService, type AiJobService } from '../../src/services/ai-jobs/service.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { agentSessionCaller, callerFromAuth } from '../../src/services/caller-context.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const SQLITE_PATH = `./test/.goaltemplate-${process.pid}.db`;
const NODE = 'aimeat-goal-template';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const BOB = `bob#${OWNER}@${NODE}`;
const CAROL = `carol#${OWNER}@${NODE}`;
const BASE = ['task:write', 'task:read', 'memory:read', 'memory:write'];
let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };
let started: unknown[];

async function agent(gaii: string, scopes: string[]): Promise<void> {
    const name = gaii.split('#')[0]!;
    await storage.createAgent({
        name, owner: OWNER, gaii, capabilities: [], publicKey: 'pk', trustScore: 0, morselBalance: 0,
        createdAt: '2026-12-26T00:00:00.000Z', lastSeen: '2026-12-26T00:00:00.000Z', defaultScopes: scopes,
    } as never);
}

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    await agent(BOB, BASE);
    await agent(CAROL, [...BASE, 'ai:use']);
    deps = { storage, config: { nodeId: NODE, baseUrl: 'http://localhost' } as AimeatConfig };
    setActiveAiJobService({
        startJob: async (input: unknown) => { started.push(input); return { job_id: `job-${started.length}` }; },
    } as unknown as AiJobService);
}, 60_000);

afterAll(async () => {
    setThisNodeId(null);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

beforeEach(() => { started = []; });

const person: GoalAccess = { ownerGhii: GHII, ownerName: OWNER, person: true, agent: null, who: 'owner' };
const ownerCaller = () => callerFromAuth({ sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] }, NODE, storage);
const agentCaller = (gaii: string, scopes: string[]) => agentSessionCaller(gaii, OWNER, scopes, NODE, storage);

/** The owner's goal, coordinated by `coordinator`, with one person's step a reaction can wait for. */
async function ownersGoal(coordinator: string, permissions: Record<string, boolean> = {}): Promise<{ id: string; stepId: string }> {
    const goal = buildGoal(person, {
        statement: 'Write the weekly summary.', mode: 'coordinator', coordinator,
        permissions, works: [{ title: 'Tell what happened', kind: 'human', human_kind: 'answer' }],
    } as never);
    await createGoalRecord(deps, GHII, goal);
    return { id: goal.id, stepId: goal.works[0]!.id };
}

const modelWorks = async (id: string) => (await readGoal(deps, GHII, id))!.works.filter(w => w.runner === 'model');
const reaction = (stepId: string) => ({ reactions: [{ when: { works: [stepId] }, then: { title: 'Summary', runner: 'model' } }] });
const rounds = { rounds: { trigger: 'manual', works: [{ title: 'Round summary', runner: 'model' }] } };

describe('a model work made from a reaction or the rounds spends on the permission of who wrote them', () => {
    it('a reaction the coordinator without ai:use wrote waits for the owner instead of running', async () => {
        const g = await ownersGoal('bob');
        await patchOp(deps, agentCaller(BOB, BASE), g.id, reaction(g.stepId));
        await answerOp(deps, ownerCaller(), g.id, g.stepId, { text: 'Two releases.' });
        expect(started).toHaveLength(0);
        const [w] = await modelWorks(g.id);
        expect(w?.status).toBe('waiting');
        expect(w?.spendAsk?.agent).toBe(BOB);
    });

    it('rounds the coordinator without ai:use wrote wait for the owner when the clock starts them', async () => {
        const g = await ownersGoal('bob');
        await patchOp(deps, agentCaller(BOB, BASE), g.id, rounds);
        await startRound(deps, GHII, g.id, 'node');
        expect(started).toHaveLength(0);
        const [w] = await modelWorks(g.id);
        expect(w?.status).toBe('waiting');
        expect(w?.spendAsk?.agent).toBe(BOB);
    });

    it('usage: the owner\'s own reaction and rounds run on the owner\'s allowance', async () => {
        const g = await ownersGoal('bob');
        await patchOp(deps, ownerCaller(), g.id, reaction(g.stepId));
        await answerOp(deps, ownerCaller(), g.id, g.stepId, { text: 'Two releases.' });
        const r = await ownersGoal('bob');
        await patchOp(deps, ownerCaller(), r.id, rounds);
        await startRound(deps, GHII, r.id, 'node');
        expect(started).toHaveLength(2);
        expect([...await modelWorks(g.id), ...await modelWorks(r.id)].map(w => w.status)).toEqual(['claimed', 'claimed']);
    });

    it('usage: a coordinator holding ai:use runs the reaction it wrote, with own_ai left on', async () => {
        const g = await ownersGoal('carol');
        await patchOp(deps, agentCaller(CAROL, [...BASE, 'ai:use']), g.id, reaction(g.stepId));
        await answerOp(deps, ownerCaller(), g.id, g.stepId, { text: 'Two releases.' });
        expect(started).toHaveLength(1);
    });

    it('own_ai off: the coordinator\'s model work waits for the owner even with ai:use, and runs on the owner\'s yes', async () => {
        const g = await ownersGoal('carol', { own_ai: false });
        await workOp(deps, agentCaller(CAROL, [...BASE, 'ai:use']), 'add', { goal_id: g.id, work: { title: 'Draft', runner: 'model' } });
        expect(started).toHaveLength(0);
        const [w] = await modelWorks(g.id);
        expect(w?.status).toBe('waiting');
        expect(w?.spendAsk?.agent).toBe(CAROL);
        expect((await decidePublishRequest(deps, { caller: ownerCaller() }, w!.spendAsk!.requestId, 'approve')).ok).toBe(true);
        for (let i = 0; i < 100 && started.length < 1; i++) await new Promise(r => setTimeout(r, 20));
        expect(started).toHaveLength(1);
    });

    it('usage: own_ai off does not hold the owner\'s own model work', async () => {
        const g = await ownersGoal('carol', { own_ai: false });
        await workOp(deps, ownerCaller(), 'add', { goal_id: g.id, work: { title: 'Draft', runner: 'model' } });
        expect(started).toHaveLength(1);
    });
});
