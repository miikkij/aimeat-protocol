/**
 * @file test/unit/task-start-plan-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Another agent of the owner starts a waiting task only with the plan the start was
 *   decided on (services/task/start-op.ts). A plan proposed in between keeps the task `queued`, so the
 *   status alone did not show it: the start ran a plan with an effect the starting agent may not do.
 *   The use kept: the same start with nothing in between, and the owner's own start.
 * @usage cd aimeat && pnpm exec vitest run test/unit/task-start-plan-race.test.ts
 * @version-history
 *   2026-12-25 — the clock stands still: two writes in one millisecond get two versions, for each writer.
 *   v1.0.0 — 2026-12-25 — Initial (security review, item E1.8, change-prover).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, now, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { startWaitingTask } from '../../src/services/task/start-op.js';
import { applyProposedPlan } from '../../src/services/agent/task-write.js';
import type { AgentTaskRecord, AgentTaskTodo } from '../../src/storage/interface.js';

requirePostgresWhenAsked('task-start-plan-race');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
beforeAll(() => setThisNodeId(NODE));
// Every write of a test happens in one millisecond, the case a version read from the clock misses.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00.000Z') }); });
afterEach(() => { vi.useRealTimers(); });

const HOLDS_SPEND = ['task:write', 'agent:write', 'agent:permissions-add', 'commerce:buy'];

describe.each(names)('%s', (which) => {
  async function setup(scopes: string[], ownerInPerson = false) {
    const s: TestStorage = storageOf(which);
    const p = await people(s);
    const id = `t-${crypto.randomUUID()}`;
    const at = now();
    const record: AgentTaskRecord = {
      id, agentGaii: p.star, ownerGaii: p.aliceGhii, title: 'T', description: 'd', scope: [], rules: [],
      verification: { userExpects: '', technicalChecks: [] }, todos: [], status: 'queued', createdAt: at, updatedAt: at,
    } as AgentTaskRecord;
    await s.createAgentTask(record);
    const principal = ownerInPerson ? p.aliceGhii : p.scout;
    const by = callerFromAuth({ sub: ownerInPerson ? p.alice : p.scout, owner: p.alice, roles: [ownerInPerson ? 'owner' : 'agent'], scopes }, NODE, s);
    const read = async () => (await s.getAgentTask(id))!;
    return {
      s, read,
      plan: async (effects: string[]) => applyProposedPlan({ storage: s, config }, await read(), [{ title: 'Step', effects }] as unknown as AgentTaskTodo[], p.star),
      start: () => startWaitingTask({ storage: s, config }, { ownerInPerson, app: false, principal, scopes }, p.alice, id, by),
    };
  }

  it.each([[HOLDS_SPEND, ['spend']], [['task:write'], []]])('%j: a plan put in between the decision and the start is not started', async (scopes, first) => {
    const { s, plan, start, read } = await setup(scopes);
    await plan(first);
    const held = holdFirst(s, 'updateAgentTaskIf');
    const starting = start();
    await held.began;
    await plan(['delete']);
    held.release();
    expect(await starting).toMatchObject({ ok: false, status: 409, code: 'INVALID_STATE' });
    held.restore();
    expect((await read()).status).toBe('queued');
    expect(await start(), 'asked again, it is decided on the new plan').toMatchObject({ ok: false, code: 'OWNER_MUST_START' });
  });

  it('every write gives the task a later version, also in one millisecond and when it names no version', async () => {
    const { s, read } = await setup([]);
    const task = await read();
    const at = now();
    const versions = [task.updatedAt];
    const wrote = async (write: Promise<unknown>) => { expect(await write).toBeTruthy(); versions.push((await read()).updatedAt); };
    await wrote(s.updateAgentTask(task.id, { title: 'A', updatedAt: at }));
    await wrote(s.updateAgentTask(task.id, { title: 'B' }));
    await wrote(s.updateAgentTaskIf(task.id, { status: ['queued'] }, { title: 'C', updatedAt: at }));
    await wrote(s.updateAgentTaskIf(task.id, { status: ['queued'] }, { title: 'D' }));
    await wrote(s.completeAgentTaskIfQueued(task.id, at));
    await wrote(s.updateAgentTask(task.id, { status: 'active', updatedAt: at }));
    await wrote(s.endAgentTaskUnlessEnded(task.id, 'failed', at));
    expect(versions).toEqual(versions.map((_, i) => new Date(Date.parse(at) + i).toISOString()));
    const later = new Date(Date.parse(at) + 60_000).toISOString();
    expect((await s.updateAgentTask(task.id, { updatedAt: later }))?.updatedAt, 'a later time is stored as given').toBe(later);
    expect((await s.updateAgentTask(task.id, { title: 'E' }))?.updatedAt, 'the answer is what is stored').toBe((await read()).updatedAt);
  });

  it('use kept: with nothing in between it starts, and the owner starts whatever the plan became', async () => {
    const agent = await setup(HOLDS_SPEND);
    await agent.plan(['spend']);
    expect(await agent.start()).toMatchObject({ ok: true, task: { status: 'active' } });
    const owner = await setup([], true);
    await owner.plan(['delete']);
    expect(await owner.start()).toMatchObject({ ok: true, task: { status: 'active' } });
  });
});
