import { describe, it, expect } from 'vitest';
import { resetForRerun } from '../../src/services/workflow/internal/engine-rerun.js';
import type { WorkflowDef, WorkflowRun, WorkflowRunStep } from '../../src/models/workflow-schemas.js';

// Continuing a run from the step that failed: the step and everything that waited for it start
// again in the SAME run, what already produced stays, and the cost the run has spent stays counted.

function def(steps: Array<{ id: string; after?: string[] }>): WorkflowDef {
  return {
    id: 'wf', title: 'wf', description: 'd', trigger: { kind: 'manual' }, vars: [],
    steps: steps.map(s => ({ id: s.id, agent: 'a', offer: 'o', after: s.after, description: 'x', timeout_min: 10 })),
    on_step_fail: 'inspect', createdBy: 'o@n', createdAt: 't', updatedAt: 't',
  };
}
const step = (state: WorkflowRunStep['state'], extra: Partial<WorkflowRunStep> = {}): WorkflowRunStep =>
  ({ state, attempt: 2, reads: ['k'], writes: ['w'], startedAt: 't0', endedAt: 't1', ...extra });
const runOf = (d: WorkflowDef, steps: Record<string, WorkflowRunStep>, extra: Partial<WorkflowRun> = {}): WorkflowRun =>
  ({ runId: 'r', workflowId: 'wf', defSnapshot: d, resolved: [], vars: {}, mode: 'full-live', status: 'partial', steps, startedAt: 't', endedAt: 't2', notifiedFinish: true, ...extra } as WorkflowRun);

const NOW = '2026-12-05T12:00:00.000Z';
const BY = 'alice@node';

describe('resetForRerun', () => {
  it('resets the failed step and the steps that were skipped after it, and keeps what produced', () => {
    const d = def([{ id: 'read' }, { id: 'pay', after: ['read'] }, { id: 'archive', after: ['pay'] }, { id: 'side' }]);
    const run = runOf(d, { read: step('green'), pay: step('output-red', { taskIds: ['t1'], outputObserved: { n: 0 } }), archive: step('skipped'), side: step('green') });
    const r = resetForRerun(run, 'pay', NOW, BY);
    expect(r).toEqual({ ok: true, reset: ['pay', 'archive'] });
    expect(run.steps.pay).toEqual({ state: 'pending', attempt: 0, reads: [], writes: [] });
    expect(run.steps.archive.state).toBe('pending');
    expect(run.steps.read.state).toBe('green');
    expect(run.steps.side.state).toBe('green');
    expect(run.steps.read.endedAt).toBe('t1');
  });

  it('opens the run again: running, no end, the finish notification may fire again, and the rerun is logged', () => {
    const d = def([{ id: 'pay' }]);
    const run = runOf(d, { pay: step('timed-out') }, { reason: 'x' });
    resetForRerun(run, 'pay', NOW, BY);
    expect(run.status).toBe('running');
    expect(run.endedAt).toBeUndefined();
    expect(run.notifiedFinish).toBeUndefined();
    expect(run.reruns).toEqual([{ stepId: 'pay', at: NOW, by: BY, reset: ['pay'] }]);
  });

  it('keeps what the step has cost, so the cost cap goes on counting it', () => {
    const d = def([{ id: 'ai' }]);
    const run = runOf(d, { ai: step('output-red', { costUsd: 0.04, attemptMaxUsd: 0.02, estimateUsd: 0.02 }) });
    resetForRerun(run, 'ai', NOW, BY);
    expect(run.steps.ai).toEqual({ state: 'pending', attempt: 0, reads: [], writes: [], costUsd: 0.04, attemptMaxUsd: 0.02, estimateUsd: 0.02 });
  });

  it('a step that was not taken after the failed step is asked again', () => {
    const d = def([{ id: 'pay' }, { id: 'fix', after: ['pay'] }]);
    const run = runOf(d, { pay: step('agent-offline'), fix: step('not-taken') });
    expect(resetForRerun(run, 'pay', NOW, BY)).toEqual({ ok: true, reset: ['pay', 'fix'] });
  });

  it('refuses a run that has not ended with a failure', () => {
    const d = def([{ id: 'pay' }]);
    for (const status of ['running', 'waiting-step', 'done', 'cancelled', 'stopped', 'refused'] as const) {
      const run = runOf(d, { pay: step('output-red') }, { status });
      const r = resetForRerun(run, 'pay', NOW, BY);
      expect(r.ok, status).toBe(false);
      expect((r as { code: string }).code).toBe('RUN_NOT_PARTIAL');
      expect(run.steps.pay.state).toBe('output-red');
    }
  });

  it('refuses a step that did not fail, a step the run does not have, and a check', () => {
    const d = def([{ id: 'read' }, { id: 'pay', after: ['read'] }, { id: 'archive', after: ['pay'] }]);
    const steps = () => ({ read: step('green'), pay: step('output-red'), archive: step('skipped') });
    expect((resetForRerun(runOf(d, steps()), 'read', NOW, BY) as { code: string }).code).toBe('STEP_NOT_FAILED');
    expect((resetForRerun(runOf(d, steps()), 'archive', NOW, BY) as { code: string }).code).toBe('STEP_NOT_FAILED');
    expect((resetForRerun(runOf(d, steps()), 'nope', NOW, BY) as { code: string }).code).toBe('STEP_NOT_FOUND');
    expect((resetForRerun(runOf(d, steps(), { mode: 'signals-only' }), 'pay', NOW, BY) as { code: string }).code).toBe('RUN_IS_A_CHECK');
  });
});
