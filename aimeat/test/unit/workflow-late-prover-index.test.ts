/**
 * @file test/unit/workflow-late-prover-index.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of open runs and a run that has ended while a branch of it goes on (`rest: continue`): an entry
 *   that a stop left as live, between the save of the run and the change of the list, holds back no new start after the
 *   watchdog's round.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-late-prover-index.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial (change prover).
 */
import { it, expect, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { workflowUnit, agentStep, has, NODE } from '../helpers/workflow-engine-unit.js';
import { readActiveRuns, readWatchedRuns } from '../../src/services/workflow/lifecycle.js';
import { saveRun } from '../../src/services/workflow-authority/run-store.js';

const ALICE = `alice@${NODE}`;
const AT = new Date(Date.now() - 60_000).toISOString();

it.each(['sweep', 'resumeInflight'] as const)('an entry left as live of a run that is done while a branch goes on is no run in flight after the engine\'s %s', async round => {
  const w = workflowUnit();
  const fan = agentStep('fan', { for_each: { from_var: 'list', as: 'item', max: 9, join: { mode: 'any', rest: 'continue' } }, success_signal: has('out.{item}') } as never);
  await w.put('out.a', 'A');
  const run = await w.seed({ steps: [fan], vars: { list: 'a,b' }, states: { fan: { state: 'green', startedAt: AT, endedAt: AT, taskIds: [], branches: [
    { index: 0, value: 'a', state: 'green', startedAt: AT, endedAt: AT, taskIds: [] }, { index: 1, value: 'b', state: 'dispatched', startedAt: AT, taskIds: [] }] } as never } });
  // The run is saved as ended, and the process stopped before the list was changed.
  await saveRun(w.storage, ALICE, { ...run, status: 'done', endedAt: AT });
  expect((await readActiveRuns(w.storage, NODE)).map(e => e.runId)).toEqual(['r1']);
  await w.engine[round]();
  expect((await readWatchedRuns(w.storage, NODE)).map(e => e.runId)).toEqual(['r1']);
  expect((await readActiveRuns(w.storage, NODE)).map(e => e.runId)).toEqual([]);
});
