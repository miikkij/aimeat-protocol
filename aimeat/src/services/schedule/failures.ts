/**
 * @file src/services/schedule/failures.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is told when a scheduled run fails, and when a failing schedule is paused.
 *
 *   A CORE JOB has no owner: it is the node's own maintenance. Its failure goes to the operator as
 *   the same deduplicated message a failed request sends (services/schedule/system-fault-report.ts,
 *   reportJobFault): one message per job per hour, however often it fails. A core job is never
 *   paused here, because a paused cleanup or expiry job stops work the node depends on, and the
 *   operator, who is told, decides.
 *
 *   A USER SCHEDULE (every other kind) tells its owner through the bell (services/notify.ts, which
 *   also sends web push when the owner has it on) on the first failure of a run of failures, not on
 *   every one. After MAX_CONSECUTIVE_FAILURES failures in a row the schedule is paused and the owner
 *   is told that too. The scheduler keeps the count per job in memory (reset by a success); after a
 *   start, the first failure reads it from the execution log, newest first, skipping the `skipped`
 *   rows (a skip is not a run), so it needs no new field on the job row.
 *
 *   A ONE-SHOT user schedule (an enabled max_runs constraint with limit 1: "publish on Tuesday at
 *   09:00") that fails is turned off at once, and its owner gets one bell entry that gives the error
 *   and says it will not run again by itself. The policy is no retry. A failed run does not count
 *   toward max_runs, so without this the schedule stayed on and its next run became the cron's next
 *   fire, which for a day-and-month cron is a year later, and the pause after
 *   MAX_CONSECUTIVE_FAILURES would come after five years. The row keeps lastRunResult 'error' and
 *   lastRunError, and the scheduler clears nextRunAt, as it does for every schedule it turns off. The
 *   rule holds for a manual run as well: a one-shot has one attempt, as a successful manual run also
 *   uses up its one run. The owner turns it on again, or runs it now, when the cause is fixed.
 *   A one-shot whose own time comes while its account is deactivated, or while the operator has
 *   extensions turned off, is not run and is turned off in the same way, with one bell entry that says
 *   why (oneShotSkippedReason): its next fire is as far away as after a failure. "Run now" at such a
 *   time answers why and leaves the schedule on, because its own time has not come. The same holds when
 *   the database does not answer its claim (fire-claim.ts) and when the node was down at its time
 *   (catch-up.ts).
 * @structure MAX_CONSECUTIVE_FAILURES · failureStreak(storage, jobId) · onFailedRun(deps, job, error, streaks) ·
 *   isOneShot(job) · oneShotFailedReason(error) · oneShotSkippedReason(why) · NEXT_RUN_COMES · skippedLine(job, message) · noteSuccess(streaks, jobId) ·
 *   tellScheduleOwner(storage, job, what, detail)
 * @usage const { pauseReason } = await onFailedRun({ storage, config }, job, errorMessage, this.failureStreaks);
 * @version-history
 *   2026-12-29 — skippedLine(): the run-log line of a skipped fire, without the promise of a next run for a
 *     schedule set to run once (security review portion 92, I-2).
 *   2026-12-27 — oneShotSkippedReason(): a one-shot whose time passes during a deactivation or while
 *     extensions are off is turned off with one notice (security review portion U8).
 *   2026-11-10 — The failed and paused notices open that schedule (openItemLink) (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-10-19 — isOneShot() and oneShotFailedReason(): a failed one-shot user schedule is turned off
 *     at once, with no retry (wish a-failed-one-shot-schedule-does-not-wait-a-year).
 *   v1.0.0 — 2026-10-16 — Initial (QA audit E4-03).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, ScheduledJobRecord } from '../../storage/interface.js';
import { notify } from '../notify.js';
import { reportJobFault } from './system-fault-report.js';
import { logger } from '../../utils/logger.js';
import { openItemLink } from '../notifications/links.js';

/** Failures in a row after which a user schedule is paused. */
export const MAX_CONSECUTIVE_FAILURES = 5;

/** How many of the newest runs of this job ended in error, in a row, up to `max`. Skips are not runs. */
export async function failureStreak(storage: Storage, jobId: string, max = MAX_CONSECUTIVE_FAILURES): Promise<number> {
  const rows = await storage.listExecutionLogs({ jobId, limit: max * 4 });
  let streak = 0;
  for (const row of rows) {
    if (row.result === 'skipped') continue;
    if (row.result !== 'error') break;
    if (++streak >= max) break;
  }
  return streak;
}

/**
 * Tell the right person about a failed run. Returns a pause reason when a user schedule has now
 * failed MAX_CONSECUTIVE_FAILURES times in a row; the scheduler pauses it and tells the owner.
 * Never throws: telling is best-effort and must not turn one failure into two.
 */
export async function onFailedRun(
  deps: { storage: Storage; config: AimeatConfig }, job: ScheduledJobRecord, error: string,
  streaks: Map<string, number>,
): Promise<{ pauseReason?: string }> {
  try {
    if (job.type === 'core') {
      await reportJobFault(deps, { jobId: job.id, jobName: job.displayName || job.name, error });
      return {};
    }
    // The count this process kept since its last success; the run log only when this process has
    // seen no run of the job yet (after a start), because rows written in the same millisecond have
    // no order to read.
    const known = streaks.get(job.id);
    const streak = known !== undefined ? known + 1 : await failureStreak(deps.storage, job.id);
    streaks.set(job.id, streak);
    if (streak >= MAX_CONSECUTIVE_FAILURES) {
      streaks.set(job.id, 0);   // turned on again, it gets the full count before the next pause
      return { pauseReason: `It failed ${streak} times in a row, so it was paused. The last error: ${error}. Fix the cause, then turn the schedule on again.` };
    }
    if (streak <= 1) await tellScheduleOwner(deps.storage, job, 'failed', error);
  } catch (err) {
    logger.warn('scheduler: could not tell anybody about a failed run', { jobId: job.id, error: String(err) });
  }
  return {};
}

/**
 * A user schedule that may run once: an enabled max_runs constraint with limit 1. A core job is never
 * one (the node's own maintenance is not turned off here, see the file header).
 */
export function isOneShot(job: ScheduledJobRecord): boolean {
  if (job.type === 'core') return false;
  return (job.constraints ?? []).some(c => c.enabled && c.type === 'max_runs' && c.params?.limit === 1);
}

/** The bell text for a one-shot schedule that failed and was turned off. */
export function oneShotFailedReason(error: string): string {
  return `It was set to run once, and that run failed, so it was turned off and will not run again by itself. The error: ${error}. Fix the cause, then run it now or turn it on again.`;
}

/** The bell text for a one-shot schedule whose time came while it could not run. `why` is a whole sentence. */
export function oneShotSkippedReason(why: string): string {
  return `It was set to run once, and it could not run at its time, so it was turned off and will not run again by itself. ${why} When that has changed, run it now or turn it on again.`;
}

/** How the run-log line of a skipped fire ends (fire-claim.ts claimFailedMessage, catch-up.ts missedMessage). */
export const NEXT_RUN_COMES = 'The next run happens at its time.';

/** The run-log line of a skipped fire of `job`: a schedule set to run once is turned off, so its line promises no next run. */
export function skippedLine(job: ScheduledJobRecord, message: string): string {
  return isOneShot(job) ? message.replace(NEXT_RUN_COMES, 'It was set to run once, so it was turned off and will not run again by itself.') : message;
}

/** A run of this job succeeded: its count of failures in a row starts again. */
export function noteSuccess(streaks: Map<string, number>, jobId: string): void {
  streaks.set(jobId, 0);
}

/** A bell notification to the schedule's owner (and web push, when they have it). No owner, no message. */
export async function tellScheduleOwner(
  storage: Storage, job: ScheduledJobRecord, what: 'failed' | 'paused', detail: string,
): Promise<void> {
  if (!job.ownerScope) return;
  const name = job.displayName || job.name;
  await notify(storage, job.ownerScope, {
    type: what === 'failed' ? 'schedule_failed' : 'schedule_paused',
    title: what === 'failed' ? `Schedule "${name}" failed` : `Schedule "${name}" was paused`,
    body: detail,
    // The schedule itself: the Scheduler opens one by id (useOpenItem), not only its list.
    link: openItemLink('scheduler', job.id),
    i18n: { key: what === 'failed' ? 'schedule_failed' : 'schedule_paused', vars: { name, detail } },
  });
}
