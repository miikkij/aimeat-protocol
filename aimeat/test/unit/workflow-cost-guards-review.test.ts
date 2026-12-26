/**
 * @file test/unit/workflow-cost-guards-review.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The findings of the security review of the cost guards (workflow pipelines plan, landing L4b), one
 *   block each; the ruling is that a paid repetition's cap is never exceeded:
 *     F1 a low past-run estimate does not let a paid fan-out or loop spend past its cap: a step's dearest call in
 *        this run counts, the first call is a probe that sizes the rest, and a past run on another model gives no
 *        estimate;
 *     F2 a judge call (an llm leaf) in a paid repetition is held against the cap; one that does not fit follows
 *        on_cost_limit (stop by default, the question with ask) and the leaves are judged one at a time;
 *     F3 the confirmed structure names the model as it resolves (the owner's chat model) and the judge model;
 *     F4 the members whose AI account pays a workspace workflow's steps are told too;
 *     F5 the 80 % notice says what happens at the limit under the workflow's on_cost_limit.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-cost-guards-review.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (security review of L4b).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowDef, WorkflowDefInput, WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';
import type { WorkflowLoop } from '../../src/models/workflow-loop.js';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { notify } from '../../src/services/notify.js';
import { admitAiStep, aiCallAnswered, pinCostEstimates, reservedUsd } from '../../src/services/workflow/run-cost.js';
import { watchCost, admitJudgeCall, noteJudgeCost } from '../../src/services/workflow/internal/cost-guards.js';
import { costGuardAtSave } from '../../src/services/workflow/internal/cost-save.js';
import { evaluateSignal, type SignalEvalCtx } from '../../src/services/workflow/signal-eval.js';

const NOW = '2026-12-08T12:00:00.000Z';
const config = { nodeId: 'n1' } as AimeatConfig;
const storageWith = (settings: Record<string, unknown> | null) => ({ getMemory: async (_o: string, k: string) => (k === 'openrouter.settings' && settings ? { value: settings } : null) }) as unknown as Storage;
const deps = { storage: storageWith(null), config };

const fan: WorkflowStep = { id: 'sum', description: 'sum', required_to_function: 'none', for_each: { from_var: 'list', as: 'item', max: 100 },
  action: { kind: 'ai', prompt: 'Summarise {item}', result_to_key: 'out.{item_index}' } } as WorkflowStep;
const draft: WorkflowStep = { id: 'draft', description: 'draft', required_to_function: 'none', action: { kind: 'ai', prompt: 'Improve', result_to_key: 'd.{round_l}' } } as WorkflowStep;
const LLM = { kind: 'llm' as const, key: 'x', ask: 'good?' };
const loop = (max: number, first = 'draft', last = 'draft'): WorkflowLoop => ({ id: 'l', kind: 'while', first, last, max, while: { kind: 'deterministic', key: 'go', op: 'exists' } });
function runOf(steps: WorkflowStep[], extra: Partial<WorkflowDef> = {}, stepState: Record<string, Partial<WorkflowRunStep>> = {}): WorkflowRun {
  const def = { id: 'wf', title: 'T', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, ...extra } as unknown as WorkflowDef;
  const rs: Record<string, WorkflowRunStep> = {};
  for (const s of steps) rs[s.id] = { state: 'pending', attempt: 0, reads: [], writes: [], ...stepState[s.id] } as WorkflowRunStep;
  return { runId: 'r1', workflowId: 'wf', defSnapshot: def, resolved: [], vars: {}, mode: 'full-live', keyPrefix: '', status: 'running', steps: rs, startedAt: NOW } as WorkflowRun;
}
const branches = (n: number) => Array.from({ length: n }, (_, index) => ({ index, value: `i${index}`, state: 'pending' as const }));

beforeEach(() => { vi.mocked(notify).mockClear(); });

describe('F1: a low past estimate does not let a paid repetition pass its cap', () => {
  it('a fan-out with a $0.01 past estimate starts one branch as a probe, then sizes the rest from its real cost', () => {
    const run = runOf([fan], { maxCostUsd: 1 }, { sum: { state: 'dispatched', branches: branches(100), estimateUsd: 0.01 } });
    expect(admitAiStep(run, 'sum')).toBe('start');
    expect(run.steps.sum!.openCalls!.length).toBe(1);
    // While the probe is open nothing more starts.
    expect(admitAiStep(run, 'sum')).toBe('wait');
    // The probe really cost $0.50: the rest are held at $0.50, so one more fits the $1 cap and no more.
    aiCallAnswered(run.steps.sum!, 0, 0.5, 0);
    run.steps.sum!.branches![0]!.state = 'green';
    expect(admitAiStep(run, 'sum')).toBe('start');
    expect(run.steps.sum!.openCalls!.length).toBe(1);
    expect(0.5 + reservedUsd(run)).toBeLessThanOrEqual(1 + 1e-9);
  });
  it('in a loop this run\'s dearer call wins over the past estimate', () => {
    const run = runOf([draft], { maxCostUsd: 1, loops: [loop(50)] }, { draft: { estimateUsd: 0.01, costUsd: 0.9, attemptMaxUsd: 0.45 } });
    expect(admitAiStep(run, 'draft')).toBe('wait');
    expect(run.steps.draft!.openCalls).toBeUndefined();
  });
  it('a past run on another model gives no estimate in a paid repetition', () => {
    const def = { id: 'wf', steps: [fan], maxCostUsd: 1 } as unknown as WorkflowDef;
    const past = [{ status: 'done', defSnapshot: def, steps: { sum: { state: 'green', attempt: 0, reads: [], writes: [], attemptMaxUsd: 0.01, model: { model: 'cheap/model', source: 'call' } } } }] as unknown as WorkflowRun[];
    const other: Record<string, WorkflowRunStep> = { sum: { state: 'pending', attempt: 0, reads: [], writes: [] } };
    pinCostEstimates(def, other, past, { sum: 'dear/model' });
    expect(other.sum!.estimateUsd).toBeUndefined();
    const same: Record<string, WorkflowRunStep> = { sum: { state: 'pending', attempt: 0, reads: [], writes: [] } };
    pinCostEstimates(def, same, past, { sum: 'cheap/model' });
    expect(same.sum!.estimateUsd).toBe(0.01);
  });
});

describe('F2: a judge call in a paid repetition is held against the cap', () => {
  const judged = (extra: Partial<WorkflowDef>, state: Partial<WorkflowRunStep>) =>
    runOf([{ ...draft, success_signal: { all: [LLM, { ...LLM, ask: 'again?' }] } } as WorkflowStep], { maxCostUsd: 1, loops: [loop(10)], llm: { approved: true }, ...extra }, { draft: state });
  it('a call that fits goes, and its cost becomes the next one\'s hold', async () => {
    const run = judged({}, { state: 'dispatched', costUsd: 0.5 });
    expect(await admitJudgeCall(deps, 'alice@n1', run, 'good?', 'short text')).toEqual({ go: true });
    noteJudgeCost(run, 0.3);
    expect(run.costGuard?.judgeMaxUsd).toBe(0.3);
    // 0.5 spent + 0.3 held for the next judge call fits; another 0.3 spent does not leave room for a third.
    run.signalCostUsd = 0.3;
    expect((await admitJudgeCall(deps, 'alice@n1', run, 'again?', 'short text')).go).toBe(false);
  });
  it('by default one that does not fit stops the run at its cap, before the step\'s verdict, and tells the holder', async () => {
    const run = judged({}, { state: 'dispatched', costUsd: 0.9 });
    run.costGuard = { judgeMaxUsd: 0.2 };
    const r = await admitJudgeCall(deps, 'alice@n1', run, 'good?', 'text');
    expect(r.go).toBe(false);
    expect(run.status).toBe('stopped');
    expect(run.reason).toMatch(/^cost-cap-reached/);
    expect(run.steps.draft!.state).toBe('skipped');
    expect(vi.mocked(notify).mock.calls.some(c => (c[2] as { i18n?: { key?: string } }).i18n?.key === 'workflow_cost_cap_reached')).toBe(true);
  });
  it('with on_cost_limit ask it puts the judged step on hold with the question', async () => {
    const run = judged({ on_cost_limit: 'ask' }, { state: 'dispatched', costUsd: 0.9 });
    run.costGuard = { judgeMaxUsd: 0.2 };
    expect((await admitJudgeCall(deps, 'alice@n1', run, 'good?', 'text')).go).toBe(false);
    expect(run.status).toBe('running');
    expect(run.steps.draft!.state).toBe('waiting-human');
    expect(run.steps.draft!.human?.cost).toMatchObject({ held: 'dispatched', capUsd: 1 });
  });
  it('outside a paid repetition the judge is not held, as before', async () => {
    const run = runOf([{ ...draft, success_signal: LLM } as WorkflowStep], { maxCostUsd: 1, llm: { approved: true } }, { draft: { state: 'dispatched', costUsd: 0.99 } });
    run.costGuard = { judgeMaxUsd: 0.2 };
    expect(await admitJudgeCall(deps, 'alice@n1', run, 'good?', 'text')).toEqual({ go: true });
  });
  it('the leaves are judged one at a time when the context says so', async () => {
    let open = 0; let most = 0;
    const ctx: SignalEvalCtx = { read: async k => ({ key: k, value: 'v' }), listGlob: async () => [], vars: {}, sequential: true,
      llm: async () => { open++; most = Math.max(most, open); await new Promise(r => setTimeout(r, 5)); open--; return { ok: true, reason: '' }; } };
    await evaluateSignal({ all: [LLM, LLM, LLM] }, ctx);
    expect(most).toBe(1);
  });
});

describe('F3: the confirmed structure follows the model as it resolves', () => {
  const input = (steps: WorkflowStep[]) => ({ title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, loops: [loop(30)], maxCostUsd: 2, llm: { approved: true } } as unknown as WorkflowDefInput);
  const structureFor = async (model: string, steps: WorkflowStep[]) => {
    const r = await costGuardAtSave({ storage: storageWith({ model }), config }, 'alice@n1', 'wf', input(steps), []);
    return (r as { cost: { confirmation: { structure: string } } }).cost.confirmation.structure;
  };
  it('another default chat model is another structure, for an ai step that names none and for a judge', async () => {
    expect(await structureFor('stub/a', [draft])).not.toBe(await structureFor('stub/b', [draft]));
    const judgedAgentStep = { id: 'draft', description: 'd', agent: 'bot', offer: 'o', success_signal: LLM } as unknown as WorkflowStep;
    expect(await structureFor('stub/a', [judgedAgentStep])).not.toBe(await structureFor('stub/b', [judgedAgentStep]));
    const named = { ...draft, action: { ...draft.action!, model: 'stub/fixed' } } as WorkflowStep;
    expect(await structureFor('stub/a', [named])).toBe(await structureFor('stub/b', [named]));
  });
});

describe('F4 and F5: who is told, and what the 80 % notice says', () => {
  const team = (mode?: 'ask') => {
    const run = runOf([{ ...draft, by: { owner: 'bob' } } as WorkflowStep], { maxCostUsd: 1, loops: [loop(10)], ...(mode ? { on_cost_limit: mode } : {}),
      scope: { organism: 'o', ws: 'w', id: 'wf', version: 1, publishedBy: 'alice@n1' } }, { draft: { costUsd: 0.85, doer: { owner: 'bob' } } });
    return run;
  };
  it('the 80 % notice goes to the holder and to the member whose AI pays the step, and says the run stops at the limit', async () => {
    const run = team();
    expect(await watchCost(deps, 'alice@n1', run)).toBe(true);
    const calls = vi.mocked(notify).mock.calls;
    expect(calls.map(c => c[1]).sort()).toEqual(['alice@n1', 'bob@n1']);
    expect(calls.every(c => (c[2] as { i18n?: { key?: string } }).i18n?.key === 'workflow_cost_warning')).toBe(true);
    expect(String((calls[0]![2] as { body?: string }).body)).toMatch(/stops/);
  });
  it('with on_cost_limit ask the notice says it pauses and asks', async () => {
    const run = team('ask');
    await watchCost(deps, 'alice@n1', run);
    const c = vi.mocked(notify).mock.calls[0]![2] as { body?: string; i18n?: { key?: string } };
    expect(c.i18n?.key).toBe('workflow_cost_warning_ask');
    expect(c.body).toMatch(/pauses and asks/);
  });
});
