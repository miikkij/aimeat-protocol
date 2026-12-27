/**
 * @file test/unit/workflow-cost-guards.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The cost guards on a paid loop or fan-out (workflow pipelines plan, landing L4b):
 *     - which steps are paid (an ai step, an llm leaf in a step's or its offer's checks) and which loops and
 *       fan-outs repeat them; how many paid calls and agent tasks a run may make;
 *     - the save: COST_CAP_REQUIRED, COST_CONFIRMATION_REQUIRED and the match within a cent, or null with N;
 *       a workflow without a paid repetition passes and shows nothing;
 *     - the price: from past runs, from the model's price, or none (null, never invented);
 *     - the confirmed structure: it holds whatever the price, and a structural change asks again;
 *     - in a run: the 80 % notice once; by default a stop at the cap within it, told once; with on_cost_limit
 *       ask the pause at the cap, a raise (and a bad answer refused before any write), a stop; a workflow
 *       without a paid repetition still ends stopped as before;
 *     - no progress: equal fingerprints, and the loop's continue and stop;
 *     - a reported cost of an agent task kept on the step and the run, never counted toward the cap.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-cost-guards.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-20 — Two triggers at once on a real SQLite storage record one refused run (the nightly saw two on PostgreSQL); a run of the same version after it lets the next refusal be told.
 *   v1.1.0 — 2026-12-09 — In a tree of sub-workflows the 80 % notice counts what the other runs spent, not what they hold.
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L4b).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Storage, AgentTaskRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowDef, WorkflowDefInput, WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';
import type { WorkflowLoop } from '../../src/models/workflow-loop.js';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { notify } from '../../src/services/notify.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { listStoredRuns, saveRun } from '../../src/services/workflow-authority/run-store.js';
import { paidSteps, paidRepetitions, maxPaidCalls, needsConfirmation, maxAgentTasks, llmLeafCount } from '../../src/services/workflow/internal/cost-paid.js';
import { costViewOf, tasksViewOf, priceOfCall } from '../../src/services/workflow/internal/cost-estimate.js';
import { costGuardAtSave } from '../../src/services/workflow/internal/cost-save.js';
import { watchCost, atCostCap, answerCostCap, hasPaidRepetition, refuseUncappedStart } from '../../src/services/workflow/internal/cost-guards.js';
import { admitAiStep, runCapUsd, aiCallAnswered } from '../../src/services/workflow/run-cost.js';
import { sameOutput, paidInBlock } from '../../src/services/workflow/internal/loop-progress.js';
import { answerLoopLimit } from '../../src/services/workflow/internal/engine-loops.js';
import { agentStepReport } from '../../src/services/workflow/internal/agent-step-report.js';
import { deriveRunEvents, logMarkOf } from '../../src/services/workflow/internal/run-log.js';

const NOW = '2026-12-08T12:00:00.000Z';
const config = { nodeId: 'n1' } as AimeatConfig;
const storage = { getMemory: async () => null } as unknown as Storage;
const deps = { storage, config };

const ai = (id: string, after?: string[], extra: Partial<WorkflowStep> = {}, model?: string): WorkflowStep => ({
  id, ...(after ? { after } : {}), description: id, required_to_function: 'none',
  action: { kind: 'ai', prompt: `Write ${id}.`, result_to_key: `out.${id}.{run}`, ...(model ? { model } : {}) }, ...extra,
} as WorkflowStep);
const agent = (id: string, after?: string[], extra: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id, ...(after ? { after } : {}), description: id, agent: 'bot', offer: 'work', ...extra,
} as WorkflowStep);
const human = (id: string, after?: string[]): WorkflowStep => ({
  id, ...(after ? { after } : {}), description: id, required_to_function: 'none',
  action: { kind: 'human-input', question: { prompt: 'ok?', options: [{ id: 'y', label: 'Yes' }] }, answer_to_key: `a.${id}.{run}` },
} as WorkflowStep);
const LLM = { kind: 'llm' as const, key: 'x', ask: 'good?' };
const loop = (max: number, first = 'draft', last = 'check'): WorkflowLoop => ({ id: 'l', kind: 'while', first, last, max, while: { kind: 'deterministic', key: 'go', op: 'exists' } });
const input = (steps: WorkflowStep[], extra: Partial<WorkflowDefInput> = {}): WorkflowDefInput =>
  ({ title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, ...extra } as WorkflowDefInput);

function runOf(steps: WorkflowStep[], extra: Partial<WorkflowDef> = {}): WorkflowRun {
  const def = { id: 'wf', ...input(steps), ...extra } as unknown as WorkflowDef;
  const rs: Record<string, WorkflowRunStep> = {};
  for (const s of steps) rs[s.id] = { state: 'pending', attempt: 0, reads: [], writes: [] };
  return { runId: 'r1', workflowId: 'wf', defSnapshot: def, resolved: [], vars: { run: 'r1' }, mode: 'full-live', keyPrefix: '', status: 'running', steps: rs, startedAt: NOW } as WorkflowRun;
}

beforeEach(() => { vi.mocked(notify).mockClear(); });

describe('paid steps and paid repetitions', () => {
  it('an ai step and a step with an llm leaf are paid; an agent and a human step are not', () => {
    const def = { steps: [ai('draft'), agent('check', ['draft'], { success_signal: { all: [LLM, LLM] } }), human('ok', ['check']), agent('plain', ['ok'])], loops: [loop(5)] };
    const paid = paidSteps(def);
    expect(paid.map(p => p.id)).toEqual(['draft', 'check']);
    expect(paid.find(p => p.id === 'check')!.llmLeaves).toBe(2);
    expect(llmLeafCount({ any: [LLM, { when: LLM, then: LLM }] } as never)).toBe(3);
  });
  it('an agent step whose offer brings an llm leaf is paid through its resolved checks', () => {
    const def = { steps: [agent('work')], loops: [{ ...loop(3), first: 'work', last: 'work' }] };
    expect(paidSteps(def)).toEqual([]);
    expect(paidSteps(def, [{ stepId: 'work', success_signal: LLM }]).map(p => p.id)).toEqual(['work']);
  });
  it('a loop that holds a paid step and a paid fan-out are paid repetitions; a loop of agent steps is not', () => {
    const fan = ai('fan', undefined, { for_each: { from_var: 'list', as: 'x', max: 4 } });
    expect(paidRepetitions({ steps: [ai('draft'), ai('check', ['draft'])], loops: [loop(5)] }, paidSteps({ steps: [ai('draft'), ai('check', ['draft'])], loops: [loop(5)] })))
      .toEqual([{ kind: 'loop', id: 'l', paid_steps: ['draft', 'check'] }]);
    expect(paidRepetitions({ steps: [fan] }, paidSteps({ steps: [fan] }))).toEqual([{ kind: 'for_each', id: 'fan', paid_steps: ['fan'] }]);
    const agents = { steps: [agent('draft'), agent('check', ['draft'])], loops: [loop(5)] };
    expect(paidRepetitions(agents, paidSteps(agents))).toEqual([]);
    expect(paidRepetitions({ steps: [ai('one')] }, paidSteps({ steps: [ai('one')] }))).toEqual([]);
  });
  it('counts the paid calls over rounds, branches and attempts, and asks a confirmation past 20 runs of one step', () => {
    const def = { steps: [ai('draft', undefined, { retry: { max: 1, backoff_min: 0 } }), ai('check', ['draft'], { success_signal: LLM })], loops: [loop(30)] };
    const paid = paidSteps(def);
    // draft: 30 rounds x 2 attempts = 60; check: (1 call + 1 judge) x 30 = 60.
    expect(maxPaidCalls(paid)).toBe(120);
    expect(needsConfirmation(paid).map(p => p.id)).toEqual(['draft', 'check']);
    expect(needsConfirmation(paidSteps({ ...def, loops: [loop(20)] }))).toEqual([]);
    const fan = { steps: [ai('fan', undefined, { for_each: { from_var: 'list', as: 'x', max: 7 } })], loops: [{ ...loop(3), first: 'fan', last: 'fan' }] };
    expect(needsConfirmation(paidSteps(fan)).map(p => p.rounds * p.branches)).toEqual([21]);
  });
  it('counts the agent tasks of repeated agent steps', () => {
    const def = { steps: [agent('w', undefined, { agent: ['a', 'b'], retry: { max: 1, backoff_min: 0 } } as never), agent('r', ['w']), agent('out', ['r'])], loops: [loop(4, 'w', 'r')] };
    expect(maxAgentTasks(def)).toBe(4 * 2 * 2 + 4);
    expect(tasksViewOf({ steps: [agent('solo')] })).toBeNull();
  });
});

describe('the price', () => {
  const past = (cost: number): WorkflowRun => ({
    ...runOf([ai('draft'), ai('check', ['draft'])]), status: 'done',
    steps: { draft: { state: 'green', attempt: 0, reads: [], writes: [], attemptMaxUsd: cost }, check: { state: 'green', attempt: 0, reads: [], writes: [], attemptMaxUsd: cost * 2 } },
  } as WorkflowRun);
  const def = { id: 'wf', steps: [ai('draft'), ai('check', ['draft'])], loops: [loop(10)], maxCostUsd: 1 };

  it('from past runs: per round, the worst case and the rounds the cap pays for', async () => {
    const c = (await costViewOf(deps, 'alice@n1', def, [], [past(0.01)]))!;
    expect(c.basis).toBe('past-runs');
    expect(c.per_round_usd).toBeCloseTo(0.03, 9);
    expect(c.worst_case_usd).toBeCloseTo(0.3, 9);
    expect(c.rounds_covered_by_cap).toBe(33);
    expect(c.max_paid_calls).toBe(20);
    expect(c.confirmation_needed).toBe(false);
  });
  it('from the model\'s price when no run gives one, and says what it does not count', async () => {
    const priced = { ...def, steps: [ai('draft', undefined, {}, 'gpt-4o-mini'), ai('check', ['draft'], { action: { kind: 'ai', prompt_key: 'p', result_to_key: 'o.{run}', model: 'gpt-4o-mini' } } as never)] };
    const c = (await costViewOf(deps, 'alice@n1', priced, [], []))!;
    expect(c.basis).toBe('model-price');
    const one = priceOfCall('gpt-4o-mini', undefined, 'Write draft.'.length, 1000)!;
    expect(one).toBeGreaterThan(0);
    expect(c.worst_case_usd).not.toBeNull();
    expect(c.note).toMatch(/prompt text only/);
  });
  it('none: null amounts and a note that names the step, never a guessed number', async () => {
    const c = (await costViewOf(deps, 'alice@n1', { ...def, steps: [ai('draft', undefined, {}, 'stub/unpriced'), ai('check', ['draft'], {}, 'stub/unpriced')] }, [], []))!;
    expect(c.basis).toBe('none');
    expect(c.per_round_usd).toBeNull();
    expect(c.worst_case_usd).toBeNull();
    expect(c.rounds_covered_by_cap).toBeNull();
    expect(c.note).toMatch(/No estimate.*"draft"/);
  });
  it('a workflow without a paid repetition has no price to show', async () => {
    expect(await costViewOf(deps, 'alice@n1', { steps: [ai('one')] }, [], [])).toBeNull();
  });
});

describe('the save', () => {
  const steps = [ai('draft', undefined, {}, 'stub/unpriced'), ai('check', ['draft'], {}, 'stub/unpriced')];

  it('COST_CAP_REQUIRED for a paid loop without maxCostUsd, naming the steps', async () => {
    const r = await costGuardAtSave(deps, 'alice@n1', 'wf', input(steps, { loops: [loop(5)] }), []);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('COST_CAP_REQUIRED');
    expect(r.message).toMatch(/"draft", "check"/);
    expect(r.message).toMatch(/up to 10 paid AI calls/);
  });
  it('a workflow without a loop or fan-out needs no cap, as before', async () => {
    const r = await costGuardAtSave(deps, 'alice@n1', 'wf', input([ai('one')]), []);
    expect(r).toEqual({ ok: true, cost: null, tasks: null });
  });
  it('past 20 runs of a paid step: COST_CONFIRMATION_REQUIRED, with no estimate the null form with N', async () => {
    const def = input(steps, { loops: [loop(30)], maxCostUsd: 2 });
    const r = await costGuardAtSave(deps, 'alice@n1', 'wf', def, []);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('COST_CONFIRMATION_REQUIRED');
    expect(r.message).toContain('"cost_confirmation": {"worst_case_usd":null,"max_paid_calls":60,"structure":"');
    expect((await costGuardAtSave(deps, 'alice@n1', 'wf', { ...def, cost_confirmation: { worst_case_usd: null, max_paid_calls: 59 } }, [])).ok).toBe(false);
    expect((await costGuardAtSave(deps, 'alice@n1', 'wf', { ...def, cost_confirmation: { worst_case_usd: null, max_paid_calls: 60 } }, [])).ok).toBe(true);
  });
  it('with an estimate the confirmation matches within a cent, and a raised price needs a new one', async () => {
    const priced = [ai('draft', undefined, {}, 'gpt-4o'), ai('check', ['draft'], {}, 'gpt-4o')];
    const def = input(priced, { loops: [loop(30)], maxCostUsd: 5 });
    const r = await costGuardAtSave(deps, 'alice@n1', 'wf', def, []);
    expect(r.ok).toBe(false);
    const worst = (r as { cost: { worst_case_usd: number } }).cost.worst_case_usd;
    expect(worst).toBeGreaterThan(0);
    expect((await costGuardAtSave(deps, 'alice@n1', 'wf', { ...def, cost_confirmation: { worst_case_usd: worst + 0.009 } }, [])).ok).toBe(true);
    expect((await costGuardAtSave(deps, 'alice@n1', 'wf', { ...def, cost_confirmation: { worst_case_usd: worst + 0.02 } }, [])).ok).toBe(false);
    // More rounds: the old confirmation no longer matches.
    const more = await costGuardAtSave(deps, 'alice@n1', 'wf', { ...def, loops: [loop(60)], cost_confirmation: { worst_case_usd: worst } }, []);
    expect(more.ok).toBe(false);
    expect((more as { message: string }).message).toMatch(/structure confirmed before is not this one/);
  });
});

describe('the confirmed structure', () => {
  const steps = [ai('draft', undefined, {}, 'stub/unpriced'), ai('check', ['draft'], {}, 'stub/unpriced')];
  const def = input(steps, { loops: [loop(30)], maxCostUsd: 2 });
  it('the refusal states the structure; it holds whatever the price, and only for the same structure', async () => {
    const r = await costGuardAtSave(deps, 'alice@n1', 'wf', def, []);
    const conf = (r as { cost: { confirmation: { structure: string } } }).cost.confirmation;
    expect(conf.structure).toMatch(/^[0-9a-f]{64}$/);
    expect((r as { message: string }).message).toContain(conf.structure);
    // The structure confirmed: accepted with a stale price, and the save keeps it.
    const ok = await costGuardAtSave(deps, 'alice@n1', 'wf', { ...def, cost_confirmation: { worst_case_usd: 123, structure: conf.structure } }, []);
    expect(ok).toMatchObject({ ok: true, confirmed: { structure: conf.structure, max_paid_calls: 60 } });
    // Nothing sent: the structure the stored definition confirmed still holds.
    expect((await costGuardAtSave(deps, 'alice@n1', 'wf', def, [], { structure: conf.structure, worst_case_usd: null })).ok).toBe(true);
    // Another round limit, another model: asked again.
    expect((await costGuardAtSave(deps, 'alice@n1', 'wf', { ...def, loops: [loop(31)] }, [], { structure: conf.structure, worst_case_usd: null })).ok).toBe(false);
    const other = input([ai('draft', undefined, {}, 'stub/other'), ai('check', ['draft'], {}, 'stub/unpriced')], { loops: [loop(30)], maxCostUsd: 2 });
    expect((await costGuardAtSave(deps, 'alice@n1', 'wf', { ...other, cost_confirmation: { worst_case_usd: null, structure: conf.structure } }, [])).ok).toBe(false);
  });
});

describe('in a run', () => {
  const paidLoop = (cap: number, mode: 'stop' | 'ask' = 'ask') => runOf([ai('draft'), ai('check', ['draft'])], { loops: [loop(5)], maxCostUsd: cap, on_cost_limit: mode });

  it('by default stops at the cap within it, says so, and tells the holder once', async () => {
    const run = paidLoop(1, 'stop');
    run.steps.draft!.costUsd = 1.05; run.steps.draft!.state = 'green';
    expect(await atCostCap(deps, 'alice@n1', run, ['check'], NOW)).toBe('stopped');
    expect(run.status).toBe('stopped');
    expect(run.reason).toMatch(/^cost-cap-reached/);
    expect(run.steps.check!.state).toBe('skipped');
    expect(vi.mocked(notify).mock.calls.filter(c => (c[2] as { i18n?: { key?: string } }).i18n?.key === 'workflow_cost_cap_reached')).toHaveLength(1);
    expect(deriveRunEvents(undefined, run, 'alice@n1', 'n1', NOW).map(e => e.kind)).toContain('cost-cap-reached');
  });
  it('in a paid loop a step expected to cost more than the whole cap does not start alone; outside loops it still does', () => {
    const run = paidLoop(1, 'stop');
    run.steps.draft!.estimateUsd = 2;
    expect(admitAiStep(run, 'draft')).toBe('wait');
    expect(run.steps.draft!.openCalls).toBeUndefined();
    const plain = runOf([ai('one')], { maxCostUsd: 1 });
    plain.steps.one!.estimateUsd = 2;
    expect(admitAiStep(plain, 'one')).toBe('start');
  });
  it('with a paid repetition, a step whose own last call cost more than what is left waits: the cap is not passed', () => {
    const run = paidLoop(0.025, 'stop');
    run.steps.draft!.costUsd = 0.02; run.steps.draft!.attemptMaxUsd = 0.01;
    expect(admitAiStep(run, 'draft')).toBe('wait');
  });

  it('tells the holder once at 80 % of the cap', async () => {
    const run = paidLoop(1, 'stop');
    run.steps.draft!.costUsd = 0.5;
    expect(await watchCost(deps, 'alice@n1', run)).toBe(false);
    run.steps.check!.costUsd = 0.31;
    expect(await watchCost(deps, 'alice@n1', run)).toBe(true);
    expect(run.costGuard?.warnedAt).toBeTruthy();
    expect(await watchCost(deps, 'alice@n1', run)).toBe(false);
    expect(vi.mocked(notify)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notify).mock.calls[0]![2]).toMatchObject({ type: 'workflow_cost_warning', i18n: { key: 'workflow_cost_warning' } });
    // A first run's equal share of the cap is not counted as spend.
    const fresh = paidLoop(1);
    expect(admitAiStep(fresh, 'draft')).toBe('start');
    expect(await watchCost(deps, 'alice@n1', fresh)).toBe(false);
  });
  it('in a tree of sub-workflows, what the other runs hold is no spend: the notice waits for 80 % spent', async () => {
    // The root has spent 0.04 of 0.20 in all (0.012 itself); its children hold the rest of the room for a first call.
    const run = paidLoop(0.2, 'stop');
    run.steps.draft!.costUsd = 0.012;
    run.treeCost = { extraUsd: 0.028 + 0.15, heldElsewhereUsd: 0.15, capUsd: 0.2, at: NOW };
    expect(await watchCost(deps, 'alice@n1', run)).toBe(false);
    expect(run.costGuard?.warnedAt).toBeUndefined();
    // The rest of the tree has spent 0.15 more: 0.19 of 0.20 is past 80 %, and the notice says the spend, holds apart.
    run.treeCost = { extraUsd: 0.178, heldElsewhereUsd: 0, capUsd: 0.2, at: NOW };
    expect(await watchCost(deps, 'alice@n1', run)).toBe(true);
    expect(vi.mocked(notify).mock.calls[0]![2]).toMatchObject({ i18n: { vars: { spent: '$0.19' } } });
  });
  it('a workflow without a paid repetition is never warned and still ends stopped at its cap', async () => {
    const run = runOf([ai('one'), ai('two', ['one'])], { maxCostUsd: 1 });
    run.steps.one!.costUsd = 1.2; run.steps.one!.state = 'green';
    expect(hasPaidRepetition(run)).toBe(false);
    expect(await watchCost(deps, 'alice@n1', run)).toBe(false);
    expect(await atCostCap(deps, 'alice@n1', run, ['two'], NOW)).toBe('stopped');
    expect(run.status).toBe('stopped');
  });
  it('pauses at the cap with a question, a raise lets the step start, a bad answer changes nothing', async () => {
    const run = paidLoop(1);
    run.steps.draft!.costUsd = 1.05; run.steps.draft!.state = 'green';
    expect(admitAiStep(run, 'check')).toBe('wait');
    expect(await atCostCap(deps, 'alice@n1', run, ['check'], NOW)).toBe('paused');
    expect(run.status).toBe('running');
    const rs = run.steps.check!;
    expect(rs.state).toBe('waiting-human');
    expect(rs.human?.cost).toMatchObject({ held: 'pending', capUsd: 1 });
    expect(rs.human?.question.options.map(o => o.id)).toEqual(['raise', 'stop']);
    for (const other of ['', 'abc', '0', '-3', '10001']) {
      expect(answerCostCap(run, 'check', { picks: ['raise'], other, by: 'alice@n1' })).toMatchObject({ ok: false, code: 'BAD_ANSWER' });
    }
    expect(answerCostCap(run, 'check', { picks: [], by: 'alice@n1' })).toMatchObject({ ok: false, code: 'BAD_ANSWER' });
    expect(run.costGuard).toBeUndefined();
    expect(rs.state).toBe('waiting-human');
    expect(answerCostCap(run, 'check', { picks: ['raise'], other: '2', by: 'alice@n1' })).toEqual({ ok: true, stopped: false });
    expect(runCapUsd(run)).toBe(3);
    expect(run.costGuard?.raises?.[0]).toMatchObject({ usd: 2, by: 'alice@n1' });
    expect(rs.state).toBe('pending');
    expect(admitAiStep(run, 'check')).toBe('start');
    // The log says the cap was reached and raised.
    const kinds = deriveRunEvents(undefined, run, 'alice@n1', 'n1', NOW).map(e => e.kind);
    expect(kinds).toContain('cost-cap-raised');
    const mark = logMarkOf(run, 5, 'h');
    expect(deriveRunEvents(mark, run, 'alice@n1', 'n1', NOW).map(e => e.kind)).not.toContain('cost-cap-raised');
  });
  it('an answer to a step id that is not a step of the run writes nothing (CodeQL prototype-polluting-assignment)', async () => {
    const run = paidLoop(1);
    run.steps.draft!.costUsd = 1.05; run.steps.draft!.state = 'green';
    await atCostCap(deps, 'alice@n1', run, ['check'], NOW);
    // An inherited name must not reach Object.prototype, even when something there looks like a waiting step.
    const proto = Object.prototype as Record<string, unknown>;
    proto.human = { cost: { held: 'pending', capUsd: 1 } };
    proto.state = 'waiting-human';
    try {
      for (const id of ['__proto__', 'constructor', 'prototype', 'toString', 'nope']) {
        expect(answerCostCap(run, id, { picks: ['raise'], other: '2', by: 'alice@n1' })).toMatchObject({ ok: false, code: 'NOT_WAITING' });
      }
      expect(proto.state).toBe('waiting-human');
      expect((proto.human as { answeredAt?: string }).answeredAt).toBeUndefined();
    } finally {
      delete proto.human;
      delete proto.state;
    }
    expect(run.costGuard).toBeUndefined();
    expect(run.steps.check!.state).toBe('waiting-human');
  });
  it('a stop cancels the run and skips what is open', async () => {
    const run = paidLoop(1);
    run.steps.draft!.costUsd = 1.05; run.steps.draft!.state = 'green';
    await atCostCap(deps, 'alice@n1', run, ['check'], NOW);
    const events = deriveRunEvents(undefined, run, 'alice@n1', 'n1', NOW);
    expect(events.find(e => e.kind === 'cost-cap-reached')?.detail).toMatchObject({ cap_usd: 1 });
    expect(answerCostCap(run, 'check', { picks: ['stop'], by: 'alice@n1' })).toEqual({ ok: true, stopped: true });
    expect(run.status).toBe('cancelled');
    expect(run.steps.check!.state).toBe('skipped');
    expect(run.reason).toMatch(/cost limit/);
  });
  it('an answer releases its hold as before (the guards change no hold)', () => {
    const run = paidLoop(1);
    expect(admitAiStep(run, 'draft')).toBe('start');
    expect(aiCallAnswered(run.steps.draft!, 0, 0.1)).toBe(true);
    expect(run.steps.draft!.openCalls).toBeUndefined();
  });
});

describe('at a run\'s start', () => {
  const logRun = vi.fn(async () => undefined);
  it('a paid loop with no cap does not start by hand (COST_CAP_REQUIRED); a capped one or one without a paid repetition does', async () => {
    const def = { id: 'wf', ...input([ai('draft'), ai('check', ['draft'])], { loops: [loop(5)] }) } as unknown as WorkflowDef;
    const r = await refuseUncappedStart(deps, 'alice@n1', def, 1, [], true, logRun);
    expect(r).toMatchObject({ code: 'COST_CAP_REQUIRED' });
    expect((r as { error: string[] }).error[0]).toMatch(/"draft", "check"/);
    expect(await refuseUncappedStart(deps, 'alice@n1', { ...def, maxCostUsd: 1 }, 1, [], true, logRun)).toBeNull();
    expect(await refuseUncappedStart(deps, 'alice@n1', { ...def, loops: undefined }, 1, [], true, logRun)).toBeNull();
    expect(logRun).not.toHaveBeenCalled();
  });
  it('two triggers at once record one refused run, one log and one notice; a new definition version is refused anew', async () => {
    const real = new SqliteStorage(':memory:');
    const d = { storage: real as unknown as Storage, config };
    const def = { id: 'wf', ...input([ai('draft')], { loops: [loop(5, 'draft', 'draft')] }) } as unknown as WorkflowDef;
    const log = vi.fn(async () => undefined);
    const [a, b] = await Promise.all([1, 2].map(() => refuseUncappedStart(d, 'alice@n1', def, 3, [], false, log)));
    expect(a).toMatchObject({ skipped: true });
    expect(b).toMatchObject({ skipped: true, runId: (a as { runId: string }).runId });
    const refused = async (): Promise<WorkflowRun[]> => (await listStoredRuns(real, 'alice@n1', 'wf')).filter(r => r.status === 'refused');
    expect(await refused()).toHaveLength(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notify)).toHaveBeenCalledTimes(1);
    await refuseUncappedStart(d, 'alice@n1', def, 3, [], false, log);
    expect(await refused()).toHaveLength(1);
    // A run of the same version came after the refusal (its offer stopped spending AI): a new refusal is
    // written and told, as it was before the id named the refusal.
    const later = new Date(Date.now() + 60_000).toISOString();
    await saveRun(real, 'alice@n1', { ...runOf([ai('draft')]), runId: 'done-1', defVersion: 3, status: 'done', startedAt: later, endedAt: later });
    await refuseUncappedStart(d, 'alice@n1', def, 3, [], false, log);
    expect(await refused()).toHaveLength(2);
    expect(vi.mocked(notify)).toHaveBeenCalledTimes(2);
    await refuseUncappedStart(d, 'alice@n1', def, 4, [], false, log);
    expect(await refused()).toHaveLength(3);
    expect(vi.mocked(notify)).toHaveBeenCalledTimes(3);
  });
});

describe('no progress', () => {
  it('equal fingerprints of every paid step, both rounds present', () => {
    expect(sameOutput(undefined, { a: 'x' })).toBe(false);
    expect(sameOutput({ a: 'x', b: 'y' }, { a: 'x', b: 'y' })).toBe(true);
    expect(sameOutput({ a: 'x', b: 'y' }, { a: 'x', b: 'z' })).toBe(false);
    expect(sameOutput({ a: null }, { a: null })).toBe(false);
    const run = runOf([agent('w'), ai('r', ['w'])], { loops: [loop(5, 'w', 'r')] });
    expect(paidInBlock(run, ['w', 'r'])).toEqual(['r']);
  });
  it('the question takes continue or stop, refuses anything else before writing', async () => {
    const run = runOf([ai('draft'), ai('check', ['draft'])], { loops: [loop(5)], maxCostUsd: 1 });
    run.loops = { l: { round: 2, status: 'asking', asking: 'no-progress', held: 'green', total: 2 } };
    const asked = (): WorkflowRunStep['human'] => ({ question: { header: 'No progress', prompt: 'p', options: [{ id: 'continue', label: 'c' }, { id: 'stop', label: 's' }] }, askedAt: NOW, loop: 'l', noProgress: true });
    run.steps.check = { ...run.steps.check!, state: 'waiting-human', human: asked() };
    const flush = vi.fn(async () => undefined);
    const d = { storage, config, flush };
    expect(await answerLoopLimit(d, run, 'check', { picks: ['accept'], by: 'alice@n1' })).toMatchObject({ ok: false, code: 'BAD_ANSWER' });
    expect(run.loops.l!.status).toBe('asking');
    expect(await answerLoopLimit(d, run, 'check', { picks: ['continue'], by: 'alice@n1' })).toEqual({ ok: true, stopped: false });
    expect(run.loops.l).toMatchObject({ round: 3, status: 'running' });
    expect(run.loops.l!.asking).toBeUndefined();
    expect(run.steps.draft!.state).toBe('pending');
    run.loops.l = { round: 3, status: 'asking', asking: 'no-progress', held: 'green', total: 3 };
    run.steps.check = { ...run.steps.check!, state: 'waiting-human', human: asked() };
    expect(await answerLoopLimit(d, run, 'check', { picks: ['stop'], by: 'alice@n1' })).toEqual({ ok: true, stopped: true });
    expect(run.status).toBe('cancelled');
    expect(run.reason).toMatch(/no progress/);
  });
  it('the log says no-progress instead of loop-limit-reached', () => {
    const run = runOf([ai('draft'), ai('check', ['draft'])], { loops: [loop(5)], maxCostUsd: 1 });
    run.loops = { l: { round: 2, status: 'running', total: 2 } };
    const mark = logMarkOf(run, 3, 'h');
    run.loops.l = { round: 2, status: 'asking', asking: 'no-progress', total: 2 };
    expect(deriveRunEvents(mark, run, 'alice@n1', 'n1', NOW).map(e => e.kind)).toEqual(['no-progress']);
  });
});

describe('a reported cost', () => {
  it('is kept on the step and the run as reported, and the cap does not count it', async () => {
    const run = runOf([agent('w')], { maxCostUsd: 1 });
    const task = (cost?: number) => ({ id: 't', status: 'done', telemetry: { ...(cost !== undefined ? { costUsd: cost } : {}), model: 'm' } }) as unknown as AgentTaskRecord;
    await agentStepReport(deps, run, run.steps.w!, [task(0.4), task(0.25)]);
    expect(run.steps.w!.reportedCostUsd).toBeCloseTo(0.65, 9);
    expect(run.reportedCostUsd).toBeCloseTo(0.65, 9);
    await agentStepReport(deps, run, run.steps.w!, [task()]);
    expect(run.reportedCostUsd).toBeCloseTo(0.65, 9);
    expect(runCapUsd(run)).toBe(1);
    run.steps.w!.state = 'green';
    const produced = deriveRunEvents(undefined, run, 'alice@n1', 'n1', NOW).find(e => e.kind === 'step-produced');
    expect(produced?.detail).toMatchObject({ reported_cost_usd: 0.65 });
  });
});
