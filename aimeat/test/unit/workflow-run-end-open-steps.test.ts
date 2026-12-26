/**
 * @file test/unit/workflow-run-end-open-steps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a run ends, every step still open is skipped, whichever code path ended the run (security review
 *   portion 39, coherence C1 and remark 9): a cancel, the cost cap, a refusal, a full log, the owner's stop at the cost
 *   question and at a loop's question. A step that waits for its doer and a fan-out step's open branches are open too.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-end-open-steps.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { workflowUnit, agentStep, aiStep, NODE } from '../helpers/workflow-engine-unit.js';
import { stopAtCostCap } from '../../src/services/workflow/run-cost.js';
import { answerCostCap } from '../../src/services/workflow/internal/cost-guards.js';
import { answerLoopLimit } from '../../src/services/workflow/internal/engine-loops.js';
import { stopForFullLog } from '../../src/services/workflow/internal/run-log.js';
import { dispatchGate } from '../../src/services/workflow/internal/dispatch-authority.js';
import { settleJoins } from '../../src/services/workflow/internal/engine-join.js';
import { runRowOf } from '../../src/services/workflow/internal/team-run.js';
import type { WorkflowRun, WorkflowRunStep } from '../../src/models/workflow-schemas.js';

const ALICE = `alice@${NODE}`;
const AT = '2026-12-23T00:00:00.000Z';
type Unit = ReturnType<typeof workflowUnit>;

const STEPS = [
  aiStep('made'), agentStep('waits', { after: ['made'] }), agentStep('fan', { for_each: { from_var: 'list', as: 'item', max: 9 } }), aiStep('ask'), aiStep('later', { after: ['waits'] }),
];
/** A run in flight: a step done, one that waits for its doer, a fan-out half way, one that asks, one not started. */
const inFlight = (w: Unit, run: Partial<WorkflowRun> = {}, ask: Partial<WorkflowRunStep> = { state: 'waiting-human' }) => w.seed({
  steps: STEPS, run,
  states: {
    made: { state: 'green', endedAt: AT },
    waits: { state: 'waiting-doer', waitingDoer: { reason: 'not-allowed', owner: 'bob', since: AT }, notBefore: '2099-01-01T00:00:00.000Z' },
    fan: { state: 'dispatched', startedAt: AT, branches: [
      { index: 0, value: 'a', state: 'green', endedAt: AT }, { index: 1, value: 'b', state: 'dispatched', startedAt: AT },
      { index: 2, value: 'c', state: 'pending' }, { index: 3, value: 'd', state: 'failed', endedAt: AT },
    ] },
    ask,
  },
});
const question = { header: 'h', prompt: 'p', options: [{ id: 'stop', label: 'Stop' }] };

/** Each code path that ends a run, by name. It answers with the ended run. */
const ENDS: Record<string, (w: Unit) => Promise<WorkflowRun>> = {
  'a cancel': async w => { await inFlight(w); expect(await w.engine.cancelRun(ALICE, 'wf', 'r1')).toBe(true); return w.read(); },
  'the cost cap': async w => { const run = await inFlight(w); stopAtCostCap(run, 'later', AT, 1, 1); return run; },
  'a refusal': async w => {
    const run = await inFlight(w, { principal: { kind: 'agent', id: `gone#${ALICE}` } as never });
    expect(await dispatchGate(w.storage, run, ALICE).refuses(STEPS[4]!, AT)).toBe(true);
    return run;
  },
  'a full log': async w => { const run = await inFlight(w); stopForFullLog(run, AT); return run; },
  'the stop at the cost question': async w => {
    const run = await inFlight(w, {}, { state: 'waiting-human', human: { question, askedAt: AT, cost: { held: 'pending', capUsd: 1, spentUsd: 1 } } as never });
    expect(answerCostCap(run, 'ask', { picks: ['stop'], by: ALICE })).toEqual({ ok: true, stopped: true });
    return run;
  },
  'the stop at a loop question': async w => {
    const run = await inFlight(w, { loops: { l: { round: 1, status: 'asking', held: 'green' } } }, { state: 'waiting-human', human: { question, askedAt: AT, loop: 'l' } as never });
    run.defSnapshot.loops = [{ id: 'l', kind: 'while', first: 'ask', last: 'ask', max: 2 }];
    expect(await answerLoopLimit({ storage: w.storage, config: w.config, flush: async () => undefined }, run, 'ask', { picks: ['stop'], by: ALICE })).toEqual({ ok: true, stopped: true });
    return run;
  },
};

describe('C1: a run that ends leaves no step open', () => {
  for (const [name, end] of Object.entries(ENDS)) {
    it(`DENIAL: ${name} skips the step that waits for its doer, and says no more that it waits`, async () => {
      const run = await end(workflowUnit());
      expect(['cancelled', 'stopped', 'refused']).toContain(run.status);
      expect(run.steps.waits).toMatchObject({ state: 'skipped' });
      expect(run.steps.waits!.endedAt).toBeTruthy();
      expect(run.steps.waits!.waitingDoer).toBeUndefined();
      expect(run.steps.waits!.notBefore).toBeUndefined();
      expect(run.steps.later!.state).toBe('skipped');
      expect(Object.values(run.steps).map(s => s.state).filter(s => !['green', 'skipped'].includes(s))).toEqual([]);
    });

    it(`DENIAL: ${name} skips the open branches of a fan-out step, and keeps the ended ones as they are`, async () => {
      const run = await end(workflowUnit());
      expect(run.steps.fan!.state).toBe('skipped');
      expect(run.steps.fan!.branches!.map(b => b.state)).toEqual(['green', 'skipped', 'skipped', 'failed']);
      expect(run.steps.fan!.branches!.every(b => !!b.endedAt)).toBe(true);
    });

    it(`USE KEPT: ${name} leaves what the run produced`, async () => {
      const run = await end(workflowUnit());
      expect(run.steps.made).toMatchObject({ state: 'green', endedAt: AT });
      expect(run.endedAt).toBeTruthy();
    });
  }

  it('DENIAL: the log of a cancelled run says once that the waiting step was skipped, and the workspace row no longer names a missing doer', async () => {
    const w = workflowUnit();
    await inFlight(w);
    await w.engine.cancelRun(ALICE, 'wf', 'r1');
    const events = await w.storage.listWorkflowRunEvents(ALICE, 'r1', { offset: 0, limit: 200 });
    expect(events.filter(e => e.kind === 'step-skipped' && e.stepId === 'waits')).toHaveLength(1);
    expect(events.filter(e => e.kind === 'step-skipped' && e.stepId === 'fan').map(e => e.detail?.branch)).toEqual([1, 2, undefined]);
    const run = await w.read();
    run.defSnapshot.scope = { organism: 'o', ws: 'ws', id: 'wf', version: 1 } as never;
    const row = (runRowOf(run).steps as Array<Record<string, unknown>>).find(s => s.id === 'waits')!;
    expect(row.state).toBe('skipped');
    expect(row).not.toHaveProperty('waiting_doer');
  });

  it('DENIAL: a predecessor that a join no longer waits for closes its branches too', async () => {
    const w = workflowUnit();
    const run = await w.seed({
      steps: [aiStep('quick'), agentStep('fan', { for_each: { from_var: 'list', as: 'item', max: 9 } }), aiStep('next', { after: ['quick', 'fan'], join: { mode: 'any', rest: 'cancel' } })],
      states: { quick: { state: 'green', endedAt: AT }, fan: { state: 'dispatched', branches: [{ index: 0, value: 'a', state: 'dispatched' }] } },
    });
    expect(settleJoins(run, AT).changed).toBe(true);
    expect(run.steps.fan).toMatchObject({ state: 'skipped', skipReason: 'join-cancelled', branches: [{ state: 'skipped', skipReason: 'join-cancelled' }] });
    expect(run.steps.next!.state).toBe('pending');
  });
});

describe('what a cancel leaves (change prover, round 2)', () => {
  const ALICE = `alice@${NODE}`;
  const scope = { kind: 'workspace', organism: 'org-1', ws: 'ws1', id: 'digest', version: 1, publishedBy: ALICE };

  it('DENIAL: a cancelled workspace run does not tell its members that the waiting step has its doer and starts', async () => {
    const w = workflowUnit({ config: { nodeId: NODE } });
    await w.seed({
      steps: [agentStep('waits')], def: { scope } as never,
      states: { waits: { state: 'waiting-doer', waitingDoer: { reason: 'not-allowed', owner: 'bob' } } as never },
      run: { events: [{ at: 't', what: 'run-started' }, { at: 't', what: 'waiting-doer', step: 'waits', who: 'bob', note: 'not-allowed' }],
        journaled: { status: 'waiting-step', steps: { waits: { state: 'waiting-doer', waitingDoer: { reason: 'not-allowed' } } } } } as never,
    });
    expect(await w.engine.cancelRun(ALICE, 'wf', 'r1')).toBe(true);
    const row = runRowOf(await w.read()) as { events: Array<{ what: string; step?: string }> };
    expect(row.events.map(e => e.what)).toEqual(['run-started', 'waiting-doer', 'skipped', 'run-ended']);
  });

  it('DENIAL: a cancelled run shows no open branch of a step whose join already held (rest: continue)', async () => {
    const w = workflowUnit({ config: { nodeId: NODE } });
    await w.seed({
      steps: [aiStep('fan', { for_each: { from_var: 'list', as: 'item', max: 9, join: { mode: 'any', rest: 'continue' } }, action: { kind: 'ai', prompt: 'x {item}', result_to_key: 'out.{item}' } } as never), agentStep('later', { after: ['fan'] })],
      states: { fan: { state: 'green', endedAt: 't', branches: [{ index: 0, value: 'a', state: 'green', endedAt: 't' }, { index: 1, value: 'b', state: 'dispatched', startedAt: 't' }] } as never, later: { state: 'dispatched' } },
    });
    expect(await w.engine.cancelRun(ALICE, 'wf', 'r1')).toBe(true);
    expect((await w.read()).steps.fan!.branches!.map(b => b.state)).toEqual(['green', 'skipped']);
  });

  it('DENIAL: a branch answer that arrives after the cancel writes nothing, and the branch is not open', async () => {
    const w = workflowUnit({ config: { nodeId: NODE } });
    await w.seed({
      steps: [aiStep('fan', { for_each: { from_var: 'list', as: 'item', max: 9, join: { mode: 'any', rest: 'continue' } }, action: { kind: 'ai', prompt: 'x {item}', result_to_key: 'out.{item}' } } as never), agentStep('later', { after: ['fan'] })],
      states: { fan: { state: 'green', endedAt: 't', branches: [{ index: 0, value: 'a', state: 'green', endedAt: 't' }, { index: 1, value: 'b', state: 'dispatched', startedAt: 't' }] } as never, later: { state: 'dispatched' } },
    });
    await w.engine.cancelRun(ALICE, 'wf', 'r1');
    await w.engine.onPushTerminal(ALICE, 'wf', 'r1', 'fan', true, 0.01, 0, async () => { await w.put('out.b', 'late'); }, undefined, 1);
    const r = await w.read();
    expect([r.status, r.steps.fan!.branches!.map(b => b.state), (await w.storage.getMemory(ALICE, 'out.b'))?.value]).toEqual(['cancelled', ['green', 'skipped'], undefined]);
  });
});
