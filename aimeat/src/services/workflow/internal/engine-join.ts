/**
 * @file src/services/workflow/internal/engine-join.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the engine does when a step's join over its predecessors decides (models/workflow-
 *   fanout.ts, join-rule.ts; workflow pipelines plan 5.3, landing L4). Asked at the start of every pass of
 *   the engine's tick, before the ready steps are computed:
 *
 *   - THE JOIN HOLDS and says `rest: cancel`: the predecessors still open (pending, dispatched, waiting for
 *     a person or a doer) are cancelled the way a run's cancel cancels a step: the step ends `skipped`,
 *     here with the reason `join-cancelled`, and a task an agent still works on finds its step no longer
 *     waiting and ends there. A step that only feeds a cancelled one goes with it, and so does a step
 *     after a cancelled one other than the join. A cancelled step is no failure: the run can end done.
 *     With `rest: continue` (the default) the others finish, and their outcome no longer holds this step.
 *   - THE JOIN CAN NO LONGER HOLD (too few produced, too few still open): the step fails `input-red` with
 *     the failure code JOIN_UNREACHABLE, and the steps after it are skipped as after any failed step.
 *
 *   In a loop's block a join resets with the block: every state it reads is a step's, and the next round
 *   sets them back to pending.
 * @structure settleJoins
 * @usage for (const id of settleJoins(run, now)) await onStepFail(...);   // engine.ts tick
 * @version-history
 *   v1.0.1 -- 2026-12-23 -- A cancelled fan-out step's open branches are skipped with it (join-rule.ts closeStep; security
 *     review portion 39, coherence C1).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4).
 */
import type { WorkflowRun, WorkflowStep } from '../../../models/workflow-schemas.js';
import { OPEN_STEP_STATES, closeStep, predecessorJoin, joinTally, joinMet, joinUnreachable } from './join-rule.js';
import { failDownstream } from './engine-readiness.js';
import { setFailure } from './step-outcome.js';

/** Cancel the predecessors of `join` still open, the steps that only feed them, and the steps after them other than the join. */
function cancelRest(run: WorkflowRun, join: WorkflowStep, now: string): boolean {
  const steps = run.defSnapshot.steps;
  const open = (id: string): boolean => OPEN_STEP_STATES.has(run.steps[id]?.state as never);
  const cancel = new Set((join.after ?? []).filter(open));
  if (!cancel.size) return false;
  const dependents = (id: string) => steps.filter(s => (s.after ?? []).includes(id));
  for (let again = true; again;) {
    again = false;
    for (const s of steps) {
      if (cancel.has(s.id) || s.id === join.id || !open(s.id)) continue;
      const feeds = dependents(s.id);
      // Upstream: a step whose every dependent is cancelled has nothing left to feed.
      const upstream = feeds.length > 0 && feeds.every(d => cancel.has(d.id));
      // Downstream: a step after a cancelled one, other than the join, would wait for it forever.
      const downstream = run.steps[s.id]?.state === 'pending' && (s.after ?? []).some(d => cancel.has(d));
      if (upstream || downstream) { cancel.add(s.id); again = true; }
    }
  }
  for (const id of cancel) {
    const rs = run.steps[id];
    if (!rs) continue;
    closeStep(rs, now, 'join-cancelled');
  }
  return true;
}

/**
 * Settle every waiting join of the run: cancel the rest of a join that holds with `rest: cancel`, and
 * fail a join that can no longer hold. Returns the ids of the steps that failed, for the engine to tell
 * the owner (onStepFail); `changed` says whether the run changed at all.
 */
export function settleJoins(run: WorkflowRun, now: string): { failed: string[]; changed: boolean } {
  const failed: string[] = [];
  let changed = false;
  for (const step of run.defSnapshot.steps) {
    const rs = run.steps[step.id];
    if (!rs || (rs.state !== 'pending' && rs.state !== 'waiting-doer')) continue;
    const join = predecessorJoin(step);
    if (!join) continue;
    const t = joinTally(step, run.steps);
    if (joinMet(t)) {
      if (join.rest === 'cancel' && cancelRest(run, step, now)) changed = true;
      continue;
    }
    if (!joinUnreachable(t)) continue;
    rs.state = 'input-red'; rs.endedAt = now;
    setFailure(rs, {
      code: 'JOIN_UNREACHABLE',
      message: `The step needs ${t.need} of its ${(step.after ?? []).length} predecessors to produce; ${t.green} did and ${t.open} could still, so it cannot start`,
    }, now);
    failDownstream(run, step.id);
    failed.push(step.id);
    changed = true;
  }
  return { failed, changed };
}
