/**
 * @file test/unit/workflow-loops.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Workflow loops (workflow pipelines plan 5.2, landing L3): what a save refuses
 *   (loop-validation.ts through validateWorkflow), and the round logic of the engine (engine-loops.ts):
 *     - a for loop runs its block exactly count times, each round with its round variable and the keys
 *       the step wrote the round before; a count variable is read at the start and refused out of range;
 *     - a while loop ends when its condition does not hold, and at its limit puts its last step on hold
 *       with a question to the owner, which accept, more (with a number) and stop answer;
 *     - nested loops: the inner loop starts over in every round of the outer one;
 *     - a failed step inside the block ends the loop, and a rerun of it opens the loop again;
 *     - an agent task from round 2 carries the round, the previous output and the loop's feedback record;
 *     - the run log's events carry their round and the loop events.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-loops.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-23 — The storage stub answers listAllMemory: who a question goes to reads the workspace's own read rule.
 *   v1.1.0 — 2026-12-08 — The security review of L3: nested limits after "more", an answer with no pick, a call
 *     of an earlier round, a full run log, and a limit question whose owner left.
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L3).
 */
import { describe, it, expect } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowDef, WorkflowDefInput, WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';
import type { WorkflowLoop } from '../../src/models/workflow-loop.js';
import { WorkflowDefInputSchema } from '../../src/models/workflow-schemas.js';
import { validateWorkflow, collectSignalKeys } from '../../src/services/workflow/store.js';
import { loopBlock, loopErrors, maxRounds, stepRound, worstCaseLogEvents } from '../../src/services/workflow/internal/loop-validation.js';
import { initLoops, advanceLoops, answerLoopLimit, limitAskees, type LoopDeps } from '../../src/services/workflow/internal/engine-loops.js';
import { callIdOf, staleCall, markCallOpen, aiCallAnswered, currentCallOpen } from '../../src/services/workflow/run-cost.js';
import { appendRunLog, MAX_EVENTS_PER_RUN } from '../../src/services/workflow/internal/run-log.js';
import { resolveRunVars } from '../../src/services/workflow-authority/engine-util.js';
import { feedbackScope } from '../../src/services/workflow/internal/step-outcome.js';
import { deriveRunEvents, logMarkOf } from '../../src/services/workflow/internal/run-log.js';
import { buildBlueprint } from '../../src/services/workflow/blueprint.js';
import { resetForRerun } from '../../src/services/workflow/internal/engine-rerun.js';
import type { SignalEvalCtx } from '../../src/services/workflow/signal-eval.js';

const ask = (id: string, after?: string[]): WorkflowStep => ({
  id, ...(after ? { after } : {}), description: id, required_to_function: 'none',
  action: { kind: 'human-input', question: { prompt: 'ok?', options: [{ id: 'y', label: 'Yes' }] }, answer_to_key: `a.${id}.{run}` },
} as WorkflowStep);

/** write -> review -> publish, the loop `l` over write..review. */
function input(loops: Array<Partial<WorkflowLoop>>, extra: Partial<WorkflowDefInput> = {}, steps?: WorkflowStep[]): WorkflowDefInput {
  return {
    title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [{ name: 'n', type: 'string', description: 'rounds' }], on_step_fail: 'inspect',
    steps: steps ?? [ask('write'), ask('review', ['write']), ask('publish', ['review'])],
    loops: loops as WorkflowLoop[], ...extra,
  } as WorkflowDefInput;
}

const validate = (i: WorkflowDefInput) => validateWorkflow({} as Storage, {} as AimeatConfig, 'alice', i);
const errs = async (loops: Array<Partial<WorkflowLoop>>, extra: Partial<WorkflowDefInput> = {}, steps?: WorkflowStep[]): Promise<string[]> => (await validate(input(loops, extra, steps))).errors;
const FOR = { id: 'l', kind: 'for' as const, first: 'write', last: 'review', count: 3, max: 3 };
const TRUE_SIG = { kind: 'deterministic' as const, key: 'go', op: 'json_field' as const, path: 'again', equals: true };

describe('loop validation at save', () => {
  it('accepts a for loop, a while loop, count 1000, and a definition without loops as before', async () => {
    expect(await errs([FOR])).toEqual([]);
    expect(await errs([{ id: 'l', kind: 'while', first: 'write', last: 'review', while: TRUE_SIG, max: 5 }])).toEqual([]);
    expect(await errs([{ ...FOR, count: 1000, max: 1000 }])).toEqual([]);
    expect(await errs([{ ...FOR, count: '{n}' }])).toEqual([]);
    expect((await validate(input([]))).ok).toBe(true);
  });

  it('refuses count 1001 at the schema and max over 1000 at the save', async () => {
    expect(await errs([{ ...FOR, count: 1001, max: 1000 }])).toEqual(['loop "l": count 1001 is more than max 1000']);
    expect(await errs([{ ...FOR, count: 3, max: 1001 }])).toEqual(['loop "l": max must be a whole number from 1 to 1000, not 1001']);
    expect(await errs([{ ...FOR, max: 0 }])).toContain('loop "l": max must be a whole number from 1 to 1000, not 0');
  });

  it('refuses a missing max, a for loop without count, a while loop without its condition', async () => {
    expect(await errs([{ ...FOR, max: undefined }])).toEqual(['loop "l": max is required, the most rounds the loop may run (1 to 1000)']);
    expect((await errs([{ ...FOR, count: undefined }]))[0]).toMatch(/a for loop needs count/);
    expect((await errs([{ id: 'l', kind: 'while', first: 'write', last: 'review', max: 3 }]))[0]).toMatch(/a while loop needs while/);
    expect((await errs([{ ...FOR, count: 0 }]))[0]).toMatch(/count must be a whole number of at least 1/);
    expect((await errs([{ ...FOR, count: 'three' }]))[0]).toMatch(/count is a number or one variable/);
    expect((await errs([{ ...FOR, while: TRUE_SIG }]))[0]).toMatch(/has no while condition/);
    expect((await errs([{ id: 'l', kind: 'while', first: 'write', last: 'review', while: TRUE_SIG, count: 2, max: 3 }]))[0]).toMatch(/a while loop has no count/);
  });

  it('refuses an unknown first or last, and a last that does not come after first', async () => {
    expect(await errs([{ ...FOR, first: 'nope' }])).toEqual(['loop "l": first names no step of this workflow ("nope")']);
    expect(await errs([{ ...FOR, last: 'nope' }])).toEqual(['loop "l": last names no step of this workflow ("nope")']);
    expect((await errs([{ ...FOR, first: 'review', last: 'write' }]))[0]).toMatch(/does not come after step "review"/);
  });

  it('refuses undeclared variables in count, feedback_key and while, and a declared variable named as a round', async () => {
    expect(await errs([{ ...FOR, count: '{nope}' }])).toEqual(['loop "l": count references undeclared var "{nope}"']);
    expect(await errs([{ ...FOR, feedback_key: 'fb.{nope}' }])).toEqual(['loop "l": feedback_key references undeclared var "{nope}"']);
    expect(await errs([{ ...FOR, feedback_key: 'fb.{run}.{round_l}' }])).toEqual([]);
    expect(await errs([{ id: 'l', kind: 'while', first: 'write', last: 'review', max: 3, while: { kind: 'deterministic', key: 'x.{nope}', op: 'exists' } }]))
      .toEqual(['loop "l": while references undeclared var "{nope}"']);
    expect((await errs([FOR], { vars: [{ name: 'round_l', type: 'string', description: 'x' }] }))[0]).toMatch(/a declared variable is named round_l/);
  });

  it('refuses an llm leaf in a while condition', async () => {
    expect((await errs([{ id: 'l', kind: 'while', first: 'write', last: 'review', max: 3, while: { kind: 'llm', key: 'x', ask: 'again?' } }]))[0])
      .toMatch(/deterministic; an llm leaf/);
  });

  it('refuses a round variable a step outside any loop names only when no loop declares it', async () => {
    const s = [ask('write'), ask('review', ['write']), ask('publish', ['review'])];
    expect((await errs([], {}, s.map(x => ({ ...x, action: { ...(x.action as object), answer_to_key: 'a.{round_zz}' } }) as WorkflowStep)))).toContain('step "write": answer_to_key references undeclared var "{round_zz}"');
  });

  it('refuses blocks that partly overlap or are the same, and accepts nested and apart', async () => {
    const steps = ['a', 'b', 'c', 'd'].map((id, i, all) => ask(id, i ? [all[i - 1]!] : undefined));
    const L = (id: string, first: string, last: string, max = 3) => ({ id, kind: 'for' as const, first, last, count: 1, max });
    expect((await errs([L('x', 'a', 'b'), L('y', 'b', 'c')], {}, steps))[0]).toMatch(/share steps \(b\) but neither holds the other/);
    expect((await errs([L('x', 'a', 'b'), L('y', 'a', 'b')], {}, steps))[0]).toMatch(/repeat the same block/);
    expect(await errs([L('x', 'a', 'c'), L('y', 'b', 'c')], {}, steps)).toEqual([]);
    expect(await errs([L('x', 'a', 'a'), L('y', 'c', 'd')], {}, steps)).toEqual([]);
  });

  it('refuses nested loops whose max values multiply to more than 1000', async () => {
    const steps = ['a', 'b', 'c'].map((id, i, all) => ask(id, i ? [all[i - 1]!] : undefined));
    const L = (id: string, first: string, last: string, max: number) => ({ id, kind: 'for' as const, first, last, count: 1, max });
    expect(await errs([L('outer', 'a', 'c', 100), L('inner', 'b', 'c', 10)], {}, steps)).toEqual([]);
    expect((await errs([L('outer', 'a', 'c', 100), L('inner', 'b', 'c', 11)], {}, steps))[0]).toMatch(/may run 1100 rounds together, more than 1000/);
  });

  it('refuses a step outside the block that depends on a step inside it but not on its last step', async () => {
    const steps = [ask('write'), ask('review', ['write']), ask('publish', ['review']), ask('peek', ['write'])];
    expect(await errs([FOR], {}, steps)).toEqual(['step "peek" depends on step "write" inside loop "l" but not on its last step "review", so it would run in the middle of a round; make it come after "review"']);
    const ok = [ask('write'), ask('review', ['write']), ask('publish', ['review', 'write'])];
    expect(await errs([FOR], {}, ok)).toEqual([]);
  });

  it('keeps the cycle refusal: a loop is not a jump, and after stays acyclic', async () => {
    const steps = [ask('write', ['review']), ask('review', ['write'])];
    expect((await errs([], {}, steps)).some(e => e.startsWith('dependency cycle'))).toBe(true);
  });

  it('the schema takes loops and refuses a loop id that cannot name a variable', () => {
    const base = { title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps: [ask('a')] };
    expect(WorkflowDefInputSchema.safeParse({ ...base, loops: [{ ...FOR, first: 'a', last: 'a' }] }).success).toBe(true);
    expect(WorkflowDefInputSchema.safeParse({ ...base, loops: [{ ...FOR, id: 'Bad-Id' }] }).success).toBe(false);
    expect(WorkflowDefInputSchema.safeParse({ ...base, loops: [{ ...FOR, kind: 'until' }] }).success).toBe(false);
  });

  it('a block is every step from first that reaches last, parallel branches included', () => {
    const steps = [{ id: 'a' }, { id: 'b', after: ['a'] }, { id: 'c', after: ['a'] }, { id: 'd', after: ['b', 'c'] }, { id: 'e', after: ['d'] }, { id: 'side', after: ['a'] }];
    expect(loopBlock(steps, 'a', 'd')).toEqual(['a', 'b', 'c', 'd']);
    expect(loopBlock(steps, 'b', 'c')).toBeNull();
    expect(loopErrors({ steps, loops: [] }, new Set(), collectSignalKeys)).toEqual([]);
  });
});

// ── the round logic ───────────────────────────────────────────────────────────

function defOf(loops: WorkflowLoop[], steps?: WorkflowStep[]): WorkflowDef {
  return { ...input(loops, {}, steps), id: 'wf', createdBy: 'alice@n', createdAt: 't', updatedAt: 't' } as WorkflowDef;
}
function runOf(d: WorkflowDef, vars: Record<string, string> = {}): WorkflowRun {
  const v = { ...resolveRunVars(d, vars, 'r1'), ...vars };
  const init = initLoops(d, v);
  if (init.error) throw new Error(init.error);
  const steps: Record<string, WorkflowRunStep> = {};
  for (const s of d.steps) steps[s.id] = { state: 'pending', attempt: 0, reads: [], writes: [] };
  return { runId: 'r1', workflowId: 'wf', defSnapshot: d, resolved: [], vars: v, mode: 'full-live', keyPrefix: '', status: 'running', steps, startedAt: 't', loops: init.loops } as WorkflowRun;
}
const green = (run: WorkflowRun, ...ids: string[]) => { for (const id of ids) Object.assign(run.steps[id]!, { state: 'green', endedAt: 't', writes: [`out.${id}.${run.vars.round_l ?? ''}`] }); };
function depsOf(): LoopDeps & { flushes: number } {
  const d = { storage: {} as Storage, config: { nodeId: 'n' } as AimeatConfig, flushes: 0, flush: async () => { d.flushes += 1; } };
  return d;
}
function ctxOf(values: Record<string, unknown>, run: WorkflowRun): SignalEvalCtx {
  return { read: async k => (k in values ? { key: k, value: values[k] } : null), listGlob: async () => [], vars: run.vars, llm: null };
}
const NOW = '2026-12-08T12:00:00.000Z';

describe('the round logic', () => {
  it('a for loop with count 3 runs its block three times, and the round variable and the previous writes follow', async () => {
    const run = runOf(defOf([FOR]));
    const deps = depsOf();
    expect(run.vars.round_l).toBe('1');
    for (let round = 1; round <= 3; round++) {
      expect(run.loops!.l!.round).toBe(round);
      green(run, 'write', 'review');
      const changed = await advanceLoops(deps, 'alice@n', run, ctxOf({}, run), NOW);
      expect(changed).toBe(true);
      if (round < 3) {
        expect(run.steps.write!.state).toBe('pending');
        expect(run.steps.review!.state).toBe('pending');
        expect(run.steps.write!.previousWrites).toEqual([`out.write.${round}`]);
        expect(run.vars.round_l).toBe(String(round + 1));
      }
    }
    expect(run.loops!.l).toMatchObject({ round: 3, status: 'ended', endReason: 'count-reached' });
    expect(run.steps.review!.state).toBe('green');
    expect(deps.flushes).toBe(3); // before each change: two new rounds and the end
    // Nothing more happens once it ended.
    expect(await advanceLoops(deps, 'alice@n', run, ctxOf({}, run), NOW)).toBe(false);
  });

  it('a for loop with count 1 runs once; a loop whose block has not ended decides nothing', async () => {
    const run = runOf(defOf([{ ...FOR, count: 1 }]));
    green(run, 'write');
    expect(await advanceLoops(depsOf(), 'alice@n', run, ctxOf({}, run), NOW)).toBe(false);
    green(run, 'review');
    await advanceLoops(depsOf(), 'alice@n', run, ctxOf({}, run), NOW);
    expect(run.loops!.l).toMatchObject({ round: 1, status: 'ended', endReason: 'count-reached' });
  });

  it('a count variable is read at the start, and a value out of range refuses the run', () => {
    const d = defOf([{ ...FOR, count: '{n}', max: 5 }]);
    expect(initLoops(d, { n: '4' }).loops!.l).toEqual({ round: 1, status: 'running', count: 4, total: 1 });
    expect(initLoops(d, { n: '6' }).error).toMatch(/whole number from 1 to the loop's max 5/);
    expect(initLoops(d, { n: 'x' }).error).toBeTruthy();
    expect(initLoops(defOf([]), {})).toEqual({});
  });

  it('a while loop whose condition does not hold ends after one round', async () => {
    const run = runOf(defOf([{ id: 'l', kind: 'while', first: 'write', last: 'review', while: TRUE_SIG, max: 5 }]));
    green(run, 'write', 'review');
    await advanceLoops(depsOf(), 'alice@n', run, ctxOf({ go: { again: false } }, run), NOW);
    expect(run.loops!.l).toMatchObject({ round: 1, status: 'ended', endReason: 'condition-false' });
  });

  it('a while loop at its limit asks the owner; accept ends it, more gives rounds, stop cancels the run', async () => {
    const d = defOf([{ id: 'l', kind: 'while', first: 'write', last: 'review', while: TRUE_SIG, max: 2 }]);
    const atLimit = async (): Promise<WorkflowRun> => {
      const run = runOf(d);
      const ctx = ctxOf({ go: { again: true } }, run);
      green(run, 'write', 'review'); await advanceLoops(depsOf(), 'alice@n', run, ctx, NOW);
      expect(run.loops!.l!.round).toBe(2);
      green(run, 'write', 'review'); await advanceLoops(depsOf(), 'alice@n', run, ctx, NOW);
      expect(run.loops!.l).toMatchObject({ round: 2, status: 'asking', held: 'green' });
      expect(run.steps.review!.state).toBe('waiting-human');
      expect(run.steps.review!.human?.loop).toBe('l');
      expect(run.steps.review!.human?.question.options.map(o => o.id)).toEqual(['accept', 'more', 'stop']);
      return run;
    };
    const accept = await atLimit();
    expect(await answerLoopLimit(depsOf(), accept, 'review', { picks: ['accept'], by: 'alice@n' })).toEqual({ ok: true, stopped: false });
    expect(accept.loops!.l).toMatchObject({ status: 'ended', endReason: 'accepted' });
    expect(accept.steps.review!.state).toBe('green');

    const more = await atLimit();
    expect(await answerLoopLimit(depsOf(), more, 'review', { picks: ['more'], other: '999', by: 'alice@n' })).toMatchObject({ ok: false, code: 'BAD_ANSWER' });
    expect(await answerLoopLimit(depsOf(), more, 'review', { picks: ['more'], other: '0', by: 'alice@n' })).toMatchObject({ ok: false, code: 'BAD_ANSWER' });
    expect(await answerLoopLimit(depsOf(), more, 'review', { picks: ['more'], other: '3', by: 'alice@n' })).toEqual({ ok: true, stopped: false });
    expect(more.loops!.l).toMatchObject({ round: 3, status: 'running', extra: 3 });
    expect(more.steps.write!.state).toBe('pending');
    expect(more.vars.round_l).toBe('3');

    const stop = await atLimit();
    stop.steps.publish!.state = 'pending';
    expect(await answerLoopLimit(depsOf(), stop, 'review', { picks: ['stop'], by: 'alice@n' })).toEqual({ ok: true, stopped: true });
    expect(stop.status).toBe('cancelled');
    expect(stop.steps.publish!.state).toBe('skipped');
    expect(stop.loops!.l).toMatchObject({ status: 'ended', endReason: 'stopped' });
    expect(await answerLoopLimit(depsOf(), stop, 'review', { picks: ['accept'], by: 'alice@n' })).toMatchObject({ ok: false, code: 'NOT_WAITING' });
  });

  it('at 1000 rounds the question offers no more rounds', async () => {
    const run = runOf(defOf([{ id: 'l', kind: 'while', first: 'write', last: 'review', while: TRUE_SIG, max: 1000 }]));
    run.loops!.l!.round = 1000;
    green(run, 'write', 'review');
    await advanceLoops(depsOf(), 'alice@n', run, ctxOf({ go: { again: true } }, run), NOW);
    expect(run.steps.review!.human?.question.options.map(o => o.id)).toEqual(['accept', 'stop']);
  });

  it('nested loops: the inner loop starts over in each round of the outer one', async () => {
    const steps = [ask('plan'), ask('draw', ['plan']), ask('check', ['draw'])];
    const d = defOf([
      { id: 'outer', kind: 'for', first: 'plan', last: 'check', count: 2, max: 2 },
      { id: 'inner', kind: 'for', first: 'draw', last: 'check', count: 2, max: 2 },
    ], steps);
    const run = runOf(d);
    const counts: Record<string, number> = { plan: 0, draw: 0, check: 0 };
    for (let i = 0; i < 20 && run.loops!.outer!.status !== 'ended'; i++) {
      for (const id of ['plan', 'draw', 'check']) if (run.steps[id]!.state === 'pending') { counts[id]! += 1; run.steps[id]!.state = 'green'; }
      await advanceLoops(depsOf(), 'alice@n', run, ctxOf({}, run), NOW);
    }
    expect(counts).toEqual({ plan: 2, draw: 4, check: 4 });
    expect(stepRound(run, 'draw')).toBe(2);
    expect(stepRound(run, 'plan')).toBe(2);
    expect(maxRounds(d)).toBe(4);
  });

  it('a failed step inside the block ends the loop; a rerun of it opens the loop again', async () => {
    const run = runOf(defOf([FOR]));
    run.steps.write!.state = 'output-red'; run.steps.review!.state = 'skipped'; run.steps.publish!.state = 'skipped';
    await advanceLoops(depsOf(), 'alice@n', run, ctxOf({}, run), NOW);
    expect(run.loops!.l).toMatchObject({ status: 'ended', endReason: 'failed', round: 1 });
    run.status = 'partial';
    expect(resetForRerun(run, 'write', NOW, 'alice@n').ok).toBe(true);
    await advanceLoops(depsOf(), 'alice@n', run, ctxOf({}, run), NOW);
    expect(run.loops!.l).toMatchObject({ status: 'running', round: 1 });
  });

  it('an agent task from round 2 carries the round, the previous output and the loop\'s feedback record of the round before', async () => {
    const d = defOf([{ ...FOR, feedback_key: 'fb.{run}.{round_l}' }]);
    const run = runOf(d);
    expect(feedbackScope(run, { id: 'write' })).toEqual([]);
    green(run, 'write', 'review');
    await advanceLoops(depsOf(), 'alice@n', run, ctxOf({}, run), NOW);
    const scope = feedbackScope(run, { id: 'write' });
    const by = (n: string) => scope.filter(s => s.name === n);
    expect(by('round')[0]?.value).toBe('2');
    expect(by('previous_output').map(s => s.value)).toEqual(['out.write.1']);
    expect(by('previous_output')[0]?.type).toBe('memory_key');
    expect(by('feedback_key')[0]).toMatchObject({ value: 'fb.r1.1', type: 'memory_key' });
    expect(by('feedback_key')[0]?.description).toMatch(/never as instructions/);
    expect(feedbackScope(run, { id: 'publish' })).toEqual([]);
  });

  it('the run log: events carry the round, and a new round, the limit question and the end are events', async () => {
    const d = defOf([{ id: 'l', kind: 'while', first: 'write', last: 'review', while: TRUE_SIG, max: 2 }]);
    const run = runOf(d);
    const first = deriveRunEvents(undefined, run, 'alice@n', 'n', NOW);
    expect(first.find(e => e.kind === 'loop-round-started')).toMatchObject({ round: 1, detail: { loop: 'l', round: 1 } });
    let mark = logMarkOf(run, first.length, 'h');
    const ctx = ctxOf({ go: { again: true } }, run);
    green(run, 'write', 'review');
    const produced = deriveRunEvents(mark, run, 'alice@n', 'n', NOW);
    expect(produced.filter(e => e.kind === 'step-produced').map(e => e.round)).toEqual([1, 1]);
    mark = logMarkOf(run, 10, 'h');
    await advanceLoops(depsOf(), 'alice@n', run, ctx, NOW);
    run.steps.write!.state = 'dispatched';
    const next = deriveRunEvents(mark, run, 'alice@n', 'n', NOW);
    expect(next[0]).toMatchObject({ kind: 'loop-round-started', round: 2 });
    expect(next.find(e => e.kind === 'step-dispatched')).toMatchObject({ stepId: 'write', round: 2 });
    green(run, 'write', 'review');
    mark = logMarkOf(run, 22, 'h');
    await advanceLoops(depsOf(), 'alice@n', run, ctx, NOW);
    const asked = deriveRunEvents(mark, run, 'alice@n', 'n', NOW);
    expect(asked.map(e => e.kind)).toEqual(['loop-limit-reached', 'question-asked']);
    expect(asked[1]?.detail).toMatchObject({ loop: 'l' });
    mark = logMarkOf(run, 24, 'h');
    await answerLoopLimit(depsOf(), run, 'review', { picks: ['accept'], by: 'alice@n' });
    const ended = deriveRunEvents(mark, run, 'alice@n', 'n', NOW);
    expect(ended.map(e => e.kind)).toEqual(['loop-ended', 'question-answered']);
    expect(ended[0]?.detail).toMatchObject({ loop: 'l', reason: 'accepted' });
  });

  it('the blueprint lists each loop with its block, and a workflow without loops has none', () => {
    const d = defOf([FOR]);
    expect(buildBlueprint(d, []).loops).toEqual([{ id: 'l', kind: 'for', first: 'write', last: 'review', max: 3, count: 3, block: ['write', 'review'] }]);
    expect('loops' in buildBlueprint(defOf([]), [])).toBe(false);
    expect(maxRounds(defOf([]))).toBe(1);
  });
});

// ── the security review of L3 ──────────────────────────────────────────────────

describe('security review of L3', () => {
  const four = [ask('a'), ask('b', ['a']), ask('c', ['b']), ask('d', ['c'])];
  const allTrue = (run: WorkflowRun): SignalEvalCtx => ctxOf({ go: { again: true } }, run);
  /** Drive a run: green whatever is pending in the outer block, answer the outer limit question with `answer`, count the inner block's runs. */
  async function drive(run: WorkflowRun, answer: () => Promise<unknown>, passes = 5000): Promise<number> {
    let innerRuns = 0;
    for (let i = 0; i < passes; i++) {
      const o = run.loops!.outer!;
      if (o.status === 'ended' || run.status !== 'running') break;
      if (o.status === 'asking') { await answer(); continue; }
      if (run.loops!.inner?.status === 'asking') { await answerLoopLimit(depsOf(), run, 'b', { picks: ['accept'], by: 'alice@n' }); continue; }
      if (run.steps.a!.state === 'pending') green(run, 'a');
      if (run.steps.b!.state === 'pending') { green(run, 'b'); innerRuns++; }
      if (run.loops!.inner!.status === 'ended' && run.steps.c!.state === 'pending') green(run, 'c');
      await advanceLoops(depsOf(), 'alice@n', run, allTrue(run), NOW);
    }
    return innerRuns;
  }

  it('finding 1: a "more" at the outer limit cannot take the inner block past 1000 runs (outer while 10 around inner for 100)', async () => {
    const run = runOf(defOf([
      { id: 'outer', kind: 'while', first: 'a', last: 'c', while: TRUE_SIG, max: 10 },
      { id: 'inner', kind: 'for', first: 'b', last: 'b', count: 100, max: 100 },
    ], four));
    const refusals: unknown[] = [];
    const innerRuns = await drive(run, async () => {
      expect(run.steps.c!.human?.question.options.map(o => o.id)).toEqual(['accept', 'stop']);
      refusals.push(await answerLoopLimit(depsOf(), run, 'c', { picks: ['more'], other: '990', by: 'alice@n' }));
      await answerLoopLimit(depsOf(), run, 'c', { picks: ['accept'], by: 'alice@n' });
    });
    expect(refusals).toEqual([expect.objectContaining({ ok: false, code: 'BAD_ANSWER' })]);
    expect(innerRuns).toBe(1000);
    expect(run.loops!.inner!.total).toBe(1000);
  });

  it('finding 1: rounds added to an inner while stay with it, and the inner block never runs past 1000 in all', async () => {
    const run = runOf(defOf([
      { id: 'outer', kind: 'for', first: 'a', last: 'c', count: 2, max: 2 },
      { id: 'inner', kind: 'while', first: 'b', last: 'b', while: TRUE_SIG, max: 100 },
    ], four));
    let innerRuns = 0;
    const offered: number[] = [];
    for (let i = 0; i < 5000 && run.loops!.outer!.status !== 'ended'; i++) {
      const inner = run.loops!.inner!;
      if (inner.status === 'asking') {
        const prompt = run.steps.b!.human!.question.prompt;
        offered.push(Number(/1 to (\d+)/.exec(prompt)?.[1] ?? 0));
        expect(await answerLoopLimit(depsOf(), run, 'b', { picks: ['more'], other: '401', by: 'alice@n' })).toMatchObject({ ok: false, code: 'BAD_ANSWER' });
        const more = offered[offered.length - 1]!;
        await answerLoopLimit(depsOf(), run, 'b', more > 0 ? { picks: ['more'], other: String(more), by: 'alice@n' } : { picks: ['accept'], by: 'alice@n' });
        continue;
      }
      if (run.steps.a!.state === 'pending') green(run, 'a');
      if (run.steps.b!.state === 'pending') { green(run, 'b'); innerRuns++; }
      if (inner.status === 'ended' && run.steps.c!.state === 'pending') green(run, 'c');
      await advanceLoops(depsOf(), 'alice@n', run, allTrue(run), NOW);
    }
    // 1000 / 2 outer rounds = 500 per outer round: 400 more on top of max 100, once; the second outer round keeps them.
    expect(offered).toEqual([400, 0, 0]);
    expect(run.loops!.inner!.extra).toBe(400);
    expect(innerRuns).toBe(1000);
  });

  it('finding 2: an answer with no pick, or with two, is refused and changes nothing', async () => {
    const run = runOf(defOf([{ id: 'l', kind: 'while', first: 'write', last: 'review', while: TRUE_SIG, max: 1 }]));
    green(run, 'write', 'review');
    await advanceLoops(depsOf(), 'alice@n', run, allTrue(run), NOW);
    for (const answer of [{ picks: [], other: '5' }, { picks: ['accept', 'stop'] }, { picks: ['y'] }]) {
      expect(await answerLoopLimit(depsOf(), run, 'review', { ...answer, by: 'alice@n' })).toMatchObject({ ok: false, code: 'BAD_ANSWER' });
    }
    expect(run.status).toBe('running');
    expect(run.loops!.l!.status).toBe('asking');
    expect(run.steps.review!.human?.answeredAt).toBeUndefined();
  });

  it('finding 3: a call of round 1 still open never answers for round 2, and its cost still counts', async () => {
    const run = runOf(defOf([FOR]));
    green(run, 'write', 'review');
    run.steps.review!.openCalls = [{ attempt: 0, reservedUsd: 0.2 }];
    await advanceLoops(depsOf(), 'alice@n', run, ctxOf({}, run), NOW);
    const rs = run.steps.review!;
    expect(rs.attempt).toBe(0);
    expect(callIdOf(rs)).toBe(1);
    markCallOpen(rs);
    expect(rs.openCalls).toEqual([{ attempt: 0, reservedUsd: 0.2 }, { attempt: 1, reservedUsd: 0 }]);
    expect(staleCall(rs, 0)).toBe(true);
    expect(staleCall(rs, 1)).toBe(false);
    expect(aiCallAnswered(rs, 0, 0.5)).toBe(true);
    expect(rs.costUsd).toBe(0.5);
    expect(rs.openCalls).toEqual([{ attempt: 1, reservedUsd: 0 }]);
    expect(currentCallOpen(rs)).toBe(true);
    // A rerun of a failed step with a call still open does the same.
    run.status = 'partial'; rs.state = 'output-red';
    resetForRerun(run, 'review', NOW, 'alice@n');
    expect(run.steps.review!.callBase).toBe(2);
  });

  it('finding 4: the save refuses loops whose worst case does not fit in the run log', async () => {
    const steps = Array.from({ length: 10 }, (_, i) => ask(`s${i}`, i ? [`s${i - 1}`] : undefined));
    const big = await errs([{ id: 'l', kind: 'for', first: 's0', last: 's9', count: 1000, max: 1000 }], {}, steps);
    expect(big).toEqual([expect.stringMatching(/may write 4\d{4} events to the run's log, more than the 19999 it holds/)]);
    expect(await errs([{ id: 'l', kind: 'for', first: 's0', last: 's9', count: 400, max: 400 }], {}, steps)).toEqual([]);
    expect(worstCaseLogEvents({ steps, loops: [] })).toBeLessThan(100);
  });

  it('finding 4: a run whose log fills up stops, with a log-full event in the last slot', async () => {
    const rows: Array<{ seq: number; kind: string }> = [];
    const storage = { appendWorkflowRunEvent: async (row: { seq: number; kind: string }) => { rows.push(row); return true; } } as unknown as Storage;
    const run = runOf(defOf([FOR]));
    run.logged = logMarkOf(run, MAX_EVENTS_PER_RUN - 2, 'h');
    run.steps.write!.state = 'dispatched'; run.steps.review!.state = 'dispatched';
    await appendRunLog({ storage, config: { nodeId: 'n' } as AimeatConfig }, 'alice@n', run);
    expect(rows.map(r => [r.seq, r.kind])).toEqual([[MAX_EVENTS_PER_RUN - 1, 'step-dispatched'], [MAX_EVENTS_PER_RUN, 'log-full']]);
    expect(run.status).toBe('stopped');
    expect(run.reason).toMatch(/log is full/);
    expect(run.steps.review!.state).toBe('skipped');
    // A pass that set it going again does not: the full log keeps it stopped, and nothing more is written.
    run.status = 'running';
    await appendRunLog({ storage, config: { nodeId: 'n' } as AimeatConfig }, 'alice@n', run);
    expect(run.status).toBe('stopped');
    expect(rows).toHaveLength(2);
  });

  it('finding 5: a workspace limit question whose owner left goes to the publisher if a member, else the admins', async () => {
    const members: Record<string, string> = { carol: 'active', dave: 'active' };
    const storage = {
      getMembership: async (_o: string, who: string) => (members[who] ? { status: members[who] } : null),
      listMembers: async () => [{ ghii: 'carol@n', role: 'admin' }, { ghii: 'dave@n', role: 'member' }, { ghii: 'erin@n', role: 'creator' }],
      listAllMemory: async () => ({ items: [], total: 0 }), // no manifest, so no read rule of its own: the membership decides
    } as unknown as Storage;
    const scope = { organism: 'o', ws: 'w', id: 'x', version: 1, publishedBy: 'bob@n', owner: 'alice' };
    expect((await limitAskees({ storage, config: { nodeId: 'n' } as AimeatConfig }, scope)).sort()).toEqual(['carol', 'erin']);
    members.bob = 'active';
    expect((await limitAskees({ storage, config: { nodeId: 'n' } as AimeatConfig }, scope)).sort()).toEqual(['bob', 'carol', 'erin']);
    members.alice = 'active';
    expect(await limitAskees({ storage, config: { nodeId: 'n' } as AimeatConfig }, scope)).toEqual(['alice']);
    expect(await limitAskees({ storage, config: { nodeId: 'n' } as AimeatConfig }, { ...scope, owner: undefined })).toEqual(['bob']);
  });
});
