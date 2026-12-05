import { describe, it, expect } from 'vitest';
import { planRetention, summariseRun, mergeSummaries, RETENTION, type RetentionPolicy } from '../../src/services/workflow/run-retention.js';
import type { WorkflowRun, WorkflowRunStep } from '../../src/models/workflow-schemas.js';

// What a workflow keeps of its runs: the newest ones whole, the failed ones for a while longer, and
// one summary line for each run that went. A live run is never touched, and a check is not a run.

const POLICY: RetentionPolicy = { keepRuns: 3, keepFailedDays: 90, keepChecks: 2, autoFoldMax: 3, summaryMax: 5 };
const NOW = '2026-12-05T12:00:00.000Z';
const daysAgo = (n: number): string => new Date(Date.parse(NOW) - n * 86_400_000).toISOString();
const st = (state: WorkflowRunStep['state'], extra: Partial<WorkflowRunStep> = {}): WorkflowRunStep => ({ state, attempt: 0, reads: [], writes: [], ...extra });

let seq = 0;
function run(status: WorkflowRun['status'], startedDaysAgo: number, extra: Partial<WorkflowRun> = {}): WorkflowRun {
  const startedAt = daysAgo(startedDaysAgo);
  return {
    runId: `r${++seq}`, workflowId: 'wf', defSnapshot: { steps: [{ id: 'a' }, { id: 'b' }] } as never, resolved: [], vars: {},
    mode: 'full-live', status, steps: { a: st('green'), b: st(status === 'done' ? 'green' : 'output-red') },
    startedAt, endedAt: new Date(Date.parse(startedAt) + 60_000).toISOString(), ...extra,
  } as WorkflowRun;
}
const ids = (rs: WorkflowRun[]): string[] => rs.map(r => r.runId);

describe('planRetention', () => {
  it('keeps the newest runs and folds the older ones that ended well', () => {
    const runs = [run('done', 1), run('done', 2), run('done', 3), run('done', 4), run('cancelled', 5)];
    const p = planRetention(runs, NOW, POLICY);
    expect(ids(p.keep)).toEqual(ids(runs.slice(0, 3)));
    expect(ids(p.fold)).toEqual(ids(runs.slice(3)));
    expect(p.drop).toEqual([]);
  });

  it('keeps a failed run past the newest ones while it is younger than the failed-run window', () => {
    const young = run('partial', 30);
    const old = run('partial', 91);
    const stopped = run('stopped', 10);
    const refused = run('refused', 10);
    const runs = [run('done', 1), run('done', 2), run('done', 3), stopped, refused, young, old];
    const p = planRetention(runs, NOW, POLICY);
    expect(ids(p.keep)).toContain(young.runId);
    expect(ids(p.keep)).toContain(stopped.runId);
    expect(ids(p.keep)).toContain(refused.runId);
    expect(ids(p.fold)).toEqual([old.runId]);
  });

  it('never folds a run that is still live, however old', () => {
    const live = run('waiting-step', 400, { endedAt: undefined });
    const runs = [run('done', 1), run('done', 2), run('done', 3), run('done', 4), live];
    const p = planRetention(runs, NOW, POLICY);
    expect(ids(p.keep)).toContain(live.runId);
    expect(ids(p.fold)).toHaveLength(1);
  });

  it('a check is not a run: the newest checks stay, the rest are dropped without a summary line', () => {
    const checks = [1, 2, 3, 4].map(d => run('done', d, { mode: 'signals-only' }));
    const runs = [run('done', 1), ...checks];
    const p = planRetention(runs, NOW, POLICY);
    expect(ids(p.drop)).toEqual(ids(checks.slice(2)));
    expect(p.fold).toEqual([]);
    expect(p.keep).toHaveLength(3);
  });

  it('orders by start time whatever order the records come in', () => {
    const a = run('done', 5); const b = run('done', 1); const c = run('done', 3); const d = run('done', 2);
    const p = planRetention([a, b, c, d], NOW, POLICY);
    expect(ids(p.fold)).toEqual([a.runId]);
  });

  it('the shipped policy is 50 runs, 90 days for failed runs', () => {
    expect(RETENTION.keepRuns).toBe(50);
    expect(RETENTION.keepFailedDays).toBe(90);
  });
});

describe('summariseRun', () => {
  it('keeps the day, the result, the duration, the cost and the step counts, and no step content', () => {
    const r = run('done', 2, { steps: { a: st('green', { costUsd: 0.04, outputObserved: { secret: 'x' } }), b: st('not-taken') }, signalCostUsd: 0.01, defVersion: 7 });
    const s = summariseRun(r);
    expect(s).toEqual({ runId: r.runId, startedAt: r.startedAt, endedAt: r.endedAt, status: 'done', mode: 'full-live', ms: 60_000, costUsd: 0.05, steps: 2, green: 1, notTaken: 1, defVersion: 7 });
    expect(JSON.stringify(s)).not.toContain('secret');
  });
});

describe('mergeSummaries', () => {
  it('adds new lines newest first, never twice, and drops the oldest past the limit', () => {
    const old = [1, 2, 3, 4].map(d => summariseRun(run('done', d + 10)));
    const add = [summariseRun(run('done', 5)), old[0]!, summariseRun(run('done', 6))];
    const merged = mergeSummaries(old, add, POLICY);
    expect(merged).toHaveLength(5);
    expect(merged[0]!.startedAt > merged[1]!.startedAt).toBe(true);
    expect(merged.filter(s => s.runId === old[0]!.runId)).toHaveLength(1);
    expect(merged.map(s => s.runId)).not.toContain(old[3]!.runId);
  });
});
