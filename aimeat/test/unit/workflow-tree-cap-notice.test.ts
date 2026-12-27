/**
 * @file test/unit/workflow-tree-cap-notice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is told when a run stops because a sub-workflow run of it stopped at the tree's
 *   spending limit (services/workflow/internal/engine-child.ts settleChildren). The child's own stop tells the
 *   child's holder. When another account holds the parent run, that account is told of its own run.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-tree-cap-notice.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (coherence review of portion 39, remark 10).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { settleChildren } from '../../src/services/workflow/internal/engine-child.js';
import { saveRun } from '../../src/services/workflow-authority/run-store.js';
import { workflowUnit } from '../helpers/workflow-engine-unit.js';

const told: Array<{ who: string; type: string; body: string }> = [];
vi.mock('../../src/services/notify.js', () => ({
  notify: vi.fn(async (_s: unknown, who: string, n: { type: string; body: string }) => { told.push({ who, type: n.type, body: n.body }); }),
}));

const ALICE = 'alice@n1';
const BOB = 'bob@n1';
const step = { id: 'run', description: 'run', required_to_function: 'none', action: { kind: 'workflow', workflow: 'kid', version: 1 } } as unknown as WorkflowStep;

/** Alice's run waits for a child run of `holder`, which ended as `child` says. */
async function settle(holder: string, child: Partial<WorkflowRun>, def: Record<string, unknown> = {}): Promise<WorkflowRun> {
  const w = workflowUnit();
  const at = new Date().toISOString();
  await saveRun(w.storage, holder, {
    runId: 'k1', workflowId: 'kid', defSnapshot: { id: 'kid', title: 'Kid', steps: [], vars: [], maxCostUsd: null }, resolved: [], vars: {}, mode: 'full-live',
    startedAt: at, endedAt: at, steps: {}, ...child,
  } as unknown as WorkflowRun);
  const run = await w.seed({
    steps: [step], def: { title: 'Digest', maxCostUsd: 2, ...def } as never,
    states: { run: { state: 'dispatched', child: { runId: 'k1', holderGhii: holder, workflowId: 'kid', workflow: 'kid', version: 1, call: 0, startedAt: at } } as never },
  });
  await settleChildren({ storage: w.storage, config: w.config, ownerGhii: ALICE, run, resolved: new Map(), ctx: {} as never } as never);
  return run;
}
const atCap: Partial<WorkflowRun> = { status: 'stopped', costCap: { capUsd: 2, spentUsd: 1.9, stoppedBefore: 'w' }, treeCost: { capUsd: 2 } } as never;

describe('a run that stops with its sub-workflow run at the spending limit', () => {
  beforeEach(() => { told.length = 0; });

  it('tells the holder of the parent run when another account holds the child', async () => {
    const run = await settle(BOB, atCap);
    expect(run.status).toBe('stopped');
    expect(run.reason).toContain('cost-cap-reached');
    expect(told.map(n => `${n.who} ${n.type}`)).toEqual([`${ALICE} workflow_stopped`]);
    expect(told[0]!.body).toContain('step run');
  });

  it('USE KEPT: one account holds both runs, and the child\'s own notice is the only one', async () => {
    const run = await settle(ALICE, atCap);
    expect(run.status).toBe('stopped');
    expect(told).toEqual([]);
  });

  it('USE KEPT: the finish notice of the parent already tells its holder', async () => {
    await settle(BOB, atCap, { notify_on_finish: true });
    expect(told).toEqual([]);
  });

  it('USE KEPT: a child that ended done stops nothing and tells nobody', async () => {
    const run = await settle(BOB, { status: 'done' });
    expect(run.status).not.toBe('stopped');
    expect(told).toEqual([]);
  });
});
