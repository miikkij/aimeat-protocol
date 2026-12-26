/**
 * @file src/services/workflow/internal/engine-rerun.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Continuing a run from the step that failed. A run that ended `partial` is opened
 *   again in place: the failed step and every step that waited for it go back to pending, the
 *   steps that produced keep their result, and what the run has spent on AI stays counted, so the
 *   same cost cap holds for the whole run. Pure: it changes the run object it is given and decides
 *   nothing about who may do it (engine.ts rerunStep asks that).
 * @structure RERUNNABLE_STEP_STATES · resetForRerun(run, stepId, now, by)
 * @usage  const r = resetForRerun(run, 'pay', new Date().toISOString(), callerIdentity);
 *         if (!r.ok) return r;   // { code, message }
 * @version-history
 *   v1.3.0 — 2026-12-08 — freshStep keeps `callModel` with the step's cost (security review of L4b, F1).
 *   v1.2.0 — 2026-12-08 — The step reset is exported as freshStep, unchanged, for a loop's next round (engine-loops.ts, L3).
 *   v1.3.0 — 2026-12-08 — A step reset with a call still open starts its call ids past it (callBase), so that
 *     call's late answer never settles the new attempt (security review of L3, finding 3).
 *   v1.1.0 — 2026-12-08 — A reset step keeps why it failed (`failure`), which its next dispatch tells its doer
 *     (workflow pipelines plan, landing L2).
 *   v1.0.0 — 2026-12-05 — Initial. Until now the only way on was a new run with `skip_done` after
 *     deleting the failed step's output by hand.
 */
import type { WorkflowRun, WorkflowRunStep } from '../../../models/workflow-schemas.js';
import { nextCallBase } from '../run-cost.js';

/** The states a step can be continued from: it was dispatched or asked for, and did not produce. */
export const RERUNNABLE_STEP_STATES = new Set<WorkflowRunStep['state']>(['input-red', 'output-red', 'timed-out', 'agent-offline']);

export type RerunRefusal = {
  ok: false;
  code: 'RUN_IS_A_CHECK' | 'RUN_NOT_PARTIAL' | 'STEP_NOT_FOUND' | 'STEP_NOT_FAILED';
  message: string;
};
export type RerunReset = { ok: true; reset: string[] };

/** A step as it is before its first dispatch, keeping only what the cost cap reads. A loop's next round resets its block with it too (engine-loops.ts). */
export function freshStep(rs: WorkflowRunStep): WorkflowRunStep {
  const next: WorkflowRunStep = { state: 'pending', attempt: 0, reads: [], writes: [] };
  if (rs.costUsd !== undefined) next.costUsd = rs.costUsd;
  if (rs.attemptMaxUsd !== undefined) next.attemptMaxUsd = rs.attemptMaxUsd;
  if (rs.callModel !== undefined) next.callModel = rs.callModel;
  if (rs.estimateUsd !== undefined) next.estimateUsd = rs.estimateUsd;
  // A model call that has not answered keeps its hold on the cap, whatever became of its step. The
  // calls of the reset step are numbered past it, so its answer never counts as theirs (run-cost.ts).
  if (rs.openCalls?.length) { next.openCalls = rs.openCalls; next.callBase = nextCallBase(rs); }
  // Why it failed goes with it: the next dispatch tells its doer (step-outcome.ts feedbackScope).
  if (rs.failure) next.failure = rs.failure;
  return next;
}

/**
 * Open a `partial` run again from one failed step. Resets that step and, down its `after` edges,
 * every step that is not green: the ones skipped because it failed, the ones that went input-red
 * under `resume`, and the ones not taken, whose condition is asked again. Answers the ids it reset,
 * the failed step first, or why it refused; a refusal changes nothing.
 */
export function resetForRerun(run: WorkflowRun, stepId: string, now: string, by: string): RerunReset | RerunRefusal {
  if (run.mode === 'signals-only') return { ok: false, code: 'RUN_IS_A_CHECK', message: 'This is a check, not a run: it dispatched nothing, so there is nothing to continue.' };
  if (run.status !== 'partial') return { ok: false, code: 'RUN_NOT_PARTIAL', message: `Only a run that ended with a failed step can be continued; this run is "${run.status}".` };
  const rs = run.steps[stepId];
  if (!rs || !run.defSnapshot.steps.some(s => s.id === stepId)) return { ok: false, code: 'STEP_NOT_FOUND', message: `The run has no step "${stepId}".` };
  if (!RERUNNABLE_STEP_STATES.has(rs.state)) return { ok: false, code: 'STEP_NOT_FAILED', message: `Step "${stepId}" is "${rs.state}". Continue from the step that failed; the steps after it follow.` };

  const dependents = (id: string): string[] => run.defSnapshot.steps.filter(s => (s.after ?? []).includes(id)).map(s => s.id);
  const reset: string[] = [stepId];
  const queue = [...dependents(stepId)];
  while (queue.length) {
    const id = queue.shift()!;
    if (reset.includes(id)) continue;
    const st = run.steps[id]?.state;
    if (!st || st === 'green') continue;
    reset.push(id);
    queue.push(...dependents(id));
  }
  for (const id of reset) run.steps[id] = freshStep(run.steps[id]);

  run.status = 'running';
  delete run.endedAt;
  delete run.reason;
  delete run.notifiedFinish;
  delete run.opsReported;
  run.reruns = [...(run.reruns ?? []), { stepId, at: now, by, reset }];
  return { ok: true, reset };
}
