/**
 * @file src/services/workflow/internal/engine-pass.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One pass of the engine over one run, under the run's lock: which steps are ready, their checks, their
 *   dispatch, the run's outcome, and the one save at the end. The body of engine.ts tick, moved here on
 *   2026-12-23 (max-file-lines) and changed in the four ways below.
 *
 *   THE WORK STARTS AFTER THE SAVE. A model call, a function call, an extension action, a package publish and a call
 *   of a connected app start only when the run is saved with the step dispatched and its call open. They started
 *   inside the pass, before the save, so an error later in the pass, or a crash, left the step pending with nothing
 *   on record of a call that was paid: it was dispatched and paid again, and no cap counted it. An agent's task and
 *   a child run are created before the save, because the save keeps their ids; a child run has one id per attempt
 *   (engine-child.ts), so a second try goes on with the first one.
 *
 *   AN ERROR IN THE PASS (a storage error, mostly) does not undo what the pass has done: the run is saved as it
 *   stands, its marked work starts, and the error goes on to the caller. Such a pass never ends the run.
 *
 *   THE AUTHORITY FIRST. The run's account and principal (dispatch-authority.ts) are asked before a paid step gets its
 *   hold of the cost cap, and before the node's judge is asked. A hold whose work does not start goes back: to the
 *   step, and to the tree of sub-workflows (tree-ledger.ts).
 *
 *   A CHECK KEY THAT CANNOT BE BUILT ends its step `input-red` with the reason (KEY_NOT_BUILT), as a missing input
 *   does: the steps after it are skipped, the run ends, and the owner is told.
 * @structure PassDeps · runPass
 * @usage await runPass(this.passDeps(), ownerGhii, run, gate);   // engine.ts tick
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Moved from engine.ts tick, with the changes above (security review portion 39,
 *     F-19cbc959ce, F-8c13c8c0ef, F-52b550b562, F-b0ca80bb28).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowStep } from '../../../models/workflow-schemas.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import { buildEvalCtx } from './eval-context.js';
import { holdForDailyLimit, holdForDoer, tellWaitingDoer } from './team-doer.js';
import { trackComputerWait } from './computer-wait.js';
import { localAccountName } from '../../../utils/gaii.js';
import { evalSignal, keyFailure, recordProgress, type Observed } from './engine-observe.js';
import { template } from '../../workflow-authority/engine-util.js';
import { dispatchStep, askHumanInput, maybeAlertAgentOffline, onStepFail, type StepDeps, type OnPushTerminal } from './engine-steps.js';
import { setFailure, checkFailure } from './step-outcome.js';
import { spendsAi, aiCallAnswered, aiCallOpen, callIdOf, markCallOpen } from '../run-cost.js';
import { atCostCap, watchCost, judgeHeld } from './cost-guards.js';
import { dispatchGate, askFirst, type DispatchGate } from './dispatch-authority.js';
import { advanceLoops, type LoopDeps } from './engine-loops.js';
import { settleJoins } from './engine-join.js';
import { prepareBranches, dispatchBranches, dispatchWaitingBranches, type NodeWork } from './engine-fanout.js';
import { computeReadySteps, runOutcome, failDownstream, pruneNotTaken } from './engine-readiness.js';
import { treeCostOf, treeAnswered, type RootRef } from './tree-ledger.js';
import { admitPaid } from './call-bound.js';
import type { ResolvedStep } from '../store.js';

/** What a pass needs of the engine: its services, its save, and where a step's answer and a later pass go. */
export interface PassDeps {
  storage: Storage;
  config: AimeatConfig;
  stepDeps: () => StepDeps;
  loopDeps: (ownerGhii: string, run: WorkflowRun) => LoopDeps;
  onAnswer: OnPushTerminal;
  /** Saves the run; false when nothing was saved, because the run was deleted meanwhile. */
  persist: (ownerGhii: string, run: WorkflowRun) => Promise<boolean>;
  /** Another pass of each of these runs soon, each under its own lock. */
  later: (runs: RootRef[]) => void;
}

const live = (run: WorkflowRun): boolean => run.status === 'running' || run.status === 'waiting-step';

/** The step kinds whose work runs on this node, or leaves it, with no record of its own: it starts after the save. */
const worksHere = (step: WorkflowStep): boolean => !!step.action && step.action.kind !== 'agent' && step.action.kind !== 'workflow' && step.action.kind !== 'human-input';
/** Of those, the ones whose call is open until its answer (run-cost.ts markCallOpen); a connected app's is not. */
const CALL_KINDS = new Set(['ai', 'function', 'extension', 'datapackage']);

/** One pass over `run`, which the caller has read under the run's lock. `gate`: the caller's, when its own checks asked it already. */
export async function runPass(p: PassDeps, ownerGhii: string, run: WorkflowRun, gate: DispatchGate = dispatchGate(p.storage, run, ownerGhii)): Promise<void> {
  const { storage, config } = p;
  const costs = { storage, config };
  const resolved = new Map((run.resolved ?? []).map(r => [r.stepId, r as ResolvedStep]));
  const now = new Date().toISOString();
  const ctx = askFirst(buildEvalCtx(storage, config, ownerGhii, run), gate, run);
  let dispatchedAny = false;
  let mutated = false;
  // A judge call before this pass can have ended the run, or found that it may not ask (dispatch-authority.ts askFirst).
  let refused = run.status === 'refused';
  let stopped = run.status === 'stopped';
  let paused = gate.waiting;
  let failed: { err: unknown } | null = null;
  // ai steps waiting for room under the cost cap: no model call answers inside one tick, so they
  // wait for the rest of it, and their signals are not asked again in a later pass.
  const waiting = new Set<string>();
  // Work marked on the run and not started: it starts when the run is saved (THE WORK STARTS AFTER THE SAVE, above).
  const works: NodeWork[] = [];
  const defer = (w: NodeWork): void => { works.push(w); };
  const over = (): boolean => refused || paused || stopped;
  /** After a check: may the run go on in this pass? A judge call can end the run or find that it may not ask. */
  const noted = (): void => { if (run.status === 'refused') refused = true; if (run.status === 'stopped') stopped = true; if (gate.waiting) paused = true; };

  /** One ready step: its condition, its input, its skip, its doer, its question, its hold and its dispatch. Returns whether it ended here. */
  const take = async (step: WorkflowStep): Promise<boolean> => {
    const r = resolved.get(step.id);
    const rs = run.steps[step.id]!;
    const reads = new Set<string>();
    /** A check with no verdict: its judge did not fit the cap (judgeHeld), or may not be asked now. The step stays as it is. */
    const noVerdict = (o: Observed): boolean => { if (!o.held && !judgeHeld(run, rs)) return false; mutated = true; noted(); return true; };
    const endRed = async (o: Observed, key: ReturnType<typeof keyFailure>): Promise<true> => {
      rs.state = 'input-red'; rs.inputObserved = o.observed; rs.endedAt = now;
      setFailure(rs, key ?? checkFailure('INPUT_MISSING', 'The step\'s input check did not hold, so the step did not start', o.observed), now);
      failDownstream(run, step.id);
      mutated = true;
      await onStepFail(p.stepDeps(), ownerGhii, run, step.id, 'input-red');
      return true;
    };
    // `when` comes first: a step whose condition does not hold is not part of this run, so its
    // input is not asked for and nobody is told of a failure.
    if (r?.when) {
      const taken = await evalSignal(r.when, ctx, reads, rs);
      if (noVerdict(taken)) return false;
      const unread = keyFailure(taken, 'condition');
      if (unread) { rs.reads = [...reads]; rs.whenObserved = taken.observed; return endRed(taken, unread); }
      if (!taken.ok) {
        rs.state = 'not-taken'; rs.whenObserved = taken.observed; rs.reads = [...reads]; rs.endedAt = now;
        mutated = true;
        return true;
      }
    }
    const input = await evalSignal(r?.required_to_function, ctx, reads, rs);
    if (noVerdict(input)) return false;
    rs.reads = [...reads];
    if (!input.ok) return endRed(input, keyFailure(input, 'input'));
    // skip-if-done (opt-in): if the deliverable is already present, mark the step green WITHOUT
    // dispatching the crew — a re-run then continues from the not-yet-done steps instead of
    // redoing completed work. (fresh cleared outputs at run start, so it never skips there.)
    if (run.defSnapshot.skip_done && !step.for_each) {
      const outReads = new Set<string>(rs.reads);
      const output = await evalSignal(r?.success_signal, ctx, outReads, rs);
      if (noVerdict(output)) return false;
      rs.reads = [...outReads];
      if (output.ok) {
        rs.state = 'green'; rs.startedAt = rs.startedAt ?? now; rs.endedAt = now;
        rs.outputObserved = output.observed;
        recordProgress(rs, output.observed);
        if (r?.deliverableKey) rs.writes = [...new Set([...rs.writes, template(r.deliverableKey, run.vars)])];
        mutated = true;
        return true;
      }
    }
    // A workspace workflow's step is done by the member it names: asked before every dispatch,
    // so a withdrawn consent or a member who left holds from this step on (team-doer.ts).
    const held = await holdForDoer(costs, run, step, now);
    if (held) {
      if (held.first) { mutated = true; await tellWaitingDoer(costs, ownerGhii, run, step, held); }
      return false;
    }
    // human-input: ask the owner and PARK — no dispatch, no task. Advances via onHumanAnswer
    // (the answer route) or the sweep's on_timeout policy. Non-terminal, so the run stays open.
    if (step.action?.kind === 'human-input') {
      rs.human = await askHumanInput(p.stepDeps(), ownerGhii, run, step, step.action);
      rs.state = 'waiting-human'; rs.startedAt = now; rs.notBefore = undefined;
      mutated = true;
      return false;
    }
    // A fan-out step reads its list now: an empty list skips it, a bad or too long one fails it (engine-fanout.ts).
    const fan = step.for_each ? await prepareBranches(run, step, r, ctx, now) : 'go';
    if (fan !== 'go') {
      mutated = true;
      if (fan === 'failed') { failDownstream(run, step.id); await onStepFail(p.stepDeps(), ownerGhii, run, step.id, 'input-red'); }
      return true;
    }
    // A deactivated account's run dispatches nothing and stays as it is (dispatch-authority.ts waits).
    if (await gate.waits()) { paused = true; return false; }
    // Gone, or short of a word this step costs, and the step is not dispatched: the run ends refused.
    if (await gate.refuses(step, now)) { refused = true; mutated = true; return false; }
    // The member's own daily limit on the step: its starts are counted now that its list is read (team-daily-limit.ts).
    const full = await holdForDailyLimit(costs, run, step, now);
    if (full) {
      if (full.first) { mutated = true; await tellWaitingDoer(costs, ownerGhii, run, step, full); }
      return false;
    }
    // An ai step spends the owner's AI. Under maxCostUsd it starts only when what it is expected to
    // cost fits beside what the run has spent and what its open model calls hold; otherwise it
    // stays pending, and after the pass the run stops if no call is open (run-cost.ts).
    if (spendsAi(step) && await admitPaid(costs, ownerGhii, run, step)) { waiting.add(step.id); return false; } // bound, own cap, tree (call-bound.ts)
    // dispatch (fresh-mode output clearing happens ONCE at run start — see clearRunOutputs)
    let taskIds: string[] = [];
    if (step.for_each) taskIds = await dispatchBranches(p.stepDeps(), ownerGhii, run, step, r, p.onAnswer, defer);
    else if (worksHere(step)) {
      if (CALL_KINDS.has(step.action!.kind)) markCallOpen(rs);
      defer({ step, call: callIdOf(rs), start: async () => { await dispatchStep(p.stepDeps(), ownerGhii, run, step, r, p.onAnswer); } });
    } else taskIds = await dispatchStep(p.stepDeps(), ownerGhii, run, step, r, p.onAnswer);
    rs.state = 'dispatched'; rs.taskIds = taskIds; rs.startedAt = now; rs.notBefore = undefined; delete rs.startCounted;
    dispatchedAny = true; mutated = true;
    // The agent's computer is away and this node waits for it: the run says so from the start.
    await trackComputerWait(p.stepDeps(), run, localAccountName(ownerGhii), step, rs, Date.now());
    // Heads-up if we just dispatched to an offline agent (it waits, or the sweep fails it after the grace).
    await maybeAlertAgentOffline(p.stepDeps(), ownerGhii, run, step);
    return false;
  };

  try {
    run.treeCost = await treeCostOf(storage, ownerGhii, run); // a tree of sub-workflows: the root's cap covers it (run-cost.ts)
    // Fixpoint: a step reaching a TERMINAL state this tick (green via skip-done, or input-red) can
    // unblock its dependents, so keep re-computing ready steps until only dispatched (non-terminal)
    // steps remain. Each step is processed at most once (once non-pending it leaves computeReadySteps),
    // so this terminates in ≤ N passes.
    while (!over()) {
      // The rest of a branch that was not taken goes with it, before anything is asked of it.
      if (pruneNotTaken(run, now)) mutated = true;
      // A loop whose block ended decides first: another round, the limit question, or on (engine-loops.ts).
      if (await advanceLoops(p.loopDeps(ownerGhii, run), ownerGhii, run, ctx, now)) mutated = true;
      // The run's log filled up while the loop wrote it, or a judge call ended the run: nothing more starts.
      noted();
      if (over()) break;
      // A join over predecessors that holds cancels its rest (rest: cancel), one that cannot hold fails (engine-join.ts).
      const joins = settleJoins(run, now);
      if (joins.changed) mutated = true;
      for (const id of joins.failed) await onStepFail(p.stepDeps(), ownerGhii, run, id, 'input-red');
      const ready = computeReadySteps(run.defSnapshot, run.steps, now);
      if (ready.length === 0) break;
      let advancedTerminal = false;
      for (const step of ready) {
        // A judge call that did not fit the cap stopped the run, or put a step on hold: no verdict is applied (cost-guards.ts judgeHeld).
        if (over() || waiting.has(step.id) || judgeHeld(run, undefined)) continue;
        if (await take(step)) advancedTerminal = true;
      }
      // Only dispatched (non-terminal) steps remained this pass ⇒ nothing new can be unblocked now.
      if (!advancedTerminal) break;
    }
    // A fan-out ai step under the cost cap starts more branches as its calls give room back (engine-fanout.ts).
    if (!over()) {
      const more = await dispatchWaitingBranches(p.stepDeps(), ownerGhii, run, resolved, p.onAnswer, async s => {
        if (await gate.waits()) { paused = true; return false; }
        if (await gate.refuses(s, now)) { refused = true; mutated = true; return false; }
        return true;
      }, defer);
      for (const id of more.waiting) waiting.add(id);
      if (more.dispatched) { dispatchedAny = true; mutated = true; }
    }
    // ai steps left waiting with no model call open get no room back: the run stops at its cap, or, with a
    // paid loop or fan-out, pauses and asks its holder to raise the cap or stop (cost-guards.ts).
    // 80 % of the cap spent: the holder is told once per run, before a stop at the cap ends the run (cost-guards.ts).
    if (await watchCost(costs, ownerGhii, run)) mutated = true;
    const capped = over() ? null : await atCostCap(costs, ownerGhii, run, [...waiting], now);
    if (capped) { mutated = true; if (capped === 'stopped') stopped = true; }
  } catch (err) {
    failed = { err };
    if (!mutated && !works.length) throw err;
    noted();
    logger.warn(`workflow ${run.workflowId} run ${run.runId}: a pass was cut off by an error; what it did is saved`, { error: String(err) });
  }

  // A run stopped at its cost cap, or refused before a dispatch, already carries its status, end
  // and reason (run-cost.ts, dispatch-authority.ts). A pass that did not get to the end of its steps ends no run:
  // a loop it did not ask may still have a round to run.
  const outcome = refused ? 'refused' : stopped ? 'stopped' : failed || paused ? 'running' : runOutcome(run.steps);
  if (outcome === 'done' || outcome === 'partial') {
    run.status = outcome; run.endedAt = new Date().toISOString();
  } else if (outcome === 'running') {
    // A model call still open keeps the run waiting too: its answer can give a waiting step room.
    run.status = aiCallOpen(run) || Object.values(run.steps).some(s => s.state === 'dispatched' || s.state === 'waiting-human' || s.state === 'waiting-doer') ? 'waiting-step' : 'running';
  }
  // The run ended in this pass: what it marked and did not start gives its hold back before the save.
  if (!live(run)) for (const w of works) aiCallAnswered(run.steps[w.step.id]!, w.call, 0, w.branch);
  let saved = false;
  try {
    saved = await p.persist(ownerGhii, run);
  } finally {
    // Not saved, or ended (the run log can fill up in the save): nothing starts, and the tree gets its holds back.
    if (!saved || !live(run)) await giveBack(p, ownerGhii, run, works.splice(0));
  }
  for (const w of works) await startWork(p, ownerGhii, run, w);
  await gate.tell(costs, ownerGhii);
  if (mutated || dispatchedAny || outcome !== 'running') emitChange('workflows');
  if (failed) throw failed.err;
}

/** The tree's holds of work that did not start go back, and the runs that waited for the room are passed again. */
async function giveBack(p: PassDeps, ownerGhii: string, run: WorkflowRun, works: NodeWork[]): Promise<void> {
  for (const w of works) {
    try { p.later(await treeAnswered(p.storage, ownerGhii, run, w.step.id, w.call, w.branch, 0)); }
    catch (err) { logger.warn(`workflow ${run.workflowId} run ${run.runId}: the hold of a call that did not start was not given back`, { stepId: w.step.id, error: String(err) }); }
  }
}

/** Start one piece of marked work. One that does not start answers as a failed attempt of its step, after this critical section. */
async function startWork(p: PassDeps, ownerGhii: string, run: WorkflowRun, w: NodeWork): Promise<void> {
  try { await w.start(); }
  catch (err) {
    logger.error(`workflow ${run.workflowId} run ${run.runId}: the work of step "${w.step.id}" did not start`, { error: String(err) });
    setImmediate(() => {
      Promise.resolve(p.onAnswer(ownerGhii, run.workflowId, run.runId, w.step.id, false, 0, w.call, undefined, { failure: { code: 'STEP_NOT_STARTED', message: 'The step\'s work could not be started.' } }, w.branch))
        .catch((e: unknown) => logger.warn('workflow: a step that did not start was not settled', { error: String(e) }));
    });
  }
}
