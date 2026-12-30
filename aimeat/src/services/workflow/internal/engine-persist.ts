/**
 * @file src/services/workflow/internal/engine-persist.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The engine's save of a run (engine.ts persist), and what one save sets off: the finish
 *   notice, the workspace's event lines, the run log, the row or key, the active-run index, the
 *   workspace's row, the fold of old runs, what waited for the run, and the child runs' ends.
 *
 *   A RUN THAT WAS DELETED. The engine reads a run, works on it (a step's success check can be a model
 *   call) and saves it here. A run deleted in between, by the erasure of its holder or a delete of the
 *   run, stays deleted: nothing below is written for it (run-store.ts, A RUN THAT WAS READ). It is asked
 *   first, so no log line or notice goes out, and the save's own answer is asked again, for a delete
 *   that came between that question and the save.
 * @structure PersistDeps · persistRun(deps, ownerGhii, run)
 * @usage await persistRun({ storage, config, stepDeps, triggerDeps, childHooks }, ownerGhii, run);
 * @version-history
 *   v1.3.0 — 2026-12-30 — The tasks of a step closed while it waited for its agent's computer end at the save.
 *   v1.2.0 — 2026-12-23 — The end of a run in any mode starts the event that waited for it (change prover of portion 42).
 *   v1.1.0 — 2026-12-23 — persistRun answers whether the run was saved: the pass starts its steps' work on this node only
 *     then (engine-pass.ts; security review portion 39, F-8c13c8c0ef).
 *   v1.0.0 — 2026-12-21 — Moved from engine.ts persist unchanged (max-file-lines), and a run that was read
 *     and deleted since is not saved again (runIsGone, saveRun's null; incident
 *     erasure-a-workflow-run-saved-after-the-erasure-comes-back).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowRunParent } from '../../../models/workflow-schemas.js';
import { logger } from '../../../utils/logger.js';
import { journalRun, mirrorRunRow } from './team-run.js';
import { saveRun, runIsGone } from '../../workflow-authority/run-store.js';
import { reconcileActiveRun } from '../lifecycle.js';
import { startWaiting, type TriggerDeps } from './engine-triggers.js';
import { onRunFinished, type StepDeps } from './engine-steps.js';
import { appendRunLog } from './run-log.js';
import { endClosedTasks } from './computer-wait.js';
import { afterPersist, orphanChildren } from './engine-child.js';
import { foldRuns } from '../run-retention.js';

/** What a save needs from the engine. */
export interface PersistDeps {
  storage: Storage;
  config: AimeatConfig;
  stepDeps: () => StepDeps;
  triggerDeps: () => TriggerDeps;
  childHooks: { onChildEnded: (p: WorkflowRunParent) => Promise<void>; cancelRun: (holderGhii: string, workflowId: string, runId: string) => Promise<boolean> };
}

const gone = (run: WorkflowRun): void => {
  logger.info(`workflow ${run.workflowId} run ${run.runId}: the run was deleted while it was worked on; it is not saved again`);
};

/** Save a run and set off what its save sets off. A run that was read and deleted since writes nothing, and the answer is false. */
export async function persistRun(deps: PersistDeps, ownerGhii: string, run: WorkflowRun): Promise<boolean> {
  const { storage, config } = deps;
  if (await runIsGone(storage, ownerGhii, run)) { gone(run); return false; }
  // Terminal-run finish notification (owner opt-in) — mutates run.notifiedFinish so it's persisted
  // below and fires exactly once across every terminal path (tick / cancelRun / sweep).
  await onRunFinished(deps.stepDeps(), ownerGhii, run);
  // A workspace workflow's run: what changed since the last save becomes event lines (team-run.ts).
  journalRun(run.journaled, run);
  const orphans = orphanChildren(run); // child runs nothing waits for any more: marked now, cancelled after the save (engine-child.ts)
  // Every run's log: what changed since the last save becomes hash-chained events (run-log.ts); never throws.
  await appendRunLog({ storage, config }, ownerGhii, run);
  // After the log, which closes the steps of a run whose log is full.
  await endClosedTasks(storage, run, new Date().toISOString());
  // Where the run is: its row in the run table, or the memory key of a run not moved yet (run-store.ts).
  if (await saveRun(storage, ownerGhii, run) === null) { gone(run); return false; }
  await reconcileActiveRun(storage, config.nodeId, ownerGhii, run);
  // ...and its row in the workspace is replaced, which is what the members read.
  await mirrorRunRow({ storage, config }, ownerGhii, run);
  // A run or a check that just ended: the workflow's old runs fold into summary lines, a few at a
  // time (run-retention.ts). Best effort: a failed fold is logged and the next ended run folds again.
  if (run.status !== 'running' && run.status !== 'waiting-step') {
    void foldRuns(storage, ownerGhii, run.workflowId, { auto: true })
      .catch((e: unknown) => logger.warn(`workflow ${run.workflowId}: folding old runs failed: ${e instanceof Error ? e.message : String(e)}`));
  }
  // A run that just ended, a trial run too, since an event waits for that as well: what waited (`coalesce`) starts one more run.
  if (run.status !== 'running' && run.status !== 'waiting-step') startWaiting(deps.triggerDeps(), ownerGhii, run.workflowId);
  afterPersist(deps.childHooks, run, orphans); // an ended child tells its parent; the orphans are cancelled (engine-child.ts)
  return true;
}
