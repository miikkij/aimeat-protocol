/**
 * @file src/services/workflow/join-rule.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure rules of a step's join over its predecessors (models/workflow-fanout.ts; workflow
 *   pipelines plan 5.3, landing L4), and what counts as a step that ended well. A join with mode `any` or
 *   `count` counts the predecessors that produced (green) against the ones still open: it holds when
 *   enough produced, and can no longer hold when the produced and the open together are too few. Mode
 *   `all` is today's rule and is not a join here. Imported by engine-readiness.ts (readiness, the skip
 *   of a failed subtree, the run's outcome), engine-join.ts (what the engine does when a join decides)
 *   and engine-loops.ts.
 * @structure OPEN_STEP_STATES · endedWell · predecessorJoin · joinTally · joinMet · joinUnreachable
 * @usage if (predecessorJoin(step)) return joinMet(joinTally(step, run.steps));
 * @version-history
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4).
 */
import { SETTLED_SKIPS, joinNeed, type WorkflowJoin } from '../../models/workflow-fanout.js';
import type { WorkflowRunStep, WorkflowStep } from '../../models/workflow-schemas.js';

/** A step that has not ended: it may still produce. */
export const OPEN_STEP_STATES = new Set<WorkflowRunStep['state']>(['pending', 'dispatched', 'waiting-human', 'waiting-doer']);

/**
 * A step a later step may build on: it produced, its `when` kept it out of the run, or it was skipped
 * for a reason that is no failure (a fan-out over an empty list, a predecessor a join cancelled).
 */
export function endedWell(rs: Pick<WorkflowRunStep, 'state' | 'skipReason'> | undefined): boolean {
  if (!rs) return false;
  return rs.state === 'green' || rs.state === 'not-taken' || (rs.state === 'skipped' && SETTLED_SKIPS.has(rs.skipReason ?? ''));
}

/** The step's join over its predecessors when it is one (`any` or `count`, two or more predecessors); else undefined, and the step waits for all. */
export function predecessorJoin(step: Pick<WorkflowStep, 'join' | 'after'>): WorkflowJoin | undefined {
  const j = step.join;
  return j && j.mode !== 'all' && (step.after?.length ?? 0) >= 2 ? j : undefined;
}

/** How many predecessors produced, how many are still open, and how many the join needs. */
export function joinTally(step: Pick<WorkflowStep, 'join' | 'after'>, steps: Record<string, WorkflowRunStep>): { green: number; open: number; need: number } {
  const deps = step.after ?? [];
  let green = 0;
  let open = 0;
  for (const d of deps) {
    const st = steps[d]?.state;
    if (st === 'green') green++;
    else if (!st || OPEN_STEP_STATES.has(st)) open++;
  }
  return { green, open, need: joinNeed(step.join, deps.length) };
}

/** The join holds: enough predecessors produced. */
export const joinMet = (t: { green: number; need: number }): boolean => t.green >= t.need;

/** The join can no longer hold: what produced and what is still open are together too few. */
export const joinUnreachable = (t: { green: number; open: number; need: number }): boolean => t.green + t.open < t.need;
