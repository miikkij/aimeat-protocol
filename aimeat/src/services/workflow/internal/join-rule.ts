/**
 * @file src/services/workflow/internal/join-rule.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure rules of a step's join over its predecessors (models/workflow-fanout.ts; workflow
 *   pipelines plan 5.3, landing L4), and what counts as a step that ended well. A join with mode `any` or
 *   `count` counts the predecessors that produced (green) against the ones still open: it holds when
 *   enough produced, and can no longer hold when the produced and the open together are too few. Mode
 *   `all` is today's rule and is not a join here. Imported by engine-readiness.ts (readiness, the skip
 *   of a failed subtree, the run's outcome), engine-join.ts (what the engine does when a join decides)
 *   and engine-loops.ts. Also the one list of the states a step is open or failed in, the states a run is live in, and
 *   the one function that skips what is still open when a run ends (closeOpenSteps), which every writer of an end by
 *   cancel, cap, refusal, full log or answer calls.
 * @structure OPEN_STEP_STATES · FAILED_STEP_STATES · LIVE_RUN_STATES · RUN_OVER_STATES · cameToItsEnd · branchesGoOn · stepTaskIds · closeStep · closeOpenSteps ·
 *   endedWell · predecessorJoin · joinTally · joinMet · joinUnreachable
 * @usage if (predecessorJoin(step)) return joinMet(joinTally(step, run.steps));
 * @version-history
 *   v1.3.0 -- 2026-12-30 -- closeStep names the tasks of a step that waited for its agent's computer (tasksToEnd).
 *   v1.2.0 -- 2026-12-25 -- RUN_OVER_STATES and branchesGoOn: a run that has ended while branches of it go on.
 *   v1.1.1 -- 2026-12-23 -- closeOpenSteps also skips the open branches of a fan-out step whose join already held (change
 *     prover, portion 39 round 2).
 *   v1.1.0 -- 2026-12-23 -- closeOpenSteps and closeStep: six copies of the skip at a run's end, three of which left a
 *     step that waits for its doer open and all of which left a fan-out step's branches open, are one (security review
 *     portion 39, coherence C1). FAILED_STEP_STATES and LIVE_RUN_STATES have their home here.
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4).
 */
import { SETTLED_SKIPS, joinNeed, type WorkflowJoin, type WorkflowRunBranch } from '../../../models/workflow-fanout.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../../models/workflow-schemas.js';

/** A step that has not ended: it may still produce. */
export const OPEN_STEP_STATES = new Set<WorkflowRunStep['state']>(['pending', 'dispatched', 'waiting-human', 'waiting-doer']);
/** A step that ended without what it was to produce. */
export const FAILED_STEP_STATES = new Set<WorkflowRunStep['state']>(['input-red', 'output-red', 'timed-out', 'agent-offline']);
/** A run that has not ended. */
export const LIVE_RUN_STATES = new Set<WorkflowRun['status']>(['running', 'waiting-step']);
/** A run that came to its end by itself. A branch its join let go on (`rest: continue`) still goes on then; a run that was stopped closed its branches. */
export const RUN_OVER_STATES = new Set<WorkflowRun['status']>(['done', 'partial']);
/** The same, asked of the status a step's `child` holds. */
export const cameToItsEnd = (status: string | undefined): boolean => RUN_OVER_STATES.has(status as WorkflowRun['status']);

/** Has the run ended while a branch of a green fan-out step still goes on (`rest: continue`)? The watchdog then still has work on it. */
export function branchesGoOn(run: Pick<WorkflowRun, 'status' | 'steps'>): boolean {
  return RUN_OVER_STATES.has(run.status) && Object.values(run.steps ?? {}).some(rs => rs?.state === 'green' && !!rs.branches?.some(b => b.state === 'dispatched'));
}
const OPEN_BRANCH_STATES = new Set<WorkflowRunBranch['state']>(['pending', 'dispatched']);

/** The tasks a step sent out, those of its branches among them. */
export const stepTaskIds = (rs: Pick<WorkflowRunStep, 'taskIds' | 'branches'>): string[] =>
  [...new Set([...(rs.taskIds ?? []), ...(rs.branches ?? []).flatMap(b => b.taskIds ?? [])])];

/**
 * Skip one open step, and the branches of a fan-out that are open with it. A step that waited for its doer waits for
 * nobody now, so the reason goes. One that waited for its agent's computer names its tasks in `tasksToEnd`, which the
 * run's save ends (computer-wait.ts endClosedTasks). `reason` is why, when the skip has one of its own (a join's cancel).
 */
export function closeStep(rs: WorkflowRunStep, now: string, reason?: string): void {
  if (rs.waitingComputer) rs.tasksToEnd = stepTaskIds(rs);
  rs.state = 'skipped'; rs.endedAt = now;
  if (reason) rs.skipReason = reason;
  delete rs.waitingDoer; delete rs.waitingComputer; delete rs.notBefore;
  closeBranches(rs, now, reason);
}

function closeBranches(rs: WorkflowRunStep, now: string, reason?: string): void {
  for (const b of rs.branches ?? []) {
    if (!OPEN_BRANCH_STATES.has(b.state)) continue;
    b.state = 'skipped'; b.endedAt = now;
    if (reason) b.skipReason = reason;
  }
}

/**
 * The run ends before its steps do: every step still open is skipped. A fan-out step whose join holds is green
 * while its other branches go on (`rest: continue`): those branches are skipped too. The caller writes the run's own end.
 */
export function closeOpenSteps(run: Pick<WorkflowRun, 'steps'>, now: string): void {
  for (const rs of Object.values(run.steps ?? {})) {
    if (!rs) continue;
    if (OPEN_STEP_STATES.has(rs.state)) closeStep(rs, now);
    else closeBranches(rs, now);
  }
}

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
