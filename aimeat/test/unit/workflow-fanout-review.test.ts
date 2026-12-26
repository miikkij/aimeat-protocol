/**
 * @file test/unit/workflow-fanout-review.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The findings of the security review of workflow joins and fan-out (workflow pipelines plan,
 *   landing L4), one block each:
 *     F1 an ai fan-out under a cost cap starts in stages and never holds more than the cap;
 *     F2 a member's consent to a fan-out step says it runs once per item, at most max times per run;
 *     F3 the cap of branch dispatches in one run counts each step's retries;
 *     F4 a caller who does not read as the owner gets a fan-out step's read and written keys as templates;
 *     F5 a list whose items would give two branches the same output key is refused;
 *     F6 an ai branch that answers after its step is done still writes its result.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-fanout-review.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-08 — F1's staged case gives the step a real cost in the run, past the first-call probe of a paid
 *     fan-out (security review of L4b, F1); its assertions are unchanged.
 *   v1.1.0 — 2026-12-08 — F1's "starts alone" case is superseded by decision-kulusuojat-eiv-t-pys-yt-ajoa-odottamaan-
 *     ihmist-oletuksena: a paid fan-out never passes its cap, so a call that alone passes it starts no branch.
 *   v1.0.0 — 2026-12-08 — Initial (security review of L4).
 */
import { describe, it, expect } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowDef, WorkflowDefInput, WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { validateWorkflow, type ResolvedStep } from '../../src/services/workflow/store.js';
import { prepareBranches, branchAnswered, type FanDeps } from '../../src/services/workflow/internal/engine-fanout.js';
import { admitAiStep, reservedUsd, aiCallAnswered } from '../../src/services/workflow/run-cost.js';
import { withoutObservedValues } from '../../src/services/workflow/internal/run-redaction.js';
import { servedEvent } from '../../src/services/workflow/run-log-export.js';
import { consentWords } from '../../src/services/workflow/team-consent.js';
import type { SignalEvalCtx } from '../../src/services/workflow/signal-eval.js';

const NOW = '2026-12-08T12:00:00.000Z';
const FE = { from_var: 'list', as: 'item', max: 100 };
const fan = (extra: Partial<WorkflowStep> = {}, key = 'out.{run}.{item_index}'): WorkflowStep => ({
  id: 'f', description: 'f', required_to_function: 'none', for_each: FE,
  action: { kind: 'ai', prompt: 'do {item}', result_to_key: key }, ...extra,
} as WorkflowStep);
function input(steps: WorkflowStep[], extra: Partial<WorkflowDefInput> = {}): WorkflowDefInput {
  return { title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [{ name: 'list', type: 'string', description: 'items' }], on_step_fail: 'inspect', steps, ...extra } as WorkflowDefInput;
}
function runOf(steps: WorkflowStep[], vars: Record<string, string> = {}, extra: Partial<WorkflowDef> = {}): WorkflowRun {
  const d = { id: 'wf', ...input(steps), ...extra } as unknown as WorkflowDef;
  const rs: Record<string, WorkflowRunStep> = {};
  for (const s of steps) rs[s.id] = { state: 'pending', attempt: 0, reads: [], writes: [] };
  const resolved = steps.map(s => ({ stepId: s.id, agents: [], offerId: '', required_to_function: 'none' as const,
    success_signal: s.success_signal ?? (s.action?.kind === 'ai' ? { kind: 'deterministic' as const, key: s.action.result_to_key!, op: 'nonempty' as const } : undefined),
    deliverableKey: s.action?.kind === 'ai' ? s.action.result_to_key : undefined }));
  return { runId: 'r1', workflowId: 'wf', defSnapshot: d, resolved, vars: { run: 'r1', date: '2026-12-08', ...vars }, mode: 'full-live', keyPrefix: '', status: 'running', steps: rs, startedAt: NOW } as WorkflowRun;
}
const ctxOf = (values: Record<string, unknown>, run: WorkflowRun): SignalEvalCtx =>
  ({ read: async k => (k in values ? { key: k, value: values[k] } : null), listGlob: async () => [], vars: run.vars, llm: null });
const pendingBranches = (n: number) => Array.from({ length: n }, (_, index) => ({ index, value: String(index), state: 'pending' as const }));

describe('F1: an ai fan-out under a cost cap starts in stages', () => {
  it('holds no more than the cap: with an estimate, as many branches as fit', () => {
    const run = runOf([fan()], {}, { maxCostUsd: 1 });
    // A call of this run already cost 0.05 (attemptMaxUsd): past the first-call probe of a paid fan-out (security
    // review of L4b, F1), so as many branches start as fit, as this case was written for.
    Object.assign(run.steps.f!, { estimateUsd: 0.05, attemptMaxUsd: 0.05, branches: pendingBranches(100) });
    expect(admitAiStep(run, 'f')).toBe('start');
    expect(run.steps.f!.openCalls!.length).toBe(20);
    expect(reservedUsd(run)).toBeLessThanOrEqual(1 + 1e-9);
    // Nothing more fits until an answer gives its hold back; one that cost nothing leaves room for one more.
    expect(admitAiStep(run, 'f')).toBe('wait');
    aiCallAnswered(run.steps.f!, 0, 0, 0);
    run.steps.f!.branches![0]!.state = 'green';
    expect(admitAiStep(run, 'f')).toBe('start');
    expect(run.steps.f!.openCalls!.length).toBe(20);
  });

  it('with no history one branch holds the step\'s share, and what it cost sets the hold of the rest', () => {
    const run = runOf([fan()], {}, { maxCostUsd: 1 });
    run.steps.f!.branches = pendingBranches(10);
    admitAiStep(run, 'f');
    expect(run.steps.f!.openCalls!.map(c => c.branch)).toEqual([0]);
    expect(reservedUsd(run)).toBeLessThanOrEqual(1 + 1e-9);
    aiCallAnswered(run.steps.f!, 0, 0.1, 0);
    run.steps.f!.branches![0]!.state = 'green';
    admitAiStep(run, 'f');
    expect(run.steps.f!.openCalls!.length).toBe(9);
    expect(reservedUsd(run) + 0.1).toBeLessThanOrEqual(1 + 1e-9);
  });

  // Superseded by decision-kulusuojat-eiv-t-pys-yt-ajoa-odottamaan-ihmist-oletuksena (2026-12-08): the cap of a
  // paid repetition is never exceeded. This case asserted that one branch whose call alone passes the cap starts
  // alone; a fan-out is a paid repetition, so no branch starts and the run follows on_cost_limit (cost-guards.ts).
  it('a call that alone passes the cap starts no branch: the cap of a paid fan-out is never exceeded (superseded by decision-kulusuojat-eiv-t-pys-yt-ajoa-odottamaan-ihmist-oletuksena)', () => {
    const run = runOf([fan()], {}, { maxCostUsd: 1 });
    Object.assign(run.steps.f!, { estimateUsd: 2, branches: pendingBranches(5) });
    expect(admitAiStep(run, 'f')).toBe('wait');
    expect(run.steps.f!.openCalls).toBeUndefined();
    expect(reservedUsd(run)).toBe(0);
  });

  it('without a cap nothing is held and nothing waits', () => {
    const run = runOf([fan()]);
    run.steps.f!.branches = pendingBranches(100);
    expect(admitAiStep(run, 'f')).toBe('start');
    expect(run.steps.f!.openCalls).toBeUndefined();
  });
});

describe('F2: the consent to a fan-out step says how many times it runs', () => {
  const def = { title: 'Pipeline', steps: [] } as unknown as WorkflowDef;
  it('names the list and the most items per run, in the asks, the why and the i18n', () => {
    const step = { id: 's', description: 'Write', agent: 'bot', by: { owner: 'bob' }, for_each: { from_key: 'organism.o.w.w.plan.list', as: 'char', max: 20 } } as WorkflowStep;
    const w = consentWords(def, step, 'agent', 'alice');
    expect(w.asks).toMatch(/once per item of organism\.o\.w\.w\.plan\.list, at most 20 times per run/);
    expect(w.why).toMatch(/once per item of organism\.o\.w\.w\.plan\.list, at most 20 times per run/);
    expect(w.i18n).toEqual({ key: 'approval_workflow_step_agent_each', vars: { publisher: 'alice', workflow: 'Pipeline', step: 'Write', agent: 'bot', list: 'organism.o.w.w.plan.list', max: '20' } });
    const ai = consentWords(def, { ...step, agent: undefined, for_each: { from_var: 'cast', as: 'c', max: 5 } } as WorkflowStep, 'ai', 'alice');
    expect(ai.asks).toMatch(/once per item of \{cast\}, at most 5 times per run/);
    expect(ai.i18n.key).toBe('approval_workflow_step_ai_each');
  });
  it('a step without for_each reads as before', () => {
    const w = consentWords(def, { id: 's', description: 'Write', agent: 'bot', by: { owner: 'bob' } } as WorkflowStep, 'agent', 'alice');
    expect(w.asks).toBe('let your agent bot do the step "Write" of the workspace workflow "Pipeline" in your name');
    expect(w.i18n).toEqual({ key: 'approval_workflow_step_agent', vars: { publisher: 'alice', workflow: 'Pipeline', step: 'Write', agent: 'bot' } });
  });
});

describe('F3: the dispatch cap counts retries', () => {
  it('each step\'s branches times its rounds times (1 + retry.max)', async () => {
    const loops = [{ id: 'l', kind: 'for' as const, first: 'f', last: 'f', count: 34, max: 34 }];
    const errs = async (retry?: number) => (await validateWorkflow({} as Storage, {} as AimeatConfig, 'alice',
      input([fan(retry ? { retry: { max: retry, backoff_min: 0 } } : {})], { loops }))).errors;
    expect((await errs()).some(e => /may dispatch/.test(e))).toBe(false);
    expect((await errs(2)).some(e => /may dispatch 10200 branches/.test(e))).toBe(true);
  });
});

describe('F4: a fan-out step\'s keys are templates for a caller who does not read as the owner', () => {
  it('reads and writes with an item in them are served as their templates', () => {
    const step = fan({ for_each: { from_key: 'cast.{run}', as: 'char', max: 5 } }, 'chars.{run}.{char}');
    const run = runOf([step]);
    Object.assign(run.steps.f!, {
      state: 'green', reads: ['cast.r1', 'chars.r1.Ann', 'chars.r1.Bo'], writes: ['chars.r1.Ann', 'chars.r1.Bo'],
      branches: [{ index: 0, value: 'Ann', state: 'green' }, { index: 1, value: 'Bo', state: 'green' }],
    });
    const shown = withoutObservedValues(run).steps.f!;
    expect(shown.writes).toEqual(['chars.r1.{char}']);
    expect(shown.reads).toEqual(['cast.r1', 'chars.r1.{char}']);
    expect(JSON.stringify(shown)).not.toMatch(/Ann|"Bo"/);
    expect(run.steps.f!.writes).toEqual(['chars.r1.Ann', 'chars.r1.Bo']);
  });
  it('the run log serves a branch failure without its message', () => {
    const row = { ownerGhii: 'a@n', runId: 'r1', seq: 2, at: NOW, kind: 'step-failed', stepId: 'f', round: 0, actor: 'engine', onBehalfOf: 'a@n',
      model: null, provider: null, provenanceId: null, outputHash: null, prevHash: 'x', hash: 'y',
      detail: { branch: 0, failure: { code: 'OUTPUT_MISSING', message: '"chars.r1.Ann": missing' } } };
    expect(JSON.stringify(servedEvent(row as never, false))).not.toMatch(/Ann/);
  });
});

describe('F5: two branches never share one output key', () => {
  it('a list whose items repeat in the output key is refused, naming the repeat', async () => {
    const run = runOf([fan({}, 'out.{item}')], { list: JSON.stringify(['a', 'b', 'a']) });
    expect(await prepareBranches(run, run.defSnapshot.steps[0]!, run.resolved[0] as ResolvedStep, ctxOf({}, run), NOW)).toBe('failed');
    expect(run.steps.f!.failure?.code).toBe('BRANCH_KEY_REFUSED');
    expect(run.steps.f!.failure?.message).toMatch(/Item 2 .*item 0/);
  });
  it('repeated items are fine when the key names the index', async () => {
    const run = runOf([fan()], { list: JSON.stringify(['a', 'a', 'a']) });
    expect(await prepareBranches(run, run.defSnapshot.steps[0]!, run.resolved[0] as ResolvedStep, ctxOf({}, run), NOW)).toBe('go');
  });
});

describe('F6: a late ai branch of a done step still writes its result', () => {
  it('with rest continue, the answer is written and judged, and the step stays green', async () => {
    const run = runOf([fan()]);
    Object.assign(run.steps.f!, { state: 'green', endedAt: NOW, branches: [{ index: 0, value: 'a', state: 'green' }, { index: 1, value: 'b', state: 'dispatched' }] });
    const fd: FanDeps = { storage: { getAgent: async () => null } as unknown as Storage, config: { nodeId: 'n' } as AimeatConfig, ownerGhii: 'alice@n', run,
      resolved: new Map(run.resolved.map(r => [r.stepId, r as ResolvedStep])), ctx: ctxOf({ 'out.r1.1': 'B' }, run) };
    let wrote = 0;
    expect(await branchAnswered(fd, 'f', 1, { ok: true, call: 0, write: async () => { wrote++; } }, 'test')).toBe(true);
    expect(wrote).toBe(1);
    expect(run.steps.f!.branches![1]!.state).toBe('green');
    expect(run.steps.f!.state).toBe('green');
    // A branch the join cancelled writes nothing.
    Object.assign(run.steps.f!.branches![1]!, { state: 'skipped', skipReason: 'join-cancelled' });
    expect(await branchAnswered(fd, 'f', 1, { ok: true, call: 0, write: async () => { wrote++; } }, 'test')).toBe(false);
    expect(wrote).toBe(1);
  });
});
