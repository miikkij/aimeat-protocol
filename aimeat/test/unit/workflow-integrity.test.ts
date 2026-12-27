/**
 * @file test/unit/workflow-integrity.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The integrity check and the measurement of a workflow (workflow pipelines plan 5.6 and 5.7, landing L6),
 *   below the routes: each finding code with a case that has it and one that does not, the save answering its warnings
 *   without refusing, CHILD_OUTPUT_MISSING and CHILD_INPUT_MISSING refusing a save unless accepted, the graph with a
 *   sub-workflow's own graph and its Mermaid text, and the metrics from run log events (first-pass rate with a loop that
 *   repeats, p90, failures by code, cost).
 * @version-history
 *   v1.3.0 -- 2026-12-14 -- No wall-clock bound: the too-many-keys case counts the matcher's pairs and states
 *     against its budget, and the 10 000-round metrics case bounds thread CPU time (test/helpers/thread-cpu.ts).
 *   v1.2.1 -- 2026-12-13 -- The too-many-keys case's time bound is five seconds: one second measured the machine's load
 *     (incident-unit-flaky-workflow-integrity-test-ts-red-under-parallel-loa-mxl445c6 and seven before it).
 *   v1.2.0 -- 2026-12-09 -- A doer's first-pass rate is over the steps it did, never past 100 % (a doer of two steps read 200 %).
 *   v1.1.0 -- 2026-12-09 -- Security review of L6: the key comparison's budget and CHECK_TOO_LARGE on the audit probe's
 *     shape (finding 2), the metrics of a run of 10 000 rounds in linear time, and checkWorkflow's required mayRead.
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L6).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { cpuMs } from '../helpers/thread-cpu.js';
import { MATCH_MAX_PAIRS, MATCH_MAX_STATES } from '../../src/services/workflow/internal/integrity-keys.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowStep, Signal, ResolvedStepSignals } from '../../src/models/workflow-schemas.js';
import { saveWorkflow, validateWorkflow } from '../../src/services/workflow/store.js';
import { integrityFindings, keysMayMeet, KeyMatcher, type IntegrityFinding } from '../../src/services/workflow/internal/integrity.js';
import { unreachableSteps } from '../../src/services/workflow/internal/integrity-reach.js';
import { checkWorkflow } from '../../src/services/workflow/integrity-check.js';
import { loopErrors } from '../../src/services/workflow/internal/loop-validation.js';
import { metricsFromEvents, p90, type RunEvents } from '../../src/services/workflow/internal/health-metrics.js';
import { collectSignalKeys } from '../../src/services/workflow-authority/signal-keys.js';

const OWNER = 'alice@n1';
const config = { nodeId: 'n1' } as AimeatConfig;
let storage: Storage;
beforeEach(() => { storage = new SqliteStorage(':memory:'); });

const has = (key: string): Signal => ({ kind: 'deterministic', key, op: 'nonempty' });
const pick = (key: string, option: string): Signal => ({ kind: 'deterministic', key, op: 'json_field', path: 'pick', equals: option });
const ai = (id: string, out: string, extra: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id, description: id, required_to_function: 'none', timeout_min: 30, action: { kind: 'ai', prompt: `Write ${id}.`, result_to_key: out }, ...extra,
} as WorkflowStep);
const ask = (id: string, out: string, options: string[], extra: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id, description: id, timeout_min: 60, action: { kind: 'human-input', question: { prompt: 'Which?', options: options.map(o => ({ id: o, label: o })) }, answer_to_key: out }, ...extra,
} as WorkflowStep);
const sub = (id: string, workflow: string, extra: Record<string, unknown> = {}, step: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id, description: id, required_to_function: 'none', timeout_min: 30, action: { kind: 'workflow', workflow, ...extra }, ...step,
} as WorkflowStep);
const def = (steps: WorkflowStep[], extra: Record<string, unknown> = {}) => ({
  id: 'wf', title: 't', description: 'd', trigger: { kind: 'manual' as const }, vars: [], on_step_fail: 'inspect' as const, steps, ...extra,
});
/** What validateWorkflow resolves for steps that carry their own signals and actions. */
const resolvedOf = (steps: WorkflowStep[]): ResolvedStepSignals[] => steps.map(s => {
  const a = s.action;
  const out = a && (a.kind === 'ai' || a.kind === 'extension') ? a.result_to_key : a?.kind === 'human-input' ? a.answer_to_key : undefined;
  return { stepId: s.id, agents: [], offerId: '', success_signal: s.success_signal ?? (out ? has(out) : undefined), required_to_function: s.required_to_function ?? 'none', when: s.when, deliverableKey: out };
});
const find = (steps: WorkflowStep[], extra: Record<string, unknown> = {}): IntegrityFinding[] => integrityFindings(def(steps, extra) as never, resolvedOf(steps));
const codes = (fs: IntegrityFinding[], code: string) => fs.filter(f => f.code === code);
/** A personal workflow has no workspace child, so no workspace is read. */
const readsNone = async (): Promise<boolean> => false;
const save = (id: string, b: unknown) => saveWorkflow(storage, config, OWNER, 'alice', id, b, OWNER, { roles: ['owner'], scopes: [] });
const body = (steps: WorkflowStep[], extra: Record<string, unknown> = {}) => ({ title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, ...extra });

describe('keys as templates', () => {
  it('meets when a variable or a star could make the same key, and not when the literal text differs', () => {
    expect(keysMayMeet('out.{topic}', 'out.a')).toBe(true);
    expect(keysMayMeet('out.*', 'out.{x}.y')).toBe(true);
    expect(keysMayMeet('draft.{t}', 'drafts.{t}')).toBe(false);
    expect(keysMayMeet('a.b', 'a.c')).toBe(false);
    expect(keysMayMeet('in.{a}.x', 'in.*.y')).toBe(false);
  });
});

describe('DANGLING_INPUT', () => {
  it('warns about a record an entry step reads that nothing writes, and is an error when a later step waits for it', () => {
    const steps = [ai('a', 'out.a', { required_to_function: has('brief.md') }), ai('b', 'out.b', { after: ['a'], required_to_function: has('out.typo') })];
    const fs = codes(find(steps), 'DANGLING_INPUT');
    expect(fs.find(f => f.step === 'a')).toMatchObject({ severity: 'warning', key: 'brief.md' });
    expect(fs.find(f => f.step === 'b')).toMatchObject({ severity: 'error', key: 'out.typo' });
  });

  it('is an error for a key that names the run, and none when a step, a child or the trigger provides it', () => {
    expect(codes(find([ai('a', 'x', { required_to_function: has('tmp.{run}') })]), 'DANGLING_INPUT')[0]?.severity).toBe('error');
    expect(codes(find([ai('a', 'out.{run}'), ai('b', 'y', { after: ['a'], required_to_function: has('out.{run}') })]), 'DANGLING_INPUT')).toEqual([]);
    const evt = [ai('a', 'x', { required_to_function: has('inbox.{event_key}') }), ai('b', 'y', { required_to_function: has('inbox.new') })];
    expect(codes(find(evt, { trigger: { kind: 'event', on: 'memory.write', match: { key: 'inbox.*' } } }), 'DANGLING_INPUT')).toEqual([]);
  });
});

describe('UNREACHABLE', () => {
  const gate = ask('gate', 'answer.gate', ['approve', 'reject']);
  it('names a when that asks for an option the question does not offer', () => {
    const steps = [gate, ai('ship', 'out.ship', { after: ['gate'], when: pick('answer.gate', 'aprove') })];
    expect(unreachableSteps(def(steps), resolvedOf(steps))).toEqual([{ step: 'ship', reason: 'option-not-offered', question: 'gate', option: 'aprove' }]);
    expect(codes(find(steps), 'UNREACHABLE')[0]?.message).toContain('"aprove"');
  });

  it('finds a step whose path asks the same question for two answers, and what only comes after it', () => {
    const steps = [gate, ai('ship', 'out.ship', { after: ['gate'], when: pick('answer.gate', 'approve') }),
      ai('fix', 'out.fix', { after: ['ship'], when: pick('answer.gate', 'reject') }), ai('tell', 'out.tell', { after: ['fix'] })];
    expect(unreachableSteps(def(steps), resolvedOf(steps)).map(u => [u.step, u.reason])).toEqual([['fix', 'excluded'], ['tell', 'after-unreachable']]);
  });

  it('keeps a step after two exclusive branches, which runs after whichever was taken', () => {
    const steps = [gate, ai('ship', 'out.ship', { after: ['gate'], when: pick('answer.gate', 'approve') }),
      ai('fix', 'out.fix', { after: ['gate'], when: pick('answer.gate', 'reject') }), ai('tell', 'out.tell', { after: ['ship', 'fix'] })];
    expect(unreachableSteps(def(steps), resolvedOf(steps))).toEqual([]);
  });
});

describe('UNUSED_OUTPUT and NO_TIMEOUT', () => {
  it('tells an output no step reads, from a step others come after, as info; not a last step, not a read one', () => {
    const steps = [ai('a', 'out.a'), ai('b', 'out.b', { after: ['a'] }), ai('c', 'out.c', { after: ['b'], required_to_function: has('out.b') })];
    const fs = codes(find(steps), 'UNUSED_OUTPUT');
    expect(fs.map(f => [f.step, f.severity])).toEqual([['a', 'info']]);
  });

  it('warns about a step without timeout_min, with the default it waits', () => {
    const steps = [ai('a', 'out.a', { timeout_min: undefined }), ask('q', 'ans', ['y'], { timeout_min: undefined }), ai('b', 'out.b')];
    const fs = codes(find(steps), 'NO_TIMEOUT');
    expect(fs.map(f => f.step)).toEqual(['a', 'q']);
    expect(fs[1]?.message).toContain('1440');
  });
});

describe('the limits a save refuses, from the same code', () => {
  const steps = [ai('a', 'out.a'), ai('b', 'out.b', { after: ['a'] }), ai('c', 'out.c', { after: ['b'] })];
  it('codes a loop without max, a max past 1000 and a nested product past 1000, with the save\'s own sentences', () => {
    const loops = [{ id: 'outer', kind: 'for', first: 'a', last: 'c', count: 2, max: 50 }, { id: 'inner', kind: 'for', first: 'b', last: 'b', count: 2, max: 50 }];
    const nested = find(steps, { loops });
    expect(codes(nested, 'LOOP_NESTED_PRODUCT')).toHaveLength(1);
    const saveErrors = loopErrors(def(steps, { loops }) as never, new Set(['round_outer', 'round_inner']), collectSignalKeys);
    expect(saveErrors).toContain(codes(nested, 'LOOP_NESTED_PRODUCT')[0]!.message);
    expect(codes(find(steps, { loops: [{ id: 'l', kind: 'while', first: 'a', last: 'b', while: has('x') }] }), 'LOOP_NO_MAX')).toHaveLength(1);
    expect(codes(find(steps, { loops: [{ id: 'l', kind: 'while', first: 'a', last: 'b', while: has('x'), max: 2000 }] }), 'LOOP_MAX_RANGE')[0]?.severity).toBe('error');
    expect(find(steps, { loops: [{ id: 'l', kind: 'for', first: 'a', last: 'b', count: 2, max: 3 }] }).filter(f => f.code.startsWith('LOOP_'))).toEqual([]);
  });

  it('codes a fan-out with no valid max', () => {
    expect(codes(find([ai('f', 'o.{it}', { for_each: { from_key: 'list', as: 'it', max: 0 } })]), 'FANOUT_MAX_RANGE')).toHaveLength(1);
    expect(codes(find([ai('f', 'o.{it}', { for_each: { from_key: 'list', as: 'it', max: 5 } })]), 'FANOUT_MAX_RANGE')).toEqual([]);
  });
});

describe('the save', () => {
  it('answers the warnings as integrity and saves a definition with loose ends', async () => {
    const saved = await save('loose', body([ai('a', 'out.a', { timeout_min: undefined, required_to_function: has('brief.md') })]));
    expect(saved.ok).toBe(true);
    expect(saved.integrity?.map(f => f.code).sort()).toEqual(['DANGLING_INPUT', 'NO_TIMEOUT']);
  });

  it('refuses CHILD_OUTPUT_MISSING when a step reads a record the bound child no longer writes, and saves it accepted', async () => {
    await save('child', body([ai('w', 'out.a')]));
    await save('child', body([ai('w', 'out.b')]));
    const reader = ai('use', 'out.used', { after: ['run'], required_to_function: has('out.a') });
    const refused = await save('parent', body([sub('run', 'child'), reader]));
    expect(refused.ok).toBe(false);
    expect(refused.refusal).toMatchObject({ status: 409, code: 'CHILD_OUTPUT_MISSING' });
    expect(refused.refusal?.message).toContain('"out.a"');
    const accepted = await save('parent', body([sub('run', 'child'), reader], { accept_contract_change: true }));
    expect(accepted.ok).toBe(true);
    expect(accepted.integrity?.find(f => f.code === 'CHILD_OUTPUT_MISSING')).toMatchObject({ severity: 'error', step: 'use' });
    // Reading what the bound version writes is no finding.
    expect((await save('fine', body([sub('run', 'child'), ai('use', 'x', { after: ['run'], required_to_function: has('out.b') })]))).ok).toBe(true);
  });

  it('refuses CHILD_INPUT_MISSING when the child reads a record this workflow writes only in a step it does not come after', async () => {
    await save('child', body([ai('w', 'out.w', { required_to_function: has('in.x') })]));
    const writer = ai('make', 'in.x');
    const refused = await save('parent', body([writer, sub('run', 'child')]));
    expect(refused.refusal).toMatchObject({ status: 409, code: 'CHILD_INPUT_MISSING' });
    expect(refused.refusal?.message).toContain('"make"');
    const ordered = await save('parent', body([writer, sub('run', 'child', {}, { after: ['make'] })]));
    expect(ordered.ok).toBe(true);
    expect((ordered.integrity ?? []).some(f => f.code.startsWith('CHILD_'))).toBe(false);
  });
});

describe('the graph', () => {
  it('nests the bound child\'s own graph, carries each node\'s findings, and draws it as Mermaid', async () => {
    await save('child', body([ai('w', 'out.a', { timeout_min: undefined })]));
    const loops = [{ id: 'rev', kind: 'while', first: 'draft', last: 'review', while: pick('rev.answer', 'redo'), max: 3 }];
    const steps = [sub('run', 'child'), ai('draft', 'out.d', { after: ['run'] }), ask('review', 'rev.answer', ['ok', 'redo'], { after: ['draft'] })];
    const saved = await save('parent', body(steps, { loops, maxCostUsd: 1 }));
    expect(saved.errors ?? []).toEqual([]);
    const report = await checkWorkflow({ storage, config }, OWNER, 'alice', 'parent', { mayRead: readsNone });
    expect(report?.ok).toBe(true);
    const child = report!.graph.children?.[0];
    expect(child).toMatchObject({ step: 'run', workflow: 'child', version: 1 });
    expect(child?.graph?.nodes[0]).toMatchObject({ stepId: 'w', kind: 'ai' });
    expect(child?.graph?.nodes[0]?.findings?.[0]?.code).toBe('NO_TIMEOUT');
    expect(report!.graph.loops?.[0]?.block).toEqual(['draft', 'review']);
    const m = report!.graph.mermaid;
    expect(m.startsWith('flowchart TD')).toBe(true);
    expect(m).toContain('subgraph w0_L_0["loop rev: while, at most 3 rounds"]');
    expect(m).toContain('w0_0 -.-> w0_C_0');
    expect(m).toContain('w0_1 --> w0_2');
    expect(m).toMatch(/w0c0_0\["w<br\/>ai"\]/);
    expect(m).toContain('class w0c0_0 warning');
  });

  it('reports a definition that no longer validates instead of refusing', async () => {
    const steps = [ai('a', 'out.a')];
    await save('gone', body(steps));
    const stored = (await storage.getMemory(OWNER, 'workflows.def.gone'))!.value as never;
    const report = await checkWorkflow({ storage, config }, OWNER, 'alice', 'gone', { def: stored, validated: { ok: false, errors: ['step "a": agent "x" does not publish offer "y"'] }, mayRead: readsNone });
    expect(report?.ok).toBe(false);
    expect(report?.findings[0]).toMatchObject({ severity: 'error', code: 'INVALID', step: 'a' });
    expect((await validateWorkflow(storage, config, 'alice', stored, undefined)).ok).toBe(true);
  });
});

describe('the metrics from the run log', () => {
  const ev = (kind: string, at: number, stepId: string | null, extra: Record<string, unknown> = {}) => ({
    kind, at: new Date(Date.UTC(2026, 11, 9, 10, 0, at)).toISOString(), stepId, round: (extra.round as number) ?? 0, actor: (extra.actor as string) ?? 'engine', model: (extra.model as string) ?? null,
    detail: (extra.detail as Record<string, unknown>) ?? null,
  });
  const loopDef = def([ai('draft', 'out.d'), ask('review', 'rev', ['ok', 'redo'], { after: ['draft'] })],
    { loops: [{ id: 'rev', kind: 'while', first: 'draft', last: 'review', while: pick('rev', 'redo'), max: 5 }] });

  it('counts a run whose loop sent the work back as no first pass, and measures durations, rounds, failures and cost', () => {
    const runs: RunEvents[] = [
      { runId: 'r1', events: [
        ev('step-dispatched', 0, 'draft', { round: 1 }), ev('step-produced', 10, 'draft', { round: 1, model: 'm1', detail: { attempt: 0, cost_usd: 0.01 } }),
        ev('question-asked', 11, 'review', { round: 1 }), ev('step-produced', 20, 'review', { round: 1, actor: 'bob@n1' }),
      ] },
      { runId: 'r2', events: [
        ev('step-dispatched', 0, 'draft', { round: 1 }), ev('step-produced', 30, 'draft', { round: 1, model: 'm1', detail: { cost_usd: 0.02 } }),
        ev('question-asked', 31, 'review', { round: 1 }), ev('step-produced', 40, 'review', { round: 1, actor: 'bob@n1' }),
        ev('step-dispatched', 41, 'draft', { round: 2 }),
        ev('step-failed', 45, 'draft', { round: 2, detail: { retry: true, failure: { code: 'OUTPUT_MISSING' } } }),
        ev('step-produced', 51, 'draft', { round: 2, model: 'm1', detail: { cost_usd: 0.05 } }),
        ev('question-asked', 52, 'review', { round: 2 }), ev('step-produced', 55, 'review', { round: 2, actor: 'bob@n1' }),
      ] },
    ];
    const m = metricsFromEvents(loopDef as never, runs);
    const draft = m.steps.find(s => s.stepId === 'draft')!;
    expect(draft).toMatchObject({ runs: 2, executions: 3, first_pass: 1, first_pass_rate: 0.5, rounds_mean: 1.5, failures: { OUTPUT_MISSING: 1 }, cost_usd: 0.06 });
    expect(draft.mean_ms).toBe(Math.round((10_000 + 30_000 + 10_000) / 3));
    expect(draft.p90_ms).toBe(30_000);
    const review = m.steps.find(s => s.stepId === 'review')!;
    expect(review).toMatchObject({ runs: 2, first_pass: 1, first_pass_rate: 0.5 });
    expect(m.doers.find(d => d.doer === 'ai:m1')).toMatchObject({ steps: ['draft'], runs: 2 });
    expect(m.doers.find(d => d.doer === 'bob@n1')).toMatchObject({ steps: ['review'], executions: 3 });
  });

  it('counts a doer\'s first passes against the steps it did, so its rate never passes 100 %', () => {
    // One doer (the model) does two steps in each of two runs; every step produces at once.
    const twoSteps = def([ai('a', 'out.a'), ai('b', 'out.b', { after: ['a'] })]);
    const run = (id: string): RunEvents => ({ runId: id, events: [
      ev('step-dispatched', 0, 'a'), ev('step-produced', 2, 'a', { model: 'm1' }),
      ev('step-dispatched', 3, 'b'), ev('step-produced', 5, 'b', { model: 'm1' }),
    ] });
    const m = metricsFromEvents(twoSteps as never, [run('r1'), run('r2')]);
    expect(m.doers.find(d => d.doer === 'ai:m1')).toMatchObject({ runs: 2, first_pass: 4, first_pass_rate: 1 });
    // One of the four fails first: three of four first time.
    const r3 = run('r3');
    r3.events.splice(3, 0, ev('step-failed', 4, 'b', { model: 'm1', detail: { retry: true, failure: { code: 'OUTPUT_MISSING' } } }));
    const m2 = metricsFromEvents(twoSteps as never, [run('r1'), r3]);
    expect(m2.doers.find(d => d.doer === 'ai:m1')).toMatchObject({ first_pass: 3, first_pass_rate: 0.75 });
  });

  it('counts a for loop\'s planned rounds as no return', () => {
    const forDef = def([ai('draft', 'out.d')], { loops: [{ id: 'f', kind: 'for', first: 'draft', last: 'draft', count: 2, max: 2 }] });
    const run: RunEvents = { runId: 'r', events: [ev('step-dispatched', 0, 'draft', { round: 1 }), ev('step-produced', 5, 'draft', { round: 1 }), ev('step-dispatched', 6, 'draft', { round: 2 }), ev('step-produced', 9, 'draft', { round: 2 })] };
    expect(metricsFromEvents(forDef as never, [run]).steps[0]).toMatchObject({ first_pass_rate: 1, rounds_mean: 2, executions: 2 });
  });

  it('takes the nearest-rank 90th percentile', () => {
    expect(p90([])).toBeNull();
    expect(p90([5])).toBe(5);
    expect(p90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(9);
    expect(p90([10, 1, 100])).toBe(100);
  });

  it('measures a run of 10 000 rounds in linear time (security review of L6)', () => {
    const oneStep = def([ai('s', 'o')], { loops: [{ id: 'l', kind: 'for', first: 's', last: 's', count: 1000, max: 1000 }] });
    const run = (r: number): RunEvents => ({ runId: `r${r}`, events: Array.from({ length: 10_000 }, (_, round) => [
      ev('step-dispatched', 0, 's', { round }), ev('step-produced', 1, 's', { round }),
    ]).flat() });
    const events = [run(1), run(2)];
    let m!: ReturnType<typeof metricsFromEvents>;
    // Thread CPU time, not the wall clock: waiting for a core under the parallel run is not this code's work.
    expect(cpuMs(() => { m = metricsFromEvents(oneStep as never, events); })).toBeLessThan(1000);
    expect(m.steps[0]).toMatchObject({ runs: 2, executions: 20_000 });
  });
});

describe('a definition with too many long keys to compare (security review of L6, finding 2)', () => {
  // The audit probe's shape: write templates full of variables, and long literal reads that share their head and tail.
  const W = (salt: number) => `p${'{a}a'.repeat(96)}{a}b${salt}{a}z`;
  // Distinct reads, so the comparisons cannot be answered from the cache.
  const R = (salt: number) => `p${'a'.repeat(380)}${salt}z`;
  const all = (keys: string[]): Signal => ({ all: keys.map(has) });
  const heavy = () => {
    const steps: WorkflowStep[] = [];
    for (let s = 0; s < 2; s++) steps.push(ai(`w${s}`, `out.w${s}`, { success_signal: all(Array.from({ length: 20 }, (_, i) => W(s * 1000 + i))) }));
    for (let s = 0; s < 2; s++) steps.push(ai(`r${s}`, `out.r${s}`, { required_to_function: all(Array.from({ length: 20 }, (_, i) => R(s * 1000 + i))) }));
    return body(steps, { vars: [{ name: 'a', type: 'string', description: 'a' }] });
  };

  it('stops comparing at the budget: the matcher says so and answers "may meet" after it', () => {
    const m = new KeyMatcher(2, 1_000_000);
    expect(m.meet('a.{x}', 'a.b')).toBe(true);
    // Decided by the literal head and tail, so it costs no comparison.
    expect(m.meet('a.{x}.c', 'a.b.d')).toBe(false);
    expect(m.meet('q.{x}.b.{y}', 'q.c.d')).toBe(false);
    expect(m.pairs).toBe(2);
    expect(m.exhausted).toBe(false);
    // The third compared pair passes the budget: "may meet", and the matcher says so.
    expect(m.meet('z.{x}.c.{y}', 'z.b.d')).toBe(true);
    expect(m.exhausted).toBe(true);
    expect(m.meet('a.{x}.c', 'a.b.d')).toBe(false);
  });

  // What runs away on the probe's shape is the key comparison (pair by pair it takes minutes), so the
  // bound is on the comparison's own work, counted by the matcher: every matcher the save and the check
  // make stays within MATCH_MAX_PAIRS pairs and MATCH_MAX_STATES states, and the budget is what stopped
  // them. Until 2026-12-14 this was a wall-clock bound (one second, then five), which measured the
  // machine's load: eight [unit-flaky] incidents from 2026-12-09, 1069 to 2423 ms, green alone each time.
  const matchersOf = (spy: { mock: { contexts: unknown[] } }): KeyMatcher[] => [...new Set(spy.mock.contexts as KeyMatcher[])];
  const withinBudget = (ms: KeyMatcher[]): void => {
    for (const m of ms) {
      expect(m.pairs).toBeLessThanOrEqual(MATCH_MAX_PAIRS);
      expect(m.states).toBeLessThanOrEqual(MATCH_MAX_STATES);
    }
    expect(ms.some(m => m.exhausted)).toBe(true);
  };

  it('saves and checks within the comparison budget, with CHECK_TOO_LARGE and no finding made by comparing keys', async () => {
    const meet = vi.spyOn(KeyMatcher.prototype, 'meet');
    try {
      const saved = await save('heavy', heavy());
      expect(saved.errors ?? []).toEqual([]);
      const onSave = matchersOf(meet);
      // One check, one matcher, one budget: the save does not multiply the work by making many.
      expect(onSave.length).toBeGreaterThan(0);
      expect(onSave.length).toBeLessThanOrEqual(2);
      withinBudget(onSave);
      expect(saved.integrity?.some(f => f.code === 'CHECK_TOO_LARGE' && f.severity === 'warning')).toBe(true);
      expect(saved.integrity?.some(f => f.code === 'DANGLING_INPUT' || f.code === 'UNUSED_OUTPUT')).toBe(false);
      meet.mockClear();
      const report = await checkWorkflow({ storage, config }, OWNER, 'alice', 'heavy', { mayRead: readsNone });
      const onCheck = matchersOf(meet);
      expect(onCheck.length).toBeGreaterThan(0);
      expect(onCheck.length).toBeLessThanOrEqual(2);
      withinBudget(onCheck);
      expect(report?.findings.filter(f => f.code === 'CHECK_TOO_LARGE')).toHaveLength(1);
      expect(report?.graph.findings?.some(f => f.code === 'CHECK_TOO_LARGE')).toBe(true);
    } finally {
      meet.mockRestore();
    }
  });
});
