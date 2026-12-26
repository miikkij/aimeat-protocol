/**
 * @file test/unit/workflow-late-prover-tree.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A tree of three runs: a root, its child that has ended while a branch goes on (`rest: continue`), and the
 *   run that branch waits for. What ends the root by its owner's hand (a delete with its runs, a cancel) ends what goes on
 *   below, since the root's row holds the limit on what the tree may spend (store.ts deleteWorkflow).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-late-prover-tree.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial (change prover); the cancel of a finished root and the engine's own cancel of an ended child.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { workflowUnit, agentStep, until, NODE } from '../helpers/workflow-engine-unit.js';
import { nodeContext, provideNodeService } from '../../src/services/node/context.js';
import { deleteWorkflow } from '../../src/services/workflow/store.js';
import { treeCostOf } from '../../src/services/workflow/internal/tree-ledger.js';
import type { WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';

const ALICE = `alice@${NODE}`;
const AT = new Date(Date.now() - 60_000).toISOString();
const engineBefore = nodeContext().workflow;
afterEach(() => { provideNodeService('workflow', engineBefore as never); });

const ref = (runId: string, workflowId: string, extra: Record<string, unknown> = {}) => ({ runId, holderGhii: ALICE, workflowId, workflow: workflowId, version: 1, call: 0, startedAt: AT, ...extra });
const ROOT = { runId: 'p', workflowId: 'top', holderGhii: ALICE };
const sub = (id: string, workflow: string, extra: Record<string, unknown> = {}): WorkflowStep => ({ id, description: id, required_to_function: 'none', action: { kind: 'workflow', workflow }, ...extra } as unknown as WorkflowStep);

/** Root `p` started `c`, which has ended as `middle` while its second branch waits for the live run `g`. */
async function tree(root: 'done' | 'live', middle: 'done' | 'partial') {
  const w = workflowUnit();
  provideNodeService('workflow', w.engine);
  await w.put('workflows.def.top', { id: 'top' });
  await w.seed({
    workflowId: 'top', runId: 'p', def: { maxCostUsd: 1 }, steps: [sub('s', 'mid'), agentStep('other')],
    states: {
      s: { state: middle === 'done' ? 'green' : 'output-red', startedAt: AT, endedAt: AT, child: ref('c', 'mid', { status: middle, endedAt: AT }) } as never,
      other: root === 'done' ? { state: 'green', endedAt: AT } : { state: 'dispatched', startedAt: AT },
    },
    run: root === 'done' ? { status: 'done', endedAt: AT } : {},
  });
  await w.seed({
    workflowId: 'mid', runId: 'c', vars: { list: 'a,b' },
    steps: [sub('fan', 'low', { for_each: { from_var: 'list', as: 'item', max: 9, join: { mode: 'any', rest: 'continue' } } }), ...(middle === 'partial' ? [agentStep('bad')] : [])],
    states: {
      fan: { state: 'green', startedAt: AT, endedAt: AT, branches: [
        { index: 0, value: 'a', state: 'green', startedAt: AT, endedAt: AT, child: ref('g0', 'low', { status: 'done' }) },
        { index: 1, value: 'b', state: 'dispatched', startedAt: AT, child: ref('g', 'low') }] } as never,
      ...(middle === 'partial' ? { bad: { state: 'output-red' as const, endedAt: AT } } : {}),
    },
    run: { status: middle, endedAt: AT, parent: { ...ROOT, stepId: 's', call: 0, depth: 1, root: ROOT } } as never,
  });
  await w.seed({
    workflowId: 'low', runId: 'g', steps: [agentStep('do')], states: { do: { state: 'dispatched', startedAt: AT } },
    run: { parent: { runId: 'c', workflowId: 'mid', holderGhii: ALICE, stepId: 'fan', branch: 1, call: 0, depth: 2, root: ROOT } } as never,
  });
  const g = (): Promise<WorkflowRun> => w.read('g', 'low');
  return { w, g, gEnds: () => until(async () => (await g()).status === 'cancelled', 1500) };
}

describe('what goes on below an ended child, when the root is ended by hand', () => {
  it('a delete with its runs of a live root cancels it', async () => {
    const { w, gEnds } = await tree('live', 'done');
    expect(await deleteWorkflow(w.storage, ALICE, 'top', { withRuns: true })).toBe(true);
    expect(await gEnds()).toBe(true);
  });

  it('a delete with its runs of a root that is done cancels it too: its limit goes with the root', async () => {
    const { w, g, gEnds } = await tree('done', 'done');
    expect((await treeCostOf(w.storage, ALICE, await g()))?.capUsd).toBe(1);
    expect(await deleteWorkflow(w.storage, ALICE, 'top', { withRuns: true })).toBe(true);
    const ended = await gEnds();
    const now = await g();
    expect({ ended, status: now.status, cap: (await treeCostOf(w.storage, ALICE, now))?.capUsd ?? 'none' }).toEqual({ ended: true, status: 'cancelled', cap: 'none' });
  });

  it('a cancel of a live root cancels it when the child between ended done', async () => {
    const { w, gEnds } = await tree('live', 'done');
    expect(await w.engine.cancelRun(ALICE, 'top', 'p')).toBe(true);
    expect(await gEnds()).toBe(true);
  });

  it('a cancel of a root that is done cancels it, and the root stays done; a second cancel finds nothing', async () => {
    const { w, g, gEnds } = await tree('done', 'done');
    expect(await w.engine.cancelRun(ALICE, 'top', 'p')).toBe(true);
    expect(await gEnds()).toBe(true);
    expect((await g()).status).toBe('cancelled');
    expect((await w.read('p', 'top')).status).toBe('done');
    expect(await w.engine.cancelRun(ALICE, 'top', 'p')).toBe(false);
  });

  it('the engine\'s own cancel of an ended child reaches what goes on two levels below it', async () => {
    const { w, gEnds } = await tree('done', 'done');
    const own = (w.engine as unknown as { childHooks: { cancelRun: (o: string, wf: string, r: string) => Promise<boolean> } }).childHooks;
    expect(await own.cancelRun(ALICE, 'top', 'p')).toBe(true);
    expect(await gEnds()).toBe(true);
  });

  it('a cancel of a live root cancels it when the child between ended partial', async () => {
    const { w, g, gEnds } = await tree('live', 'partial');
    expect(await w.engine.cancelRun(ALICE, 'top', 'p')).toBe(true);
    await gEnds();
    expect((await g()).status).toBe('cancelled');
  });
});
