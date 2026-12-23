/**
 * @file src/services/ai-functions/schedule-job.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The schedule kind `function`: run one AI function on a cron and store its output.
 *   `input` is { function, version?, input, outputKey?, outputVisibility? }.
 *
 *   AS WHOEVER MADE THE SCHEDULE, asked at every fire (services/schedule/actor.ts), as the `ai` kind
 *   asks it: a maker that is gone or lost ai:use stops the schedule, an agent's own key and cap come
 *   first, and the owner's rules for that agent or app apply. The function must still be one the
 *   maker may run. The output is written through the shared memory write as the maker, checked
 *   before the function runs, so a key the maker may not write costs no model call.
 * @structure runFunctionScheduleJob(storage, config, job, fire)
 * @version-history
 *   v1.0.8 — 2026-12-23 — A row an earlier edit stored with the names of the create call reads as its editor
 *     wrote it (schedule/stored-names.ts; security review portion 40, C1).
 *   v1.0.7 — 2026-12-23 — A fire asks the instruction hold first, so an input a sibling agent with fewer
 *     permissions gave waits for the owner (schedule/instruction-hold.ts; security review portion 40, F-b358c26174).
 *   v1.0.6 — 2026-12-23 — The run's record id is marked as the node's (declaredProvenanceIdFromNode; security review portion 38).
 *   v1.0.5 — 2026-12-23 — The output replaces a record no AI wrote only when the maker may write it itself, on
 *     the version that was asked about (schedule/ai-job.ts writeScheduleAnswer; security review portion 33, F-2ab1206f01).
 *   v1.0.4 — 2026-12-22 — A schedule made in an app reaches a function bound to that app (security review portion 33, C4).
 *   v1.0.3 — 2026-12-22 — "Run now" that finds no room beside the other calls of its kind after a short wait
 *     is skipped with its reason, not failed (schedule/fire-work.ts RUN_HELD; security review portion 31, round 7).
 *   v1.0.2 — 2026-12-22 — A fire that waited is sent only while its schedule still runs, and a run a
 *     person asked for does not wait (schedule/fire-work.ts; security review portion 31, round 5).
 *   v1.0.1 — 2026-12-22 — The output of a run whose account was erased meanwhile is not stored
 *     (ai/account-watch.ts; security review portion 31), and a run waits for the owner's calls in
 *     flight when only they hold the daily budget (ai/budget-hold.ts).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage, ScheduledJobRecord } from '../../storage/interface.js';
import type { JobRunResult } from '../scheduler.js';
import type { KindRun } from '../schedule/types.js';
import { fireWork, FIRE_ENDED, RUN_HELD } from '../schedule/fire-work.js';
import { BudgetHeldError, WORK_ENDED } from '../ai/budget-hold.js';
import { scheduleActor } from '../schedule/actor.js';
import { answerWriteRefusal, writeScheduleAnswer } from '../schedule/ai-job.js';
import { aiScheduleAnswerRefusal } from '../schedule/ai-read.js';
import { instructionHoldAtFire } from '../schedule/instruction-hold.js';
import { inStoredSpelling } from '../schedule/stored-names.js';
import { aiJobKeyRefusal } from '../ai/job-keys.js';
import { watchAccount } from '../ai/account-watch.js';
import { recordMemoryTouch } from '../data-map/write-tally-buffer.js';
import { principalCaller } from '../caller-facts.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { reachableFunction } from './job.js';
import { runAiFunction, type FunctionRunResult } from './run.js';

export async function runFunctionScheduleJob(storage: Storage, config: AimeatConfig, stored: ScheduledJobRecord, fire?: KindRun): Promise<JobRunResult> {
  // A sibling agent's new input that waits for the owner skips this fire; one the owner did not allow is
  // replaced by the input the schedule had (services/schedule/instruction-hold.ts), as the `ai` kind does.
  const held = await instructionHoldAtFire({ storage, config }, stored);
  if ('wait' in held) return { reads: [], writes: [], skipped: true, skipCode: 'stopped', skipReason: held.wait };
  const job = held.job;
  const owner = job.ownerScope;
  if (!owner) throw new Error(`function schedule "${job.id}" has no ownerScope`);
  const account = watchAccount(storage, owner);
  const cfg = inStoredSpelling(job.type, job.input) as { function?: string; version?: string; input?: unknown; outputKey?: string; outputVisibility?: MemoryRecord['visibility'] };
  if (typeof cfg.function !== 'string' || !cfg.function) throw new Error(`function schedule "${job.id}" names no function`);
  const outputKey = cfg.outputKey || `scheduler.${job.id}.output`;
  const kept = aiJobKeyRefusal({ outputKey });
  if (kept) throw new Error(`function schedule "${job.id}": ${kept.message}`);

  const actor = await scheduleActor(storage, job);
  if (!actor.ok) throw new Error(actor.reason);
  if (!actor.isOwner && !scopeIsCovered(actor.scopes, 'ai:use')) {
    throw new Error('What made this schedule no longer holds ai:use, so it does not run. Approve it again, or delete this schedule.');
  }
  const writer = { principal: actor.principal, targetGaii: owner, scopes: [...actor.scopes], roles: [...actor.roles], ...(actor.appRef ? { app: actor.appRef } : {}) };
  const visibility = cfg.outputVisibility || 'private';
  const unwritable = await answerWriteRefusal(storage, config, writer, outputKey, visibility)
    ?? await aiScheduleAnswerRefusal(storage, config, job, actor, owner, outputKey, await storage.getMemory(owner, outputKey));
  if (unwritable) throw new Error(`function schedule "${job.id}": ${unwritable} The function did not run. Change where this schedule stores its output, or delete it.`);

  const rec = await reachableFunction(storage, actor.principal, cfg.function, { app: actor.appRef ?? null });
  const session = { principal: actor.principal, ownerGhii: owner, payer: principalCaller(actor.principal).payer, visitor: false, anonymous: false };
  let run: FunctionRunResult;
  try {
    run = await runAiFunction({ storage, config }, { session, ai: actor.ai, aiAllowed: true, appId: `schedule:${job.id}` }, rec, cfg.input ?? {},
      { whenHeld: fireWork(storage, job, fire), ...(typeof cfg.version === 'string' ? { version: cfg.version } : {}) });
  } catch (err) {
    if ((err as { code?: unknown }).code === WORK_ENDED) return FIRE_ENDED;
    if (err instanceof BudgetHeldError) return RUN_HELD;
    throw err;
  }

  await account.mustBeThere();
  const written = await writeScheduleAnswer({ storage, config }, { job, actor, writer }, {
    key: outputKey, value: run.output, visibility, tags: ['scheduler', 'ai-function-output'], ttlHours: null,
    // The word the schedule kind's gate asks (schedule/gate.ts SCHEDULE_KIND_SCOPE function), checked above.
    authorisingScope: 'ai:use', gatePublic: true, ownerScoped: true, pipeline: `schedule:${job.id}`,
    ...(run.provenanceId ? { declaredProvenanceId: run.provenanceId, declaredProvenanceIdFromNode: true } : {}),
  });
  if (!written.ok) throw new Error(`function schedule "${job.id}": ${written.message}`);
  recordMemoryTouch({ ownerGaii: owner, key: outputKey, writerPrincipal: `schedule:${job.id}`, kind: 'write' });
  return { reads: [], writes: [outputKey] };
}
