/**
 * @file src/services/workflow/internal/engine-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What startRun takes and what it answers. Moved out of engine.ts on 2026-10-13 to
 *   stay under max-file-lines; engine.ts exports both again, so every import of them is unchanged.
 * @structure StartRunOpts · StartRunResult
 * @usage import type { StartRunOpts, StartRunResult } from '../engine.js';
 * @version-history
 *   v1.6.0 -- 2026-12-23 -- StartRunResult's code HOLDER_LEFT: the member who published a workspace workflow no longer
 *     reads its workspace (security review portion 40, F-37fd79ebfb).
 *   v1.5.0 -- 2026-12-23 -- StartRunOpts.child.runId: one id per attempt of a sub-workflow step (security review portion 39).
 *   v1.4.0 -- 2026-12-12 -- StartRunOpts.pinned and .fnChain: a run an AI function's workflow body starts (AI functions phase 2).
 *   v1.3.0 -- 2026-12-09 -- StartRunOpts.child: a sub-workflow step's child run, its bound definition and its parent (L5).
 *   v1.2.0 -- 2026-12-08 -- StartRunResult's error takes `code` (COST_CAP_REQUIRED: a paid loop or fan-out with no cap; L4b).
 *   v1.1.0 -- 2026-12-05 -- StartRunOpts.startedBy: the member who started a workspace workflow's run by hand.
 *   v1.0.1 -- 2026-10-25 -- StartRunResult: an empty `runId` with `refused` is a deactivated account's skipped trigger start (secaudit2026oct22).
 *   v1.0.0 — 2026-10-13 — Moved from engine.ts, plus StartRunOpts.event.
 */
import type { WorkflowCaller } from '../../workflow-authority/step-authority.js';
import type { WorkflowEvent } from './workflow-event.js';
import type { WorkflowDef, WorkflowRunParent } from '../../../models/workflow-schemas.js';
import type { WorkflowRunFunctionChain } from '../../../models/workflow-function-step.js';

export interface StartRunOpts {
  // full-sandbox dispatches like full-live but namespaces every key under `wf-test.<runId>.` so a
  // test run never clobbers production keys (the dispatched step is told the prefix so a cooperating
  // agent writes there; signal eval reads/writes under it).
  mode: 'signals-only' | 'full-live' | 'full-sandbox';
  vars?: Record<string, string>;
  /** The principal starting the run, which answers for its steps (step-authority.ts). Absent for a
   *  run the workflow's own trigger starts: that answers to whoever saved it (trigger-authority.ts). */
  caller?: WorkflowCaller;
  /** The event a trigger starts this run for. It becomes the run's `event_*` variables, and where
   *  the definition says `coalesce` it waits when a run is already in flight (workflow-event.ts). */
  event?: WorkflowEvent;
  /** This start is one of a run per event (a workspace workflow, one run per row): it does not wait for a run in flight. */
  eachEvent?: boolean;
  /** A workspace workflow's run started by hand: the account name of the member who started it. */
  startedBy?: string;
  /**
   * A child run a sub-workflow step starts (engine-child.ts): the definition of the version the step is bound
   * to, which runs in place of the stored one, and the run and step that started it. A child run is part of
   * its parent's run, so it does not wait for another run of its workflow in flight. `runId`: the run's id,
   * the same for every try of one attempt of the step.
   */
  child?: { def: WorkflowDef; version: number; parent: WorkflowRunParent; runId?: string };
  /**
   * A run an AI function's workflow body starts (services/ai-functions/internal/body-workflow.ts): the saved
   * version the function is locked to runs in place of the stored one, and the run carries the chain
   * of functions it belongs to. Each call of the function is its own run, so it does not wait for
   * another run of the workflow in flight; the body's output key holds {run}.
   */
  pinned?: { def: WorkflowDef; version: number };
  fnChain?: WorkflowRunFunctionChain;
}

/**
 * What startRun answers. `skipped: true` means NOTHING STARTED: a live run of this workflow is
 * already in flight, the definition does not set `parallel`, and `runId` is that run's id, not a
 * new one. Every door passes the flag on, because a skip that looks like a start is the failure no
 * metric shows (a partner's intake logged a case as started on exactly that, 2026-09-09). With
 * `refused`, nothing started either: a trigger's start found its saver gone or short of a word, and
 * `runId` is the refusal's record, or empty when the account is deactivated and the start was only
 * skipped (services/account/deactivated.ts), or a paid loop or fan-out has no maxCostUsd (cost-guards.ts), or a
 * check key cannot be built from this start's variables (start-keys.ts; by hand that one is an `error`).
 * `code` names an error a door answers with its own code: COST_CAP_REQUIRED for that last case by hand.
 */
export type StartRunResult =
  | { runId: string; skipped: boolean; refused?: string }
  | { error: string[]; denied?: { needed: string[]; message: string }; code?: 'COST_CAP_REQUIRED' | 'HOLDER_LEFT' };
