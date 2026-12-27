/**
 * @file src/services/workflow/internal/step-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Does the run still wait for one model call of a step? A call that waits for the daily AI
 *   budget (ai/budget-hold.ts inBudgetTurn) asks this before it is sent. The answer is read from the
 *   stored run, so a cancel, a timeout, a met join and a deleted run end the wait whichever process
 *   wrote them.
 * @structure stepCallEnded · stepWork
 * @usage const work = stepWork(deps.storage, ownerGhii, run, step.id, callIdOf(rs), account, branch);
 *   await inBudgetTurn(work, () => completeForOwner(…));
 * @version-history
 *   v1.1.1 — 2026-12-23 — Comment only: a call starts after the save that shows it (engine-pass.ts).
 *   v1.1.0 — 2026-12-22 — Only what the stored run shows as ended ends a call. A branch dispatched in a pass
 *     that had not saved the run yet was dropped with WORK_ENDED (security review portion 31, round 6).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 5).
 */
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowRunBranch } from '../../../models/workflow-schemas.js';
import type { AccountWatch } from '../../ai/account-watch.js';
import type { UnattendedWork } from '../../ai/budget-hold.js';
import { chainFromRef } from '../../ai-functions/chain.js';
import { TERMINAL_STEP_STATES } from './engine-readiness.js';
import { callIdOf } from '../run-cost.js';
import { readRun } from '../../workflow-authority/run-store.js';

/** The run ended for every step and branch of it. */
const RUN_STOPPED = new Set<WorkflowRun['status']>(['cancelled', 'stopped', 'refused', 'red']);
/** The run ended with its steps. A branch can still go on (below). */
const RUN_OVER = new Set<WorkflowRun['status']>(['done', 'partial']);
const BRANCH_ENDED = new Set<WorkflowRunBranch['state']>(['green', 'failed', 'timed-out', 'skipped']);

/**
 * Has what the call is for ended? True only when the stored run says so: the run is gone or ended, the
 * step or the branch is stored in an ended state, or the step is stored in a later attempt. Anything
 * less goes on: a step still `pending`, no branches, the attempt before a retry, the round before of a
 * loop. The engine starts a call after the save that shows it (engine-pass.ts), so a stored run behind
 * its call is rare, and it is still no sign that the work has ended.
 *
 * `call` is its id (run-cost.ts callIdOf). A retry, a rerun and a loop's next round give the step a
 * higher one, so a stored id below `call` is what was saved before this call, and one above it is a
 * later attempt. A branch of a fan-out goes on after its step is green and the run is done when the join
 * says `rest: continue`: the branch's own state decides, and only a run that was stopped ends it.
 */
export async function stepCallEnded(
  storage: Storage, ownerGhii: string, run: Pick<WorkflowRun, 'workflowId' | 'runId'>, stepId: string, call: number, branch?: number,
): Promise<boolean> {
  const now = await readRun(storage, ownerGhii, run.workflowId, run.runId);
  if (!now || RUN_STOPPED.has(now.status) || (branch === undefined && RUN_OVER.has(now.status))) return true;
  // A run that an AI function's workflow body started ends with what the function was called for.
  if (now.fnChain && await chainFromRef(now.fnChain).ended?.()) return true;
  const rs = now.steps[stepId];
  if (!rs) return false;
  const stored = callIdOf(rs);
  if (stored !== call) return stored > call;
  if (branch === undefined) return TERMINAL_STEP_STATES.has(rs.state);
  if (rs.state !== 'green' && TERMINAL_STEP_STATES.has(rs.state)) return true;
  const state = rs.branches?.find(b => b.index === branch)?.state;
  return state !== undefined && BRANCH_ENDED.has(state);
}

/** The work behind one step's model calls, paid by the account `account` watches. */
export function stepWork(
  storage: Storage, ownerGhii: string, run: WorkflowRun, stepId: string, call: number, account: AccountWatch, branch?: number,
): UnattendedWork {
  return { account, ended: () => stepCallEnded(storage, ownerGhii, run, stepId, call, branch) };
}
