/**
 * @file test/unit/workflow-dispatch-saved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A paid step's work starts after the run is saved with the step dispatched and its call open, so an
 *   error or a crash in the pass repeats no paid call and loses no cost (F-8c13c8c0ef), and a function step that
 *   fails after paid model calls counts them (F-f169b188ee; security review portion 39).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-dispatch-saved.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';

const model = vi.hoisted(() => ({ calls: 0, onCall: null as null | (() => Promise<void>), answer: '{"upper":"HI"}', costUsd: 0.01 }));
vi.mock('../../src/services/ai/completion.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/ai/completion.js')>(),
  completeForOwner: async (_s: unknown, _c: unknown, _p: string, o: { model?: string }) => {
    model.calls++;
    await model.onCall?.();
    return { content: model.answer, model: o.model ?? 'stub/model', usage: { costUsd: model.costUsd, totalTokens: 1 } };
  },
}));
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { functionNode, defOf, refusalOf, sessionOf, type FunctionNode } from './ai-functions/function-node.js';
import { workflowUnit, aiStep, has, until, pause } from '../helpers/workflow-engine-unit.js';
import { runAiFunction } from '../../src/services/ai-functions/run.js';
import { topChain } from '../../src/services/ai-functions/chain.js';
import { aiCallerOfPrincipal } from '../../src/services/ai/caller-context.js';
import { pastRuns } from '../../src/services/workflow/internal/cost-save.js';
import { spentUsd } from '../../src/services/workflow-record/spent.js';

beforeEach(() => { model.calls = 0; model.onCall = null; model.answer = '{"upper":"HI"}'; model.costUsd = 0.01; });

/** Reading `key` fails as a storage error for as long as `on` says. */
function failingRead(storage: Storage, key: string): { on: boolean } {
  const real = storage.getMemory.bind(storage);
  const state = { on: true };
  storage.getMemory = async (owner: string, k: string) => { if (state.on && k === key) throw new Error('the database did not answer'); return real(owner, k); };
  return state;
}
const start = { mode: 'full-live' as const, caller: { roles: ['owner'], scopes: [] } };

describe('F-8c13c8c0ef: the work of a step starts after the save', () => {
  it('DENIAL: when the model is asked, the stored run already shows the step dispatched and its call open', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a')]);
    const seen: Array<{ state?: string; open: number }> = [];
    model.onCall = async () => {
      const id = (await pastRuns(w.storage, w.owner, 'wf'))[0]?.runId;
      const a = id ? (await w.read(id))?.steps.a : undefined;
      seen.push({ state: a?.state, open: a?.openCalls?.length ?? 0 });
    };
    const r = await w.engine.startRun(w.owner, 'alice', 'wf', start);
    expect(await until(async () => (await w.read((r as { runId: string }).runId)).status === 'done')).toBe(true);
    expect(seen).toEqual([{ state: 'dispatched', open: 1 }]);
  });

  it('DENIAL: a pass cut off by an error asks the model once, keeps its cost, and goes on when the storage answers again', async () => {
    const w = workflowUnit();
    expect((await w.save('wf', [aiStep('a'), aiStep('b', { required_to_function: has('gate.in') }), aiStep('c', { after: ['b'] })])).ok).toBe(true);
    const read = failingRead(w.storage, 'gate.in');
    // Without the save first, each answer asked the model again at once and without end: the sixth call never answers.
    model.onCall = () => (model.calls > 5 ? new Promise(() => undefined) : Promise.resolve());
    await w.engine.startRun(w.owner, 'alice', 'wf', start).catch(() => undefined);
    await until(() => model.calls > 0);
    for (let i = 0; i < 3; i++) { await pause(30); await w.engine.sweep(); }
    const id = (await pastRuns(w.storage, w.owner, 'wf'))[0]!.runId;
    expect(model.calls).toBe(1);
    expect(await until(async () => (await w.read(id)).steps.a!.state === 'green')).toBe(true);
    expect((await w.read(id)).steps.a).toMatchObject({ state: 'green', costUsd: 0.01 });
    expect((await w.read(id)).status).not.toBe('done');
    read.on = false;
    await w.engine.sweep();
    // The gate's input is missing, which now is an answer: the run ends with it, and `a` was paid once.
    const over = await w.read(id);
    expect([over.status, over.steps.b!.state, over.steps.c!.state]).toEqual(['partial', 'input-red', 'skipped']);
    expect(model.calls).toBe(1);
  });

  it('usage: two steps ready together both run, and their answers and costs are kept', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a'), aiStep('b'), aiStep('c', { after: ['a', 'b'] })]);
    const r = await w.engine.startRun(w.owner, 'alice', 'wf', start);
    const id = (r as { runId: string }).runId;
    expect(await until(async () => (await w.read(id)).status === 'done')).toBe(true);
    expect(model.calls).toBe(3);
    expect(spentUsd(await w.read(id))).toBeCloseTo(0.03, 9);
  });
});

describe('F-f169b188ee: what a function step paid before it failed', () => {
  let n: FunctionNode;
  beforeEach(async () => { n = functionNode(); await n.account('alice'); });
  afterEach(() => { n.close(); });
  const strict = { output: { type: 'object', properties: { upper: { type: 'string' } }, required: ['upper'] } };
  const last = async () => (await pastRuns(n.storage, `alice@${n.config.nodeId}`, 'wf'))[0];
  const runWf = async (extra: Record<string, unknown> = {}) => {
    await n.plant('alice', defOf({ name: 'shout', prompt: 'Say it louder.', ...strict }));
    await n.workflow('alice', 'wf', [{ id: 's', action: { kind: 'function', function: n.ref('alice', 'shout'), input: { text: 'hi' }, result_to_key: 'out.s' }, ...extra }]);
    await n.engine.startRun(`alice@${n.config.nodeId}`, 'alice', 'wf', start);
    await until(async () => ['done', 'partial'].includes((await last())?.status ?? ''));
    return (await last())!;
  };

  it('DENIAL: two paid answers of the wrong shape are on the step and in the run\'s cost', async () => {
    model.answer = 'no object here';
    const run = await runWf();
    expect(model.calls).toBe(2);
    expect(run.steps.s).toMatchObject({ state: 'output-red', failure: { code: 'OUTPUT_SHAPE' } });
    expect(run.steps.s!.costUsd).toBeCloseTo(0.02, 9);
    expect(spentUsd(run)).toBeCloseTo(0.02, 9);
  });

  it('usage: a function that answers costs what it cost before', async () => {
    const run = await runWf();
    expect(run.status).toBe('done');
    expect(run.steps.s!.costUsd).toBeCloseTo(0.01, 9);
    expect(spentUsd(run)).toBeCloseTo(0.01, 9);
  });

  it('DENIAL: a workflow body cut off at the function\'s time limit adds what its steps cost to the chain', async () => {
    const ghii = `alice@${n.config.nodeId}`;
    // The body pays its first step, then waits for a person until the function's time is over.
    const version = await n.workflow('alice', 'body-wf', [
      { id: 'say', action: { kind: 'ai', prompt: 'Say it.', result_to_key: 'body-wf.{run}' } },
      { id: 'ok', after: ['say'], action: { kind: 'human-input', question: { prompt: 'ok?', options: [{ id: 'y', label: 'Yes' }] }, answer_to_key: 'ok.{run}' } },
    ]);
    const rec = await n.plant('alice', defOf({ name: 'slow', body: { kind: 'workflow', workflow: 'body-wf', version, output_key: 'body-wf.{run}' }, limits: { timeoutMs: 1000 } }));
    const chain = topChain();
    const session = sessionOf(ghii);
    const out = await refusalOf(runAiFunction({ storage: n.storage, config: n.config }, { session, ai: aiCallerOfPrincipal(ghii), aiAllowed: true }, rec, { text: 'hi' }, { chain }));
    expect(out.code).toBe('FUNCTION_TIMEOUT');
    expect(model.calls).toBe(1);
    expect(chain.spent.usd).toBeCloseTo(0.01, 9);
  });
});
