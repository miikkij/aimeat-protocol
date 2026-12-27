/**
 * @file src/services/workflow/internal/engine-loops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The engine's half of a workflow's loops (models/workflow-loop.ts; workflow pipelines plan
 *   5.2, landing L3). When a loop's last step has ended well (green, or not taken by its `when`) and every
 *   step of its block has too, the loop decides: a `for` loop runs its block again until its count, a
 *   `while` loop asks its condition and runs again while it holds, up to its limit. Running again resets
 *   every step of the block to pending with the reset a rerun uses (engine-rerun.ts freshStep): a new
 *   task, a new timeout, the cost already spent kept on the step, so the run's cost cap counts every
 *   round. The round is the run variable `{round_<id>}`.
 *
 *   AT THE LIMIT. A while loop whose condition still holds after its last allowed round puts its last
 *   step on hold (`waiting-human`) with a question to the workflow's owner: the run's holder, or for a
 *   workspace workflow the owner its definition names. The answer goes through the answer route and
 *   aimeat_workflow_answer like any question: `accept` ends the loop and the run goes on, `more` with the
 *   number in `other` gives that many rounds more (the loop's rounds stay within LOOP_MAX_ROUNDS), `stop`
 *   cancels the run. The question has no timeout: only its owner, or a cancel, ends it.
 *
 *   NO SILENT LOOP ON FAILURE. A failed step inside the block ends the loop (`failed`), and the run ends as
 *   it does today; a rerun of the failed step opens the loop again in the round it was in. A retry
 *   (step.retry) works inside a round as before.
 *
 *   THE RUN LOG. Before the engine changes the loop's state it saves the run log of what happened so far
 *   (`flush`), so a step's events of one round are in the log before the events of the next.
 *
 *   A RESTART. Every decision reads the run record, and every pass of the engine (tick) asks the loops
 *   first, so a run restarted mid-loop goes on from the state it was saved in.
 *   NO PROGRESS. When a round of a loop (for or while) whose block spends AI ends and the loop would run another,
 *   and every paid step produced what it produced in the round before (loop-progress.ts), the loop ends by
 *   default (`no-progress`), the run goes on after it, and the holder is told once per run. With the
 *   definition's on_no_progress 'ask' the last step goes on hold instead, with the question `continue` or
 *   `stop` (`human.noProgress`, the loop `asking: 'no-progress'`), put to the same person as the limit
 *   question (cost guards, landing L4b; decision 2026-12-08 "Kulusuojat eivät pysäytä ajoa odottamaan
 *   ihmistä oletuksena").
 * @structure LoopDeps · initLoops · advanceLoops · answerLoopLimit
 * @usage const changed = await advanceLoops(deps, ownerGhii, run, ctx, now);   // engine.ts tick
 * @version-history
 *   v1.4.0 -- 2026-12-25 -- A next round cancels the child run a branch of the round before still waits for (dropChild).
 *   v1.3.0 -- 2026-12-23 -- Security review portion 39: a condition whose key cannot be built fails the loop's last step with
 *     the reason (F-19cbc959ce), a condition with no verdict leaves the loop undecided (it ended the loop), and the
 *     judge's verdict on a condition is kept for the round (F-d0051034e2). The stop at a loop's question skips the open
 *     steps through join-rule.ts closeOpenSteps, and the state sets are the ones there (coherence C1).
 *   v1.2.1 -- 2026-12-22 -- A round numbers its calls after every call the round before may have made (run-cost.ts
 *     pastEveryCall), so its live calls are not taken for ended ones (security review portion 31, round 6).
 *   v1.2.0 -- 2026-12-08 -- No progress in a loop that spends AI: the loop ends by default (tellNoProgress), or with
 *     on_no_progress 'ask' the question (askNoProgress, answerNoProgress);
 *     the limit question and it share askOwner and stopAtLoop, moved out of askAtLimit and answerLoopLimit unchanged
 *     (cost guards, workflow pipelines plan, landing L4b). limitAskees moved unchanged to limit-askees.ts and is
 *     re-exported; the no-progress notice also goes to the members who pay a step (security review of L4b, F4).
 *   v1.1.1 -- 2026-12-08 -- answerLoopLimit writes only to a step the run itself holds (CodeQL alerts 1868, 1869).
 *   v1.1.0 -- 2026-12-08 -- A block step skipped for no failure (an empty fan-out list, a join's cancel) has ended
 *     well, so the loop decides (join-rule.ts endedWell; workflow pipelines plan, landing L4).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L3).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { LOOP_MAX_ROUNDS, loopRoundVar, type WorkflowLoop, type WorkflowRunLoop } from '../../../models/workflow-loop.js';
import type { StepState, WorkflowDef, WorkflowHumanQuestion, WorkflowRun, WorkflowRunStep } from '../../../models/workflow-schemas.js';
import type { WorkflowChildRef } from '../../../models/workflow-subflow.js';
import type { SignalEvalCtx } from '../signal-eval.js';
import { evalSignal, keyFailure } from './engine-observe.js';
import { failDownstream } from './engine-readiness.js';
import { setFailure } from './step-outcome.js';
import { freshStep } from './engine-rerun.js';
import { pastEveryCall } from '../run-cost.js';
import { loopBlocks } from './loop-validation.js';
import { closeOpenSteps, endedWell, FAILED_STEP_STATES, LIVE_RUN_STATES } from './join-rule.js';
import { paidInBlock, roundPrints, sameOutput } from './loop-progress.js';
import { tellAskees } from './team-doer.js';
import { limitAskees } from './limit-askees.js';
import { tellPaying, judgeHeld } from './cost-guards.js';
import { notify } from '../../notify.js';
import { openItemLink } from '../../notifications/links.js';
import { loc } from '../../workflow-authority/engine-util.js';
import { logger } from '../../../utils/logger.js';

/** What the loop half needs of the engine: its storage, config, a save of the run log before a change, and the word to the owner of a step that failed. */
export interface LoopDeps { storage: Storage; config: AimeatConfig; flush: () => Promise<void>; onFail?: (stepId: string) => Promise<void>;
  /** Cancel a child run that a branch of the round before still waits for: the next round starts its own (engine-child.ts). */
  dropChild?: (child: WorkflowChildRef) => void }

const ANSWERS = new Set(['accept', 'more', 'stop']);

/** A loop's state at the start of a run, and the count a `for` loop reads from its variable. */
function startState(l: WorkflowLoop, vars: Record<string, string>): WorkflowRunLoop | string {
  if (l.kind !== 'for') return { round: 1, status: 'running', total: 1 };
  const raw = typeof l.count === 'number' ? l.count : vars[String(l.count ?? '').replace(/^\{|\}$/g, '')];
  const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isInteger(n) || n < 1 || n > (l.max ?? 1)) {
    return `loop "${l.id}": its count ${typeof l.count === 'string' ? `${l.count} is "${String(raw ?? '')}"` : n}; it must be a whole number from 1 to the loop's max ${l.max ?? 1}`;
  }
  return { round: 1, status: 'running', count: n, total: 1 };
}

/** The rounds a loop may run in one pass of the loops around it: a for loop's count, a while loop's max plus the rounds its owner added. */
function limitOf(l: WorkflowLoop, st: WorkflowRunLoop | undefined): number {
  if (l.kind === 'for') return st?.count ?? (typeof l.count === 'number' ? l.count : l.max ?? 1);
  return (l.max ?? 1) + (st?.extra ?? 0);
}

/**
 * The most a loop's limit may be, so that no step runs more than LOOP_MAX_ROUNDS times in the run: the
 * cap divided by the limits of the loops around it, and by the largest product of limits along a chain
 * of loops inside it. A step inside nested loops runs at most the product of their limits, because a
 * loop's added rounds stay with it from one round of the loop around it to the next.
 */
export function roundCap(run: Pick<WorkflowRun, 'defSnapshot' | 'loops'>, l: WorkflowLoop, blocks = loopBlocks(run.defSnapshot)): number {
  const all = run.defSnapshot.loops ?? [];
  const B = blocks.get(l.id) ?? [];
  const within = (inner: string[], outer: string[]): boolean => inner.every(s => outer.includes(s));
  const lim = (x: WorkflowLoop): number => limitOf(x, run.loops?.[x.id]);
  const others = all.filter(o => o.id !== l.id && blocks.has(o.id));
  const around = others.filter(o => within(B, blocks.get(o.id)!));
  const inside = others.filter(o => within(blocks.get(o.id)!, B));
  const chain = (o: WorkflowLoop): number => inside.filter(p => within(blocks.get(o.id)!, blocks.get(p.id)!)).reduce((n, p) => n * lim(p), 1);
  const product = around.reduce((n, o) => n * lim(o), 1) * Math.max(1, ...inside.map(chain));
  return Math.floor(LOOP_MAX_ROUNDS / product);
}

/** The rounds the owner may still add to a loop at its limit question. */
const roomOf = (run: WorkflowRun, l: WorkflowLoop, st: WorkflowRunLoop): number => Math.max(0, roundCap(run, l) - limitOf(l, st));

/**
 * Would another round of this loop take a step past LOOP_MAX_ROUNDS runs in this run? Every round a loop
 * starts, its own and the round 1 of each loop inside it that the next round starts over, counts in its
 * `total`, which never goes back. The limits keep the totals within the cap; this is the check that
 * holds when they do not.
 */
function pastTheCap(run: WorkflowRun, l: WorkflowLoop, blocks: Map<string, string[]>): boolean {
  const B = blocks.get(l.id) ?? [];
  return (run.defSnapshot.loops ?? []).some(o => {
    const b = blocks.get(o.id);
    return !!b && b.every(s => B.includes(s)) && (run.loops?.[o.id]?.total ?? run.loops?.[o.id]?.round ?? 1) + 1 > LOOP_MAX_ROUNDS;
  });
}

/** Every loop's state at the start of a run, or why the run does not start (a count variable out of range). */
export function initLoops(def: WorkflowDef, vars: Record<string, string>): { loops?: Record<string, WorkflowRunLoop>; error?: string } {
  if (!def.loops?.length) return {};
  const loops: Record<string, WorkflowRunLoop> = {};
  for (const l of def.loops) {
    const st = startState(l, vars);
    if (typeof st === 'string') return { error: st };
    loops[l.id] = st;
  }
  return { loops };
}

/** Run the block again: each step back to pending with what it wrote kept as previousWrites, the round on, the loops inside from round 1. */
function nextRound(deps: LoopDeps, run: WorkflowRun, l: WorkflowLoop, st: WorkflowRunLoop, blocks: Map<string, string[]>): void {
  const block = blocks.get(l.id) ?? [];
  for (const id of block) {
    const prev = run.steps[id];
    if (!prev) continue;
    for (const b of prev.branches ?? []) if (b.child?.runId && !b.child.status) deps.dropChild?.({ ...b.child });
    // The round is saved only after its first dispatch, so its calls have ids of their own (step-work.ts).
    const next: WorkflowRunStep = { ...freshStep(prev), callBase: pastEveryCall(prev) };
    if (prev.writes?.length) next.previousWrites = [...prev.writes];
    run.steps[id] = next;
  }
  st.round += 1;
  st.total = (st.total ?? st.round - 1) + 1;
  run.vars[loopRoundVar(l.id)] = String(st.round);
  for (const inner of run.defSnapshot.loops ?? []) {
    const b = blocks.get(inner.id);
    if (inner.id === l.id || !b || !b.every(x => block.includes(x)) || !run.loops?.[inner.id]) continue;
    const was = run.loops[inner.id]!;
    // It starts over at round 1; the rounds its owner added stay, and its total goes on counting.
    run.loops[inner.id] = {
      round: 1, status: 'running', total: (was.total ?? was.round) + 1,
      ...(was.count !== undefined ? { count: was.count } : {}), ...(was.extra ? { extra: was.extra } : {}),
    };
    run.vars[loopRoundVar(inner.id)] = '1';
  }
}

// limitAskees moved unchanged to limit-askees.ts (security review of L4b, F2) and is re-exported here.
export { limitAskees };

/** Put the loop's last step on hold with the limit question to the workflow's owner, and tell them. */
async function askAtLimit(deps: LoopDeps, ownerGhii: string, run: WorkflowRun, l: WorkflowLoop, st: WorkflowRunLoop, now: string): Promise<void> {
  // No more rounds when one more round would take a step past the cap, whatever the limits say.
  const room = pastTheCap(run, l, loopBlocks(run.defSnapshot)) ? 0 : roomOf(run, l, st);
  await askOwner(deps, ownerGhii, run, l, st, now, 'limit', {
    header: 'Loop limit',
    prompt: `Loop "${l.id}" has run ${st.round} rounds, its limit, and its condition still holds. Accept the current result, `
      + (room > 0 ? `give it more rounds (write how many in other, 1 to ${room}), ` : '') + 'or stop the run?',
    options: [
      { id: 'accept', label: 'Accept the current result' },
      ...(room > 0 ? [{ id: 'more', label: 'Give more rounds' }] : []),
      { id: 'stop', label: 'Stop the run' },
    ],
    allowOther: room > 0,
  });
}

/**
 * A round of a loop that spends AI produced what the round before did in every paid step (loop-progress.ts):
 * ask the owner whether to go on before another round is paid for (cost guards, landing L4b).
 */
async function askNoProgress(deps: LoopDeps, ownerGhii: string, run: WorkflowRun, l: WorkflowLoop, st: WorkflowRunLoop, now: string, paid: string[]): Promise<void> {
  await askOwner(deps, ownerGhii, run, l, st, now, 'no-progress', {
    header: 'No progress',
    prompt: `Round ${st.round} of loop "${l.id}" produced the same output as round ${st.round - 1} in its paid steps (${paid.map(p => `"${p}"`).join(', ')}). `
      + 'Another round would likely pay for the same result again. Continue with the next round, or stop the run?',
    options: [{ id: 'continue', label: 'Continue with the next round' }, { id: 'stop', label: 'Stop the run' }],
    allowOther: false,
  });
}

/** A loop ended for no progress (the default): the run's holder is told, once per run. */
async function tellNoProgress(deps: LoopDeps, ownerGhii: string, run: WorkflowRun, l: WorkflowLoop, st: WorkflowRunLoop, paid: string[]): Promise<void> {
  if (run.costGuard?.noProgressAt) return;
  run.costGuard = { ...(run.costGuard ?? {}), noProgressAt: new Date().toISOString() };
  const name = loc(run.defSnapshot.title) || run.workflowId;
  const vars = { name, loop: l.id, round: st.round, steps: paid.map(p => `"${p}"`).join(', ') };
  const notice = {
    type: 'workflow_no_progress', title: `Workflow "${name}": a loop ended with no progress`,
    body: `Round ${st.round} of loop "${l.id}" produced the same as the round before in ${vars.steps}, so the loop ended and the run went on.`,
    link: openItemLink('workflows', run.workflowId), i18n: { key: 'workflow_no_progress', vars },
  };
  try { await notify(deps.storage, ownerGhii, notice); } catch (err) { logger.warn('workflow loop: the holder was not told of the loop with no progress', { error: String(err) }); }
  // In a workspace workflow, the members whose AI account pays a step are told too (security review of L4b, F4).
  await tellPaying(deps, ownerGhii, run, notice);
}

/** Put the loop's last step on hold with a question to the workflow's owner, and tell them. */
async function askOwner(
  deps: LoopDeps, ownerGhii: string, run: WorkflowRun, l: WorkflowLoop, st: WorkflowRunLoop, now: string,
  asking: NonNullable<WorkflowRunLoop['asking']>, question: WorkflowHumanQuestion,
): Promise<void> {
  const rs = run.steps[l.last]!;
  const step = run.defSnapshot.steps.find(s => s.id === l.last)!;
  const scope = run.defSnapshot.scope;
  st.held = rs.state; st.status = 'asking'; st.asking = asking;
  rs.state = 'waiting-human';
  const mark = asking === 'no-progress' ? { noProgress: true } : {};
  if (scope) {
    const to = await limitAskees(deps, scope);
    rs.human = { question, askedAt: now, to, loop: l.id, ...mark };
    await tellAskees(deps.storage, deps.config.nodeId, run, step, rs.human, to, 'asked');
    return;
  }
  rs.human = { question, askedAt: now, loop: l.id, ...mark };
  const name = loc(run.defSnapshot.title) || run.workflowId;
  const options = question.options.map(o => o.label).join(' / ');
  try {
    await notify(deps.storage, ownerGhii, {
      type: 'workflow_input_needed', title: 'Workflow needs your input', body: `${name}: ${question.prompt} [${options}]`,
      link: openItemLink('workflows', run.workflowId),
      i18n: { key: 'workflow_input_needed', vars: { name, step: l.last, question: question.prompt, options } },
    });
  } catch (err) { logger.warn('workflow loop: the owner was not told of the limit question', { error: String(err) }); }
}

/**
 * Ask every loop of the run whether it runs its block again, innermost first. Called at the start of each
 * pass of the engine's tick, before the ready steps are computed, so a step after a loop's last step
 * never starts before the loop has decided. Returns true when it changed the run.
 */
export async function advanceLoops(deps: LoopDeps, ownerGhii: string, run: WorkflowRun, ctx: SignalEvalCtx, now: string): Promise<boolean> {
  const def = run.defSnapshot;
  if (!def.loops?.length || !run.loops) return false;
  const blocks = loopBlocks(def);
  const order = [...def.loops].sort((a, b) => (blocks.get(a.id)?.length ?? 0) - (blocks.get(b.id)?.length ?? 0));
  let changed = false;
  for (const l of order) {
    const st = run.loops[l.id];
    const block = blocks.get(l.id);
    if (!st || !block) continue;
    const failed = block.some(id => FAILED_STEP_STATES.has(run.steps[id]?.state as StepState));
    // A rerun of the failed step opened the block again: the loop goes on in the round it was in.
    if (st.status === 'ended' && st.endReason === 'failed' && !failed) { st.status = 'running'; delete st.endReason; changed = true; }
    if (st.status !== 'running') continue;
    const end = async (reason: NonNullable<WorkflowRunLoop['endReason']>): Promise<void> => {
      await deps.flush(); st.status = 'ended'; st.endReason = reason; changed = true;
    };
    if (failed) { await end('failed'); continue; }
    // Ended well: produced, not taken, or skipped for no failure (an empty fan-out list, a join's cancel; join-rule.ts).
    if (!block.every(id => endedWell(run.steps[id]))) continue;
    const capped = pastTheCap(run, l, blocks);
    if (l.kind === 'for') {
      if (st.round >= (st.count ?? 1)) { await end('count-reached'); continue; }
      if (capped) { await end('limit-reached'); continue; }
    } else {
      const last = run.steps[l.last]!;
      const holds = await evalSignal(l.while, ctx, new Set<string>(), last);
      // No verdict: the judge may not be asked now, or its call did not fit the cap (cost-guards.ts judgeHeld). The loop asks again later.
      if (holds.held || judgeHeld(run, last)) return true;
      const unread = keyFailure(holds, 'condition');
      if (unread) {
        // The condition can never be read in this run: the loop's last step fails with the reason, and the loop with it.
        await deps.flush();
        last.state = 'output-red'; last.endedAt = now; setFailure(last, unread, now);
        failDownstream(run, l.last);
        await end('failed');
        await deps.onFail?.(l.last);
        continue;
      }
      if (!holds.ok) { await end('condition-false'); continue; }
      if (capped || st.round >= (l.max ?? 1) + (st.extra ?? 0)) {
        await deps.flush();
        if (!LIVE_RUN_STATES.has(run.status)) return true;
        await askAtLimit(deps, ownerGhii, run, l, st, now);
        changed = true;
        continue;
      }
    }
    // A round of paid steps that produced what the round before did: ask before paying for another (loop-progress.ts).
    const paid = paidInBlock(run, block);
    if (paid.length) {
      const prints = await roundPrints(deps, ownerGhii, run, paid);
      const same = sameOutput(st.prints, prints);
      st.prints = prints; changed = true;
      if (same && run.defSnapshot.on_no_progress === 'ask') {
        await deps.flush();
        if (!LIVE_RUN_STATES.has(run.status)) return true;
        await askNoProgress(deps, ownerGhii, run, l, st, now, paid);
        continue;
      }
      // By default the loop ends and the run goes on after it; nobody is waited for (the holder is told once).
      if (same) { await end('no-progress'); await tellNoProgress(deps, ownerGhii, run, l, st, paid); continue; }
    }
    await deps.flush();
    // The run log was full and the run stopped (run-log.ts): no round starts after that.
    if (!LIVE_RUN_STATES.has(run.status)) return true;
    nextRound(deps, run, l, st, blocks);
    changed = true;
  }
  return changed;
}

export type LoopAnswer = { picks: string[]; other?: string; by: string; byIsHuman?: boolean };
export type LoopAnswerResult = { ok: true; stopped: boolean } | { ok: false; code: 'NOT_WAITING' | 'BAD_ANSWER'; error: string };

/**
 * The owner's answer to a loop's limit question (engine.ts onHumanAnswer, after the answer was checked
 * against the pinned question and against who was asked). `accept` ends the loop, `more` gives the
 * number of rounds in `other` and runs the block again, `stop` cancels the run: the caller saves it
 * without a pass of the engine when `stopped`.
 */
export async function answerLoopLimit(deps: LoopDeps, run: WorkflowRun, stepId: string, answer: LoopAnswer): Promise<LoopAnswerResult> {
  // The step id comes with the answer. Only a step of this run is written to: `__proto__` or any
  // inherited name would make the writes below land on Object.prototype (CodeQL prototype-polluting-assignment).
  if (stepId === '__proto__' || stepId === 'constructor' || stepId === 'prototype' || !Object.hasOwn(run.steps, stepId)) {
    return { ok: false, code: 'NOT_WAITING', error: `step "${stepId}" is not waiting for a loop's answer` };
  }
  const rs = run.steps[stepId]!;
  const loopId = rs.human?.loop;
  const l = run.defSnapshot.loops?.find(x => x.id === loopId);
  const st = loopId ? run.loops?.[loopId] : undefined;
  if (!l || !st || st.status !== 'asking') return { ok: false, code: 'NOT_WAITING', error: `step "${stepId}" is not waiting for a loop's answer` };
  // Exactly one of the three, before anything is written: an answer with no pick is no stop.
  const pick = answer.picks.length === 1 ? answer.picks[0]! : '';
  if (st.asking === 'no-progress') return answerNoProgress(deps, run, l, st, rs, pick, answer);
  if (!ANSWERS.has(pick)) return { ok: false, code: 'BAD_ANSWER', error: 'pick exactly one of accept, more (with the number of rounds in other) or stop' };
  const room = pastTheCap(run, l, loopBlocks(run.defSnapshot)) ? 0 : roomOf(run, l, st);
  const n = Number(String(answer.other ?? '').trim());
  if (pick === 'more' && (!Number.isInteger(n) || n < 1 || n > room)) {
    return { ok: false, code: 'BAD_ANSWER', error: room > 0
      ? `more rounds: write in "other" a whole number from 1 to ${room}, so no step of the run runs more than ${LOOP_MAX_ROUNDS} times`
      : `no more rounds fit: another round would run a step more than ${LOOP_MAX_ROUNDS} times in this run. Accept or stop` };
  }
  const now = new Date().toISOString();
  rs.human = {
    ...rs.human!, answeredAt: now,
    answer: { picks: answer.picks, pick, ...(answer.other !== undefined ? { other: answer.other } : {}), by: answer.by, ...(answer.byIsHuman ? { byIsHuman: true } : {}) } as NonNullable<NonNullable<WorkflowRunStep['human']>['answer']>,
  };
  rs.state = (st.held as StepState | undefined) ?? 'green';
  delete st.held; delete st.asking;
  await deps.flush();
  if (pick === 'accept') { st.status = 'ended'; st.endReason = 'accepted'; return { ok: true, stopped: false }; }
  if (pick === 'more') {
    st.extra = (st.extra ?? 0) + n; st.status = 'running';
    nextRound(deps, run, l, st, loopBlocks(run.defSnapshot));
    return { ok: true, stopped: false };
  }
  return stopAtLoop(run, l, st, now, `Stopped at the limit of loop "${l.id}" by the workflow's owner.`);
}

/** End the loop and cancel the run: its open steps are skipped. The caller saves it without a pass. */
function stopAtLoop(run: WorkflowRun, l: WorkflowLoop, st: WorkflowRunLoop, now: string, reason: string): LoopAnswerResult {
  st.status = 'ended'; st.endReason = 'stopped';
  closeOpenSteps(run, now);
  run.status = 'cancelled'; run.endedAt = now;
  run.reason = reason;
  return { ok: true, stopped: true };
}

/** The answer to a loop's no-progress question: `continue` runs the next round, `stop` cancels the run. Checked before anything is written. */
async function answerNoProgress(
  deps: LoopDeps, run: WorkflowRun, l: WorkflowLoop, st: WorkflowRunLoop, rs: WorkflowRunStep, pick: string, answer: LoopAnswer,
): Promise<LoopAnswerResult> {
  if (pick !== 'continue' && pick !== 'stop') return { ok: false, code: 'BAD_ANSWER', error: 'pick exactly one of continue or stop' };
  const now = new Date().toISOString();
  rs.human = {
    ...rs.human!, answeredAt: now,
    answer: { picks: answer.picks, pick, by: answer.by, ...(answer.byIsHuman ? { byIsHuman: true } : {}) } as NonNullable<NonNullable<WorkflowRunStep['human']>['answer']>,
  };
  rs.state = (st.held as StepState | undefined) ?? 'green';
  delete st.held; delete st.asking;
  await deps.flush();
  if (pick === 'stop') return stopAtLoop(run, l, st, now, `Stopped by the workflow's owner: round ${st.round} of loop "${l.id}" made no progress.`);
  st.status = 'running';
  nextRound(deps, run, l, st, loopBlocks(run.defSnapshot));
  return { ok: true, stopped: false };
}
