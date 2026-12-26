import { describe, it, expect } from 'vitest';
import { computeReadySteps, runOutcome, pruneNotTaken, TERMINAL_STEP_STATES } from '../../src/services/workflow/internal/engine-readiness.js';
import type { WorkflowDef, WorkflowRun, WorkflowRunStep } from '../../src/models/workflow-schemas.js';

// A step whose `when` did not hold is "not-taken": terminal, never a failure. These cases hold the
// three rules that follow from it: a not-taken dependency does not block a join, a step whose every
// dependency was not taken is itself not taken, and a run of green and not-taken steps is done.

function def(steps: Array<{ id: string; after?: string[]; human?: boolean }>): WorkflowDef {
  return {
    id: 'wf', title: 'wf', description: 'd', trigger: { kind: 'manual' }, vars: [],
    steps: steps.map(s => (s.human
      ? { id: s.id, after: s.after, description: 'x', action: { kind: 'human-input' as const, question: { prompt: 'q', options: [{ id: 'y', label: 'Y' }] } } }
      : { id: s.id, agent: 'a', offer: 'o', after: s.after, description: 'x', timeout_min: 10 })),
    on_step_fail: 'inspect', createdBy: 'o@n', createdAt: 't', updatedAt: 't',
  };
}
const step = (state: WorkflowRunStep['state']): WorkflowRunStep => ({ state, attempt: 0, reads: [], writes: [] });
const runOf = (d: WorkflowDef, steps: Record<string, WorkflowRunStep>): WorkflowRun =>
  ({ runId: 'r', workflowId: 'wf', defSnapshot: d, resolved: [], vars: {}, mode: 'full-live', status: 'running', steps, startedAt: 't' } as unknown as WorkflowRun);

const NOW = '2026-12-05T12:00:00.000Z';

describe('a step that was not taken', () => {
  it('is a terminal state', () => {
    expect(TERMINAL_STEP_STATES.has('not-taken')).toBe(true);
  });

  it('does not block a join: the step after two branches runs when one produced and the other was not taken', () => {
    const d = def([{ id: 'pay' }, { id: 'fix' }, { id: 'archive', after: ['pay', 'fix'] }]);
    const ready = computeReadySteps(d, { pay: step('green'), fix: step('not-taken'), archive: step('pending') }, NOW);
    expect(ready.map(s => s.id)).toEqual(['archive']);
  });

  it('still blocks while the other branch is running', () => {
    const d = def([{ id: 'pay' }, { id: 'fix' }, { id: 'archive', after: ['pay', 'fix'] }]);
    const ready = computeReadySteps(d, { pay: step('dispatched'), fix: step('not-taken'), archive: step('pending') }, NOW);
    expect(ready.map(s => s.id)).toEqual([]);
  });

  it('a failed dependency still blocks, also beside a not-taken one', () => {
    const d = def([{ id: 'pay' }, { id: 'fix' }, { id: 'archive', after: ['pay', 'fix'] }]);
    const ready = computeReadySteps(d, { pay: step('output-red'), fix: step('not-taken'), archive: step('pending') }, NOW);
    expect(ready.map(s => s.id)).toEqual([]);
  });

  it('a step whose every dependency was not taken is never ready', () => {
    const d = def([{ id: 'fix' }, { id: 'notify', after: ['fix'] }]);
    expect(computeReadySteps(d, { fix: step('not-taken'), notify: step('pending') }, NOW)).toEqual([]);
  });

  it('pruneNotTaken marks the rest of a branch that was not taken, step by step', () => {
    const d = def([{ id: 'fix' }, { id: 'notify', after: ['fix'] }, { id: 'close', after: ['notify'] }]);
    const run = runOf(d, { fix: step('not-taken'), notify: step('pending'), close: step('pending') });
    expect(pruneNotTaken(run, NOW)).toBe(true);
    expect(run.steps.notify.state).toBe('not-taken');
    expect(run.steps.close.state).toBe('not-taken');
    expect(run.steps.close.endedAt).toBe(NOW);
    expect(pruneNotTaken(run, NOW)).toBe(false);
  });

  it('pruneNotTaken leaves a join alone while one of its dependencies was taken', () => {
    const d = def([{ id: 'pay' }, { id: 'fix' }, { id: 'archive', after: ['pay', 'fix'] }]);
    const run = runOf(d, { pay: step('dispatched'), fix: step('not-taken'), archive: step('pending') });
    expect(pruneNotTaken(run, NOW)).toBe(false);
    expect(run.steps.archive.state).toBe('pending');
  });

  it('pruneNotTaken takes a human question with it when nothing it would ask about was taken', () => {
    const d = def([{ id: 'fix' }, { id: 'approve', after: ['fix'], human: true }]);
    const run = runOf(d, { fix: step('not-taken'), approve: step('pending') });
    expect(pruneNotTaken(run, NOW)).toBe(true);
    expect(run.steps.approve.state).toBe('not-taken');
  });

  it('a human question is asked when one dependency produced and another was not taken', () => {
    const d = def([{ id: 'pay' }, { id: 'fix' }, { id: 'approve', after: ['pay', 'fix'], human: true }]);
    const ready = computeReadySteps(d, { pay: step('green'), fix: step('not-taken'), approve: step('pending') }, NOW);
    expect(ready.map(s => s.id)).toEqual(['approve']);
  });
});

describe('runOutcome with steps that were not taken', () => {
  it('green and not-taken together are done', () => {
    expect(runOutcome({ a: step('green'), b: step('not-taken') })).toBe('done');
  });
  it('a failure beside a not-taken step is still partial', () => {
    expect(runOutcome({ a: step('output-red'), b: step('not-taken') })).toBe('partial');
  });
  it('a skipped step (its dependency failed) is still partial', () => {
    expect(runOutcome({ a: step('green'), b: step('skipped') })).toBe('partial');
  });
  it('a pending step keeps the run running', () => {
    expect(runOutcome({ a: step('not-taken'), b: step('pending') })).toBe('running');
  });
});
