/**
 * @file test/unit/workflow-late-branch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A fan-out step whose join holds is green while its other branches go on (`rest: continue`). A branch that
 *   answers after that gets its own end state, for each kind of work: an agent's task, a model call and a child run;
 *   while the run goes on, when the run is done and after a restart. The step and the run stay as they ended.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-late-branch.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { workflowUnit, agentStep, aiStep, has, NODE } from '../helpers/workflow-engine-unit.js';
import { orphanChildren } from '../../src/services/workflow/engine-child.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';

const ALICE = `alice@${NODE}`;
const BOT = `bot#${ALICE}`;
const AT = new Date(Date.now() - 60_000).toISOString();
type Unit = ReturnType<typeof workflowUnit>;
type TaskEnd = 'done' | 'failed' | 'declined';

const FE = { from_var: 'list', as: 'item', max: 9, join: { mode: 'any', rest: 'continue' } };
const FAN = agentStep('fan', { for_each: FE, success_signal: has('out.{item}') } as never);
const NEXT = agentStep('next', { after: ['fan'], success_signal: has('out.next') });
const task = (id: string) => ({
  id, agentGaii: BOT, ownerGaii: ALICE, title: 't', description: 'd', rules: [], verification: { userExpects: '', technicalChecks: [] }, todos: [], status: 'in-progress',
  scope: [{ name: 'workflow-run', value: 'wf/r1', description: 'fan' }, { name: 'workflow-holder', value: ALICE, description: '' }], createdAt: AT, updatedAt: AT,
});
const green = (extra: Record<string, unknown> = {}): Partial<WorkflowRunStep> => ({
  state: 'green', startedAt: AT, endedAt: AT, taskIds: ['t0', 't1'], branches: [
    { index: 0, value: 'a', state: 'green', startedAt: AT, endedAt: AT, taskIds: ['t0'] }, { index: 1, value: 'b', state: 'dispatched', startedAt: AT, taskIds: ['t1'] },
  ], ...extra,
} as never);

/** A fan-out step already green on its first branch, whose second branch an agent still does. */
async function late(run: Partial<WorkflowRun> = {}): Promise<Unit> {
  const w = workflowUnit();
  for (const id of ['t0', 't1']) await w.storage.createAgentTask(task(id) as never);
  await w.put('out.a', 'A');
  const done = run.status === 'done';
  await w.seed({ steps: [FAN, NEXT], vars: { list: 'a,b' }, run,
    states: { fan: green(), next: done ? { state: 'green', endedAt: AT } : { state: 'dispatched', startedAt: AT, taskIds: ['tn'] } } });
  return w;
}
const end = async (w: Unit, status: TaskEnd, telemetry?: Record<string, unknown>): Promise<WorkflowRun> => {
  const t = await w.storage.updateAgentTask('t1', { status, ...(telemetry ? { telemetry } : {}) } as never);
  await w.engine.onTaskTerminal(t!, status);
  return w.read();
};
const branchLines = async (w: Unit) => (await w.storage.listWorkflowRunEvents(ALICE, 'r1', { offset: 0, limit: 200 }))
  .filter(e => e.stepId === 'fan' && e.detail?.branch === 1 && e.kind !== 'step-dispatched').map(e => e.kind);

describe.each([['the run goes on', {}, 'waiting-step'], ['the run is done', { status: 'done', endedAt: AT }, 'done']] as const)('an agent\'s branch answers after its step is green, while %s', (_when, run, status) => {
  it('ends green when its output is there, and the run log says so once', async () => {
    const w = await late(run as Partial<WorkflowRun>);
    await w.put('out.b', 'B');
    const r = await end(w, 'done');
    expect(r.steps.fan!.branches![1]).toMatchObject({ state: 'green', endedAt: expect.any(String) });
    expect(r.steps.fan).toMatchObject({ state: 'green', endedAt: AT });
    expect(r.status).toBe(status);
    await w.engine.onTaskTerminal((await w.storage.getAgentTask('t1'))!, 'done');
    expect(await branchLines(w)).toEqual(['step-produced']);
  });

  it.each(['failed', 'declined'] as const)('ends failed with the reason when the task ends %s without output, and turns nothing else red', async how => {
    const w = await late(run as Partial<WorkflowRun>);
    const r = await end(w, how);
    expect(r.steps.fan!.branches![1]).toMatchObject({ state: 'failed', failure: { code: how === 'failed' ? 'TASK_FAILED' : 'TASK_DECLINED' } });
    expect(r.steps.fan).toMatchObject({ state: 'green', endedAt: AT });
    expect(r.steps.fan!.failure).toBeUndefined();
    expect(r.steps.next!.state).toBe(status === 'done' ? 'green' : 'dispatched');
    expect(r.status).toBe(status);
  });

  it('counts what the agent says the work cost, and keeps the model the step ended with', async () => {
    const w = await late(run as Partial<WorkflowRun>);
    const before = await w.read();
    before.steps.fan!.model = { model: 'first', source: 'reported' };
    const { saveRun } = await import('../../src/services/workflow/run-store.js');
    await saveRun(w.storage, ALICE, before);
    await w.put('out.b', 'B');
    const r = await end(w, 'done', { model: 'second', costUsd: 0.25 });
    expect(r.steps.fan).toMatchObject({ model: { model: 'first' }, reportedCostUsd: 0.25 });
  });
});

describe('what a late answer does not reach', () => {
  it('a branch the cancel skipped stays skipped', async () => {
    const w = await late();
    expect(await w.engine.cancelRun(ALICE, 'wf', 'r1')).toBe(true);
    await w.put('out.b', 'B');
    const r = await end(w, 'done');
    expect(r.steps.fan!.branches!.map(b => b.state)).toEqual(['green', 'skipped']);
    expect(r.status).toBe('cancelled');
  });

  it('a task the step does not list changes nothing', async () => {
    const w = await late();
    await w.storage.createAgentTask({ ...task('other'), status: 'done' } as never);
    await w.engine.onTaskTerminal((await w.storage.getAgentTask('other'))!, 'done');
    expect((await w.read()).steps.fan!.branches![1]!.state).toBe('dispatched');
  });
});

it('a task that ended while the node was down ends its late branch at the next start', async () => {
  const w = await late();
  await w.put('out.b', 'B');
  await w.storage.updateAgentTask('t1', { status: 'done' } as never);
  await w.engine.resumeInflight();
  expect((await w.read()).steps.fan!.branches![1]!.state).toBe('green');
});

it.each([['waiting-step', {}], ['done', { status: 'done', endedAt: AT }]] as const)('a model call\'s late branch gets its end state too (run %s)', async (status, run) => {
  const w = workflowUnit();
  await w.put('out.a', 'A');
  const fan = aiStep('fan', { for_each: FE, action: { kind: 'ai', prompt: 'x {item}', result_to_key: 'out.{item}' } } as never);
  await w.seed({ steps: [fan, NEXT], vars: { list: 'a,b' }, run: run as Partial<WorkflowRun>,
    states: { fan: green({ taskIds: undefined }), next: status === 'done' ? { state: 'green' } : { state: 'dispatched', startedAt: AT } } });
  await w.engine.onPushTerminal(ALICE, 'wf', 'r1', 'fan', true, 0, 0, async () => { await w.put('out.b', 'B'); }, undefined, 1);
  const r = await w.read();
  expect(r.steps.fan!.branches!.map(b => b.state)).toEqual(['green', 'green']);
  expect(r.status).toBe(status);
});

describe('a branch whose child run is cancelled because the join holds', () => {
  const ref = (runId: string) => ({ runId, holderGhii: ALICE, workflowId: 'child', workflow: 'child', version: 1, call: 0, startedAt: AT });
  const parent = (over: Partial<WorkflowRun> = {}): WorkflowRun => ({
    runId: 'r1', workflowId: 'wf', status: 'waiting-step', mode: 'full-live', defSnapshot: { steps: [{ id: 'fan' }] as WorkflowStep[] }, steps: {
      fan: green({ taskIds: undefined, branches: [{ index: 0, value: 'a', state: 'green', child: { ...ref('k0'), status: 'done' } }, { index: 1, value: 'b', state: 'dispatched', child: ref('k1') }] }),
      open: { state: 'dispatched', attempt: 0, reads: [], writes: [], branches: [{ index: 0, value: 'c', state: 'dispatched', child: ref('k2') }] },
    }, ...over,
  } as unknown as WorkflowRun);

  it('is skipped with its child, and a branch its step waits for keeps going', () => {
    const r = parent();
    expect(orphanChildren(r).map(c => c.runId)).toEqual(['k1']);
    expect(r.steps.fan!.branches![1]).toMatchObject({ state: 'skipped', skipReason: 'join-cancelled', endedAt: expect.any(String), child: { status: 'cancelled' } });
    expect(r.steps.fan!.branches![0]!.state).toBe('green');
    expect(r.steps.open!.branches![0]).toMatchObject({ state: 'dispatched' });
  });
});
