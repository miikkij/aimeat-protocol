/**
 * @file test/unit/workflow-run-retention-auto.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The automatic fold of a workflow's old runs (services/workflow/run-retention.ts; security review
 *   portion 39, F-a5a3dc6dc3): checks past the kept ones go whatever else waits, and the three oldest runs past the
 *   kept ones fold at each run's end however many wait, so a pile of old runs shrinks on its own.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-retention-auto.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import { foldRuns, readRunSummary, type RetentionPolicy } from '../../src/services/workflow/run-retention.js';
import { listStoredRuns, saveRun } from '../../src/services/workflow-authority/run-store.js';
import { workflowUnit, aiStep } from '../helpers/workflow-engine-unit.js';

const policy: RetentionPolicy = { keepRuns: 2, keepFailedDays: 90, keepChecks: 2, autoFoldMax: 3, summaryMax: 50 };
const now = '2026-12-20T12:00:00.000Z';

async function workflow(runs: number, checks: number, liveCheck = false) {
  const w = workflowUnit();
  const def = { id: 'wf', title: 'Morning news', description: 'd', trigger: { kind: 'manual' }, vars: [], steps: [aiStep('a')], on_step_fail: 'inspect', createdBy: w.owner, createdAt: 't', updatedAt: 't' };
  const save = (runId: string, minute: number, extra: Partial<WorkflowRun> = {}) => {
    const at = new Date(Date.parse(now) - minute * 60_000).toISOString();
    return saveRun(w.storage, w.owner, { runId, workflowId: 'wf', defSnapshot: def, resolved: [], vars: {}, mode: 'full-live', status: 'done', startedAt: at, endedAt: at, steps: { a: { state: 'green', attempt: 0, reads: [], writes: [] } }, ...extra } as unknown as WorkflowRun);
  };
  for (let i = 0; i < runs; i++) await save(`run-${i}`, i + 1);
  for (let i = 0; i < checks; i++) await save(`check-${i}`, i + 1, { mode: 'signals-only' });
  if (liveCheck) await save('check-live', 999, { mode: 'signals-only', status: 'running', endedAt: undefined });
  const auto = () => foldRuns(w.storage, w.owner, 'wf', { auto: true, now, policy });
  const ids = async () => (await listStoredRuns(w.storage, w.owner, 'wf', { checks: 'include' })).map(r => r.runId).sort();
  const lines = async () => (await readRunSummary(w.storage, w.owner, 'wf')).runs.map(r => r.runId);
  return { w, auto, ids, lines };
}

describe('F-a5a3dc6dc3: the automatic fold', () => {
  it('DENIAL: checks past the kept ones go, however many there are and however many runs wait', async () => {
    const t = await workflow(1, 8);
    expect(await t.auto()).toEqual({ folded: 0, dropped: 6, waiting: 0 });
    expect(await t.ids()).toEqual(['check-0', 'check-1', 'run-0']);
    const both = await workflow(7, 8);
    expect(await both.auto()).toEqual({ folded: 3, dropped: 6, waiting: 2 });
    expect((await both.ids()).filter(i => i.startsWith('run'))).toEqual(['run-0', 'run-1', 'run-2', 'run-3']);
  });

  it('DENIAL: a pile of old runs shrinks by the three oldest at each run\'s end, until only the kept ones are left', async () => {
    const t = await workflow(10, 0);
    expect(await t.auto()).toEqual({ folded: 3, dropped: 0, waiting: 5 });
    expect(await t.lines()).toEqual(['run-7', 'run-8', 'run-9']);
    expect(await t.auto()).toEqual({ folded: 3, dropped: 0, waiting: 2 });
    expect(await t.auto()).toEqual({ folded: 2, dropped: 0, waiting: 0 });
    expect(await t.auto()).toEqual({ folded: 0, dropped: 0, waiting: 0 });
    expect(await t.ids()).toEqual(['run-0', 'run-1']);
    expect(await t.lines()).toHaveLength(8);
    expect((await readRunSummary(t.w.storage, t.w.owner, 'wf')).folded).toBe(8);
  });

  it('usage: two runs that end together fold the same three once', async () => {
    const t = await workflow(8, 0);
    await Promise.all([t.auto(), t.auto()]);
    const kept = (await t.ids()).length;
    expect(await t.lines()).toHaveLength(8 - kept);
    expect((await readRunSummary(t.w.storage, t.w.owner, 'wf')).folded).toBe(8 - kept);
  });

  it('usage: the owner still folds the whole pile in one request', async () => {
    const t = await workflow(9, 0);
    expect(await foldRuns(t.w.storage, t.w.owner, 'wf', { auto: false, now, policy })).toEqual({ folded: 7, dropped: 0, waiting: 0 });
    expect(await t.ids()).toEqual(['run-0', 'run-1']);
  });

  it('usage: a few old runs fold on their own; the runs inside the policy stay', async () => {
    const t = await workflow(5, 0);
    expect(await t.auto()).toEqual({ folded: 3, dropped: 0, waiting: 0 });
    expect(await t.ids()).toEqual(['run-0', 'run-1']);
    expect(await t.lines()).toHaveLength(3);
  });

  it('usage: a check still being judged stays, and a count without a fold changes nothing', async () => {
    const t = await workflow(7, 3, true);
    expect(await foldRuns(t.w.storage, t.w.owner, 'wf', { auto: false, dryRun: true, now, policy })).toMatchObject({ folded: 0, dropped: 0, waiting: 6 });
    expect(await t.ids()).toHaveLength(11);
    await t.auto();
    expect(await t.ids()).toContain('check-live');
  });
});
