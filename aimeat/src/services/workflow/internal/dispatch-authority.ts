/**
 * @file src/services/workflow/internal/dispatch-authority.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The principal a run answers to, asked again before every step is dispatched.
 *
 *   A run's authority was decided once, when it started: the starting principal's permissions
 *   (step-authority.ts), or for a trigger's run its saver's (trigger-authority.ts). Every later
 *   dispatch (a retry after its backoff, a step an earlier one unblocked, the watchdog's re-tick, the
 *   resume after a restart, the tick after a human answer) went to the step code path with no check.
 *   So an agent the owner deleted, or whose permissions the owner narrowed, went on running the
 *   owner's extension actions, AI steps, package publishes and connected-app calls through a run it
 *   had started before (secaudit 2026-10, v64).
 *
 *   Now the run records its principal at start (`run.principal`), and the engine's tick asks it again
 *   before it dispatches each step: is the principal still there, and does it still hold the
 *   permissions that one step costs (stepKindScopes and the record reads, via missingStepScopes)?
 *   When it does not, the step is not dispatched, the run's open steps are skipped, and the run ends
 *   `refused` with `refusal.stoppedBefore` naming the step. The owner is told once, with the same two
 *   ways on as a refused trigger start ("Run as me", "Approve again"). The owner in person is not
 *   asked, as no endpoint asks them. A run started before this file has no principal and is not
 *   asked: it dispatches as it did before, until it ends.
 *
 *   The principal is resolved at most once per tick, and only when a step is about to dispatch, so a
 *   tick costs one lookup however many steps it dispatches.
 *
 *   A run whose account is deactivated dispatches nothing (waits()): its steps stay as they are, the
 *   run is not ended, and a tick after reactivation dispatches them, as a schedule of that account
 *   waits (services/account/paused.ts). A run deleted since it was read or saved (its holder's
 *   erasure) dispatches nothing either; this is asked before every dispatch, one run read each.
 *
 *   THE NODE'S JUDGE COSTS A WORD TOO. A workflow with `llm.approved` costs ai:use at its start, and its checks
 *   ask the owner's model after that: before a step is dispatched, when its answer comes and in the watchdog's
 *   round. askFirst puts the same questions before each of those calls, so a run whose principal lost the word, or
 *   whose account is deactivated, makes no judge call and its check has no verdict (`held`).
 * @structure runPrincipalAtStart(def, caller, ownerGhii) · runPrincipal(run) · dispatchGate(storage, run, ownerGhii) · askFirst(ctx, gate, run)
 * @usage
 *   const gate = dispatchGate(storage, run, ownerGhii);
 *   const ctx = askFirst(buildEvalCtx(storage, config, ownerGhii, run), gate, run);   // the checks of the same critical section
 *   if (await gate.waits()) { ...stop dispatching for this tick... }
 *   if (await gate.refuses(step, now)) { ...stop the tick, persist the run... }
 *   await gate.tell(deps, ownerGhii);   // after the refused run is saved
 * @version-history
 *   2026-12-27 — A run waits while its account is read only, as while it is deactivated (account/paused.ts)
 *     (consumer accounts phase 7).
 *   v1.5.0 — 2026-12-23 — askFirst: the run's principal and its account are asked before each judge call too, and a
 *     dispatch asks for ai:use when the workflow's checks spend it, and for the read of a loop's `while`
 *     (security review portion 39, F-52b550b562, F-7ceb6034d2). A refused run skips a step that waits for its doer
 *     and a fan-out's open branches too (join-rule.ts closeOpenSteps, coherence C1).
 *   v1.4.0 — 2026-12-21 — waits(): a run deleted since it was read or saved dispatches no step (an erasure
 *     during a step's success check no longer sends the next step to the erased account's agent).
 *   v1.3.0 — 2026-12-12 — A run of an AI function in its owner's name is asked again with the words the owner gave the function (AI functions phase 3).
 *   v1.2.0 — 2026-12-08 — The step that was not started records why, code REFUSED (WorkflowRunStep.failure;
 *     workflow pipelines plan, landing L2).
 *   v1.1.0 — 2026-10-27 — waits(): a run in flight dispatches no step while its account is deactivated,
 *     and resumes after reactivation (secaudit2026oct26, dispatchGate:in-flight-run-ignores-deactivation).
 *   v1.0.1 — 2026-10-21 — A run with no recorded principal (started before v1.0.0) is not asked again
 *     and dispatches as before. The saver used to stand in for it, which refused, at its next step, a
 *     run the owner had started in person on a workflow an agent saved; no record asked for that.
 *   v1.0.0 — 2026-10-20 — Initial (secaudit 2026-10, v64).
 */
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { localAccountName } from '../../../utils/gaii.js';
import { pausedAccountSkip } from '../../account/paused.js';
import { missingStepScopes, saverFromCaller, type WorkflowCaller } from '../../workflow-authority/step-authority.js';
import { saverOfDef, saverAuthority, openInFlightRefusal, type SaverNow, type TriggerAuthorityDeps } from '../../workflow-authority/trigger-authority.js';
import type { WorkflowDef, WorkflowRun, WorkflowSaver, WorkflowStep } from '../../../models/workflow-schemas.js';
import { setFailure } from './step-outcome.js';
import { runIsGone } from '../../workflow-authority/run-store.js';
import { closeOpenSteps } from './join-rule.js';
import { judgedStep } from './cost-guards.js';
import type { SignalEvalCtx } from '../signal-eval.js';

/** The principal a run about to start answers to: whoever starts it, or for a trigger's run the saver. */
export function runPrincipalAtStart(def: WorkflowDef, caller: WorkflowCaller | undefined, ownerGhii: string): WorkflowSaver {
  return caller ? saverFromCaller(caller, ownerGhii) : saverOfDef(def);
}

/**
 * The principal a run in flight answers to: what its start recorded. Null for a run started before
 * runs recorded one (2026-10-20). Such a run is not asked again: it dispatches as it did when it
 * started, because standing its saver in would refuse a run the OWNER started in person on a
 * workflow an agent saved. Every run started since carries its principal and keeps the check.
 */
export function runPrincipal(run: Pick<WorkflowRun, 'principal'>): WorkflowSaver | null {
  return run.principal ?? null;
}

/** What the run record says, in words: the step that did not start, who the run acts for, and the ways on. */
function stoppedReason(stepId: string, name: string, missing: string[], gone: boolean): string {
  const yourself = 'save the workflow yourself so it runs on your own permission';
  return gone
    ? `Stopped before step "${stepId}": this run acts for ${name}, which is no longer connected to this account, so the step was not started. `
      + `Run the workflow once as yourself, or ${yourself}.`
    : `Stopped before step "${stepId}": this run acts for ${name}, which no longer holds ${missing.map(w => `"${w}"`).join(', ')}, `
      + `so the step was not started. Run the workflow once as yourself, give ${name} the permission again, or ${yourself}.`;
}

/**
 * End the run refused before `stepId`. The steps not yet finished are skipped, as a cancel skips them:
 * a call or a task still running finds its step no longer waiting and ends there.
 */
function endRefused(run: WorkflowRun, principal: WorkflowSaver, now: SaverNow, missing: string[], stepId: string, nowIso: string): void {
  closeOpenSteps(run, nowIso);
  run.status = 'refused';
  run.endedAt = nowIso;
  run.reason = stoppedReason(stepId, now.name, missing, now.gone);
  // The step that was not started says why, as a failed step does (step-outcome.ts).
  if (Object.hasOwn(run.steps, stepId)) setFailure(run.steps[stepId]!, { code: 'REFUSED', message: run.reason }, nowIso);
  run.refusal ={ saver: principal, saverName: now.name, missing, gone: now.gone, attempts: 1, lastAttemptAt: nowIso, stoppedBefore: stepId };
}

export interface DispatchGate {
  /**
   * May `step` be dispatched now? False when it may. True when the principal is gone or lacks a word
   * the step costs: the run has then been ended `refused` in place, and the caller stops the tick and
   * saves the run.
   */
  refuses(step: WorkflowStep, nowIso: string): Promise<boolean>;
  /** The same for a judge call of step `stepId`'s checks, which costs what the workflow's `llm.approved` costs. */
  refusesCheck(stepId: string, nowIso: string): Promise<boolean>;
  /** Whether waits() has said yes in this critical section: nothing more is dispatched, decided or ended in it. */
  readonly waiting: boolean;
  /** After the refused run is saved: the refusal is opened and the owner told, once. A no-op otherwise. */
  tell(deps: TriggerAuthorityDeps, ownerGhii: string): Promise<void>;
  /**
   * Is the run's account deactivated, or the run deleted since it was read or saved? True: no step is
   * dispatched in this tick, the steps stay as they are, and the run dispatches again at a tick after
   * reactivation (account-deactivated.ts); a deleted run is not saved again (run-store.ts).
   */
  waits(): Promise<boolean>;
}

/** The dispatch check for one tick of one run. The principal is resolved once, on the first dispatch. */
export function dispatchGate(storage: Storage, run: WorkflowRun, ownerGhii?: string): DispatchGate {
  const principal = runPrincipal(run);
  let held: Promise<SaverNow> | null = null;
  let refused: { now: SaverNow; missing: string[]; stepId: string } | null = null;
  let paused: Promise<boolean> | null = null;
  let waiting = false;
  /** Asks the principal for the words `steps` cost, and for ai:use when the workflow's checks spend it. */
  const refusesFor = async (steps: WorkflowStep[], stepId: string, nowIso: string): Promise<boolean> => {
    if (!principal || (principal.kind === 'owner' && !principal.scopes)) return false;
    // An AI function in its owner's name holds only the words the owner gave it, and is never gone.
    held ??= principal.kind === 'owner'
      ? Promise.resolve({ name: localAccountName(principal.id), gone: false, scopes: principal.scopes ?? [], approveLink: '/v1/profile?tab=capabilities' })
      : saverAuthority(storage, principal);
    const now = await held;
    const asCaller = { roles: [principal.kind === 'app' ? 'app' : 'agent'], scopes: now.scopes };
    const costs = { steps, authority: run.defSnapshot.authority, llm: run.defSnapshot.llm, loops: run.defSnapshot.loops };
    const missing = now.gone ? [] : missingStepScopes(costs, asCaller, 'full').map(m => m.scope);
    if (!now.gone && missing.length === 0) return false;
    endRefused(run, principal, now, missing, stepId, nowIso);
    refused = { now, missing, stepId };
    return true;
  };
  return {
    get waiting() { return waiting; },
    async waits() {
      // Asked once per tick, before the first dispatch. A run in flight acts in the account's name
      // with no token, as a schedule fire does, so it waits while the account is deactivated or read only
      // (secaudit2026oct26, dispatchGate:in-flight-run-ignores-deactivation). A failed owner read
      // dispatches as before, with a log line: the run's principal check below still applies.
      paused ??= pausedAccountSkip(storage, ownerGhii).then(skip => {
        if (skip) logger.info(`workflow "${run.workflowId}" run ${run.runId}: no step dispatched. ${skip}`);
        return !!skip;
      }, err => {
        logger.warn('workflow dispatch: the account state could not be read', { runId: run.runId, error: String(err) });
        return false;
      });
      if (await paused) { waiting = true; return true; }
      // Asked before every dispatch: a run deleted since it was read or saved (its holder's erasure, a
      // step's success check being a model call) sends no step, so no task lands in the erased account
      // or reaches whoever holds its name next (run-store.ts A RUN THAT WAS READ). The save that follows
      // writes nothing either.
      if (ownerGhii && await runIsGone(storage, ownerGhii, run)) {
        logger.info(`workflow "${run.workflowId}" run ${run.runId}: no step dispatched, the run was deleted`);
        waiting = true;
        return true;
      }
      return false;
    },
    refuses: (step, nowIso) => refusesFor([step], step.id, nowIso),
    refusesCheck: (stepId, nowIso) => refusesFor([], stepId, nowIso),
    async tell(deps, ownerGhii) {
      if (!refused) return;
      logger.warn(`workflow "${run.workflowId}" run ${run.runId}: refused before step "${refused.stepId}": ${run.reason}`);
      // The run is already saved as refused; a failure to tell the owner must not undo that.
      await openInFlightRefusal(deps, ownerGhii, run, refused.now, refused.missing, refused.stepId)
        .catch(err => logger.error('workflow in-flight refusal: the owner could not be told', { runId: run.runId, error: String(err) }));
    },
  };
}

/**
 * The check context of a run in flight, with the account and the principal asked before each judge call
 * (THE NODE'S JUDGE COSTS A WORD TOO, above). A call that may not be made gives its check no verdict: the caller
 * leaves the step as it is (engine-observe.ts `held`), and a refused run is saved and told as at a dispatch.
 */
export function askFirst(ctx: SignalEvalCtx, gate: DispatchGate, run: WorkflowRun): SignalEvalCtx {
  const judge = ctx.llm;
  if (!judge) return ctx;
  return {
    ...ctx,
    llm: async (asked) => {
      if (await gate.waits() || await gate.refusesCheck(judgedStep(run, asked.ask) ?? 'check', new Date().toISOString())) {
        return { ok: false, reason: 'llm not asked: this run may not ask the model now', held: true };
      }
      return judge(asked);
    },
  };
}
