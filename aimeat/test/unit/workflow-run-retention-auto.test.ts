/**
 * @file test/unit/workflow-run-retention-auto.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The automatic fold of a workflow's old runs (services/workflow/run-retention.ts; security review
 *   portion 39, F-a5a3dc6dc3): checks past the kept ones go whatever else waits, and when more old runs wait than
 *   one automatic step takes, they wait for the owner, who is told once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-retention-auto.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import { foldRuns, readRunSummary, type RetentionPolicy } from '../../src/services/workflow/run-retention.js';
import { listStoredRuns, saveRun } from '../../src/services/workflow/run-store.js';
import { workflowUnit, aiStep } from '../helpers/workflow-engine-unit.js';

const policy: RetentionPolicy = { keepRuns: 2, keepFailedDays: 90, keepChecks: 2, autoFoldMax: 3, summaryMax: 50 };
const now = '2026-12-20T12:00:00.000Z';

async function workflow(runs: number, checks: number, liveCheck = false) {
  const w = workflowUnit();
  const def = { id: 'wf', title: 'Morning news', description: 'd', trigger: { kind: 'manual' }, vars: [], steps: [aiStep('a')], on_step_fail: 'inspect', createdBy: w.owner, createdAt: 't', updatedAt: 't' };
  const save = (runId: string, minute: number, extra: Partial<WorkflowRun>) => {
    const at = new Date(Date.parse(now) - minute * 60_000).toISOString();
    return saveRun(w.storage, w.owner, { runId, workflowId: 'wf', defSnapshot: def, resolved: [], vars: {}, mode: 'full-live', status: 'done', startedAt: at, endedAt: at, steps: { a: { state: 'green', attempt: 0, reads: [], writes: [] } }, ...extra } as unknown as WorkflowRun);
  };
  for (let i = 0; i < runs; i++) await save(`run-${i}`, i + 1, {});
  for (let i = 0; i < checks; i++) await save(`check-${i}`, i + 1, { mode: 'signals-only' });
  if (liveCheck) await save('check-live', 999, { mode: 'signals-only', status: 'running', endedAt: undefined });
  const auto = () => foldRuns(w.storage, w.owner, 'wf', { auto: true, now, policy, config: w.config });
  const ids = async () => (await listStoredRuns(w.storage, w.owner, 'wf', { checks: 'include' })).map(r => r.runId).sort();
  const told = async () => (await w.storage.listMemory(w.owner, { prefix: 'notif.' })).map(r => r.value as { type?: string; link?: string; i18n?: { vars?: Record<string, string> } })
    .filter(n => n.type === 'workflow_runs_waiting');
  return { w, auto, ids, told, save };
}

describe('F-a5a3dc6dc3: the automatic fold', () => {
  it('DENIAL: checks past the kept ones go, however many there are and however many runs wait', async () => {
    const t = await workflow(1, 8);
    expect(await t.auto()).toEqual({ folded: 0, dropped: 6, waiting: 0 });
    expect(await t.ids()).toEqual(['check-0', 'check-1', 'run-0']);
    const both = await workflow(7, 8);
    expect(await both.auto()).toEqual({ folded: 0, dropped: 6, waiting: 5 });
    expect((await both.ids()).filter(i => i.startsWith('run'))).toHaveLength(7);
    expect((await readRunSummary(both.w.storage, both.w.owner, 'wf')).runs).toEqual([]);
  });

  it('DENIAL: the owner is told once that a larger fold waits, and again only after they folded and it grew back', async () => {
    const t = await workflow(7, 0);
    await t.auto();
    await t.auto();
    const first = await t.told();
    expect(first).toHaveLength(1);
    expect(first[0]!.i18n?.vars).toMatchObject({ name: 'Morning news', n: '5' });
    expect(first[0]!.link).toContain('wf');
    expect(await t.ids()).toHaveLength(7);
    expect(await foldRuns(t.w.storage, t.w.owner, 'wf', { auto: false, now, policy })).toEqual({ folded: 5, dropped: 0, waiting: 0 });
    expect(await t.told()).toHaveLength(1);
    for (let i = 0; i < 6; i++) await t.save(`later-${i}`, 100 + i, {});
    await t.auto();
    await t.auto();
    expect(await t.told()).toHaveLength(2);
  });

  it('usage: a few old runs fold on their own and nobody is told; the runs inside the policy stay', async () => {
    const t = await workflow(5, 0);
    expect(await t.auto()).toEqual({ folded: 3, dropped: 0, waiting: 0 });
    expect(await t.ids()).toEqual(['run-0', 'run-1']);
    expect((await readRunSummary(t.w.storage, t.w.owner, 'wf')).runs).toHaveLength(3);
    expect(await t.told()).toHaveLength(0);
  });

  it('usage: a check still being judged stays, and a count without a fold changes and tells nothing', async () => {
    const t = await workflow(7, 3, true);
    expect(await foldRuns(t.w.storage, t.w.owner, 'wf', { auto: false, dryRun: true, now, policy })).toMatchObject({ folded: 0, dropped: 0, waiting: 6 });
    expect(await t.ids()).toHaveLength(11);
    expect(await t.told()).toHaveLength(0);
    await t.auto();
    expect(await t.ids()).toContain('check-live');
  });
});
