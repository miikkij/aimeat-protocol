/**
 * @file src/services/workflow/engine-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two of the engine's operations on a run by hand: continue a run from a failed step (rerunStep) and
 *   cancel a run in flight (cancelRun). Moved out of engine.ts unchanged (max-file-lines, landing L5); the engine's
 *   methods of the same names call these with its lock, its save and its pass. A run cancelled here cancels its
 *   open sub-workflow runs through the engine's save (engine-child.ts afterPersist).
 *   saveAlone holds the rule of one live run per workflow at the save, for a rerun here and for startRun.
 * @structure RerunDenied · RunOpsDeps · saveAlone · rerunRunStep · cancelOneRun
 * @usage return rerunRunStep(this.opsDeps(), ownerGhii, workflowId, runId, stepId, caller, by);
 * @version-history
 *   v1.1.0 -- 2026-12-23 -- saveAlone: the overlap check and the save are one step per workflow (F-6642d506d3); whoever
 *     reruns a workspace workflow's step is the run's starter from there on (F-cca9ed39f3; security review portion 39);
 *     a rerun is not asked for the rights of `fresh`, which deletes at a run's start only.
 *   v1.0.0 -- 2026-12-09 -- Moved from engine.ts, unchanged.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import type { WorkflowRun } from '../../models/workflow-schemas.js';
import { readRun } from './run-store.js';
import { missingStepScopes, stepScopeRefusal, type WorkflowCaller } from './step-authority.js';
import { runPrincipalAtStart } from './dispatch-authority.js';
import { aiCallerForStart } from './ai-caller.js';
import { resetForRerun, type RerunReset, type RerunRefusal } from './engine-rerun.js';

/** What rerunStep answers when it did not continue the run: the reset's own refusal, or one of the engine's. */
export type RerunDenied = RerunRefusal
  | { ok: false; code: 'NOT_FOUND'; message: string }
  | { ok: false; code: 'SCOPE_DENIED'; message: string; needed: string[] }
  | { ok: false; code: 'RUN_IN_FLIGHT'; message: string; runId: string };

/** What the two operations need of the engine: its storage, its run lock, its save and its pass. */
export interface RunOpsDeps {
  storage: Storage;
  config: AimeatConfig;
  withLock: <T>(runId: string, fn: () => Promise<T>) => Promise<T>;
  persist: (ownerGhii: string, run: WorkflowRun) => Promise<boolean>;
  tick: (ownerGhii: string, run: WorkflowRun) => Promise<void>;
  /** lifecycle.ts readActiveRuns, handed over as in engine-resume.ts: lifecycle.ts reaches the scheduler, which reaches the engine. */
  readActiveRuns: (storage: Storage, nodeId: string) => Promise<Array<{ ownerGhii: string; workflowId: string; runId: string }>>;
}

/**
 * Save a run of a workflow that allows one live run at a time, as one step with the check that no other is live.
 * The check and the save run under one lock per holder and workflow, so of two starts (or a start and a rerun) at
 * the same time one saves and the other finds its run. Null when saved; otherwise the id of the live run, and
 * nothing was saved. The caller holds its own run's lock and takes this one inside it, never the other way round.
 */
export async function saveAlone(d: Pick<RunOpsDeps, 'storage' | 'config' | 'withLock' | 'readActiveRuns'>, ownerGhii: string, workflowId: string, runId: string, save: () => Promise<unknown>): Promise<string | null> {
  return d.withLock(`start.${ownerGhii}/${workflowId}`, async () => {
    const other = (await d.readActiveRuns(d.storage, d.config.nodeId)).find(a => a.workflowId === workflowId && a.ownerGhii === ownerGhii && a.runId !== runId);
    if (other) return other.runId;
    await save();
    return null;
  });
}

/**
 * Continue a `partial` run from the step that failed, in the same run and under the same cost cap
 * (engine-rerun.ts). The caller answers for the steps that run from here on, as the starter of a
 * run does, and a workflow that does not allow overlap is not continued beside its live run.
 */
export async function rerunRunStep(d: RunOpsDeps, ownerGhii: string, workflowId: string, runId: string, stepId: string, caller: WorkflowCaller, by: string): Promise<RerunReset | RerunDenied> {
  return d.withLock(runId, async () => {
    const run = await readRun(d.storage, ownerGhii, workflowId, runId);
    if (!run) return { ok: false, code: 'NOT_FOUND', message: 'Run not found' };
    // `fresh` deletes keys at a run's start only: a run that goes on deletes nothing, so it does not ask for that right.
    const missing = missingStepScopes({ ...run.defSnapshot, fresh: false }, caller, 'full');
    if (missing.length > 0) { const r = stepScopeRefusal(missing); return { ok: false, code: 'SCOPE_DENIED', message: r.message, needed: r.needed }; }
    const inFlight = (other: string): RerunDenied => ({ ok: false, code: 'RUN_IN_FLIGHT', message: 'Another run of this workflow is in flight. Wait for it, or cancel it, then continue this one.', runId: other });
    const alone = run.mode === 'full-live' && !run.defSnapshot.parallel;
    if (alone) {
      const other = (await d.readActiveRuns(d.storage, d.config.nodeId)).find(a => a.workflowId === workflowId && a.ownerGhii === ownerGhii && a.runId !== runId);
      if (other) return inFlight(other.runId);
    }
    const r = resetForRerun(run, stepId, new Date().toISOString(), by);
    if (!r.ok) return r;
    run.principal = runPrincipalAtStart(run.defSnapshot, caller, ownerGhii);
    run.aiCaller = await aiCallerForStart(d.storage, run.defSnapshot, caller);
    // Whoever continues a workspace workflow's run is its starter from here on: a sub-workflow it starts asks that
    // member's rights in its own workspace (engine-child.ts), as it does for a run started by hand.
    if (run.defSnapshot.scope) run.startedBy = localAccountName(by);
    const other = alone ? await saveAlone(d, ownerGhii, workflowId, runId, () => d.persist(ownerGhii, run)) : (await d.persist(ownerGhii, run), null);
    if (other) return inFlight(other);
    await d.tick(ownerGhii, run);
    logger.info(`workflow ${workflowId} run ${runId} continued from step ${stepId} by ${by}`);
    return r;
  });
}

/**
 * Cancel an in-flight run: mark its still-open steps skipped, set the run `cancelled`, and drop it
 * from the active-run index so the watchdog stops touching it. Already-dispatched agent tasks are
 * left alone — if one later finishes, onTaskTerminal finds the step no longer `dispatched` and
 * no-ops (no resurrection). Returns false if the run is unknown or already terminal.
 */
export async function cancelOneRun(d: RunOpsDeps, ownerGhii: string, workflowId: string, runId: string): Promise<boolean> {
  return d.withLock(runId, async () => {
    const run = await readRun(d.storage, ownerGhii, workflowId, runId);
    if (!run) return false;
    if (run.status !== 'running' && run.status !== 'waiting-step') return false;
    const now = new Date().toISOString();
    for (const rs of Object.values(run.steps)) {
      if (rs.state === 'pending' || rs.state === 'dispatched' || rs.state === 'waiting-human') { rs.state = 'skipped'; rs.endedAt = now; }
    }
    run.status = 'cancelled';
    run.endedAt = now;
    await d.persist(ownerGhii, run);
    emitChange('workflows');
    logger.info(`workflow ${workflowId} run ${runId} cancelled by owner`);
    return true;
  });
}
