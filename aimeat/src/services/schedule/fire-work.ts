/**
 * @file src/services/schedule/fire-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a schedule's run does when only the owner's calls in flight leave its model call no
 *   room in the daily AI budget (ai/budget-hold.ts), for the `ai` and the `function` kind.
 *
 *   A fire on the clock waits, and its call is sent only while the schedule still runs: it is stored and
 *   on, the run is inside its time limit, and its maker still acts with ai:use, the same three questions
 *   the run asked before it began. A run a person asked for ("Run now") has that person waiting on an open
 *   request, and the start-up runs go one after another, so neither waits for the owner's ordinary calls:
 *   their call is held against what is really spent today and what the other calls of its kind hold, and
 *   waits for those at most fifteen seconds (ai/budget-hold.ts inBesideTurn). When they still go on, the run
 *   answers RUN_HELD. After that wait the same questions are asked, but for "is it on": a person may run a
 *   schedule that is turned off.
 * @structure fireWork(storage, job, run) · FIRE_ENDED · RUN_HELD
 * @usage const held = fireWork(storage, job, run);
 * @version-history
 *   v1.2.0 — 2026-12-22 — "Run now" that waited sends nothing for a schedule deleted meanwhile, or whose
 *     maker may no longer act (security review portion 31, round 12).
 *   v1.1.0 — 2026-12-22 — RUN_HELD: "Run now" on many schedules at once stays at the budget, and a run that
 *     found no room in time says why (security review portion 31, rounds 6 and 7).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 5).
 */
import type { Storage, ScheduledJobRecord } from '../../storage/interface.js';
import type { JobRunResult, KindRun } from './types.js';
import { scheduleActor } from './actor.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';

/** What the run answers when its schedule ended while its call waited: nothing was sent, and it is no failure. */
export const FIRE_ENDED: JobRunResult = {
  reads: [], writes: [], skipped: true, skipCode: 'stopped',
  skipReason: 'The schedule was turned off, deleted or no longer allowed while this run waited for your running AI calls to finish, so the model was not called.',
};

/** What "Run now" answers when the owner's other calls of its kind still left it no room after the short wait:
 *  nothing was sent, and it is no failed run, so the schedule stays on and no failure is counted. */
export const RUN_HELD: JobRunResult = {
  reads: [], writes: [], skipped: true, skipCode: 'limited',
  skipReason: 'Not run: your other AI calls that run now hold the rest of today\'s AI budget, so nothing was sent to the model. Run it again when they are done, or raise the daily budget in your AI settings.',
};

export function fireWork(
  storage: Storage, job: ScheduledJobRecord, run: KindRun | undefined,
): { how: 'wait'; ended: () => Promise<boolean>; signal: AbortSignal } | { how: 'beside'; ended: () => Promise<boolean> } {
  const mayNotRun = async (now: ScheduledJobRecord | null): Promise<boolean> => {
    if (!now) return true;
    const actor = await scheduleActor(storage, now);
    return !actor.ok || (!actor.isOwner && !scopeIsCovered(actor.scopes, 'ai:use'));
  };
  if (run?.trigger !== 'cron') return { how: 'beside', ended: async () => mayNotRun(await storage.getScheduledJob(job.id)) };
  return {
    how: 'wait',
    signal: run.signal,
    ended: async () => {
      if (run.signal.aborted) return true;
      const now = await storage.getScheduledJob(job.id);
      return !now?.enabled || mayNotRun(now);
    },
  };
}
