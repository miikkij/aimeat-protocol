/**
 * @file src/services/schedule/fire-claim.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One cron fire of a scheduled job runs once, however many node processes share the
 *   database. Every process starts its own Scheduler, and the scheduled_jobs row is shared, so
 *   before a cron fire runs, the process claims it in the database (storage claimScheduledFire,
 *   one conditional update of ScheduledJob.lastFireAt). The process that loses does not run it.
 *
 *   WHY. On aimeat.io the workflow laimeat-sanomat-evening started two runs per fire on 2026-10-02
 *   and 2026-10-03, 1 ms and 15 ms apart, and each run dispatched its own tasks; two other
 *   workflows did the same in August. One process cannot start a second run of a job it is
 *   running (Scheduler.executing), so two processes fired it. A manual "Run now" and an @activate
 *   run are not cron fires and are not claimed.
 *
 *   The claim key is the fire's SCHEDULED time, not the moment the timer ran: two processes run
 *   their timers some milliseconds apart and must name the same fire. croner does not hand the
 *   callback that time, so it is read back as the latest time the pattern matches at or before
 *   this second (previousRuns from the start of the next second).
 *
 *   A CLAIM THAT FAILS. A claim the database cannot answer (the call throws) is tried again
 *   CLAIM_ATTEMPTS times in all, CLAIM_RETRY_MS apart. When none succeeds, the fire does not run: the
 *   caller logs it as skipped (claimFailedMessage) and the next fire comes at its time. Running it
 *   anyway would run it twice when another process's claim succeeded. A claim another process won
 *   (the call answers false) is not tried again. The cron fire and the catch-up of a missed fire both
 *   claim here (claimFire). The owner decided this on 2026-12-26; before that a failed claim let the
 *   fire run (security review portion 61a, lead u002).
 * @structure CLAIM_ATTEMPTS · CLAIM_RETRY_MS · FireClaim · scheduledFireAt(cron, now) ·
 *   claimFire(storage, id, fireAt, retryMs) · claimFailedMessage(fireAt) · claimFailedReason(fireAt) ·
 *   fireRow(storage, id, core, skip) · lostItsOneRun(storage, job)
 * @version-history
 *   2026-12-29 — claimFailedReason says to the owner of a schedule set to run once why it did not run.
 *     fireRow moved here from services/scheduler.ts (max-file-lines), and a fire whose row cannot be
 *     read gets a run-log line; lostItsOneRun added (security review portion 92, I-2).
 *   2026-12-26 — A claim that throws is tried again, at most CLAIM_ATTEMPTS times, and when none
 *     succeeds the fire does not run (claimFire; the owner's decision of 2026-12-26). claimCronFire is
 *     replaced by scheduledFireAt plus claimFire, which the catch-up path uses too.
 *   2026-12-23 — claimCronFire takes the job's id only; the scheduler reads the row after the claim.
 *   v1.0.0 — 2026-10-04 — Initial.
 */
import type { Cron } from 'croner';
import type { ScheduledJobRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { isOneShot, NEXT_RUN_COMES } from './failures.js';

/** How many times a fire's claim is tried in all when the call throws. */
export const CLAIM_ATTEMPTS = 3;
/** The wait between two claim attempts: the same wait the scheduler uses between two claims of its start-up lease (activateRetryMs). */
export const CLAIM_RETRY_MS = 2_000;

/** The answer of a claim: this process runs the fire, another process has it, or no attempt got an answer. */
export type FireClaim = 'claimed' | 'taken' | 'failed';

/** The scheduled time of the fire croner is running now, as an ISO string, or null if none matches. */
export function scheduledFireAt(cron: Cron, now: number = Date.now()): string | null {
  const nextSecond = new Date(Math.floor(now / 1000) * 1000 + 1000);
  const [fireAt] = cron.previousRuns(1, nextSecond);
  return fireAt ? fireAt.toISOString() : null;
}

/**
 * Claim the fire of job `id` at `fireAt` for this process. A claim that throws is tried again, at most
 * CLAIM_ATTEMPTS times in all, `retryMs` apart; 'failed' means no attempt got an answer, and the fire
 * does not run (the owner's decision of 2026-12-26; until then a failed claim let the fire run, which
 * ran it twice when another process's claim succeeded). A claim that answers false is another
 * process's fire, and is not tried again. An answer lost after the database stored the claim reads
 * as false on the next attempt, so that fire is left rather than run twice.
 */
export async function claimFire(storage: Storage, id: string, fireAt: string, retryMs: number = CLAIM_RETRY_MS): Promise<FireClaim> {
  for (let attempt = 1; attempt <= CLAIM_ATTEMPTS; attempt++) {
    try {
      const claimed = await storage.claimScheduledFire(id, fireAt);
      if (!claimed) logger.info(`Scheduler: another node process already ran ${id} for ${fireAt}; skipping this fire`);
      return claimed ? 'claimed' : 'taken';
    } catch (err) {
      const last = attempt === CLAIM_ATTEMPTS;
      logger.warn(`Scheduler: could not claim ${id} for ${fireAt} (attempt ${attempt} of ${CLAIM_ATTEMPTS}); ${last ? 'this fire does not run' : 'trying again'}`, { error: String(err) });
      if (last) return 'failed';
      await new Promise(r => setTimeout(r, retryMs));
    }
  }
  return 'failed';
}

/** The run-log message of a fire whose claim failed every attempt. */
export function claimFailedMessage(fireAt: string): string {
  return `Skipped: the server could not reserve the run at ${fireAt} in the database after ${CLAIM_ATTEMPTS} tries, so it did not run, to avoid running it twice. ${NEXT_RUN_COMES}`;
}

/** Why such a fire did not run, for the owner of a schedule set to run once (schedule/failures.ts oneShotSkippedReason). */
export function claimFailedReason(fireAt: string): string {
  return `The server could not reserve the run at ${fireAt} in the database after ${CLAIM_ATTEMPTS} tries.`;
}

/**
 * The row a cron fire runs: as it is stored now, not as it was when the job was armed. An instruction
 * the owner declined, a limit somebody edited and the runs "Run now" counted are in the stored row
 * only (security review portion 40, F-c379ac8462). Null when the row is gone or switched off. When the
 * read fails, a core job runs as it was armed (the node's own work, with nothing of a caller in it),
 * and a schedule of an account does not: `skip` logs it, and its next run happens at its time.
 */
export async function fireRow(
  storage: Storage, id: string, core: ScheduledJobRecord | null, skip: (message: string, why: string) => Promise<void>,
): Promise<ScheduledJobRecord | null> {
  try {
    const row = await storage.getScheduledJob(id);
    return row?.enabled ? row : null;
  } catch (err) {
    logger.error(`Scheduler could not read job ${id} at its time; ${core ? 'running it as it was armed' : 'this run is left out'}`, { error: String(err) });
    if (core) return { ...core };
    const why = 'The server could not read the schedule from the database at that time.';
    await skip(`Skipped: the server could not read the schedule from the database at its time, so it did not run. ${NEXT_RUN_COMES}`, why);
    return null;
  }
}

/**
 * Has this schedule, whose fire was skipped, lost its one run? True for a schedule set to run once
 * that is still on: its next fire can be a year away. False when it is gone or already off (its owner
 * turned it off, or another process ran it meanwhile). A row that cannot be read counts as still on.
 */
export async function lostItsOneRun(storage: Storage, job: ScheduledJobRecord): Promise<boolean> {
  if (!isOneShot(job)) return false;
  try {
    return (await storage.getScheduledJob(job.id))?.enabled === true;
  } catch (err) {
    logger.warn(`Scheduler could not read job ${job.id} after its skipped fire; it is turned off`, { error: String(err) });
    return true;
  }
}
