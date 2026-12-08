/**
 * @file src/services/workflow/run-cost.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one run has spent on the owner's AI, through its ai steps and through the node's
 *   model judging its `llm` signals, and the per-run cap on it (WorkflowDef.maxCostUsd, in US dollars).
 *
 *   WHY DOLLARS. The cap used to be `costCapMorsels`, and nothing ever read it. It could not have
 *   worked if something had: a morsel paces what agents may store and signals what a person has
 *   contributed; it is not money and buys nothing. What an ai step spends is the provider's charge,
 *   which the node already records in US dollars for every completion (services/ai/completion.ts), so
 *   the cap is stated in the same unit as the thing it caps.
 *
 *   WHAT IS SPENT. Each ai step keeps what its own model calls cost (`costUsd` on the run step), the
 *   node's `llm` judge keeps what it cost on the run (`signalCostUsd`, eval-context.ts), and the engine
 *   adds those up.
 *
 *   HOW THE CAP HOLDS WHEN STEPS RUN SIDE BY SIDE. What a call cost is known only when the provider
 *   answers, and the ai steps with no order between them start in the same pass. So before an ai
 *   step's model call starts, the engine sets aside what one attempt of the step is expected to cost,
 *   and the call starts only when what the run has spent, what its open calls hold and that estimate
 *   stay within the cap. Steps that fit together still start together, and a step that fits starts
 *   even when one before it does not. A step that does not fit stays pending while a call is open,
 *   because that call's answer gives back what it holds and puts its real cost in its place. With no
 *   call open, no room will come: the run ends `stopped`, the steps not yet finished are skipped, and
 *   the run says which cap, how much was spent, which step did not start and, when the step's estimate
 *   is what did not fit, that estimate. A call that has started keeps its result, because a call
 *   cannot be refused after the provider has answered it. Past the cap the judge is not asked, and its
 *   leaf passes as it does when the judge is unavailable. A run with no cap is not touched.
 *
 *   A HOLD BELONGS TO THE CALL, NOT TO THE STEP. The watchdog can move a step on while its call still
 *   runs: time it out or give it a retry; a cancel can end the whole run. The call runs on regardless
 *   and is paid for. So each call a step starts under a cap is marked on the step (`openCalls`, one per
 *   attempt, with what it holds), and the mark goes only when that call answers (aiCallAnswered). A
 *   retry's call beside one still open holds its own share. The marks are kept on the run record, and
 *   a restart clears them on every run still in flight, because the calls ended with the process
 *   (clearOpenCalls, from engine.ts resumeInflight). On a finished run a mark changes nothing, since a
 *   finished run starts no step.
 *
 *   EVERY CALL THE ENGINE MAKES FOR A STEP IS MARKED. An ai, extension or datapackage step runs its
 *   work on the node, and the step's answer writes its output. The call of such a step is marked open
 *   when it starts (markCallOpen, from engine-steps.ts dispatchStep), holding nothing when the step is
 *   not an ai step under a cap. While the call of the step's current attempt is open, the watchdog does
 *   not end the step by its output: only the answer or the timeout ends it (engine.ts sweepRun). A mark
 *   that holds nothing gives no room back, so a run waiting for room does not wait for it (aiCallOpen).
 *
 *   THE ESTIMATE. The most one attempt of the step cost in the workflow's last COST_HISTORY_RUNS
 *   finished runs that ran it with the same action (`attemptMaxUsd`; for a run saved before steps kept
 *   that, the step's `costUsd` split over its attempts), read once when the run starts and kept on the
 *   step (`estimateUsd`). A hold is taken per call, so the estimate is per call too: a step that
 *   retried does not make the next run hold several calls' cost for one. A step's cost moves with its
 *   prompt, its input and its model; the highest recent cost is one that has already happened, and a
 *   changed action starts its history again. A step with no such run gets an equal share of the part
 *   of the cap nobody holds, split across the ai steps not yet started, so a first run can still spend
 *   past the cap by what its steps cost beyond their shares. Every open call holds its own estimate, so
 *   a step that costs more than its estimate takes the run past the cap by that difference, never by a
 *   whole pass of steps.
 *
 *   A STEP EXPECTED TO COST MORE THAN THE WHOLE CAP would never fit, and waiting cannot change that.
 *   It starts alone: when no call is open and the run has spent less than the cap. Nothing starts
 *   beside it while its call is open. What it really cost counts as usual and becomes the next run's
 *   estimate, so it never holds a workflow up for good.
 * @structure spendsAi(step) · capUsd(def) · spentUsd(run) · reservedUsd(run) · aiCallOpen(run) ·
 *   recordSignalCost(run, cost) · costCapReached(run) · usd(amount) · pinCostEstimates(def, steps, past)
 *   · admitAiStep(run, stepId) · markCallOpen(rs) · currentCallOpen(rs) · aiCallAnswered(rs, attempt,
 *   costUsd) · clearOpenCalls(run) · stopWhenNoRoomComes(run, waitingIds, nowIso)
 * @usage
 *   if (spendsAi(step) && admitAiStep(run, step.id) === 'wait') { waiting.add(step.id); continue; }
 *   // after the pass: if (stopWhenNoRoomComes(run, [...waiting], now)) stopped = true;
 *   // when a call answers: aiCallAnswered(run.steps[stepId], attempt, costUsd);
 * @version-history
 *   v1.7.0 — 2026-12-08 — A fan-out ai step makes one call per branch (workflow pipelines plan, L4): under a cap
 *     its branches start in stages (admitBranches), each call holding one call's estimate, only as many as fit,
 *     one alone when a single call passes the cap; each call is marked with its branch, and its answer releases
 *     only its own mark (markCallOpen, aiCallAnswered take the branch). Security review of L4, F1: the first
 *     version held one estimate per branch at once and its "alone" rule admitted every branch together.
 *   v1.6.0 — 2026-12-08 — A call is named by callIdOf (the attempt plus the step's callBase), and a reset step
 *     starts past every call still open (nextCallBase); staleCall tells an answer of a call made before the
 *     reset, which settles its cost and decides nothing (security review of L3, finding 3).
 *   v1.5.0 — 2026-09-26 — Every call of an ai, extension or datapackage step is marked open for its
 *     attempt (markCallOpen), holding nothing unless it is an ai step's call under a cap; the watchdog
 *     asks currentCallOpen. aiCallOpen counts only the calls that hold part of the cap, so a run waiting
 *     for room waits only for an answer that can give room back (secaudit 2026-09, R4).
 *   v1.4.1 — 2026-09-26 — aiCallAnswered says that every answer names its attempt, and that only an ai
 *     step's call under a cap carries a mark (secaudit 2026-09, R3 problem 2).
 *   v1.4.0 — 2026-09-26 — The estimate is what one attempt cost (attemptMaxUsd, else the step's cost
 *     split over its attempts), and a step expected to cost more than the whole cap starts alone while
 *     the run has spent less than the cap (secaudit 2026-09, A6-11).
 *   v1.3.0 — 2026-09-26 — A hold belongs to the model call: a call started under a cap is marked on its
 *     step with what it holds (openCalls), and the mark goes only when the call answers or at a restart,
 *     whatever became of the step meanwhile; a retry's call holds its own (aiCallAnswered, aiCallOpen,
 *     clearOpenCalls; secaudit 2026-09, A6-11).
 *   v1.2.0 — 2026-09-26 — An ai step holds what it is expected to cost while it runs, and starts only
 *     when that fits under the cap beside what is spent and held; one that does not fit waits for the
 *     running ai steps, and the run stops when none is running (admitAiStep, stopWhenNoRoomComes,
 *     pinCostEstimates, reservedUsd, dropEndedReservations; secaudit 2026-09, A6-11).
 *   v1.1.0 — 2026-09-26 — What the node's model costs judging a run's `llm` signals counts toward the
 *     cap (recordSignalCost, costCapReached), and the judge is not asked past it (secaudit 2026-09,
 *     A6-11). The stop reason says what the run spent on AI rather than what its ai steps spent.
 *   v1.0.0 — 2026-09-25 — Initial.
 */
import type { WorkflowDef, WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../models/workflow-schemas.js';
import { stableStringify } from '../../utils/stable-json.js';

/** How many of the workflow's latest finished runs an ai step's estimate is read from. */
export const COST_HISTORY_RUNS = 10;

/** The run statuses after which every step's cost is final. `refused` ran nothing. */
const FINISHED = new Set<WorkflowRun['status']>(['done', 'partial', 'red', 'stopped', 'cancelled']);

/** Slack for adding up dollar amounts in floating point: a billionth of a dollar. */
const EPSILON_USD = 1e-9;

/** Does starting this step spend the owner's AI? An ai step calls the owner's model. */
export function spendsAi(step: Pick<WorkflowStep, 'action'>): boolean {
  return step.action?.kind === 'ai';
}

/** A recorded cost that is an amount, else nothing. */
const amount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The workflow's cap in US dollars, or null when it sets none. */
export function capUsd(def: Pick<WorkflowDef, 'maxCostUsd'>): number | null {
  const cap = amount(def.maxCostUsd);
  return cap > 0 ? cap : null;
}

/**
 * What the run has spent on the owner's AI, in US dollars: what its steps recorded as their own model
 * calls, and what the node's model cost judging the run's `llm` signals.
 */
export function spentUsd(run: Pick<WorkflowRun, 'steps' | 'signalCostUsd'>): number {
  let sum = amount(run.signalCostUsd);
  for (const rs of Object.values(run.steps)) sum += amount(rs.costUsd);
  return sum;
}

/**
 * What the run's open model calls hold of the cap: the hold of every call started and not yet
 * answered, whatever became of its step meanwhile.
 */
export function reservedUsd(run: Pick<WorkflowRun, 'steps'>): number {
  let sum = 0;
  for (const rs of Object.values(run.steps)) for (const call of rs.openCalls ?? []) sum += amount(call.reservedUsd);
  return sum;
}

/**
 * Has the run a model call started, not yet answered, that holds part of the cap? Its answer can give
 * room back. A call marked open that holds nothing does not count.
 */
export function aiCallOpen(run: Pick<WorkflowRun, 'steps'>): boolean {
  return Object.values(run.steps).some(rs => (rs.openCalls ?? []).some(call => amount(call.reservedUsd) > 0));
}

/** Add what one call of the node's `llm` judge cost to the run. Anything that is not an amount is not kept. */
export function recordSignalCost(run: Pick<WorkflowRun, 'signalCostUsd'>, costUsd: unknown): void {
  const add = amount(costUsd);
  if (add > 0) run.signalCostUsd = (run.signalCostUsd ?? 0) + add;
}

/** Has the run spent its cap? False when the workflow sets none. What open calls hold is not spent. */
export function costCapReached(run: Pick<WorkflowRun, 'steps' | 'signalCostUsd' | 'defSnapshot'>): boolean {
  const cap = capUsd(run.defSnapshot);
  return cap !== null && spentUsd(run) >= cap;
}

/** An amount as a person reads it: two decimals, more only when a cent would hide the amount. */
export function usd(amount: number): string {
  return `$${amount.toFixed(4).replace(/(\.\d{2}\d*?)0+$/, '$1')}`;
}

/**
 * What one attempt of a past run's step cost: the most one attempt cost, or, for a run saved before
 * steps kept that, what the step cost split over its attempts.
 */
function attemptCostUsd(rs: WorkflowRunStep | undefined): number {
  if (!rs) return 0;
  if (rs.attemptMaxUsd !== undefined) return amount(rs.attemptMaxUsd);
  const attempts = Number.isInteger(rs.attempt) && rs.attempt > 0 ? rs.attempt + 1 : 1;
  return amount(rs.costUsd) / attempts;
}

/**
 * Give each ai step of a run about to start its estimate, when the workflow has a cap: the most one
 * attempt of the step cost in the workflow's last COST_HISTORY_RUNS finished runs in which it had the
 * same action. `past` is the workflow's runs, newest first (store.ts listRuns). A step with no such
 * run gets none.
 */
export function pinCostEstimates(
  def: Pick<WorkflowDef, 'maxCostUsd' | 'steps'>, steps: Record<string, WorkflowRunStep>, past: WorkflowRun[],
): void {
  if (capUsd(def) === null) return;
  const recent = past.filter(r => FINISHED.has(r.status)).slice(0, COST_HISTORY_RUNS);
  for (const step of def.steps) {
    if (!spendsAi(step) || !steps[step.id]) continue;
    const action = stableStringify(step.action);
    let most = 0;
    for (const r of recent) {
      const then = r.defSnapshot?.steps?.find(s => s.id === step.id);
      if (!then || stableStringify(then.action) !== action) continue;
      most = Math.max(most, attemptCostUsd(r.steps?.[step.id]));
    }
    if (most > 0) steps[step.id].estimateUsd = most;
  }
}

/** What ai step `stepId` is expected to cost: its estimate, else an equal share of the unheld cap. */
function expectedUsd(run: WorkflowRun, stepId: string, cap: number, spent: number, held: number): number {
  const estimate = amount(run.steps[stepId]?.estimateUsd);
  if (estimate > 0) return estimate;
  const free = cap - spent - held;
  if (free <= 0) return 0;
  const notStarted = run.defSnapshot.steps.filter(s => spendsAi(s) && run.steps[s.id]?.state === 'pending').length;
  return free / Math.max(1, notStarted);
}

/**
 * May the ai step `stepId`, ready to start, start its model call now? `start`: yes, and under a cap
 * the call is marked on the step (`openCalls`) holding what one attempt is expected to cost. `wait`:
 * that does not fit beside what the run has spent and what its open calls hold; the step stays
 * pending. A step expected to cost more than the whole cap would never fit, so it starts alone: when
 * no call is open and the run has spent less than the cap. The engine asks every ready step first, so
 * a step that fits starts even when one before it does not, and then asks stopWhenNoRoomComes.
 */
export function admitAiStep(run: WorkflowRun, stepId: string): 'start' | 'wait' {
  const cap = capUsd(run.defSnapshot);
  if (cap === null) return 'start';
  const rs = run.steps[stepId];
  const spent = spentUsd(run);
  const held = reservedUsd(run);
  if (rs.branches?.length) return admitBranches(run, stepId, cap, spent, held);
  const expected = expectedUsd(run, stepId, cap, spent, held);
  const fits = spent + held < cap && spent + held + expected <= cap + EPSILON_USD;
  const alone = expected > cap && !aiCallOpen(run) && spent < cap;
  if (!fits && !alone) return 'wait';
  rs.openCalls = [...(rs.openCalls ?? []), { attempt: callIdOf(rs), reservedUsd: expected }];
  return 'start';
}

/**
 * A fan-out ai step under a cap starts its branches in stages (engine-fanout.ts): each branch's call
 * holds what one call is expected to cost (the step's estimate, else what a branch of it already cost,
 * else the step's share of the cap), and only the branches whose hold fits beside what is spent and
 * held get one. When none fits, one branch starts alone when its call alone would pass the cap, no
 * call is open and the run has spent less than the cap, as a step does. Every answer gives its hold
 * back and the engine admits more. `start` when a branch got a hold or none waits for one; `wait` when
 * branches wait and none fits now. Never more held than the cap, except that one call alone.
 */
function admitBranches(run: WorkflowRun, stepId: string, cap: number, spent: number, held: number): 'start' | 'wait' {
  const rs = run.steps[stepId];
  const id = callIdOf(rs);
  const pending = (rs.branches ?? []).filter(b => b.state === 'pending' && !(rs.openCalls ?? []).some(c => c.attempt === id && c.branch === b.index));
  if (!pending.length) return 'start';
  const per = amount(rs.estimateUsd) || amount(rs.attemptMaxUsd) || expectedUsd(run, stepId, cap, spent, held);
  const admitted: number[] = [];
  let room = cap - spent - held;
  if (spent + held < cap) for (const b of pending) { if (per > room + EPSILON_USD) break; admitted.push(b.index); room -= per; }
  if (!admitted.length && per > cap && !aiCallOpen(run) && spent < cap) admitted.push(pending[0]!.index);
  if (!admitted.length) return 'wait';
  rs.openCalls = [...(rs.openCalls ?? []), ...admitted.map(branch => ({ attempt: id, reservedUsd: per, branch }))];
  return 'start';
}

/**
 * The id of the call the step's current attempt makes: its attempt, plus `callBase` once a loop's next
 * round (or a rerun) reset the attempt while a call of the round before was still open. So an answer of
 * that earlier call never counts as the answer of this one, nor releases its hold.
 */
export function callIdOf(rs: Pick<WorkflowRunStep, 'attempt' | 'callBase'> | undefined): number {
  return (rs?.callBase ?? 0) + (rs?.attempt ?? 0);
}

/** An answer of a call made before the step was reset (an earlier round, or before a rerun): it settles its cost and decides nothing. */
export function staleCall(rs: Pick<WorkflowRunStep, 'callBase'>, call: number | undefined): boolean {
  return call !== undefined && call < (rs.callBase ?? 0);
}

/** The call base a reset step starts from: past every call of the step still open, so no id repeats. */
export function nextCallBase(rs: WorkflowRunStep): number | undefined {
  if (!rs.openCalls?.length) return rs.callBase;
  return Math.max(callIdOf(rs), ...rs.openCalls.map(c => c.attempt)) + 1;
}

/**
 * The call a step starts now, for its current attempt, is open until it answers. For an ai step
 * under a cap, admitAiStep has already marked it with its hold; any other call of an ai, extension or
 * datapackage step is marked here, holding nothing.
 */
export function markCallOpen(rs: WorkflowRunStep, branch?: number): void {
  if (branch !== undefined) {
    // A fan-out step's call of one branch: marked once per branch (admitAiStep may have marked it with its hold).
    if ((rs.openCalls ?? []).some(c => c.attempt === callIdOf(rs) && c.branch === branch)) return;
    rs.openCalls = [...(rs.openCalls ?? []), { attempt: callIdOf(rs), reservedUsd: 0, branch }];
    return;
  }
  if (currentCallOpen(rs)) return;
  rs.openCalls = [...(rs.openCalls ?? []), { attempt: callIdOf(rs), reservedUsd: 0 }];
}

/** Is the call of this branch of a fan-out step, for the step's current attempt, still open? */
export function branchCallOpen(rs: WorkflowRunStep, branch: number): boolean {
  return (rs.openCalls ?? []).some(c => c.attempt === callIdOf(rs) && c.branch === branch);
}

/** Is the call of the step's current attempt still open? Then only its answer or the timeout ends the step. */
export function currentCallOpen(rs: WorkflowRunStep): boolean {
  return (rs.openCalls ?? []).some(call => call.attempt === callIdOf(rs));
}

/**
 * A call of the step has answered. What it cost is kept on the step (`costUsd`, and `attemptMaxUsd`
 * when it is the most one attempt has cost), and its mark goes with the hold it carried, whatever
 * became of the step while it ran. `attempt` is the attempt the answer was dispatched for. Only the
 * calls of ai, extension and datapackage steps carry a mark, so the answer of an ecosystem step
 * changes nothing here. Returns whether the step changed.
 */
export function aiCallAnswered(rs: WorkflowRunStep, attempt: number | undefined, costUsd: unknown, branch?: number): boolean {
  let changed = false;
  const paid = amount(costUsd);
  if (paid > 0) {
    rs.costUsd = (rs.costUsd ?? 0) + paid;
    rs.attemptMaxUsd = Math.max(amount(rs.attemptMaxUsd), paid);
    changed = true;
  }
  const open = rs.openCalls ?? [];
  // A branch's answer releases its own call only; any other answer the calls of its attempt.
  const mine = (call: { attempt: number; branch?: number }): boolean => call.attempt === attempt && (branch === undefined || call.branch === branch);
  if (attempt !== undefined && open.some(mine)) {
    const rest = open.filter(call => !mine(call));
    if (rest.length > 0) rs.openCalls = rest;
    else delete rs.openCalls;
    changed = true;
  }
  return changed;
}

/**
 * The run's model calls ended with the process: drop every mark, and the hold with it. Nothing will
 * answer those calls, and they spend nothing more. Returns whether any was open.
 */
export function clearOpenCalls(run: Pick<WorkflowRun, 'steps'>): boolean {
  let cleared = false;
  for (const rs of Object.values(run.steps)) {
    if (rs.openCalls === undefined) continue;
    delete rs.openCalls;
    cleared = true;
  }
  return cleared;
}

/**
 * The ai steps `waitingIds` are waiting for room under the cap. While a call is open, its answer
 * gives back what it holds, so they keep waiting. With none open no room will come, and the run stops
 * at its cap before the first of them in the definition's order. Returns whether it stopped.
 */
export function stopWhenNoRoomComes(run: WorkflowRun, waitingIds: readonly string[], nowIso: string): boolean {
  const cap = capUsd(run.defSnapshot);
  const first = run.defSnapshot.steps.find(s => waitingIds.includes(s.id));
  if (cap === null || !first || aiCallOpen(run)) return false;
  const spent = spentUsd(run);
  // With nothing held, only a step's own estimate can fail to fit before the cap is spent.
  const needed = spent < cap ? amount(run.steps[first.id]?.estimateUsd) : 0;
  stopAtCostCap(run, first.id, nowIso, cap, spent, needed > 0 ? needed : undefined);
  return true;
}

/**
 * End the run at its cost cap, before the ai step `stepId` starts. The steps not yet finished are
 * skipped, as a cancel skips them: a task an agent is still working on finds its step no longer
 * waiting and ends there. `neededUsd` is the step's estimate when that is what did not fit.
 */
function stopAtCostCap(run: WorkflowRun, stepId: string, nowIso: string, cap: number, spent: number, neededUsd?: number): void {
  for (const rs of Object.values(run.steps)) {
    if (rs.state === 'pending' || rs.state === 'dispatched' || rs.state === 'waiting-human') {
      rs.state = 'skipped';
      rs.endedAt = nowIso;
    }
  }
  run.status = 'stopped';
  run.endedAt = nowIso;
  run.costCap = { capUsd: cap, spentUsd: spent, stoppedBefore: stepId, ...(neededUsd ? { neededUsd } : {}) };
  run.reason = neededUsd
    ? `Stopped before step "${stepId}": it was expected to cost ${usd(neededUsd)}, the most one attempt of it `
      + `cost in this workflow's recent runs. This run had spent ${usd(spent)} on AI, and this workflow allows ${usd(cap)} `
      + 'per run (maxCostUsd), so the step did not fit.'
    : `Stopped before step "${stepId}": this run had spent ${usd(spent)} on AI, `
      + `and this workflow allows ${usd(cap)} per run (maxCostUsd).`;
}
