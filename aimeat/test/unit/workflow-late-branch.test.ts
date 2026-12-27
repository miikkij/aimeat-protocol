/**
 * @file test/unit/workflow-late-branch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A fan-out step whose join holds is green while its other branches go on (`rest: continue`). A branch that
 *   answers after that gets its own end state, for each kind of work: an agent's task, a model call and a child run;
 *   while the run goes on, when the run is done and after a restart. The step and the run stay as they ended. A branch
 *   that never answers ends at the step's time limit, and a branch's child run goes on until it ends itself.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-late-branch.test.ts
 * @version-history
 *   v1.1.0 -- 2026-12-25 -- The time limit of such a branch, and its child run going on. A child run was cancelled when the
 *     join held; with `rest: continue` it now goes on (Jouni, 2026-12-25), and the test that held the cancel says so.
 *   v1.0.0 -- 2026-12-25 -- Initial.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { workflowUnit, agentStep, aiStep, has, llm, until, NODE } from '../helpers/workflow-engine-unit.js';
import { orphanChildren } from '../../src/services/workflow/internal/engine-child.js';
import { advanceLoops } from '../../src/services/workflow/internal/engine-loops.js';
import { readActiveRuns, readWatchedRuns } from '../../src/services/workflow/lifecycle.js';
import { planRetention, RETENTION } from '../../src/services/workflow/run-retention.js';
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
    const { saveRun } = await import('../../src/services/workflow-authority/run-store.js');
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

describe('the time limit of a branch that goes on after its step is green', () => {
  const OLD = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const RUNS = [['waiting-step', {}], ['done', { status: 'done', endedAt: AT }]] as const;
  /** The late branch was dispatched two hours ago, past the step's 60 minutes. */
  const old = (extra: Record<string, unknown> = {}) => {
    const g = green(extra);
    g.branches![1]!.startedAt = OLD;
    return g;
  };
  const seed = async (run: Partial<WorkflowRun>, fan: WorkflowStep, state: Partial<WorkflowRunStep>): Promise<Unit> => {
    const w = workflowUnit();
    for (const id of ['t0', 't1']) await w.storage.createAgentTask(task(id) as never);
    await w.put('out.a', 'A');
    await w.seed({ steps: [fan, NEXT], vars: { list: 'a,b' }, run,
      states: { fan: state, next: run.status === 'done' ? { state: 'green', endedAt: AT } : { state: 'dispatched', startedAt: AT, taskIds: [] } } });
    return w;
  };

  it.each(RUNS)('a branch with nothing to show times out, and the step and the run stay as they were (run %s)', async (status, run) => {
    const w = await seed(run as Partial<WorkflowRun>, FAN, old());
    await w.engine.sweep();
    const r = await w.read();
    expect(r.steps.fan!.branches![1]).toMatchObject({ state: 'timed-out', failure: { code: 'TIMED_OUT' }, endedAt: expect.any(String) });
    expect(r.steps.fan).toMatchObject({ state: 'green', endedAt: AT });
    expect(r.steps.fan!.failure).toBeUndefined();
    expect(r.status).toBe(status);
    expect((await readWatchedRuns(w.storage, NODE)).length).toBe(status === 'done' ? 0 : 1);
  });

  it.each(RUNS)('a branch whose output is there when its time is up is green (run %s)', async (_status, run) => {
    const w = await seed(run as Partial<WorkflowRun>, FAN, old());
    await w.put('out.b', 'B');
    await w.engine.sweep();
    expect((await w.read()).steps.fan!.branches![1]!.state).toBe('green');
  });

  it.each(RUNS)('a branch whose time is not up goes on, and the run stays watched (run %s)', async (_status, run) => {
    const w = await seed(run as Partial<WorkflowRun>, FAN, green());
    await w.engine.sweep();
    expect((await w.read()).steps.fan!.branches![1]!.state).toBe('dispatched');
    expect((await readWatchedRuns(w.storage, NODE)).map(e => e.runId)).toEqual(['r1']);
  });

  it('a check a judge decides is not taken as passed for an ended run: the branch times out', async () => {
    const w = await seed({ status: 'done', endedAt: AT }, agentStep('fan', { for_each: FE, success_signal: llm('out.{item}') } as never), old());
    await w.engine.sweep();
    expect((await w.read()).steps.fan!.branches![1]!.state).toBe('timed-out');
  });

  it('a model call a restart cut off times out in a run that is done', async () => {
    const fan = aiStep('fan', { for_each: FE, action: { kind: 'ai', prompt: 'x {item}', result_to_key: 'out.{item}' } } as never);
    const w = await seed({ status: 'done', endedAt: AT }, fan, old({ taskIds: undefined, openCalls: [{ attempt: 0, branch: 1, reservedUsd: 0.1 }] }));
    await w.engine.resumeInflight();
    expect((await w.read()).steps.fan!.openCalls).toBeUndefined();
    await w.engine.sweep();
    expect(await w.read()).toMatchObject({ status: 'done', steps: { fan: { state: 'green', branches: [{ state: 'green' }, { state: 'timed-out' }] } } });
  });

  it('a run that has ended is no run in flight, and its history keeps it whole until its branches end', async () => {
    const w = await seed({ status: 'done', endedAt: AT }, FAN, green());
    expect(await readActiveRuns(w.storage, NODE)).toEqual([]);
    const r = await w.read();
    const policy = { ...RETENTION, keepRuns: 0 };
    expect(planRetention([r], AT, policy).fold).toEqual([]);
    r.steps.fan!.branches![1]!.state = 'timed-out';
    expect(planRetention([r], AT, policy).fold.length).toBe(1);
  });
});

describe('a branch whose work is a child run', () => {
  const ref = (runId: string, extra: Record<string, unknown> = {}) => ({ runId, holderGhii: ALICE, workflowId: 'child', workflow: 'child', version: 1, call: 0, startedAt: AT, ...extra });
  const SUB = { id: 'fan', description: 'fan', required_to_function: 'none', for_each: FE, action: { kind: 'workflow', workflow: 'child' } } as unknown as WorkflowStep;
  const kids = () => green({ taskIds: undefined, branches: [
    { index: 0, value: 'a', state: 'green', startedAt: AT, endedAt: AT, child: ref('k0', { status: 'done' }) }, { index: 1, value: 'b', state: 'dispatched', startedAt: AT, child: ref('k1') }] });
  const parent = (over: Partial<WorkflowRun> = {}): WorkflowRun => ({
    runId: 'r1', workflowId: 'wf', status: 'waiting-step', mode: 'full-live', defSnapshot: { steps: [{ id: 'fan' }] as WorkflowStep[] }, steps: { fan: kids() }, ...over,
  } as unknown as WorkflowRun);
  /** The parent as given, and its second branch's child run, which waits for an answer. */
  const pair = async (run: Partial<WorkflowRun>): Promise<Unit> => {
    const w = workflowUnit();
    await w.seed({ steps: [SUB], vars: { list: 'a,b' }, run, states: { fan: kids() } });
    await w.seed({ workflowId: 'child', runId: 'k1', steps: [agentStep('do')], states: { do: { state: 'dispatched', startedAt: AT } },
      run: { parent: { runId: 'r1', workflowId: 'wf', holderGhii: ALICE, stepId: 'fan', branch: 1, call: 0, depth: 1, root: { runId: 'r1', workflowId: 'wf', holderGhii: ALICE } } } as never });
    return w;
  };
  const childEnds = async (w: Unit, status: WorkflowRun['status']): Promise<void> => {
    const { saveRun } = await import('../../src/services/workflow-authority/run-store.js');
    const k = await w.read('k1', 'child');
    k.status = status; k.endedAt = AT; k.steps.do!.state = status === 'done' ? 'green' : 'output-red';
    await saveRun(w.storage, ALICE, k);
  };

  it.each(['waiting-step', 'done', 'partial'] as const)('the child goes on when the join holds (run %s)', status => {
    const r = parent({ status });
    expect(orphanChildren(r)).toEqual([]);
    expect(r.steps.fan!.branches![1]).toMatchObject({ state: 'dispatched', child: { runId: 'k1' } });
    expect(r.steps.fan!.branches![1]!.child!.status).toBeUndefined();
  });

  it.each(['stopped', 'refused'] as const)('a run that ends %s cancels it', status => {
    expect(orphanChildren(parent({ status })).map(c => c.runId)).toEqual(['k1']);
  });

  it('a cancelled run cancels it, and what goes on of a child that is done', () => {
    expect(orphanChildren(parent({ status: 'cancelled' })).map(c => c.runId)).toEqual(['k0', 'k1']);
  });

  it('a branch the join\'s rest cancel skipped cancels its child', () => {
    const r = parent();
    r.steps.fan!.branches![1]!.state = 'skipped';
    expect(orphanChildren(r).map(c => c.runId)).toEqual(['k1']);
  });

  it.each([['waiting-step', 'done', 'green'], ['done', 'done', 'green'], ['done', 'partial', 'failed']] as const)('its end is taken in when the parent is %s and the child ends %s', async (status, how, branch) => {
    const w = await pair(status === 'done' ? { status, endedAt: AT } : {});
    await childEnds(w, how);
    await w.engine.onChildEnded({ runId: 'r1', workflowId: 'wf', holderGhii: ALICE } as never);
    const r = await w.read();
    expect(r.steps.fan!.branches![1]).toMatchObject({ state: branch, child: { status: how } });
    expect(r.steps.fan!.state).toBe('green');
    expect(r.status).toBe('done');
    if (status === 'done') expect(r.endedAt).toBe(AT);
  });

  it('an end nobody was told of is taken in by the watchdog, also for a run that is done', async () => {
    const w = await pair({ status: 'done', endedAt: AT });
    await childEnds(w, 'done');
    await w.engine.sweep();
    expect((await w.read()).steps.fan!.branches![1]!.state).toBe('green');
  });

  it('a cancel of a run that is done ends the branch and the child, and the run stays done', async () => {
    const w = await pair({ status: 'done', endedAt: AT });
    expect(await w.engine.cancelRun(ALICE, 'wf', 'r1')).toBe(true);
    expect(await w.read()).toMatchObject({ status: 'done', endedAt: AT, steps: { fan: { state: 'green', branches: [{ state: 'green' }, { state: 'skipped' }] } } });
    expect(await until(async () => (await w.read('k1', 'child')).status === 'cancelled')).toBe(true);
    expect(await w.engine.cancelRun(ALICE, 'wf', 'r1')).toBe(false);
  });

  it('the next round of a loop cancels the child the round before left open', async () => {
    const dropped: string[] = [];
    const run = parent({ vars: {}, loops: { l: { round: 1, status: 'running', count: 2, total: 1 } } } as never);
    run.defSnapshot = { steps: [SUB], loops: [{ id: 'l', kind: 'for', first: 'fan', last: 'fan', count: 2, max: 3 }] } as never;
    const w = workflowUnit();
    await advanceLoops({ storage: w.storage, config: w.config, flush: async () => undefined, dropChild: c => dropped.push(c.runId) }, ALICE, run, {} as never, AT);
    expect(run.loops!.l!.round).toBe(2);
    expect(dropped).toEqual(['k1']);
  });
});
