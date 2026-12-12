/**
 * @file engine.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Agent Workflows engine — the deterministic, node-owned run loop. A workflow run
 *   is an ASYNC persisted state machine (NOT a synchronous loop): the node dispatches an agent_task
 *   and parks; the run advances when that task reaches a terminal state (the agent-tasks route calls
 *   onTaskTerminal) or when a step times out (the watchdog sweep). State + recovery live in the run
 *   record (the run table, run-store.ts), so a restart resumes in-flight runs. Per-step input/output signals are
 *   evaluated deterministically (signal-eval.ts); the `llm` leaf uses the node OpenRouter only when
 *   the workflow's owner has approved it AND a key is configured. Run-fail policy = PARTIAL: a RED
 *   step fails its dependent subtree, independent branches finish, the run ends `partial`. See
 *   docs/plans/2026-06-13-agent-workflows-node-plan.md §4.
 * @structure
 *   - WorkflowEngine — startRun / onTaskTerminal / sweep / resumeInflight / start / stop
 *   - the running engine is nodeContext().workflow (services/node/context.ts), so the task route +
 *     scheduler reach the live engine without threading it through every signature
 *   - computeReadySteps / runOutcome — pure decision helpers (exported for tests)
 * @usage
 *   const engine = new WorkflowEngine(config, storage);
 *   provideNodeService('workflow', engine); engine.setWebhookDispatcher(d); await engine.start();
 * @version-history
 *   v1.0.0 — 2026-06-13 — Phase 4: state machine (signals-only + full-live), dispatch, task-terminal
 *     advance, notBefore-backoff retry + timeout via the watchdog sweep, restart recovery.
 *   v1.1.0 — 2026-06-15 — Finish notification: terminal full-live runs of a notify_on_finish workflow
 *     drop an in-app + (when configured) email notification with outcome + per-step log, once.
 *   v1.2.0 — 2026-07-05 — Resume-on-retry / re-evaluate-against-reality. The watchdog now RE-CHECKS a
 *     dispatched step's success_signal against current memory before failing it (a slow step whose
 *     leaves finished late recovers to green instead of timing out), tracks fill progress, and only
 *     times out after timeout_min of NO progress (slide, don't restart-and-skip). Under the opt-in
 *     WorkflowDef.resume, a downstream step gates on its own required_to_function (via
 *     computeReadySteps + failDownstream) rather than parent success. Terminal paths trust the signal
 *     over the crew's self-report (output present ⇒ green even if the task reported failed).
 *   v1.3.0 — 2026-07-05 — Re-run freshness. resolveVars injects built-in {run}/{date} template vars so
 *     deliverable keys can be run-scoped (a re-run then never sees a prior run's output — the
 *     non-destructive default). Opt-in WorkflowDef.fresh clears the workflow's produced keys ONCE at
 *     run start (clearRunOutputs) so an idempotent skip-existing crew regenerates the SAME keys each
 *     run instead of no-op-ing on stale output. Cleared up front (not per-step) so parallel steps
 *     sharing an output namespace can't wipe each other's fresh output.
 *   v1.4.0 — 2026-07-06 — Opt-in WorkflowDef.skip_done: tick checks a ready step's success_signal and,
 *     if already satisfied, greens it WITHOUT dispatching the crew — a re-run continues from the not-
 *     yet-done steps (and re-running one step = clear its output + run). tick is now a fixpoint loop so
 *     a skip-greened step's dependents advance in the same tick.
 *   v1.5.0 — 2026-07-06 — agent-offline handling. isAgentReachable (webhook-healthy OR fresh lastSeen);
 *     tick fires a heads-up notification when it dispatches to an offline agent; the sweep fast-fails a
 *     no-progress step whose agent is unreachable at the offline grace (AGENT_OFFLINE_GRACE_MS) into the
 *     new `agent-offline` state — instead of waiting the full timeout_min for a generic timed-out.
 *   v1.6.0 — 2026-07-16 — human-input steps. tick parks a reached human-input step in 'waiting-human'
 *     (askHumanInput delivers the question; the run stays 'waiting-step'); onHumanAnswer (the analog of
 *     onPushTerminal, called from the answer route) validates picks against the PINNED question, writes
 *     the answer JSON to answer_to_key (keyPrefix-honoring — sandbox-safe), greens the step, and ticks.
 *     The sweep applies the on_timeout policy (fail | skip | default) after timeout_min (default 24h
 *     for human steps); cancelRun skips parked human steps. Restart-safe by construction — the parked
 *     state lives in the persisted run record.
 *   v1.7.0 — 2026-09-09 — The overlap guard SAYS when it refuses: startRun answers `skipped: true`
 *     with the in-flight run's id instead of that id bare, which every door had read as a fresh run
 *     (the route logged "run started", the scheduler recorded a write, and a partner's intake logged
 *     its second case as started and left it hanging). `parallel: true` on the definition lifts the
 *     guard for a workflow whose keys carry a run-distinguishing var. The event-trigger loops no
 *     longer pre-check overlap themselves, because they cannot see the definition; startRun can.
 *     The fan-out itself moved to engine-triggers.ts (pure move, max-file-lines).
 *   v1.8.0 — 2026-09-24 — startRun refuses a run whose finished keys would write, or send out, a key
 *     the node trusts (store.ts reservedStepKeys). A variable can complete a key only at start.
 *   v1.9.0 — 2026-09-24 — startRun takes the starting principal and refuses, with `denied`, a run
 *     whose steps need a word it lacks (step-authority.ts). A trigger's own run passes no caller.
 *   v1.10.0 — 2026-09-25 — The run's cost cap (maxCostUsd, run-cost.ts): onPushTerminal keeps what an
 *     ai step's model calls cost on the step, and tick stops the run before the next ai step once the
 *     sum has reached the cap. evalSignal and recordProgress moved to engine-observe.ts, skipSubtree
 *     and failDownstream to engine-readiness.ts, unchanged (max-file-lines).
 *   v1.11.0 — 2026-09-25 — A run the trigger starts answers to whoever saved the workflow: gone, or
 *     short of a word its steps need, and it does not start; startRun answers `refused` with the
 *     refusal's record (trigger-authority.ts). A real start closes a refusal still open for it.
 *   v1.11.1 — 2026-09-26 — sweepRun takes the owner's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.12.0 — 2026-09-26 — Under maxCostUsd an ai step holds what it is expected to cost while it
 *     runs: startRun gives each ai step its estimate from the workflow's recent runs, tick starts an
 *     ai step only when it fits and otherwise leaves it pending, and stops the run after the pass when
 *     a step waits and no ai step runs (run-cost.ts admitAiStep, stopWhenNoRoomComes); persist drops
 *     the hold of every step no longer running, and onPushTerminal keeps a step's cost even when the
 *     step was moved on while its call ran (secaudit 2026-09, A6-11).
 *   v1.13.0 — 2026-09-26 — The hold belongs to the model call (run-cost.ts): onPushTerminal learns the
 *     attempt that answered and only then drops that call's hold, whatever the watchdog, a retry or a
 *     cancel did to the step meanwhile, and ticks a live run so a step waiting for room gets it. A run
 *     with a call open is `waiting-step`. resumeInflight clears every open call, since the calls
 *     ended with the process (secaudit 2026-09, A6-11).
 *   v1.14.0 — 2026-09-26 — startRun takes the run's lock before its first save, so nothing advances
 *     the run before its first tick (secaudit 2026-09, A6-11).
 *   v1.15.0 — 2026-09-26 — onPushTerminal tells an answer of an earlier attempt from the answer of the
 *     attempt that runs now. After a retry, an earlier attempt's answer settles its own cost and hold
 *     and ticks the run, turns the step green only when it succeeded and the output is there, and
 *     never uses up a retry or turns the step red (secaudit 2026-09, R3 problem 2).
 *   v1.15.1 — 2026-09-26 — Moved out unchanged (max-file-lines): resolveVars' body to engine-util.ts
 *     resolveRunVars, runSignalsOnly's loop to engine-observe.ts evalRunSignals, and the watchdog's
 *     on_timeout policy for a waiting human-input step, with HUMAN_TIMEOUT_MIN_DEFAULT, to
 *     engine-human.ts sweepHumanStep. This module still exports HUMAN_TIMEOUT_MIN_DEFAULT.
 *   v1.16.0 — 2026-09-26 — onTaskTerminal takes a finished task only for an agent step, and only when
 *     the task is one the engine dispatched for the step's current attempt (secaudit 2026-09, R4 row 10).
 *   v1.17.0 — 2026-09-26 — onPushTerminal makes the write an answer carries (an ai or extension step's
 *     result, a datapackage step's version) under the run's lock and only while the step waits for an
 *     answer: once the step has ended, an answer settles its cost and hold (secaudit 2026-09, R4).
 *   v1.18.0 — 2026-09-26 — When the engine fails while onPushTerminal takes an answer in, the answer's
 *     cost and the release of its hold are saved on their own from the run as last saved, and the
 *     error goes on to the caller (engine-answer.ts settleAnswer; secaudit 2026-09, R4).
 *   v1.19.0 — 2026-09-26 — While the call of an ai, extension or datapackage step's current attempt is
 *     open, the watchdog does not end the step by its output: only the answer or the timeout ends it.
 *     With no such call open, after a restart or an engine error, it ends the step by its output or
 *     its timeout as before (secaudit 2026-09, R4).
 *   v1.19.1 — 2026-09-27 — onHumanAnswer takes only an own key of run.steps as a step, so a step id
 *     of `__proto__` is refused as not waiting (CodeQL js/prototype-polluting-assignment).
 *   v1.19.2 — 2026-10-04 — A declined task ends its step like a done or failed one
 *     (isTerminalTaskStatus); the step is then judged by its output, as before.
 *   v1.20.0 — 2026-10-05 — A run keeps who its AI calls run as (ai-caller.ts; secaudit 2026-10, AI-3).
 *   v1.21.0 — 2026-10-13 — A run a trigger starts carries its event as `event_*` variables; a
 *     `workspace.rows` trigger starts from the row service's bus event; with `coalesce` an event whose
 *     start meets a live run waits, and one more run starts when that run ends. StartRunOpts and
 *     StartRunResult moved to engine-types.ts (max-file-lines), exported from here as before.
 *   v1.22.0 — 2026-10-20 — startRun records the principal the run answers to, and tick asks it again
 *     before every dispatch: gone, or short of a word the step costs, and the step is not dispatched
 *     and the run ends refused (dispatch-authority.ts; secaudit 2026-10, v64). resumeInflight's body
 *     moved unchanged to engine-resume.ts (max-file-lines).
 *   v1.23.0 — 2026-10-22 — An answer whose write was refused turns its step red, and the owner is told as for any failed step (secaudit 2026-10, r66).
 *   v1.24.0 — 2026-10-27 — A run whose account is deactivated dispatches no step until reactivation (secaudit2026oct26).
 *   v1.25.0 — 2026-11-04 — A `workspace.rows` event another process produced starts no run here: the process that appended starts it, once (event-bus.ts origin rule; codebase analysis 2026-11-03, HA stage 2, e2-bus).
 *   v1.26.0 -- 2026-11-04 -- The run lock holds across processes (engine-lock.ts); one process runs the watchdog per minute;
 *     resumeInflight clears open model calls only when no other process runs (codebase analysis 2026-11-03, item HA 2.6).
 *   v1.26.1 — 2026-11-04 — The running engine is nodeContext().workflow (services/node-context.ts; codebase analysis 2026-11-03, item D-i).
 *   v1.27.0 — 2026-12-05 — A step's `when` is evaluated before its input gate: when it does not hold the step ends
 *     `not-taken`, nobody is told of a failure, and pruneNotTaken marks the rest of that branch (engine-readiness.ts).
 *   v1.28.0 — 2026-12-05 — rerunStep: a `partial` run continues from the step that failed, in the same run and under
 *     the same cost cap; the caller answers for the steps from there on (engine-rerun.ts).
 *   v1.30.0 — 2026-12-05 — A run records the version of the definition it started with (WorkflowRun.defVersion, def-versions.ts).
 *   v1.29.0 — 2026-12-05 — When a run or a check ends, persist folds the workflow's old runs into summary lines,
 *     at most a few at a time (run-retention.ts).
 *   v1.30.0 — 2026-12-05 — Workspace workflows: startRun validates under the definition's scope, refuses a
 *     sandbox run of a workspace workflow, and records the member who started the run.
 *   v1.31.0 — 2026-12-05 — Workspace workflows: a step is asked for its doer before every dispatch and waits
 *     in `waiting-doer` (team-doer.ts), a finished task finds its run by the holder its scope names, a question
 *     is answered only by a member it was put to (NOT_ASKED), each save journals the run and replaces its
 *     workspace row (team-run.ts), `kick` runs a pass after a consent, and a start per row does not wait.
 *   v1.32.0 — 2026-12-05 — The notice that a step waits for its doer is given the config, so it reaches the
 *     workflow's named owner (team-doer.ts tellWaitingDoer).
 *   v1.33.0 — 2026-12-08 — Every read and the save of a run go through run-store.ts: a run is a row of the
 *     run table, or the memory key of a run the start step has not moved yet (workflow pipelines plan, L1).
 *   v1.34.0 — 2026-12-08 — Every transition of a step to a failed state, and every retry, records why on the step
 *     (WorkflowRunStep.failure, step-outcome.ts); onPushTerminal takes the answer's `info` (why its work failed,
 *     the model that answered); onTaskTerminal keeps the model the agent reported and applies the workspace's
 *     agent model rule (agent-step-report.ts); persist appends the run log (run-log.ts) (plan, L2).
 *   v1.36.0 — 2026-12-08 — Loops (workflow pipelines plan, L3; engine-loops.ts): startRun sets each loop's round
 *     and a for loop's count, every pass of tick asks the loops before the ready steps, and onHumanAnswer takes
 *     the answer to a loop's limit question (accept, more rounds, stop). The watchdog's pass over a run's steps
 *     moved unchanged to engine-sweep.ts sweepSteps (max-file-lines).
 *   v1.37.0 — 2026-12-08 — Security review of L3: onPushTerminal names calls by run-cost.ts callIdOf and takes an
 *     answer of a call made before the step was reset (staleCall) for its cost only; a run whose log filled up
 *     stops (run-log.ts) and tick starts nothing after that.
 *   v1.38.0 — 2026-12-08 — Joins and fan-out (workflow pipelines plan, L4): every pass of tick settles the joins over
 *     predecessors first (engine-join.ts: cancel the rest, or fail JOIN_UNREACHABLE); a fan-out step reads its list
 *     after its doer's consent and dispatches a branch per item (engine-fanout.ts); onTaskTerminal and onPushTerminal
 *     hand a branch's task or answer (the answer's new `branch`) to engine-fanout.ts. skip_done does not apply to a
 *     fan-out step, whose output is per branch. Security review of L4, F1: after each pass, a fan-out ai step under
 *     the cost cap starts the branches that now fit (engine-fanout.ts dispatchWaitingBranches), asking the run's
 *     principal first; branches that cannot fit with no call open stop the run at its cap.
 *   v1.35.0 — 2026-12-08 — start() and the watchdog (at most hourly) remove the run logs kept past their time
 *     (run-retention.ts sweepExpiredLogs); the agent model rule fails an output-ok step only (security review
 *     of L2, F3 and F4).
 *   v1.39.0 — 2026-12-08 — Cost guards (workflow pipelines plan, L4b; cost-guards.ts): a run with a paid loop or
 *     fan-out that reaches its cap pauses and asks its holder to raise this run's cap or stop (atCostCap, and
 *     onHumanAnswer takes the answer); every pass tells the holder once at 80 % of the cap (watchCost). A run of
 *     any other workflow still ends `stopped` at its cap. startRun refuses a paid loop or fan-out with no cap
 *     (refuseUncappedStart: COST_CAP_REQUIRED by hand, one refused run for a trigger). Security review of L4b: a
 *     run's estimates in a paid repetition read only past runs on the model asked for (F1); after every check, a
 *     judge call that did not fit the cap leaves no verdict (judgeHeld, F2); a raise is told to the paying members (F4).
 *   2026-12-09 — Sub-workflow steps (workflow pipelines plan, landing L5; engine-child.ts): the step services start a
 *     child run (startChild), startRun takes `child` (the bound version's definition runs, the run names its parent, and
 *     it does not wait for another run of its workflow), every pass reads its tree's cost (treeCostOf), a saved run tells
 *     its parent when it ended and cancels its open children when it ended (afterPersist, onChildEnded), and the start
 *     after a restart settles children that ended meanwhile. rerunStep and cancelRun moved to engine-ops.ts unchanged.
 *     Security review of L5: a paid call in a tree is held in the root's spend record (tree-ledger.ts treeAdmit,
 *     treeAnswered) and the runs that waited for room are passed again (later); a child's first pass is its own,
 *     after the parent's; a child nothing waits for is cancelled after the save (orphanChildren); cancelOpenRuns.
 *   2026-12-12 — startRun takes `pinned` and `fnChain` (AI functions phase 2): an AI function's workflow body runs the
 *     version the function is locked to, does not wait for another run in flight, and carries the chain of functions.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentTaskRecord } from '../../storage/interface.js';
import { isTerminalTaskStatus } from '../../storage/interface.js';
import type { createWebhookDispatcher } from '../webhook-dispatcher.js';
import type { PushService } from '../push.js';
import type { EmailService } from '../email.js';
import { emitChange, onRowsAppendedEvent, offRowsAppendedEvent, isRemoteEvent, type RowsAppendedEvent } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { runAsNode } from '../../utils/gaii.js';
import { buildEvalCtx } from './eval-context.js';
import { holdForDoer, tellWaitingDoer, mayAnswer } from './team-doer.js';
import { onStepAllowed } from './team-consent.js';
import { journalRun, mirrorRunRow } from './team-run.js';
import { readTeamEntry } from './team-registry.js';
import { evalSignal, recordProgress, evalRunSignals } from './engine-observe.js';
import { validateWorkflow, listRuns, reservedStepKeys, reservedStepKeyErrors, type ResolvedStep } from './store.js';
import { readRun, saveRun } from './run-store.js';
import { missingStepScopes, stepScopeRefusal, type WorkflowCaller } from './step-authority.js';
import { eventVars, coalesces } from './workflow-event.js';
import { readEventTriggers, readEcosystemEventTriggers, readActiveRuns, reconcileActiveRun } from './lifecycle.js';
import {
  fireMemoryWrite, fireOfferOrdered, fireEcosystemEvent, fireWorkspaceRows, holdForLater, startWaiting, startOrphans, type TriggerDeps,
} from './engine-triggers.js';
import { template, resolveRunVars } from './engine-util.js';
import { isAgentStep } from './engine-reachability.js';
import {
  dispatchStep, askHumanInput, maybeAlertAgentOffline, onStepFail, onRunFinished, clearRunOutputs, type StepDeps,
} from './engine-steps.js';
import { writeResultFailure, settleAnswer, type ResultWrite } from './engine-answer.js';
import { setFailure, checkFailure, noteAnswer, type AnswerInfo } from './step-outcome.js';
import { agentStepReport, agentTaskFailure } from './agent-step-report.js';
import { appendRunLog } from './run-log.js';
import { validateHumanAnswer, applyHumanAnswer } from './engine-human.js';
import {
  spendsAi, capUsd, pinCostEstimates, aiCallAnswered, aiCallOpen, callIdOf, staleCall,
} from './run-cost.js';
import { atCostCap, watchCost, answerCostCap, refuseUncappedStart, judgeHeld, tellRaised } from './cost-guards.js';
import { repeatedStepModels } from './cost-estimate.js';
import { refuseTriggerStart, clearRefusal } from './trigger-authority.js';
import { runPrincipalAtStart, dispatchGate } from './dispatch-authority.js';
import { resumeRuns } from './engine-resume.js';
import { sweepSteps } from './engine-sweep.js';
import { initLoops, advanceLoops, answerLoopLimit, type LoopDeps } from './engine-loops.js';
import { settleJoins } from './engine-join.js';
import { prepareBranches, dispatchBranches, dispatchWaitingBranches, branchAnswered, branchTaskEnded, type FanDeps } from './engine-fanout.js';
import { RunLock } from './engine-lock.js';
import { claimedSweep, otherProcessAlive } from '../process-lease.js';
import { aiCallerForStart } from './ai-caller.js';
import type {
  WorkflowDef, WorkflowRun, WorkflowRunStep, WorkflowRunParent,
} from '../../models/workflow-schemas.js';

export { isAgentReachable } from './engine-reachability.js';

type WebhookDispatcher = ReturnType<typeof createWebhookDispatcher>;

// The node's running engine is `nodeContext().workflow` (services/node/context.ts), set once during
// service init, so the task route and the scheduler reach it without threading it through.

/** Default wait for a human-input step's answer: lives in engine-human.ts, exported here for the routes. */
export { HUMAN_TIMEOUT_MIN_DEFAULT } from './engine-human.js';

// The readiness rules live in engine-readiness.ts. Imported for use here AND re-exported, because
// they are this module's published surface: routes import the timeout, tests the decision helpers.
import { computeReadySteps, runOutcome, failDownstream, pruneNotTaken } from './engine-readiness.js';
import type { RerunReset } from './engine-rerun.js';
import { rerunRunStep, cancelOneRun, type RunOpsDeps, type RerunDenied } from './engine-ops.js';
import { startChild, settleChildren, afterPersist, orphanChildren } from './engine-child.js';
import { treeCostOf, treeAnswered, type RootRef } from './tree-ledger.js';
import { admitPaid } from './call-bound.js';
import { foldRuns, sweepExpiredLogs } from './run-retention.js';
import { readWorkflow } from './def-versions.js';

/** What rerunStep answers when it did not continue the run: engine-ops.ts, where rerunStep's body moved. */
export type { RerunDenied } from './engine-ops.js';
export { computeReadySteps, runOutcome } from './engine-readiness.js';

// StartRunOpts and StartRunResult live in engine-types.ts (moved 2026-10-13, max-file-lines).
import type { StartRunOpts, StartRunResult } from './engine-types.js';
export type { StartRunOpts, StartRunResult } from './engine-types.js';

export class WorkflowEngine {
  private config: AimeatConfig;
  private storage: Storage;
  private webhookDispatcher?: WebhookDispatcher;
  private pushService?: PushService;
  private emailService?: EmailService;
  /** Per-run serialization, in this process and across processes (engine-lock.ts); `locks` is its in-process chain. */
  private lock: RunLock;
  get locks(): Map<string, Promise<void>> { return this.lock.locks; }
  private sweepTimer?: ReturnType<typeof setInterval>;
  private offStepAllowed?: () => void;

  constructor(config: AimeatConfig, storage: Storage) {
    this.config = config;
    this.storage = storage;
    this.lock = new RunLock(storage, config);
  }

  setWebhookDispatcher(d: WebhookDispatcher): void { this.webhookDispatcher = d; }
  setPushService(p: PushService): void { this.pushService = p; }
  setEmailService(e: EmailService): void { this.emailService = e; }

  /** Bundle the engine's services for the extracted step/notification helpers (engine-steps.ts). */
  private stepDeps(): StepDeps {
    return {
      storage: this.storage, config: this.config,
      webhookDispatcher: this.webhookDispatcher,
      pushService: this.pushService, emailService: this.emailService,
      // A sub-workflow step's child run (engine-child.ts); a start that failed is settled after this pass, as an ended child is.
      startChild: (o, r, s, b) => startChild({ ...this.stepDeps(), startRun: (ho, hn, w, opts) => this.startRun(ho, hn, w, opts),
        childEnded: p => { setImmediate(() => { this.onChildEnded(p).catch(err => logger.warn('workflow: a child that did not start was not settled', { error: String(err) })); }); } }, o, r, s, b),
      // Another pass of a run soon, outside this one (a fan-out's next children), and the tree's hold of new paid calls.
      again: (o, r) => this.later([{ holderGhii: o, workflowId: r.workflowId, runId: r.runId }]),
      admitPaid: (o, r, s) => admitPaid(this.costDeps(), o, r, s),
    };
  }

  /** A pass of each run soon, each under its own lock, outside the pass that asked (a child's first, a tree's waiters). */
  private later(runs: RootRef[]): void {
    for (const t of runs) {
      setImmediate(() => {
        this.withLock(t.runId, async () => { const r = await readRun(this.storage, t.holderGhii, t.workflowId, t.runId); if (r && (r.status === 'running' || r.status === 'waiting-step')) await this.tick(t.holderGhii, r); })
          .catch(err => logger.warn('workflow: a later pass failed', { runId: t.runId, error: String(err) }));
      });
    }
  }

  /** What a saved run asks of the engine (engine-child.ts afterPersist): tell a parent, cancel a child. */
  private readonly childHooks = { onChildEnded: (p: WorkflowRunParent) => this.onChildEnded(p), cancelRun: (o: string, w: string, r: string) => this.cancelRun(o, w, r) };

  /** What the loops need (engine-loops.ts): `flush` writes the run's log and event lines so far, before a loop changes the run. */
  private loopDeps(ownerGhii: string, run: WorkflowRun): LoopDeps {
    return { storage: this.storage, config: this.config, flush: async () => { journalRun(run.journaled, run); await appendRunLog(this.stepDeps(), ownerGhii, run); } };
  }

  private costDeps(): { storage: Storage; config: AimeatConfig } { return { storage: this.storage, config: this.config }; }

  /** Where a dispatched step's answer goes: onPushTerminal, with the branch of a fan-out step's answer. */
  private readonly onAnswer = (o: string, w: string, rid: string, s: string, ok: boolean, cost?: number, call?: number, write?: ResultWrite, info?: AnswerInfo, branch?: number): Promise<void> =>
    this.onPushTerminal(o, w, rid, s, ok, cost, call, write, info, branch);

  /** What a fan-out step's branches need (engine-fanout.ts): the step services, the run, its pinned signals and its check context. */
  private fanDeps(ownerGhii: string, run: WorkflowRun): FanDeps {
    return { ...this.stepDeps(), ownerGhii, run, resolved: this.resolvedMap(run), ctx: buildEvalCtx(this.storage, this.config, ownerGhii, run) };
  }

  /** Delegates to the extracted helper; kept as a method so callers (tick/onTaskTerminal/sweep) are unchanged. */
  private async onStepFail(ownerGhii: string, run: WorkflowRun, stepId: string, reason: WorkflowRunStep['state']): Promise<void> {
    return onStepFail(this.stepDeps(), ownerGhii, run, stepId, reason);
  }

  /** Start the watchdog (timeouts + due retries). Idempotent; the timer is unref'd. */
  async start(): Promise<void> {
    await this.resumeInflight();
    await sweepExpiredLogs(this.storage, { force: true }); // the run logs kept past their time go now (run-retention.ts)
    await startOrphans(this.triggerDeps()).catch(err => logger.error('workflow waiting events not started', { error: String(err) }));
    if (!this.sweepTimer) {
      onRowsAppendedEvent(this.rowsHandler);
      // A member allowed a step of a workspace workflow: its waiting runs go on now, not at the next sweep.
      this.offStepAllowed = onStepAllowed((where, id) => {
        void readTeamEntry(this.storage, this.config.nodeId, where.organism, where.ws, id)
          .then(entry => (entry ? this.kick(entry.holderGhii, entry.installedId) : undefined))
          .catch(err => logger.error('workflow: the pass after an allowed step failed', { error: String(err) }));
      });
      // One process runs the watchdog per minute (process-lease.ts claimSweepTick).
      this.sweepTimer = setInterval(claimedSweep(this.storage, this.config, 'workflow-watchdog', 60_000,
        () => { this.sweep().catch(err => logger.error('workflow sweep failed', { error: String(err) })); }), 60_000);
      this.sweepTimer.unref?.();
    }
  }

  stop(): void { if (this.sweepTimer) { clearInterval(this.sweepTimer); this.sweepTimer = undefined; offRowsAppendedEvent(this.rowsHandler); this.offStepAllowed?.(); } }

  /** Run a single run's mutation under its lock (serializes concurrent advances, engine-lock.ts). */
  private async withLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    return this.lock.run(runId, fn);
  }

  // ── start a run ──────────────────────────────────────────────────────────────
  async startRun(ownerGhii: string, ownerName: string, workflowId: string, opts: StartRunOpts): Promise<StartRunResult> {
    // A sub-workflow step's child runs the version its step is bound to, not the stored one (engine-child.ts).
    const pinned = opts.child ?? opts.pinned; // an AI function's workflow body runs its locked version (ai-functions/body-workflow.ts)
    const stored = pinned ? { def: pinned.def, version: pinned.version } : await readWorkflow(this.storage, ownerGhii, workflowId);
    if (!stored) return { error: [`workflow "${workflowId}" not found`] };
    const def = stored.def;

    // The principal starting the run answers for what its steps do, whoever saved the definition:
    // each step costs the word its own door costs (step-authority.ts). A check dispatches no step.
    if (opts.caller) {
      const missing = missingStepScopes(def, opts.caller, opts.mode === 'signals-only' ? 'signals-only' : 'full');
      if (missing.length > 0) {
        const refusal = stepScopeRefusal(missing);
        return { error: [refusal.message], denied: { needed: refusal.needed, message: refusal.message } };
      }
    } else if (opts.mode !== 'signals-only') {
      // Nobody at the screen: a trigger's run answers to whoever saved the workflow. Gone, or short of
      // a word the steps need, and it does not start; the owner is told once (trigger-authority.ts).
      const refused = await refuseTriggerStart({ storage: this.storage, config: this.config, logRun: (o, rr) => appendRunLog({ storage: this.storage, config: this.config }, o, rr) }, ownerGhii, def);
      if (refused) return { runId: refused.runId, skipped: true, refused: refused.reason };
    }

    // A sandbox run writes under a key prefix of the owner's own memory, and a workspace workflow
    // writes workspace records, which have no such prefix.
    if (def.scope && opts.mode === 'full-sandbox') {
      return { error: ['a workspace workflow has no sandbox run: its steps write the workspace\'s own records. Check it without running (mode signals-only), or run it for real'] };
    }
    const v = await validateWorkflow(this.storage, this.config, ownerName, def, def.scope);
    if (!v.ok || !v.resolved) return { error: v.errors };
    // A paid loop or fan-out with no cap does not start, whatever stored it (cost-guards.ts). A check spends nothing in a loop.
    const uncapped = opts.mode === 'signals-only' ? null : await refuseUncappedStart(this.costDeps(), ownerGhii, def, stored.version, v.resolved,
      !!opts.caller, (o, rr) => appendRunLog(this.costDeps(), o, rr));
    if (uncapped) return uncapped;

    // Overlap guard: ONE live run per workflow per owner, unless the definition says `parallel`. The
    // steps write to templated keys, and two runs of a definition whose keys carry nothing
    // run-specific would write over each other, so the default refuses the second start.
    //
    // THE REFUSAL IS SAID. Until 2026-09-09 this returned the in-flight run's id bare, and every door
    // took it for a run it had just started: the route logged "run started" with that id, the
    // scheduler recorded a write, and a caller could tell only by comparing ids with the last one.
    // A partner's support intake logged its second case as started and the case hung. `skipped:
    // true` with the running run's id is the same fact, stated. `parallel: true` is the author
    // saying the keys distinguish runs (a case reference in vars, the built-in {run}); the
    // validator refuses it beside `fresh`, which wipes the produced keys at start and would take the
    // other run's work with it. signals-only is read-only and never overlaps anything.
    if (opts.mode === 'full-live' && !def.parallel && !opts.eachEvent && !opts.child && !opts.fnChain) {
      const active = await readActiveRuns(this.storage, this.config.nodeId);
      const inFlight = active.find(a => a.workflowId === workflowId && a.ownerGhii === ownerGhii);
      if (inFlight) {
        // `coalesce`: a trigger's event waits for the live run to end and starts one more run then.
        if (opts.event && coalesces(def.trigger)) await holdForLater(this.triggerDeps(), ownerGhii, workflowId, opts.event);
        logger.info(`workflow "${workflowId}": a run is already in flight (${inFlight.runId}); skipping this start`);
        return { runId: inFlight.runId, skipped: true };
      }
    }

    const runId = randomUUID();
    const vars = { ...eventVars(opts.event), ...this.resolveVars(def, opts.vars, runId) }; // a declared variable of the same name wins
    // The finished keys, now that the variables are fixed for the whole run: no step writes, or sends
    // out, a key the node trusts (store.ts reservedStepKeys; save judged only what the templates spell).
    const reserved = reservedStepKeys(def.steps, v.resolved, vars, opts.mode === 'full-sandbox' ? `wf-test.${runId}.` : '');
    if (reserved.length > 0) return { error: reservedStepKeyErrors(reserved) };
    // Each loop starts in round 1; a for loop's count variable is read now (engine-loops.ts).
    const loops = opts.mode === 'signals-only' ? {} : initLoops(def, vars);
    if (loops.error) return { error: [loops.error] };
    const now = new Date().toISOString();
    const steps: Record<string, WorkflowRunStep> = {};
    for (const s of def.steps) steps[s.id] = { state: 'pending', attempt: 0, reads: [], writes: [] };
    // Under a cost cap, each ai step starts with the most it cost in recent runs as its estimate.
    // In a paid loop or fan-out only a past run on the model the step asks for counts (cost-estimate.ts repeatedStepModels).
    if (opts.mode !== 'signals-only' && capUsd(def) !== null) pinCostEstimates(def, steps, await listRuns(this.storage, ownerGhii, workflowId), await repeatedStepModels(this.costDeps(), ownerGhii, def));

    const run: WorkflowRun = {
      runId, workflowId, defSnapshot: def, defVersion: stored.version, resolved: v.resolved, vars,
      mode: opts.mode, keyPrefix: opts.mode === 'full-sandbox' ? `wf-test.${runId}.` : '',
      status: 'running', steps, startedAt: now, aiCaller: await aiCallerForStart(this.storage, def, opts.caller),
      // Asked again before every dispatch (dispatch-authority.ts): the starter, or the trigger's saver.
      principal: runPrincipalAtStart(def, opts.caller, ownerGhii),
      ...(def.scope && opts.startedBy ? { startedBy: opts.startedBy } : {}),
      ...(loops.loops ? { loops: loops.loops } : {}), ...(opts.child ? { parent: opts.child.parent } : {}), ...(opts.fnChain ? { fnChain: opts.fnChain } : {}),
    };

    if (opts.mode === 'signals-only') {
      await this.runSignalsOnly(ownerGhii, run);
    } else {
      // Under the run lock from the first save on. The watchdog finds the run as soon as it is saved,
      // and an ecosystem action step's async reply (onPushTerminal) can come at any time; both take
      // this lock, so neither advances the run before this first tick has saved its 'dispatched' state.
      await this.withLock(runId, async () => {
        await this.persist(ownerGhii, run);
        // It runs again: a refusal still open for it is over, and the next one is told anew.
        await clearRefusal(this.storage, this.config.nodeId, ownerGhii, workflowId);
        // fresh mode: wipe the workflow's prior-run output ONCE, before any step dispatches, so an
        // idempotent skip-existing crew regenerates it (parallel shared-namespace steps can't clobber).
        if (run.defSnapshot.fresh) await clearRunOutputs(this.stepDeps(), ownerGhii, run);
        // A child's first pass is its own, after its parent's: a parent's pass starts children, it never runs them (L5).
        if (opts.child) this.later([{ holderGhii: ownerGhii, workflowId, runId }]); else await this.tick(ownerGhii, run);
      });
    }
    return { runId, skipped: false };
  }

  /** The pinned per-step resolved signals (from start time) as a lookup. No mid-run re-resolution. */
  private resolvedMap(run: WorkflowRun): Map<string, ResolvedStep> {
    return new Map((run.resolved ?? []).map(r => [r.stepId, r as ResolvedStep]));
  }

  /** signals-only: evaluate every step's input + output against existing memory; no dispatch. */
  private async runSignalsOnly(ownerGhii: string, run: WorkflowRun): Promise<void> {
    await evalRunSignals(this.storage, this.config, ownerGhii, run, this.resolvedMap(run));
    await this.persist(ownerGhii, run);
    emitChange('workflows');
  }

  // ── the advance loop (full-live) ──────────────────────────────────────────────
  private async tick(ownerGhii: string, run: WorkflowRun): Promise<void> {
    const resolved = this.resolvedMap(run);
    const now = new Date().toISOString();
    const ctx = buildEvalCtx(this.storage, this.config, ownerGhii, run);
    run.treeCost = await treeCostOf(this.storage, ownerGhii, run); // a tree of sub-workflows: the root's cap covers it (run-cost.ts)
    let dispatchedAny = false;
    let mutated = false;
    let stopped = false;
    // The run's principal is asked again before each dispatch, resolved once for this tick.
    const gate = dispatchGate(this.storage, run, ownerGhii);
    let refused = false;
    let paused = false;
    // ai steps waiting for room under the cost cap: no model call answers inside one tick, so they
    // wait for the rest of it, and their signals are not asked again in a later pass.
    const waiting = new Set<string>();

    // Fixpoint: a step reaching a TERMINAL state this tick (green via skip-done, or input-red) can
    // unblock its dependents, so keep re-computing ready steps until only dispatched (non-terminal)
    // steps remain. Each step is processed at most once (once non-pending it leaves computeReadySteps),
    // so this terminates in ≤ N passes.
    for (;;) {
      // The rest of a branch that was not taken goes with it, before anything is asked of it.
      if (pruneNotTaken(run, now)) mutated = true;
      // A loop whose block ended decides first: another round, the limit question, or on (engine-loops.ts).
      if (await advanceLoops(this.loopDeps(ownerGhii, run), ownerGhii, run, ctx, now)) mutated = true;
      // The run's log filled up while the loop wrote it, and the run stopped (run-log.ts): nothing more starts.
      if (run.status === 'stopped') { stopped = true; mutated = true; break; }
      // A join over predecessors that holds cancels its rest (rest: cancel), one that cannot hold fails (engine-join.ts).
      const joins = settleJoins(run, now);
      if (joins.changed) mutated = true;
      for (const id of joins.failed) await this.onStepFail(ownerGhii, run, id, 'input-red');
      const ready = computeReadySteps(run.defSnapshot, run.steps, now);
      if (ready.length === 0) break;
      let advancedTerminal = false;
      for (const step of ready) {
        // A judge call that did not fit the cap stopped the run, or put a step on hold: no verdict is applied (cost-guards.ts judgeHeld).
        if (waiting.has(step.id) || judgeHeld(run, undefined)) continue;
        const r = resolved.get(step.id);
        const rs = run.steps[step.id];
        const reads = new Set<string>();
        // `when` comes first: a step whose condition does not hold is not part of this run, so its
        // input is not asked for and nobody is told of a failure.
        if (r?.when) {
          const taken = await evalSignal(r.when, ctx, reads);
          if (judgeHeld(run, rs)) { mutated = true; continue; }
          if (!taken.ok) {
            rs.state = 'not-taken'; rs.whenObserved = taken.observed; rs.reads = [...reads]; rs.endedAt = now;
            advancedTerminal = true; mutated = true;
            continue;
          }
        }
        const input = await evalSignal(r?.required_to_function, ctx, reads);
        if (judgeHeld(run, rs)) { mutated = true; continue; }
        rs.reads = [...reads];
        if (!input.ok) {
          rs.state = 'input-red'; rs.inputObserved = input.observed; rs.endedAt = now;
          setFailure(rs, checkFailure('INPUT_MISSING', 'The step\'s input check did not hold, so the step did not start', input.observed), now);
          failDownstream(run, step.id);
          await this.onStepFail(ownerGhii, run, step.id, 'input-red');
          advancedTerminal = true; mutated = true;
          continue;
        }
        // skip-if-done (opt-in): if the deliverable is already present, mark the step green WITHOUT
        // dispatching the crew — a re-run then continues from the not-yet-done steps instead of
        // redoing completed work. (fresh cleared outputs at run start, so it never skips there.)
        if (run.defSnapshot.skip_done && !step.for_each) {
          const outReads = new Set<string>(rs.reads);
          const output = await evalSignal(r?.success_signal, ctx, outReads);
          if (judgeHeld(run, rs)) { mutated = true; continue; }
          rs.reads = [...outReads];
          if (output.ok) {
            rs.state = 'green'; rs.startedAt = rs.startedAt ?? now; rs.endedAt = now;
            rs.outputObserved = output.observed;
            recordProgress(rs, output.observed);
            if (r?.deliverableKey) rs.writes = [...new Set([...rs.writes, template(r.deliverableKey, run.vars)])];
            advancedTerminal = true; mutated = true;
            continue;
          }
        }
        // A workspace workflow's step is done by the member it names: asked before every dispatch,
        // so a withdrawn consent or a member who left holds from this step on (team-doer.ts).
        const held = await holdForDoer({ storage: this.storage, config: this.config }, run, step, now);
        if (held) {
          if (held.first) { mutated = true; await tellWaitingDoer({ storage: this.storage, config: this.config }, ownerGhii, run, step, held); }
          continue;
        }
        // human-input: ask the owner and PARK — no dispatch, no task. Advances via onHumanAnswer
        // (the answer route) or the sweep's on_timeout policy. Non-terminal, so the run stays open.
        if (step.action?.kind === 'human-input') {
          rs.human = await askHumanInput(this.stepDeps(), ownerGhii, run, step, step.action);
          rs.state = 'waiting-human'; rs.startedAt = now; rs.notBefore = undefined;
          mutated = true;
          continue;
        }
        // A fan-out step reads its list now: an empty list skips it, a bad or too long one fails it (engine-fanout.ts).
        const fan = step.for_each ? await prepareBranches(run, step, r, ctx, now) : 'go';
        if (fan === 'failed') { failDownstream(run, step.id); await this.onStepFail(ownerGhii, run, step.id, 'input-red'); }
        if (fan !== 'go') { advancedTerminal = true; mutated = true; continue; }
        // An ai step spends the owner's AI. Under maxCostUsd it starts only when what it is expected to
        // cost fits beside what the run has spent and what its open model calls hold; otherwise it
        // stays pending, and after the pass the run stops if no call is open (run-cost.ts).
        if (spendsAi(step) && await admitPaid(this.costDeps(), ownerGhii, run, step)) { waiting.add(step.id); continue; } // bound, own cap, tree (call-bound.ts)
        // A deactivated account's run dispatches nothing and stays as it is (dispatch-authority.ts waits).
        if (await gate.waits()) { paused = true; break; }
        // Gone, or short of a word this step costs, and the step is not dispatched: the run ends refused.
        if (await gate.refuses(step, now)) { refused = true; mutated = true; break; }
        // dispatch (fresh-mode output clearing happens ONCE at run start — see clearRunOutputs)
        const taskIds = step.for_each ? await dispatchBranches(this.stepDeps(), ownerGhii, run, step, r, this.onAnswer) : await dispatchStep(this.stepDeps(), ownerGhii, run, step, r, this.onAnswer);
        rs.state = 'dispatched'; rs.taskIds = taskIds; rs.startedAt = now; rs.notBefore = undefined;
        dispatchedAny = true; mutated = true;
        // Heads-up if we just dispatched to an offline agent (the sweep fails it after the grace).
        await maybeAlertAgentOffline(this.stepDeps(), ownerGhii, run, step);
      }
      // Only dispatched (non-terminal) steps remained this pass ⇒ nothing new can be unblocked now.
      if (refused || paused || !advancedTerminal) break;
    }
    if (run.status === 'stopped') stopped = true; // a judge call that did not fit stopped it (cost-guards.ts admitJudgeCall)
    // A fan-out ai step under the cost cap starts more branches as its calls give room back (engine-fanout.ts).
    if (!refused && !paused && !stopped) {
      const more = await dispatchWaitingBranches(this.stepDeps(), ownerGhii, run, resolved, this.onAnswer, async s => {
        if (await gate.waits()) { paused = true; return false; }
        if (await gate.refuses(s, now)) { refused = true; mutated = true; return false; }
        return true;
      });
      for (const id of more.waiting) waiting.add(id);
      if (more.dispatched) { dispatchedAny = true; mutated = true; }
    }
    // ai steps left waiting with no model call open get no room back: the run stops at its cap, or, with a
    // paid loop or fan-out, pauses and asks its holder to raise the cap or stop (cost-guards.ts).
    // 80 % of the cap spent: the holder is told once per run, before a stop at the cap ends the run (cost-guards.ts).
    if (await watchCost(this.costDeps(), ownerGhii, run)) mutated = true;
    const capped = refused || stopped ? null : await atCostCap(this.costDeps(), ownerGhii, run, [...waiting], now);
    if (capped) { mutated = true; if (capped === 'stopped') stopped = true; }

    // A run stopped at its cost cap, or refused before a dispatch, already carries its status, end
    // and reason (run-cost.ts, dispatch-authority.ts).
    const outcome = refused ? 'refused' : stopped ? 'stopped' : runOutcome(run.steps);
    if (outcome === 'done' || outcome === 'partial') {
      run.status = outcome; run.endedAt = new Date().toISOString();
    } else if (outcome === 'running') {
      // A model call still open keeps the run waiting too: its answer can give a waiting step room.
      run.status = aiCallOpen(run) || Object.values(run.steps).some(s => s.state === 'dispatched' || s.state === 'waiting-human' || s.state === 'waiting-doer') ? 'waiting-step' : 'running';
    }
    await this.persist(ownerGhii, run);
    await gate.tell({ storage: this.storage, config: this.config }, ownerGhii);
    if (mutated || dispatchedAny || outcome !== 'running') emitChange('workflows');
  }

  // ── task terminal → advance ────────────────────────────────────────────────────
  async onTaskTerminal(task: AgentTaskRecord, _outcome: 'done' | 'failed' | 'declined'): Promise<void> {
    const scope = task.scope?.find(s => s.name === 'workflow-run');
    if (!scope?.value) return;
    const [workflowId, runId] = scope.value.split('/');
    const stepId = scope.description;
    if (!workflowId || !runId || !stepId) return;
    // A workspace workflow's task belongs to the member who does the step, and the run is held by
    // the member who published. The task's own scope names the holder; the run then has to list
    // this task on this step, so a scope written by anything but the engine finds nothing.
    const ownerGhii = task.scope?.find(s => s.name === 'workflow-holder')?.value || task.ownerGaii;

    await this.withLock(runId, async () => {
      const run = await readRun(this.storage, ownerGhii, workflowId, runId);
      if (!run) return;
      const rs = run.steps[stepId];
      const stepDef = run.defSnapshot.steps.find(s => s.id === stepId);
      // Only a task the engine dispatched for the attempt that runs now decides the step, and only an
      // agent step. Every retry replaces taskIds, so they are the tasks of the current attempt.
      if (!rs || rs.state !== 'dispatched' || !stepDef || !isAgentStep(stepDef) || !(rs.taskIds ?? []).includes(task.id)) return;
      // A fan-out step: the task's branch is judged when its tasks have ended, then the step's join (engine-fanout.ts).
      if (rs.branches) { if (await branchTaskEnded(this.fanDeps(ownerGhii, run), stepId, task)) await this.tick(ownerGhii, run); return; }

      // Wait until every task of this step is terminal (a step may fan out to several agents).
      const tasks: AgentTaskRecord[] = [];
      for (const tid of rs.taskIds ?? []) {
        const t = await this.storage.getAgentTask(tid);
        if (t && !isTerminalTaskStatus(t.status)) return; // still in flight
        if (t) tasks.push(t);
      }
      // The model the agent reported, and the workspace rule that may require it (agent-step-report.ts).
      const required = await agentStepReport({ storage: this.storage, config: this.config }, run, rs, tasks);

      // Use the signals PINNED at start time (not current offers) — a mid-run offer edit/delete must
      // not silently turn this output check into a false pass.
      const r = this.resolvedMap(run).get(stepId);
      const ctx = buildEvalCtx(this.storage, this.config, ownerGhii, run);
      const reads = new Set<string>(rs.reads);
      const output = await evalSignal(r?.success_signal, ctx, reads);
      if (judgeHeld(run, rs)) { await this.tick(ownerGhii, run); return; } // the judge did not fit the cap: no verdict
      const now = new Date().toISOString();
      rs.outputObserved = output.observed;
      rs.reads = [...reads];
      recordProgress(rs, output.observed);
      if (r?.deliverableKey) rs.writes = [...new Set([...rs.writes, template(r.deliverableKey, run.vars)])];

      if (output.ok && !required) {
        // Reality check wins: if the leaves are present, the step is green even when the crew task
        // reported `failed` — a slow/partial crew that ultimately filled the keys still produced.
        rs.state = 'green'; rs.endedAt = now;
      } else if (stepDef.retry && rs.attempt < stepDef.retry.max) {
        // Deterministic retry with backoff: back to pending, gated by notBefore; the sweep re-ticks.
        // Idempotent crew stages make the re-dispatch a gap-fill (only absent keys get written).
        // Why this attempt failed goes with the next one (step-outcome.ts feedbackScope).
        setFailure(rs, (output.ok && required) || agentTaskFailure(tasks, output.observed), now);
        rs.attempt += 1; rs.state = 'pending'; rs.taskIds = undefined;
        rs.notBefore = new Date(Date.now() + stepDef.retry.backoff_min * 60_000).toISOString();
      } else {
        rs.state = 'output-red'; rs.endedAt = now; setFailure(rs, (output.ok && required) || agentTaskFailure(tasks, output.observed), now);
        failDownstream(run, stepId);
        await this.onStepFail(ownerGhii, run, stepId, 'output-red');
      }

      await this.tick(ownerGhii, run);
    });
  }

  /** One watchdog pass over the in-flight runs of one workflow, now: a step that waited for its doer starts. */
  async kick(ownerGhii: string, workflowId: string): Promise<void> {
    for (const e of await readActiveRuns(this.storage, this.config.nodeId)) {
      if (e.ownerGhii !== ownerGhii || e.workflowId !== workflowId) continue;
      const run = await readRun(this.storage, ownerGhii, workflowId, e.runId);
      if (run) await this.sweepRun(ownerGhii, run);
    }
  }

  // ── watchdog: timeouts + due retries ─────────────────────────────────────────────
  async sweep(): Promise<void> {
    for (const e of await readActiveRuns(this.storage, this.config.nodeId)) {
      const run = await readRun(this.storage, e.ownerGhii, e.workflowId, e.runId);
      if (!run) { continue; }
      await this.sweepRun(e.ownerGhii, run);
    }
    await sweepExpiredLogs(this.storage); // at most hourly: kept run logs whose time is up (run-retention.ts)
  }

  private async sweepRun(ownerGhii: string, run: WorkflowRun): Promise<void> {
    await this.withLock(run.runId, async () => {
      const r = await readRun(this.storage, ownerGhii, run.workflowId, run.runId);
      if (!r) return;
      if (r.status !== 'running' && r.status !== 'waiting-step') return;
      // The pass over the steps (a question's timeout, a late output, an offline agent, a stalled step)
      // is engine-sweep.ts sweepSteps, moved there unchanged (max-file-lines).
      const changed = await sweepSteps(this.stepDeps(), ownerGhii, r, this.resolvedMap(r), buildEvalCtx(this.storage, this.config, ownerGhii, r));
      // re-tick (fires any now-due pending retries + dispatches steps un-blocked by a recovery),
      // using the run's pinned resolved signals.
      if (changed) await this.persist(ownerGhii, r);
      await this.tick(ownerGhii, r);
    });
  }

  // ── event triggers (Phase 8) ──────────────────────────────────────────────────
  // The fan-out lives in engine-triggers.ts (a pure move, 2026-09-09); these three stay as the
  // methods the write/order sites call. startRun, guard included, is what a hit runs through.
  private triggerDeps(): TriggerDeps {
    return {
      storage: this.storage, config: this.config,
      startRun: (o, n, w, opts) => this.startRun(o, n, w, opts),
      // Handed over rather than imported there: lifecycle.ts reaches the scheduler, which reaches
      // this engine, and a second import path into that circle is what check:deps refuses.
      readEventTriggers, readEcosystemEventTriggers, readActiveRuns,
    };
  }

  /** The bus is one per process: answer for this node's row spaces only, as this node. */
  private readonly rowsHandler = (evt: RowsAppendedEvent): void => {
    if (evt.nodeId !== this.config.nodeId || isRemoteEvent(evt)) return;
    runAsNode(this.config.nodeId, () => { void fireWorkspaceRows(this.triggerDeps(), evt).catch(err => logger.error('workspace.rows trigger failed', { error: String(err) })); });
  };

  async onMemoryWrite(ownerGhii: string, key: string): Promise<void> {
    return fireMemoryWrite(this.triggerDeps(), ownerGhii, key);
  }

  async onOfferOrdered(ownerGhii: string, offerId: string): Promise<void> {
    return fireOfferOrdered(this.triggerDeps(), ownerGhii, offerId);
  }

  async onEcosystemEvent(app: string, on: string, version: number, ownerGhii: string, data: Record<string, unknown>): Promise<void> {
    return fireEcosystemEvent(this.triggerDeps(), app, on, version, ownerGhii, data);
  }

  /** Continue a `partial` run from the step that failed (engine-ops.ts rerunRunStep, moved there unchanged). */
  async rerunStep(ownerGhii: string, workflowId: string, runId: string, stepId: string, caller: WorkflowCaller, by: string): Promise<RerunReset | RerunDenied> {
    return rerunRunStep(this.opsDeps(), ownerGhii, workflowId, runId, stepId, caller, by);
  }

  /** Cancel an in-flight run (engine-ops.ts cancelOneRun); its open sub-workflow runs are cancelled with it (persist). */
  async cancelRun(ownerGhii: string, workflowId: string, runId: string): Promise<boolean> {
    return cancelOneRun(this.opsDeps(), ownerGhii, workflowId, runId);
  }

  private opsDeps(): RunOpsDeps {
    return { storage: this.storage, config: this.config, withLock: (id, fn) => this.withLock(id, fn), persist: (o, r) => this.persist(o, r), tick: (o, r) => this.tick(o, r), readActiveRuns };
  }

  /** Cancel every live run of one workflow of this holder, and so the runs they started (store.ts deleteWorkflow with its runs). */
  async cancelOpenRuns(ownerGhii: string, workflowId: string): Promise<void> {
    for (const e of await readActiveRuns(this.storage, this.config.nodeId)) if (e.ownerGhii === ownerGhii && e.workflowId === workflowId) await this.cancelRun(ownerGhii, workflowId, e.runId);
  }

  /** A child run of a sub-workflow step ended (engine-child.ts afterPersist): its parent settles it and goes on. */
  async onChildEnded(p: WorkflowRunParent): Promise<void> {
    await this.withLock(p.runId, async () => {
      const run = await readRun(this.storage, p.holderGhii, p.workflowId, p.runId);
      if (run && await settleChildren(this.fanDeps(p.holderGhii, run))) await this.tick(p.holderGhii, run);
    });
  }

  /**
   * On boot, re-sync in-flight runs. The model calls an ai step had open ended with the process, so
   * nothing will answer them: their marks, and what they held of the cost cap, go first (run-cost.ts
   * clearOpenCalls); the watchdog ends such a step by its output or its timeout. Then: a step's task
   * may have reached done/failed during the restart gap (after the HTTP response, before the
   * fire-and-forget onTaskTerminal ran), leaving the step stuck `dispatched`. Re-check each
   * dispatched step's tasks and advance any that already finished — otherwise the watchdog would
   * wrongly TIME OUT a step whose task actually succeeded. Remaining in-flight runs are then carried
   * by live task events + the watchdog. The body is engine-resume.ts resumeRuns (moved 2026-10-20).
   */
  async resumeInflight(): Promise<void> {
    return resumeRuns({
      storage: this.storage, nodeId: this.config.nodeId, readActiveRuns, withLock: (id, fn) => this.withLock(id, fn),
      persist: (o, r) => this.persist(o, r), onTaskTerminal: (t, s) => this.onTaskTerminal(t, s),
      // The open calls ended with the stopped process only when no other process runs: another one's are live.
      othersAlive: () => otherProcessAlive(this.storage, this.config),
      settleChildren: (o, w, id) => this.withLock(id, async () => { const r = await readRun(this.storage, o, w, id); if (r && await settleChildren(this.fanDeps(o, r))) await this.tick(o, r); }),
    });
  }

  // ── helpers ──────────────────────────────────────────────────────────────────────

  /** Public since 2026-08-30: preflight.ts resolves the same vars a run would, without starting one. */
  resolveVars(def: WorkflowDef, overrides: Record<string, string> | undefined, runId: string): Record<string, string> {
    return resolveRunVars(def, overrides, runId);
  }

  // evalSignal and recordProgress live in engine-observe.ts, skipSubtree and failDownstream in
  // engine-readiness.ts: moved unchanged on 2026-09-25 (max-file-lines).

  /**
   * The non-task completion path for ecosystem action steps — the parallel of onTaskTerminal that
   * reuses the same lock + success_signal evaluation + partial-fail + tick. `ok` is whether the
   * push-ack / capability-response succeeded; a step is green iff ok AND its success_signal (if any)
   * passes. `costUsd` is what the step's own model calls cost (an ai step), kept on the step for the
   * run's cost cap, and `call` is the attempt the answer was dispatched for: what an ai step's model
   * call held of the cap goes now, with its answer. An answer of an EARLIER attempt, while the step
   * runs again after a retry, turns the step green when it succeeded and its output is there, and
   * otherwise leaves the step to the current attempt: it never uses up a retry or turns it red.
   * `write` is the write the answer makes. The engine makes it only while the step waits for an
   * answer, before it asks about the output, and a write that fails fails the answer. Once the step
   * has ended, an answer settles its cost and hold and writes nothing. When the engine itself fails
   * while it takes the answer in, the answer's cost and the release of its hold are still saved.
   */
  async onPushTerminal(ownerGhii: string, workflowId: string, runId: string, stepId: string, ok: boolean, costUsd?: number, call?: number, write?: ResultWrite, info?: AnswerInfo, branch?: number): Promise<void> {
    await this.withLock(runId, async () => {
      try {
        const run = await readRun(this.storage, ownerGhii, workflowId, runId);
        if (!run) return;
        const rs = run.steps[stepId];
        if (!rs) return;
        // What the call cost is kept whatever became of the step while it ran (a cancel, a timeout, a
        // retry, the watchdog finding its output first): the owner paid for it, and the cap and the next
        // run's estimate count it. Only now does the hold it carried go (run-cost.ts aiCallAnswered).
        const answered = aiCallAnswered(rs, call, costUsd, branch);
        this.later(await treeAnswered(this.storage, ownerGhii, run, stepId, call, branch, costUsd)); // the tree's hold back; who waited goes on
        // A fan-out step's branch answered: its own write, its own check, then the step's join (engine-fanout.ts).
        if (branch !== undefined) {
          const moved = await branchAnswered(this.fanDeps(ownerGhii, run), stepId, branch, { ok, call, write, info }, `workflow ${workflowId} run ${runId}: step "${stepId}"`);
          if ((moved || answered) && (run.status === 'running' || run.status === 'waiting-step')) await this.tick(ownerGhii, run);
          else if (moved || answered) await this.persist(ownerGhii, run);
          return;
        }
        // The step was given a retry after this answer's attempt started, and the current attempt runs.
        const earlier = call !== undefined && call !== callIdOf(rs);
        // A call made before the step was reset (a loop's earlier round, a rerun): its cost counts, nothing else.
        const stale = staleCall(rs, call);
        // The step waits for an answer, so the engine makes this answer's write now, under the run's lock.
        // A write that fails keeps its reason for the step (step-outcome.ts), its code included.
        const unwritten = ok && rs.state === 'dispatched' && !stale ? await writeResultFailure(write, `workflow ${workflowId} run ${runId}: step "${stepId}"`) : null;
        if (unwritten) ok = false;
        if (rs.state !== 'dispatched' || stale || (earlier && !ok)) {
          // Not awaiting this answer. A live run may now have room for an ai step that waited.
          const live = run.status === 'running' || run.status === 'waiting-step';
          if (answered && live) await this.tick(ownerGhii, run);
          else if (answered) await this.persist(ownerGhii, run);
          return;
        }
        const r = this.resolvedMap(run).get(stepId);
        const ctx = buildEvalCtx(this.storage, this.config, ownerGhii, run);
        const reads = new Set<string>(rs.reads);
        const output = await evalSignal(r?.success_signal, ctx, reads);
        if (judgeHeld(run, rs)) { await this.tick(ownerGhii, run); return; } // the judge did not fit the cap: no verdict
        const now = new Date().toISOString();
        rs.outputObserved = output.observed;
        rs.reads = [...reads];
        recordProgress(rs, output.observed);
        noteAnswer(rs, info);
        // Why this attempt failed: the work's own error, the write's refusal, or the output check.
        const why = unwritten ?? (ok ? checkFailure('OUTPUT_MISSING', 'The step\'s work ended and its output check did not hold', output.observed)
          : info?.failure ?? { code: 'STEP_FAILED', message: 'The step\'s work did not succeed.' });

        const stepDef = run.defSnapshot.steps.find(s => s.id === stepId)!;
        if (ok && output.ok) {
          rs.state = 'green'; rs.endedAt = now;
        } else if (earlier) {
          // An earlier attempt succeeded, and its output is not there: the current attempt decides.
        } else if (stepDef.retry && rs.attempt < stepDef.retry.max) {
          setFailure(rs, why, now);
          rs.attempt += 1; rs.state = 'pending'; rs.taskIds = undefined;
          rs.notBefore = new Date(Date.now() + stepDef.retry.backoff_min * 60_000).toISOString();
        } else {
          rs.state = 'output-red'; rs.endedAt = now; setFailure(rs, why, now);
          failDownstream(run, stepId);
          await this.onStepFail(ownerGhii, run, stepId, 'output-red');
        }
        await this.tick(ownerGhii, run);
      } catch (err) {
        // An error inside the engine: the answer's cost and the release of its hold are saved on their
        // own, from the run as last saved (engine-answer.ts settleAnswer). The error goes on to the caller.
        await settleAnswer({
          read: () => readRun(this.storage, ownerGhii, workflowId, runId),
          save: saved => this.persist(ownerGhii, saved),
        }, `workflow ${workflowId} run ${runId}: step "${stepId}"`, stepId, costUsd, call, branch);
        throw err;
      }
    });
  }

  /**
   * The human completion path for human-input steps — the parallel of onTaskTerminal/onPushTerminal,
   * called from the answer route (or an MCP relay). Validates the picks against the question PINNED
   * at ask time, applies the answer (memory write + green — engine-human.ts), and ticks the run
   * forward. Approve/decline branching happens downstream via deterministic json_field gates on the
   * answer key — ANY valid answer greens the human step itself.
   */
  async onHumanAnswer(
    ownerGhii: string, workflowId: string, runId: string, stepId: string,
    answer: { picks: string[]; other?: string; by: string; byIsHuman?: boolean; owner?: string; scopes?: readonly string[] },
  ): Promise<{ ok: true } | { ok: false; code: 'NOT_FOUND' | 'NOT_WAITING' | 'BAD_ANSWER' | 'NOT_ASKED'; error: string }> {
    return this.withLock(runId, async () => {
      const run = await readRun(this.storage, ownerGhii, workflowId, runId);
      if (!run) return { ok: false as const, code: 'NOT_FOUND' as const, error: `run "${runId}" not found` };
      const rs = Object.hasOwn(run.steps, stepId) ? run.steps[stepId] : undefined;
      if (!rs || rs.state !== 'waiting-human' || !rs.human) {
        return { ok: false as const, code: 'NOT_WAITING' as const, error: `step "${stepId}" is not waiting for human input` };
      }
      // A workspace workflow's question is answered by a member it was put to, and by nobody else:
      // every member reads the run, so reaching it says nothing about who was asked.
      const scope = run.defSnapshot.scope;
      if (scope && !(await mayAnswer(this.storage, scope, rs.human, answer.owner ?? ''))) {
        return { ok: false as const, code: 'NOT_ASKED' as const, error: `this question is put to ${(rs.human.to ?? []).join(', ') || 'nobody'}, and only they answer it` };
      }
      const bad = validateHumanAnswer(rs.human.question, answer);
      if (bad) return { ok: false as const, code: 'BAD_ANSWER' as const, error: bad };
      // A loop's limit question: accept, more rounds, or stop (engine-loops.ts). A stopped run is saved as it is.
      if (rs.human.loop) {
        const r = await answerLoopLimit(this.loopDeps(ownerGhii, run), run, stepId, answer);
        if (!r.ok) return r;
        if (r.stopped) { await this.persist(ownerGhii, run); emitChange('workflows'); } else await this.tick(ownerGhii, run);
        return { ok: true as const };
      }
      // The run waits at its cost cap: raise this run's cap, or stop (cost-guards.ts).
      if (rs.human.cost) {
        const r = answerCostCap(run, stepId, answer);
        if (!r.ok) return r;
        if (r.stopped) { await this.persist(ownerGhii, run); emitChange('workflows'); } else { await tellRaised(this.costDeps(), ownerGhii, run); await this.tick(ownerGhii, run); }
        return { ok: true as const };
      }
      await applyHumanAnswer(this.storage, this.config, ownerGhii, run, stepId, {
        picks: answer.picks, pick: answer.picks[0] ?? '', other: answer.other,
        by: answer.by, byIsHuman: answer.byIsHuman,
        ...(scope && answer.owner ? { owner: answer.owner, scopes: answer.scopes ?? [] } : {}),
      });
      if (run.steps[stepId]?.state === 'output-red') await this.onStepFail(ownerGhii, run, stepId, 'output-red');
      await this.tick(ownerGhii, run);
      logger.info(`workflow ${workflowId} run ${runId}: step "${stepId}" answered by ${answer.by}`);
      return { ok: true as const };
    });
  }

  private async persist(ownerGhii: string, run: WorkflowRun): Promise<void> {
    // Terminal-run finish notification (owner opt-in) — mutates run.notifiedFinish so it's persisted
    // below and fires exactly once across every terminal path (tick / cancelRun / sweep).
    await onRunFinished(this.stepDeps(), ownerGhii, run);
    // A workspace workflow's run: what changed since the last save becomes event lines (team-run.ts).
    journalRun(run.journaled, run);
    const orphans = orphanChildren(run); // child runs nothing waits for any more: marked now, cancelled after the save (engine-child.ts)
    // Every run's log: what changed since the last save becomes hash-chained events (run-log.ts); never throws.
    await appendRunLog({ storage: this.storage, config: this.config }, ownerGhii, run);
    // Where the run is: its row in the run table, or the memory key of a run not moved yet (run-store.ts).
    await saveRun(this.storage, ownerGhii, run);
    await reconcileActiveRun(this.storage, this.config.nodeId, ownerGhii, run);
    // ...and its row in the workspace is replaced, which is what the members read.
    await mirrorRunRow({ storage: this.storage, config: this.config }, ownerGhii, run);
    // A run or a check that just ended: the workflow's old runs fold into summary lines, a few at a
    // time (run-retention.ts). Best effort: a failed fold is logged and the next ended run folds again.
    if (run.status !== 'running' && run.status !== 'waiting-step') {
      void foldRuns(this.storage, ownerGhii, run.workflowId, { auto: true })
        .catch((e: unknown) => logger.warn(`workflow ${run.workflowId}: folding old runs failed: ${e instanceof Error ? e.message : String(e)}`));
    }
    // A live run that just ended: what waited for it (`coalesce`) starts one more run.
    if (run.mode === 'full-live' && run.status !== 'running' && run.status !== 'waiting-step') startWaiting(this.triggerDeps(), ownerGhii, run.workflowId);
    afterPersist(this.childHooks, run, orphans); // an ended child tells its parent; the orphans are cancelled (engine-child.ts)
  }
}
