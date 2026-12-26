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
 *   v1.11.1 — 2026-12-23 — A run stopped at its cap skips a step that waits for its doer and a fan-out's open branches
 *     too (join-rule.ts closeOpenSteps; security review portion 39, coherence C1).
 *   v1.11.0 — 2026-12-22 — pastEveryCall: a loop's next round numbers its calls past every earlier one, answered
 *     or not (security review portion 31, round 6).
 *   v1.10.0 — 2026-12-12 — spendsAi counts a function step (AI functions phase 2).
 *   v1.9.0 — 2026-12-09 — A run in a tree of sub-workflows (WorkflowRun.treeCost, engine-child.ts): spentUsd counts what
 *     the rest of the tree spent and holds, and runCapUsd is the lower of the run's own cap moved up by that amount and
 *     the root's cap, so a child's call that does not fit the root's cap does not start (landing L5). ownSpentUsd and
 *     ownCapUsd are the run's own, for its summary and its row. aiCallOpen counts a call another run of the tree holds
 *     (treeCost.heldElsewhereUsd), so a run waits for room that comes back instead of stopping (security review of L5).
 *     A step with no known price holds its call's upper bound (WorkflowRunStep.upperBoundUsd, call-bound.ts): no probe
 *     branch and no start alone past the cap for it.
 *   v1.8.0 — 2026-12-08 — The cap in force is runCapUsd: the definition's cap plus what the run's holder added when
 *     the run paused at it (cost guards, landing L4b; cost-guards.ts). pastCallUsd, the estimate pinCostEstimates
 *     reads, is exported for the save's price (cost-estimate.ts), moved out of pinCostEstimates unchanged. In a run of
 *     a paid loop or fan-out a step that already ran is expected to cost its dearest call (strictCap), so the next
 *     round does not start past the cap, and a step inside a loop or a fan-out never starts alone past the cap
 *     (decision 2026-12-08: the cap of a paid repetition is never exceeded). Other steps keep the "starts alone" rule.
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
import { paidSteps, paidRepetitions, repeated } from './internal/cost-paid.js';
import { closeOpenSteps } from './internal/join-rule.js';

/** How many of the workflow's latest finished runs an ai step's estimate is read from. */
export const COST_HISTORY_RUNS = 10;

/** The run statuses after which every step's cost is final. `refused` ran nothing. */
const FINISHED = new Set<WorkflowRun['status']>(['done', 'partial', 'red', 'stopped', 'cancelled']);

/** Slack for adding up dollar amounts in floating point: a billionth of a dollar. */
const EPSILON_USD = 1e-9;

/** Does starting this step spend the owner's AI? An ai step calls the owner's model, and so does a function step (engine-function-step.ts). */
export function spendsAi(step: Pick<WorkflowStep, 'action'>): boolean {
  return step.action?.kind === 'ai' || step.action?.kind === 'function';
}

/** A recorded cost that is an amount, else nothing. */
const amount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The workflow's cap in US dollars, or null when it sets none. */
export function capUsd(def: Pick<WorkflowDef, 'maxCostUsd'>): number | null {
  const cap = amount(def.maxCostUsd);
  return cap > 0 ? cap : null;
}

/**
 * The cap in force for a run: the workflow's cap plus what the run's holder added when the run paused at
 * it (cost-guards.ts). Null when the workflow sets none.
 */
export function runCapUsd(run: Pick<WorkflowRun, 'defSnapshot' | 'costGuard'> & Partial<Pick<WorkflowRun, 'treeCost'>>): number | null {
  const own = ownCapUsd(run);
  // A run in a tree of sub-workflows (engine-child.ts treeCostOf): its spend counts the rest of the tree, so its
  // own cap moves up by that much, and the root's cap bounds the tree. A run outside a tree has no treeCost.
  const tree = run.treeCost;
  if (!tree) return own;
  const mine = own === null ? null : own + amount(tree.extraUsd);
  if (tree.capUsd === null || tree.capUsd === undefined) return mine;
  return mine === null ? tree.capUsd : Math.min(mine, tree.capUsd);
}

/** The run's own cap: the workflow's cap plus what its holder added at the cap; the tree left out. */
export function ownCapUsd(run: Pick<WorkflowRun, 'defSnapshot' | 'costGuard'>): number | null {
  const cap = capUsd(run.defSnapshot);
  return cap === null ? null : cap + amount(run.costGuard?.raisedUsd);
}

/**
 * What the run has spent on the owner's AI, in US dollars: what its steps recorded as their own model
 * calls, and what the node's model cost judging the run's `llm` signals. A run in a tree of sub-workflows
 * counts what the rest of its tree spent and holds as well (treeCost), so its admission sees the tree.
 */
export function spentUsd(run: Pick<WorkflowRun, 'steps' | 'signalCostUsd'> & Partial<Pick<WorkflowRun, 'treeCost'>>): number {
  return ownSpentUsd(run) + amount(run.treeCost?.extraUsd);
}

/** What the run itself spent, its tree left out: a run's summary and its row report this. */
export function ownSpentUsd(run: Pick<WorkflowRun, 'steps' | 'signalCostUsd'>): number {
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
export function aiCallOpen(run: Pick<WorkflowRun, 'steps'> & Partial<Pick<WorkflowRun, 'treeCost'>>): boolean {
  // In a tree of sub-workflows a call another run holds gives room back too when it answers (tree-ledger.ts).
  if (amount(run.treeCost?.heldElsewhereUsd) > 0) return true;
  return Object.values(run.steps).some(rs => (rs.openCalls ?? []).some(call => amount(call.reservedUsd) > 0));
}

/** Add what one call of the node's `llm` judge cost to the run. Anything that is not an amount is not kept. */
export function recordSignalCost(run: Pick<WorkflowRun, 'signalCostUsd'>, costUsd: unknown): void {
  const add = amount(costUsd);
  if (add > 0) run.signalCostUsd = (run.signalCostUsd ?? 0) + add;
}

/** Has the run spent its cap? False when the workflow sets none. What open calls hold is not spent. */
export function costCapReached(run: Pick<WorkflowRun, 'steps' | 'signalCostUsd' | 'defSnapshot' | 'costGuard'>): boolean {
  const cap = runCapUsd(run);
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
  /** For a paid repetition (cost-estimate.ts repeatedStepModels): the model each step would ask for; a past run on another counts not. */
  models?: Record<string, string>,
): void {
  if (capUsd(def) === null) return;
  for (const step of def.steps) {
    if (!spendsAi(step) || !steps[step.id]) continue;
    const most = pastCallUsd(step, past, models?.[step.id]);
    if (most > 0) steps[step.id].estimateUsd = most;
  }
}

/**
 * The most one attempt of this ai step cost in the workflow's last COST_HISTORY_RUNS finished runs that ran
 * it with the same action, 0 when none did. `past` is the workflow's runs, newest first. With `model`, only a
 * past run whose call answered on that model counts (security review of L4b, F1): an estimate from a cheaper
 * model, or from a run that recorded none, would let a paid repetition hold too little.
 */
export function pastCallUsd(step: Pick<WorkflowStep, 'id' | 'action'>, past: WorkflowRun[], model?: string): number {
  const recent = past.filter(r => FINISHED.has(r.status)).slice(0, COST_HISTORY_RUNS);
  const action = stableStringify(step.action);
  let most = 0;
  for (const r of recent) {
    const then = r.defSnapshot?.steps?.find(s => s.id === step.id);
    if (!then || stableStringify(then.action) !== action) continue;
    const then2 = r.steps?.[step.id];
    if (model !== undefined && (then2?.callModel ?? then2?.model?.model ?? '').toLowerCase() !== model.toLowerCase()) continue;
    most = Math.max(most, attemptCostUsd(r.steps?.[step.id]));
  }
  return most;
}

/**
 * Does the run judge a step by what it cost earlier in this run? A run of a workflow with a paid loop or fan-out
 * does (cost guards, landing L4b): a step that ran in an earlier round is expected to cost what its dearest call
 * cost, so a round that would pass the cap does not start. (A paid step inside a loop or a fan-out also never starts
 * alone past the cap: admitAiStep's `neverAlone`.)
 */
function strictCap(run: Pick<WorkflowRun, 'defSnapshot' | 'resolved'>): boolean {
  return paidRepetitions(run.defSnapshot, paidSteps(run.defSnapshot, run.resolved ?? [])).length > 0;
}

/**
 * What one call of ai step `stepId` is expected to cost. A step of a paid repetition (`repeat`): the dearer of its
 * past estimate and its dearest call in this run (security review of L4b, F1). In another step of such a run
 * (`strict`): its estimate, else its dearest call this run. Otherwise its estimate. With none, an equal share of
 * the unheld cap.
 */
function perCallUsd(rs: WorkflowRunStep | undefined, strict: boolean, repeat: boolean): number {
  const est = amount(rs?.estimateUsd); const seen = amount(rs?.attemptMaxUsd);
  const known = repeat ? Math.max(est, seen) : est || (strict ? seen : 0);
  // No price known yet: the upper bound of the call (call-bound.ts), where one was pinned.
  return known || amount(rs?.upperBoundUsd);
}

/** What ai step `stepId` is expected to cost: perCallUsd, else an equal share of the unheld cap. */
function expectedUsd(run: WorkflowRun, stepId: string, cap: number, spent: number, held: number, strict = false, repeat = false): number {
  const estimate = perCallUsd(run.steps[stepId], strict, repeat);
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
  const cap = runCapUsd(run);
  if (cap === null) return 'start';
  const rs = run.steps[stepId];
  const spent = spentUsd(run);
  const held = reservedUsd(run);
  const strict = strictCap(run);
  // A paid step inside a loop or a paid fan-out never passes the cap, not even alone (decision 2026-12-08,
  // "Kulusuojat eivät pysäytä ajoa odottamaan ihmistä oletuksena"); the run then follows on_cost_limit.
  const neverAlone = repeated(run.defSnapshot, stepId);
  if (rs.branches?.length) return admitBranches(run, stepId, cap, spent, held, neverAlone);
  const expected = expectedUsd(run, stepId, cap, spent, held, strict, neverAlone);
  const fits = spent + held < cap && spent + held + expected <= cap + EPSILON_USD;
  // A call held at its upper bound (call-bound.ts) never starts alone past the cap: the bound is what it may cost.
  const alone = !neverAlone && !(amount(rs.upperBoundUsd) > 0) && expected > cap && !aiCallOpen(run) && spent < cap;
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
 *
 * A PAID FAN-OUT (`neverAlone`; security review of L4b, F1) never passes the cap: a branch is held at the dearer
 * of the past estimate and the dearest call of this run, nothing starts alone past the cap, and until one of its
 * calls has answered with a real cost in this run, one branch goes as a probe and the rest wait for its cost.
 */
function admitBranches(run: WorkflowRun, stepId: string, cap: number, spent: number, held: number, neverAlone = false): 'start' | 'wait' {
  const rs = run.steps[stepId];
  const id = callIdOf(rs);
  const pending = (rs.branches ?? []).filter(b => b.state === 'pending' && !(rs.openCalls ?? []).some(c => c.attempt === id && c.branch === b.index));
  if (!pending.length) return 'start';
  // With an upper bound (call-bound.ts) every branch holds it, and no probe is needed to learn the price.
  const probe = neverAlone && !(amount(rs.attemptMaxUsd) > 0) && !(amount(rs.upperBoundUsd) > 0);
  // A probe is open: the rest wait for what it really costs.
  if (probe && (rs.openCalls ?? []).some(c => c.branch !== undefined)) return 'wait';
  const per = (neverAlone ? perCallUsd(rs, true, true) : amount(rs.estimateUsd) || amount(rs.attemptMaxUsd) || amount(rs.upperBoundUsd)) || expectedUsd(run, stepId, cap, spent, held);
  const admitted: number[] = [];
  let room = cap - spent - held;
  if (spent + held < cap) for (const b of pending) { if (per > room + EPSILON_USD || (probe && admitted.length)) break; admitted.push(b.index); room -= per; }
  if (!admitted.length && !neverAlone && !(amount(rs.upperBoundUsd) > 0) && per > cap && !aiCallOpen(run) && spent < cap) admitted.push(pending[0]!.index);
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
  return pastEveryCall(rs);
}

/** The first call id after every call the step has made, open or answered. A loop's next round starts from
 *  it, so the run as saved in the round before never reads as the end of a call of this one (step-work.ts). */
export function pastEveryCall(rs: WorkflowRunStep): number {
  return Math.max(callIdOf(rs), ...(rs.openCalls ?? []).map(c => c.attempt)) + 1;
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
  const at = noRoomComes(run, waitingIds);
  if (!at) return false;
  stopAtCostCap(run, at.stepId, nowIso, at.capUsd, at.spentUsd, at.neededUsd);
  return true;
}

/**
 * Whether the ai steps `waitingIds` wait for room that will not come: no call open that holds part of the
 * cap. Then the first of them in the definition's order, the cap in force, what the run spent and, when the
 * run had not spent the cap, the step's estimate that did not fit. Null while room may still come.
 */
export function noRoomComes(run: WorkflowRun, waitingIds: readonly string[]): { stepId: string; capUsd: number; spentUsd: number; neededUsd?: number } | null {
  const cap = runCapUsd(run);
  const first = run.defSnapshot.steps.find(s => waitingIds.includes(s.id));
  if (cap === null || !first || aiCallOpen(run)) return null;
  const spent = spentUsd(run);
  // With nothing held, only a step's own estimate can fail to fit before the cap is spent.
  const needed = spent < cap ? amount(run.steps[first.id]?.estimateUsd) : 0;
  return { stepId: first.id, capUsd: cap, spentUsd: spent, ...(needed > 0 ? { neededUsd: needed } : {}) };
}

/**
 * End the run at its cost cap, before the ai step `stepId` starts. The steps not yet finished are
 * skipped, as a cancel skips them: a task an agent is still working on finds its step no longer
 * waiting and ends there. `neededUsd` is the step's estimate when that is what did not fit.
 */
export function stopAtCostCap(run: WorkflowRun, stepId: string, nowIso: string, cap: number, spent: number, neededUsd?: number): void {
  closeOpenSteps(run, nowIso);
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
