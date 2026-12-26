/**
 * @file src/services/workflow/internal/team-daily-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily limit a member may put on their consent to a step of a workspace workflow: how
 *   many times a day the step starts in their name. A workspace workflow may start on every new row, and
 *   each start of an ai step is paid from the member's AI account, so a member may want an end to a day's
 *   starts. There is no limit until the member sets one, and nothing is counted without one
 *   (Jouni, 2026-12-23).
 *
 *   WHAT COUNTS. Each start: a new attempt and a loop's next round count again, and a step that goes
 *   through a list (for_each) counts once per item. The day is the UTC day, as for the AI budgets.
 *
 *   WHEN IT IS FULL the step waits for its doer with the reason `daily-limit`. It goes on at the first
 *   pass of the next day, or as soon as the member raises the limit or takes it off. A list longer than
 *   the limit itself waits until the member raises it, because no day has room for it.
 *
 *   THE COUNT is on the consent record, written on its version, so two runs that start at the same time
 *   take their starts one after the other. A step counts once per attempt (WorkflowRunStep.startCounted):
 *   one that then waits for room under a cost cap is not counted again at the next pass.
 * @structure DAILY_STARTS_MAX · dayOf · usedToday · startsNeeded · hasRoom · takeDailyStarts
 * @usage if (!(await takeDailyStarts(deps, run, step, now))) { … wait for reason daily-limit … }
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 39).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../../models/workflow-schemas.js';
import { doerNeedsConsent } from '../team-rules.js';
import { countStepStarts, type StepConsent } from '../team-consent.js';

/** The largest daily limit a member may set. */
export const DAILY_STARTS_MAX = 100_000;

export const dayOf = (iso: string): string => iso.slice(0, 10);

/** How many starts the member's consent counted on this day. */
export const usedToday = (c: Pick<StepConsent, 'used'> | undefined, nowIso: string): number =>
  (c?.used?.day === dayOf(nowIso) ? c.used.count : 0);

/** How many starts the step takes now: one, or one per item of its list that waits; none when they are counted already. */
export function startsNeeded(rs: Pick<WorkflowRunStep, 'branches' | 'startCounted'>): number {
  if (rs.startCounted) return 0;
  return rs.branches?.filter(b => b.state === 'pending').length || 1;
}

/** Whether this day still has room for `need` starts. Always, without a limit. */
export const hasRoom = (c: Pick<StepConsent, 'perDay' | 'used'> | undefined, need: number, nowIso: string): boolean =>
  !c?.perDay || need === 0 || usedToday(c, nowIso) + need <= c.perDay;

/**
 * Take the step's starts from the member's day, just before the step is dispatched. True when they fit,
 * or when the member set no limit; false when the step has to wait.
 */
export async function takeDailyStarts(deps: { storage: Storage; config: AimeatConfig }, run: WorkflowRun, step: WorkflowStep, nowIso: string): Promise<boolean> {
  const scope = run.defSnapshot.scope;
  const owner = step.by?.owner;
  const rs = run.steps[step.id]!;
  if (!scope || !owner || !doerNeedsConsent(step) || rs.startCounted) return true;
  const taken = await countStepStarts(deps, owner, scope, step.id, c => {
    if (!c.perDay) return null;
    const need = startsNeeded(rs);
    return hasRoom(c, need, nowIso) ? { day: dayOf(nowIso), count: usedToday(c, nowIso) + need } : 'full';
  });
  if (taken === 'counted') rs.startCounted = true;
  return taken !== 'full';
}
