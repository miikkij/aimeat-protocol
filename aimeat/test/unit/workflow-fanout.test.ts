/**
 * @file test/unit/workflow-fanout.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Join conditions and fan-out over a list (workflow pipelines plan 5.3, landing L4):
 *     - a join over predecessors: all (today's rule), any and count make a step ready; a failed predecessor
 *       leaves the join pending while it can hold, and JOIN_UNREACHABLE fails it when it cannot; rest
 *       cancel skips the open predecessors (and what only feeds them) as join-cancelled, which is no failure;
 *     - what a save refuses about joins and fan-outs, and the task and log caps;
 *     - the branches: read from a variable or a record (with a path), an empty list skipped, a list too long
 *       LIST_TOO_LONG, an item that would make a refused key, the branch variables and per-branch keys of
 *       the agent tasks, the join over branches (all, any with cancel, count, unreachable, retry), a task's
 *       branch judged when its tasks ended, and the branches surviving a save and read of the run record;
 *     - the cost cap holds one call per branch and an answer releases its own branch's call;
 *     - the run log has one event per branch.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-fanout.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-08 — The cost-cap case gives the step a real cost in the run (attemptMaxUsd), so it tests the
 *     side-by-side holds past the first-call probe a paid fan-out now makes (security review of L4b, F1). No
 *     assertion changed.
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L4).
 */
import { describe, it, expect } from 'vitest';
import type { Storage, AgentTaskRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowDef, WorkflowDefInput, WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { WorkflowDefInputSchema } from '../../src/models/workflow-schemas.js';
import { validateWorkflow, type ResolvedStep } from '../../src/services/workflow/store.js';
import { computeReadySteps, runOutcome, failDownstream } from '../../src/services/workflow/internal/engine-readiness.js';
import { settleJoins } from '../../src/services/workflow/internal/engine-join.js';
import { prepareBranches, dispatchBranches, decideBranches, branchTaskEnded, branchAnswered, branchResolved, type FanDeps } from '../../src/services/workflow/internal/engine-fanout.js';
import { admitAiStep, aiCallAnswered, branchCallOpen } from '../../src/services/workflow/run-cost.js';
import { deriveRunEvents, logMarkOf } from '../../src/services/workflow/internal/run-log.js';
import { worstCaseLogEvents } from '../../src/services/workflow/internal/loop-validation.js';
import { buildBlueprint } from '../../src/services/workflow/blueprint.js';
import { withoutObservedValues } from '../../src/services/workflow/internal/run-redaction.js';
import type { SignalEvalCtx } from '../../src/services/workflow/signal-eval.js';

const NOW = '2026-12-08T12:00:00.000Z';
const ai = (id: string, after?: string[], extra: Partial<WorkflowStep> = {}, key = `out.${id}.{run}`): WorkflowStep => ({
  id, ...(after ? { after } : {}), description: id, required_to_function: 'none',
  action: { kind: 'ai', prompt: `do ${id}`, result_to_key: key }, ...extra,
} as WorkflowStep);

function input(steps: WorkflowStep[], extra: Partial<WorkflowDefInput> = {}): WorkflowDefInput {
  return { title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [{ name: 'list', type: 'string', description: 'items' }], on_step_fail: 'inspect', steps, ...extra } as WorkflowDefInput;
}
const errs = async (steps: WorkflowStep[], extra: Partial<WorkflowDefInput> = {}): Promise<string[]> =>
  (await validateWorkflow({} as Storage, {} as AimeatConfig, 'alice', input(steps, extra))).errors;

function runOf(steps: WorkflowStep[], vars: Record<string, string> = {}, extra: Partial<WorkflowDef> = {}): WorkflowRun {
  const d = { id: 'wf', ...input(steps), ...extra } as unknown as WorkflowDef;
  const rs: Record<string, WorkflowRunStep> = {};
  for (const s of steps) rs[s.id] = { state: 'pending', attempt: 0, reads: [], writes: [] };
  const resolved = steps.map(s => ({ stepId: s.id, agents: [], offerId: '', required_to_function: 'none' as const,
    success_signal: s.success_signal ?? (s.action?.kind === 'ai' ? { kind: 'deterministic' as const, key: s.action.result_to_key!, op: 'nonempty' as const } : undefined),
    deliverableKey: s.action?.kind === 'ai' ? s.action.result_to_key : undefined }));
  return { runId: 'r1', workflowId: 'wf', defSnapshot: d, resolved, vars: { run: 'r1', date: '2026-12-08', ...vars }, mode: 'full-live', keyPrefix: '', status: 'running', steps: rs, startedAt: NOW } as WorkflowRun;
}
const set = (run: WorkflowRun, state: WorkflowRunStep['state'], ...ids: string[]) => { for (const id of ids) run.steps[id]!.state = state; };
const ready = (run: WorkflowRun) => computeReadySteps(run.defSnapshot, run.steps, NOW).map(s => s.id);
function ctxOf(values: Record<string, unknown>, run: WorkflowRun): SignalEvalCtx {
  return { read: async k => (k in values ? { key: k, value: values[k] } : null), listGlob: async () => [], vars: run.vars, llm: null };
}

describe('a join over predecessors', () => {
  const three = (join?: WorkflowStep['join']) => [ai('a'), ai('b'), ai('c'), ai('j', ['a', 'b', 'c'], join ? { join } : {}), ai('after', ['j'])];

  it('mode all (and no join) waits for every predecessor, as today', () => {
    for (const join of [undefined, { mode: 'all' as const }]) {
      const run = runOf(three(join));
      set(run, 'green', 'a', 'b');
      expect(ready(run)).not.toContain('j');
      set(run, 'green', 'c');
      expect(ready(run)).toContain('j');
    }
  });

  it('mode any is ready when the first predecessor produced, count when that many did', () => {
    const any = runOf(three({ mode: 'any' }));
    set(any, 'dispatched', 'a', 'b', 'c');
    expect(ready(any)).not.toContain('j');
    set(any, 'green', 'b');
    expect(ready(any)).toContain('j');
    const count = runOf(three({ mode: 'count', count: 2 }));
    set(count, 'green', 'a'); set(count, 'dispatched', 'b', 'c');
    expect(ready(count)).not.toContain('j');
    set(count, 'green', 'c');
    expect(ready(count)).toContain('j');
  });

  it('a failed predecessor leaves the join pending while it can hold, and JOIN_UNREACHABLE fails it when it cannot', () => {
    const run = runOf(three({ mode: 'count', count: 2 }));
    set(run, 'output-red', 'a'); failDownstream(run, 'a');
    expect(run.steps.j!.state).toBe('pending');
    expect(settleJoins(run, NOW).failed).toEqual([]);
    set(run, 'timed-out', 'b'); failDownstream(run, 'b');
    const s = settleJoins(run, NOW);
    expect(s.failed).toEqual(['j']);
    expect(run.steps.j!.state).toBe('input-red');
    expect(run.steps.j!.failure?.code).toBe('JOIN_UNREACHABLE');
    expect(run.steps.after!.state).toBe('skipped');
  });

  it('rest cancel skips the open predecessors and what only feeds them, as join-cancelled, and the run can end done', () => {
    const steps = [ai('a'), ai('b0'), ai('b', ['b0']), ai('j', ['a', 'b'], { join: { mode: 'any', rest: 'cancel' } }), ai('after', ['j'])];
    const run = runOf(steps);
    set(run, 'green', 'a'); set(run, 'dispatched', 'b0');
    const s = settleJoins(run, NOW);
    expect(s.changed).toBe(true);
    expect(run.steps.b!.state).toBe('skipped');
    expect(run.steps.b!.skipReason).toBe('join-cancelled');
    expect(run.steps.b0!.state).toBe('skipped');
    expect(ready(run)).toContain('j');
    set(run, 'green', 'j', 'after');
    expect(runOutcome(run.steps)).toBe('done');
  });

  it('rest continue leaves the others running, and their outcome does not hold the join step', () => {
    const run = runOf(three({ mode: 'any' }));
    set(run, 'green', 'a'); set(run, 'dispatched', 'b', 'c');
    settleJoins(run, NOW);
    expect(run.steps.b!.state).toBe('dispatched');
    expect(ready(run)).toContain('j');
  });

  it('a step skipped as empty-list counts as ended well', () => {
    const run = runOf([ai('a'), ai('b', ['a'])]);
    Object.assign(run.steps.a!, { state: 'skipped', skipReason: 'empty-list' });
    expect(ready(run)).toEqual(['b']);
    set(run, 'green', 'b');
    expect(runOutcome(run.steps)).toBe('done');
    Object.assign(run.steps.a!, { state: 'skipped', skipReason: undefined });
    expect(runOutcome(run.steps)).toBe('partial');
  });
});

const FE = { from_var: 'list', as: 'item', max: 5 };
const fan = (extra: Partial<WorkflowStep> = {}, key = 'out.{run}.{item_index}') => ai('f', undefined, { for_each: FE, ...extra }, key);

describe('what a save refuses', () => {
  it('accepts a join and a fan-out, and the schema takes both', async () => {
    expect(await errs([ai('a'), ai('b'), ai('j', ['a', 'b'], { join: { mode: 'count', count: 2, rest: 'cancel' } })])).toEqual([]);
    expect(await errs([fan()])).toEqual([]);
    expect(await errs([fan({ for_each: { from_key: 'lists.{run}', path: 'items', as: 'item', max: 100, join: { mode: 'any', rest: 'cancel' } } })])).toEqual([]);
    const parsed = WorkflowDefInputSchema.safeParse(input([fan({ join: { mode: 'any' } })]));
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.steps[0]!.for_each?.as).toBe('item');
    expect(WorkflowDefInputSchema.safeParse(input([fan({ for_each: { ...FE, extra: 1 } as never })])).success).toBe(false);
  });

  it('refuses a join on fewer than two predecessors and a count out of range', async () => {
    expect((await errs([ai('a'), ai('j', ['a'], { join: { mode: 'any' } })]))[0]).toMatch(/two or more steps it comes after, and this step comes after 1/);
    expect((await errs([ai('a'), ai('b'), ai('j', ['a', 'b'], { join: { mode: 'count', count: 3 } })]))[0]).toMatch(/count must be a whole number from 1 to 2/);
    expect((await errs([ai('a'), ai('b'), ai('j', ['a', 'b'], { join: { mode: 'count' } })]))[0]).toMatch(/mode count needs count/);
    expect((await errs([ai('a'), ai('b'), ai('j', ['a', 'b'], { join: { mode: 'any', count: 1 } })]))[0]).toMatch(/count goes with mode count/);
    expect((await errs([ai('a'), ai('b'), ai('j', ['a', 'b'], { join: { mode: 'all', rest: 'cancel' } })]))[0]).toMatch(/goes with mode any or count/);
  });

  it('refuses a bad fan-out: max, as, the source, the kind, a shared output, a step-level check that names the item', async () => {
    expect((await errs([fan({ for_each: { ...FE, max: 101 } })]))[0]).toMatch(/max is required, a whole number from 1 to 100, not 101/);
    expect((await errs([fan({ for_each: { ...FE, max: 0 } })]))[0]).toMatch(/from 1 to 100, not 0/);
    expect((await errs([fan({ for_each: { ...FE, as: '9x' } })], {})).some(e => /for_each.as is a variable name/.test(e))).toBe(true);
    expect((await errs([fan({ for_each: { ...FE, as: 'list' } }, 'out.{list_index}')])).some(e => /\{list\}, which the run already has/.test(e))).toBe(true);
    expect((await errs([fan({ for_each: { as: 'item', max: 3 } })]))[0]).toMatch(/exactly one of from_key/);
    expect((await errs([fan({ for_each: { ...FE, from_key: 'x' } })]))[0]).toMatch(/exactly one of from_key/);
    expect((await errs([fan({ for_each: { ...FE, from_var: 'nope' } })]))[0]).toMatch(/from_var names undeclared var "nope"/);
    expect((await errs([fan({ for_each: { from_key: 'l.{nope}', as: 'item', max: 3 } })]))[0]).toMatch(/from_key references undeclared var "\{nope\}"/);
    expect((await errs([fan({}, 'out.{run}')]))[0]).toMatch(/each branch needs its own output/);
    expect((await errs([fan({ when: { kind: 'deterministic', key: 'w.{item}', op: 'exists' } })])).some(e => /before its branches exist/.test(e))).toBe(true);
    const ask = { id: 'q', description: 'q', for_each: FE, action: { kind: 'human-input', question: { prompt: 'p', options: [{ id: 'y', label: 'Y' }] }, answer_to_key: 'a.{item}' } } as WorkflowStep;
    expect((await errs([ask])).some(e => /runs an agent step or an ai step/.test(e))).toBe(true);
    expect((await errs([fan({ for_each: { ...FE, join: { mode: 'count', count: 6 } } })]))[0]).toMatch(/for_each.join: count must be a whole number from 1 to 5/);
  });

  it('the item variables are declared for that step only', async () => {
    expect(await errs([fan({}, 'out.{run}.{item}')])).toEqual([]);
    expect((await errs([fan(), ai('g', ['f'], {}, 'g.{item}')])).some(e => /step "g": references undeclared var "\{item\}"/.test(e))).toBe(true);
  });

  it('caps the branch dispatches of a run at 10000 and the log events at what a log holds', async () => {
    const loops = [{ id: 'l', kind: 'for' as const, first: 'f', last: 'f', count: 101, max: 101 }];
    expect((await errs([fan({ for_each: { ...FE, max: 100 } })], { loops })).some(e => /may dispatch 10100 branches in one run .*more than 10000/.test(e))).toBe(true);
    const many = Array.from({ length: 50 }, (_, i) => ai(`f${i}`, undefined, { for_each: { ...FE, max: 100 }, retry: { max: 2, backoff_min: 0 } }, `o.${i}.{item_index}`));
    expect((await errs(many)).some(e => /may write \d+ events to the run's log/.test(e))).toBe(true);
    expect(worstCaseLogEvents({ steps: [fan()] })).toBeGreaterThan(worstCaseLogEvents({ steps: [ai('f')] }));
  });

  it('the blueprint shows the join and the fan-out', () => {
    const steps = [ai('a'), fan({ after: undefined }), ai('j', ['a', 'f'], { join: { mode: 'any', rest: 'cancel' } })];
    const bp = buildBlueprint({ id: 'wf', ...input(steps) } as unknown as WorkflowDef, []);
    expect(bp.nodes.find(n => n.stepId === 'f')?.forEach).toEqual(FE);
    expect(bp.nodes.find(n => n.stepId === 'j')?.join).toEqual({ mode: 'any', rest: 'cancel' });
    expect(bp.nodes.find(n => n.stepId === 'a')?.join).toBeUndefined();
  });
});

describe('the branches', () => {
  const list = (items: unknown[]) => ({ list: JSON.stringify(items) });

  it('a list in a variable becomes branches, objects as JSON; an empty list skips the step as empty-list', async () => {
    const run = runOf([fan()], list(['a', 7, { n: 1 }]));
    const r = run.resolved[0] as ResolvedStep;
    expect(await prepareBranches(run, run.defSnapshot.steps[0]!, r, ctxOf({}, run), NOW)).toBe('go');
    expect(run.steps.f!.branches!.map(b => [b.index, b.value, b.state])).toEqual([[0, 'a', 'pending'], [1, '7', 'pending'], [2, '{"n":1}', 'pending']]);
    const empty = runOf([fan(), ai('next', ['f'])], list([]));
    expect(await prepareBranches(empty, empty.defSnapshot.steps[0]!, r, ctxOf({}, empty), NOW)).toBe('empty');
    expect(empty.steps.f).toMatchObject({ state: 'skipped', skipReason: 'empty-list' });
    expect(ready(empty)).toEqual(['next']);
  });

  it('a list in a record, at a path; a missing record, a value that is no list, a list too long and a big item fail the step', async () => {
    const step = fan({ for_each: { from_key: 'lists.{run}', path: '$.data.items', as: 'item', max: 3 } });
    const prep = async (values: Record<string, unknown>) => {
      const run = runOf([step]);
      const out = await prepareBranches(run, step, run.resolved[0] as ResolvedStep, ctxOf(values, run), NOW);
      return { out, rs: run.steps.f! };
    };
    const ok = await prep({ 'lists.r1': { data: { items: ['x', 'y'] } } });
    expect(ok.out).toBe('go');
    expect(ok.rs.branches!.length).toBe(2);
    expect(ok.rs.reads).toContain('lists.r1');
    expect((await prep({})).rs.failure?.code).toBe('LIST_NOT_FOUND');
    expect((await prep({ 'lists.r1': { data: { items: 'x' } } })).rs.failure?.code).toBe('LIST_NOT_ARRAY');
    const long = await prep({ 'lists.r1': { data: { items: [1, 2, 3, 4] } } });
    expect(long.out).toBe('failed');
    expect(long.rs).toMatchObject({ state: 'input-red' });
    expect(long.rs.failure?.code).toBe('LIST_TOO_LONG');
    expect(long.rs.branches).toBeUndefined();
    expect((await prep({ 'lists.r1': { data: { items: ['x'.repeat(1001)] } } })).rs.failure?.code).toBe('LIST_ITEM_TOO_LARGE');
  });

  it('an item that completes a key with a star, or into a key the node trusts, is refused', async () => {
    const star = runOf([fan({}, 'out.{item}')], list(['a*']));
    await prepareBranches(star, star.defSnapshot.steps[0]!, star.resolved[0] as ResolvedStep, ctxOf({}, star), NOW);
    expect(star.steps.f!.failure?.code).toBe('BRANCH_KEY_REFUSED');
    const trusted = runOf([fan({}, '{item}.settings')], list(['openrouter']));
    await prepareBranches(trusted, trusted.defSnapshot.steps[0]!, trusted.resolved[0] as ResolvedStep, ctxOf({}, trusted), NOW);
    expect(trusted.steps.f!.failure?.code).toBe('BRANCH_KEY_REFUSED');
  });

  it('an agent step gets one task per branch per agent, each with its item, index, own deliverable key and branch', async () => {
    const step = { id: 'f', agent: ['w1', 'w2'], offer: 'o', description: 'f', for_each: FE,
      success_signal: { kind: 'deterministic', key: 'chars.{run}.{item_index}', op: 'nonempty' } } as WorkflowStep;
    const run = runOf([step], list(['ann', 'bo', 'cy']));
    const r = { stepId: 'f', agents: ['w1', 'w2'], offerId: 'o', success_signal: step.success_signal, required_to_function: 'none' as const, deliverableKey: 'offer.out' };
    expect(branchResolved(step, r)?.deliverableKey).toBe('chars.{run}.{item_index}');
    await prepareBranches(run, step, r, ctxOf({}, run), NOW);
    const tasks: AgentTaskRecord[] = [];
    const storage = { createAgentTask: async (t: AgentTaskRecord) => { tasks.push(t); }, appendTaskEvent: async () => undefined } as unknown as Storage;
    const ids = await dispatchBranches({ storage, config: { nodeId: 'n' } as AimeatConfig }, 'alice@n', run, step, r, () => undefined);
    expect(ids.length).toBe(6);
    expect(run.steps.f!.branches!.every(b => b.state === 'dispatched' && b.taskIds?.length === 2)).toBe(true);
    const scope = (t: AgentTaskRecord, name: string) => t.scope.find(s => s.name === name)?.value;
    expect(tasks.map(t => scope(t, 'deliverable_key'))).toEqual(['chars.r1.0', 'chars.r1.0', 'chars.r1.1', 'chars.r1.1', 'chars.r1.2', 'chars.r1.2']);
    expect(tasks.map(t => scope(t, 'var.item'))).toEqual(['ann', 'ann', 'bo', 'bo', 'cy', 'cy']);
    expect(tasks.map(t => scope(t, 'workflow-branch'))).toEqual(['0', '0', '1', '1', '2', '2']);
    expect(tasks.every(t => scope(t, 'var.item_index') === scope(t, 'workflow-branch'))).toBe(true);
    expect(run.vars.item).toBeUndefined();
  });

  it('a task\'s branch is judged with its own variables when its tasks ended, and survives a save and read of the run', async () => {
    const step = { id: 'f', agent: 'w1', offer: 'o', description: 'f', for_each: { ...FE, join: { mode: 'count' as const, count: 2 } },
      success_signal: { kind: 'deterministic', key: 'chars.{run}.{item}', op: 'nonempty' } } as WorkflowStep;
    let run = runOf([step, ai('after', ['f'])], list(['ann', 'bo', 'cy']));
    run.resolved = [{ stepId: 'f', agents: ['w1'], offerId: 'o', success_signal: step.success_signal, required_to_function: 'none' }];
    const tasks = new Map<string, AgentTaskRecord>();
    const storage = {
      createAgentTask: async (t: AgentTaskRecord) => { tasks.set(t.id, t); }, appendTaskEvent: async () => undefined,
      getAgentTask: async (id: string) => tasks.get(id) ?? null,
    } as unknown as Storage;
    await prepareBranches(run, step, run.resolved[0] as ResolvedStep, ctxOf({}, run), NOW);
    run.steps.f!.taskIds = await dispatchBranches({ storage, config: { nodeId: 'n' } as AimeatConfig }, 'alice@n', run, step, run.resolved[0] as ResolvedStep, () => undefined);
    run.steps.f!.state = 'dispatched';
    // A restart: the run record is saved and read back as JSON.
    run = JSON.parse(JSON.stringify(run)) as WorkflowRun;
    const memory: Record<string, unknown> = { 'chars.r1.bo': 'Bo' };
    const fd = (): FanDeps => ({ storage, config: { nodeId: 'n' } as AimeatConfig, ownerGhii: 'alice@n', run, resolved: new Map(run.resolved.map(r => [r.stepId, r as ResolvedStep])), ctx: ctxOf(memory, run) });
    const end = (i: number, status: string) => { const t = tasks.get(run.steps.f!.branches![i]!.taskIds![0]!)!; t.status = status as never; return t; };
    expect(await branchTaskEnded(fd(), 'f', end(1, 'done'))).toBe(true);
    expect(run.steps.f!.branches![1]!.state).toBe('green');
    expect(run.steps.f!.writes).toContain('chars.r1.bo');
    expect(await branchTaskEnded(fd(), 'f', end(0, 'done'))).toBe(true);
    expect(run.steps.f!.branches![0]).toMatchObject({ state: 'failed' });
    expect(run.steps.f!.branches![0]!.failure?.code).toBe('OUTPUT_MISSING');
    expect(run.steps.f!.state).toBe('dispatched');
    memory['chars.r1.cy'] = 'Cy';
    await branchTaskEnded(fd(), 'f', end(2, 'done'));
    expect(run.steps.f!.state).toBe('green');
    expect(await branchTaskEnded(fd(), 'f', end(2, 'done'))).toBe(false);
  });

  const decided = (states: Array<'green' | 'failed' | 'dispatched' | 'pending'>, extra: Partial<WorkflowStep> = {}, attempt = 0) => {
    const step = fan(extra);
    const run = runOf([step]);
    const rs = run.steps.f!;
    Object.assign(rs, { state: 'dispatched', attempt, branches: states.map((state, index) => ({ index, value: String(index), state })) });
    return { verdict: decideBranches(step, rs, NOW), rs };
  };

  it('the join over branches: all, any with cancel, count, unreachable and a retry of the failed branches', () => {
    expect(decided(['green', 'green', 'dispatched']).verdict).toBeNull();
    expect(decided(['green', 'green', 'green']).verdict).toBe('green');
    const any = decided(['dispatched', 'green', 'pending'], { for_each: { ...FE, join: { mode: 'any', rest: 'cancel' } } });
    expect(any.verdict).toBe('green');
    expect(any.rs.branches!.map(b => b.state)).toEqual(['skipped', 'green', 'skipped']);
    expect(any.rs.branches![0]!.skipReason).toBe('join-cancelled');
    const cont = decided(['dispatched', 'green'], { for_each: { ...FE, join: { mode: 'any' } } });
    expect(cont.rs.branches![0]!.state).toBe('dispatched');
    expect(decided(['green', 'failed', 'dispatched'], { for_each: { ...FE, join: { mode: 'count', count: 2 } } }).verdict).toBeNull();
    const red = decided(['green', 'failed', 'dispatched']);
    expect(red.verdict).toBe('red');
    expect(red.rs).toMatchObject({ state: 'output-red' });
    expect(red.rs.failure?.code).toBe('JOIN_UNREACHABLE');
    expect(red.rs.branches![2]!.state).toBe('skipped');
    expect(decided(['green', 'failed', 'dispatched'], { retry: { max: 1, backoff_min: 0 } }).verdict).toBeNull();
    const retry = decided(['green', 'failed', 'green'], { retry: { max: 1, backoff_min: 0 } });
    expect(retry.verdict).toBe('retry');
    expect(retry.rs.state).toBe('pending');
    expect(retry.rs.attempt).toBe(1);
    expect(retry.rs.branches!.map(b => b.state)).toEqual(['green', 'pending', 'green']);
    expect(decided(['green', 'failed', 'green'], { retry: { max: 1, backoff_min: 0 } }, 1).verdict).toBe('red');
  });

  it('an ai step\'s branch answer is judged with the branch\'s key; an earlier attempt\'s answer decides nothing', async () => {
    const step = fan();
    const run = runOf([step]);
    Object.assign(run.steps.f!, { state: 'dispatched', attempt: 1, branches: [{ index: 0, value: 'a', state: 'dispatched' }, { index: 1, value: 'b', state: 'dispatched' }] });
    const fd: FanDeps = { storage: { getAgent: async () => null } as unknown as Storage, config: { nodeId: 'n' } as AimeatConfig, ownerGhii: 'alice@n', run, resolved: new Map(run.resolved.map(r => [r.stepId, r as ResolvedStep])), ctx: ctxOf({ 'out.r1.1': 'B' }, run) };
    let wrote = 0;
    expect(await branchAnswered(fd, 'f', 1, { ok: true, call: 0, write: async () => { wrote++; } }, 'test')).toBe(false);
    expect(wrote).toBe(0);
    expect(await branchAnswered(fd, 'f', 1, { ok: true, call: 1, write: async () => { wrote++; } }, 'test')).toBe(true);
    expect(wrote).toBe(1);
    expect(run.steps.f!.branches![1]!.state).toBe('green');
    await branchAnswered(fd, 'f', 0, { ok: false, call: 1, info: { failure: { code: 'AI_STEP_FAILED', message: 'no' } } }, 'test');
    expect(run.steps.f!.branches![0]!.failure?.code).toBe('AI_STEP_FAILED');
    expect(run.steps.f!.state).toBe('output-red');
  });
});

describe('the cost cap and the run log', () => {
  it('a fan-out ai step holds one call per branch, and an answer releases its own branch only', () => {
    const run = runOf([fan()], {}, { maxCostUsd: 1 });
    const rs = run.steps.f!;
    rs.branches = [0, 1, 2].map(index => ({ index, value: String(index), state: 'pending' as const }));
    rs.estimateUsd = 0.2;
    // A call of this run already cost 0.2: past the probe of a paid fan-out (security review of L4b, F1), so the
    // branches are held side by side as this case was written for.
    rs.attemptMaxUsd = 0.2;
    expect(admitAiStep(run, 'f')).toBe('start');
    expect(rs.openCalls!.map(c => [c.branch, c.reservedUsd])).toEqual([[0, 0.2], [1, 0.2], [2, 0.2]]);
    aiCallAnswered(rs, 0, 0.15, 1);
    expect(rs.openCalls!.map(c => c.branch)).toEqual([0, 2]);
    expect(rs.costUsd).toBe(0.15);
    expect(branchCallOpen(rs, 1)).toBe(false);
    expect(branchCallOpen(rs, 2)).toBe(true);
    // 0.1 spent and three calls of 0.2 do not fit in 0.65: two start now, the third when an answer gives room back
    // (the staged start of the security review of L4, F1; the first version of this test expected all three to wait).
    const tight = runOf([fan()], {}, { maxCostUsd: 0.65 });
    tight.steps.f!.branches = [0, 1, 2].map(index => ({ index, value: String(index), state: 'pending' as const }));
    tight.steps.f!.estimateUsd = 0.2;
    tight.steps.f!.attemptMaxUsd = 0.2;
    tight.steps.other = { state: 'green', attempt: 0, reads: [], writes: [], costUsd: 0.1 };
    expect(admitAiStep(tight, 'f')).toBe('start');
    expect(tight.steps.f!.openCalls!.map(c => c.branch)).toEqual([0, 1]);
    expect(admitAiStep(tight, 'f')).toBe('wait');
  });

  it('the run log has one event per branch, between the step\'s own, and a skipped step says why', () => {
    const run = runOf([fan()]);
    const rs = run.steps.f!;
    Object.assign(rs, { state: 'dispatched', startedAt: NOW, branches: [0, 1].map(index => ({ index, value: String(index), state: 'dispatched', startedAt: NOW })) });
    const first = deriveRunEvents(undefined, run, 'alice@n', 'n', NOW);
    const dispatched = first.filter(e => e.kind === 'step-dispatched');
    expect(dispatched.map(e => e.detail?.branch)).toEqual([undefined, 0, 1]);
    expect(dispatched[0]!.detail?.branches).toBe(2);
    const mark = logMarkOf(run, first.length, 'h');
    expect(mark.steps.f!.branches).toBe('dd');
    rs.branches![1]!.state = 'green';
    const next = deriveRunEvents(mark, run, 'alice@n', 'n', NOW);
    expect(next.map(e => [e.kind, e.branch])).toEqual([['step-produced', 1]]);
    expect(next[0]!.fingerprint).toBe(true);
    const mark2 = logMarkOf(run, 9, 'h');
    rs.branches![0]!.state = 'green'; rs.state = 'green';
    const end = deriveRunEvents(mark2, run, 'alice@n', 'n', NOW);
    expect(end.filter(e => e.kind === 'step-produced').map(e => e.branch ?? 'step')).toEqual([0, 'step']);
    expect(end.find(e => e.kind === 'step-produced' && e.branch === undefined)?.detail).toMatchObject({ branches: 2, produced: 2 });
    const skipped = runOf([fan()]);
    Object.assign(skipped.steps.f!, { state: 'skipped', skipReason: 'empty-list' });
    expect(deriveRunEvents(undefined, skipped, 'alice@n', 'n', NOW).find(e => e.kind === 'step-skipped')?.detail).toEqual({ reason: 'empty-list' });
  });

  it('a caller who does not read as the owner gets the items withheld', () => {
    const run = runOf([fan()]);
    run.steps.f!.branches = [{ index: 0, value: 'secret item', state: 'failed', failure: { code: 'X', message: 'quotes the item', at: NOW } }];
    const shown = withoutObservedValues(run);
    expect(shown.steps.f!.branches![0]!.value).not.toContain('secret');
    expect(shown.steps.f!.branches![0]!.failure!.message).not.toContain('quotes');
    expect(run.steps.f!.branches![0]!.value).toBe('secret item');
  });
});
