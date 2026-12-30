/**
 * @file src/services/workflow/internal/engine-fanout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The engine's half of a fan-out step (models/workflow-fanout.ts; workflow pipelines plan 5.3,
 *   landing L4): an agent or ai step run once per item of a list.
 *
 *   THE LIST is read when the step's turn comes, after its `when`, its input check and its doer's consent
 *   (one consent per step, asked at every dispatch as before): from a record (`from_key`, read the way the
 *   step's checks read, so a workspace workflow reads the workspace) or a run variable holding a JSON list
 *   (`from_var`), at `path` inside it. An empty list skips the step with the reason `empty-list`, which is
 *   no failure: the steps after it run. A list longer than `max` fails the step LIST_TOO_LONG and nothing
 *   is dispatched. A missing record or a value that is no list fails it LIST_NOT_FOUND or LIST_NOT_ARRAY,
 *   an item over BRANCH_VALUE_MAX characters LIST_ITEM_TOO_LARGE, and an item that would make a key the
 *   node trusts, or a key with `*` or `::`, BRANCH_KEY_REFUSED. These are `input-red`: the step did not start.
 *
 *   THE BRANCHES are kept on the step (WorkflowRunStep.branches) in the run record, so a restart goes on
 *   from them. Each branch is dispatched with the run seen through its own variables (branchRunView):
 *   an agent step gives one task per agent per branch, whose scope carries the branch's variables, its
 *   own deliverable_key and `workflow-branch`; an ai step makes one model call per branch, each with its
 *   own mark on the cost cap (run-cost.ts). A branch is green when the step's success signal, read with
 *   the branch's variables, holds after its work answered.
 *
 *   THE STEP is green when enough branches produced: all of them, or as `for_each.join` says (`any`,
 *   `count`). With `rest: cancel` the branches still open are skipped then. When the join can no longer
 *   hold, the step fails JOIN_UNREACHABLE (output-red), or, with a retry left, waits for its open
 *   branches and then dispatches again only the branches that failed. The watchdog greens a branch whose
 *   output arrived late and times out the branches still open after the step's timeout_min.
 * @structure FanDeps · branchResolved · prepareBranches · NodeWork, Defer · dispatchBranches · dispatchWaitingBranches ·
 *   decideBranches · branchAnswered · waitsForTasks · branchTaskEnded · sweepBranches
 * @usage if (step.for_each) await prepareBranches(...);   // engine-pass.ts runPass, then dispatchBranches
 * @version-history
 *   2026-12-30 — A join that decides while the agent's computer is away names the tasks of the branches it let go (tasksToEnd).
 *   2026-12-29 — A decided step has no wait for a computer left on it.
 *   2026-12-29 — A branch's time does not run while its agent's computer is away (computer-wait.ts).
 *   v1.7.0 -- 2026-12-25 -- sweepBranches also times out a branch that goes on after its step is green.
 *   v1.6.0 -- 2026-12-25 -- A branch that answers after its step is green gets its own end state for an agent's task too,
 *     and also when the run has ended by then (waitsForTasks; judgeBranch asks no judge for an ended run).
 *   v1.5.0 -- 2026-12-24 -- A list held for its content risk marks fails the step CONTENT_HELD, asked for the
 *     member the step's work is done by.
 *   v1.4.1 -- 2026-12-23 -- The list's label is asked for the principal the run acts for; a hidden list fails the step
 *     CLASSIFIED, as a hidden input_keys record does (security review portion 39, coherence C3).
 *   v1.4.0 -- 2026-12-23 -- Security review portion 39: a branch's model call is handed to the pass, which starts it after the
 *     save (Defer; F-8c13c8c0ef); a branch waiting for room asks the run's authority before its hold (F-b0ca80bb28); the
 *     watchdog leaves a branch whose workspace requires a model report to its task's end (F-db5fb05362); a check with no
 *     verdict now leaves the branch as it is (F-52b550b562).
 *   v1.3.1 -- 2026-12-22 -- An ai branch's call names its branch, so a branch that ended is not sent (step-work.ts; security review portion 31, round 5).
 *   v1.3.0 -- 2026-12-09 -- Security review of L5: a sub-workflow step's fan-out starts at most CHILD_STARTS_PER_PASS child
 *     runs a pass and asks for another pass for the rest (dispatchWaitingBranches starts them); an ai fan-out is staged
 *     under its tree's cap as under its own (runCapUsd), and its calls are held in the tree's spend record (treeAdmit).
 *   v1.2.0 -- 2026-12-08 -- A branch whose check's judge call did not fit the cap gets no verdict (cost-guards.ts
 *     judgeHeld; security review of L4b, F2).
 *   v1.1.0 -- 2026-12-08 -- Security review of L4: under a cost cap an ai fan-out starts only the branches whose call
 *     got a hold and starts more as answers give room back (dispatchWaitingBranches, F1), and a branch's time runs
 *     from its own dispatch; a list whose items give two branches one output key is refused (F5); a late ai branch
 *     of a step already green writes and judges its result without changing the step (F6); branches never started
 *     when the step is green are skipped (`join-met`).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4).
 */
import type { AgentTaskRecord } from '../../../storage/interface.js';
import { isTerminalTaskStatus } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../../models/workflow-schemas.js';
import { BRANCH_VALUE_MAX, branchVars, branchRunView, joinNeed, type WorkflowRunBranch } from '../../../models/workflow-fanout.js';
import { isKeyPattern, type MemoryValue, type SignalEvalCtx } from '../signal-eval.js';
import { evalSignal, type Observed } from './engine-observe.js';
import { template } from '../../workflow-authority/engine-util.js';
import { atPath } from '../engine-step-rows.js';
import { collectSignalKeys, reservedStepKeys, reservedStepKeyErrors, type ResolvedStep } from '../store.js';
import { setFailure, checkFailure, noteAnswer, cleanFailureMessage, failureOf, type AnswerInfo, type StepFailureInput } from './step-outcome.js';
import { dispatchStep, onStepFail, type StepDeps, type OnPushTerminal } from './engine-steps.js';
import { dispatchAiStep } from './engine-ai-step.js';
import { markCallOpen, branchCallOpen, callIdOf, staleCall, runCapUsd, admitAiStep } from '../run-cost.js';
import { CHILD_STARTS_PER_PASS } from '../../../models/workflow-subflow.js';
import { judgeHeld } from './cost-guards.js';
import { LIVE_RUN_STATES } from './join-rule.js';
import { hasLlmLeaf } from './cost-paid.js';
import { writeResultFailure, type ResultWrite } from './engine-answer.js';
import { agentStepReport, agentTaskFailure, modelReportMissing } from './agent-step-report.js';
import { failDownstream } from './engine-readiness.js';
import { doerOwnerOf } from './team-doer.js';

/** What the fan-out half needs of the engine: its services, the run's holder, the run, its pinned signals and its check context. */
export interface FanDeps extends StepDeps {
  ownerGhii: string;
  run: WorkflowRun;
  resolved: Map<string, ResolvedStep>;
  ctx: SignalEvalCtx;
}

const OPEN = new Set<WorkflowRunBranch['state']>(['pending', 'dispatched']);
const FAILED = new Set<WorkflowRunBranch['state']>(['failed', 'timed-out']);

/**
 * The resolved signals one branch is judged by: the step's own, with a deliverable key that names the
 * branch's variable. An offer's deliverable key knows nothing of the fan-out, so when it does not name
 * `{<as>}` or `{<as>_index}`, the first exact key of the success signal that does is the deliverable.
 */
export function branchResolved(step: Pick<WorkflowStep, 'for_each'>, r: ResolvedStep | undefined): ResolvedStep | undefined {
  const as = step.for_each?.as;
  if (!r || !as) return r;
  const mentions = (k: string | undefined): boolean => !!k && (k.includes(`{${as}}`) || k.includes(`{${as}_index}`));
  if (mentions(r.deliverableKey)) return r;
  const own = collectSignalKeys(r.success_signal).find(k => mentions(k) && !isKeyPattern(k));
  return own ? { ...r, deliverableKey: own } : r;
}

/** One item as its branch's variable: a string as it is, a number or a boolean as text, anything else as JSON. */
function itemValue(item: unknown): string {
  if (typeof item === 'string') return item;
  if (typeof item === 'number' || typeof item === 'boolean') return String(item);
  return JSON.stringify(item ?? null);
}

/** The key templates of the step a branch's variable can complete. */
function keyTemplates(step: WorkflowStep, r: ResolvedStep | undefined): string[] {
  const a = step.action;
  return [
    r?.deliverableKey, ...collectSignalKeys(r?.success_signal), step.feedback_key,
    ...(a?.kind === 'ai' ? [a.result_to_key, a.prompt_key, ...(a.input_keys ?? [])] : []),
  ].filter((k): k is string => !!k);
}

/** The list the step fans out over, or why there is none. */
async function readList(run: WorkflowRun, step: WorkflowStep, ctx: SignalEvalCtx, reads: Set<string>): Promise<{ list: unknown[] } | StepFailureInput> {
  const fe = step.for_each!;
  let value: unknown;
  let where: string;
  if (fe.from_var) {
    where = `variable {${fe.from_var}}`;
    const raw = run.vars?.[fe.from_var];
    if (raw === undefined || raw === '') return { code: 'LIST_NOT_FOUND', message: `${where} has no value, so the step has no list to fan out over` };
    try { value = JSON.parse(raw); } catch { return { code: 'LIST_NOT_ARRAY', message: `${where} is not a JSON list` }; }
  } else {
    const key = template(fe.from_key ?? '', run.vars ?? {});
    where = `"${key}"`;
    if (key.includes('::')) return { code: 'LIST_NOT_FOUND', message: `${where}: a list key does not hold "::"` };
    reads.add(key);
    let rec: MemoryValue | null;
    try { rec = await (ctx.readInput ? ctx.readInput(key, doerOwnerOf(run, step)) : ctx.read(key)); }
    catch (err) {
      const f = failureOf('LIST_NOT_READ', err);
      // Hidden from the agent the run acts for, or held from the AI that does the step: the step ends with it. Any other error goes on to the caller, as before.
      if (f.code !== 'CLASSIFIED' && f.code !== 'CONTENT_HELD') throw err;
      return f;
    }
    if (!rec) return { code: 'LIST_NOT_FOUND', message: `there is no record at ${where}, so the step has no list to fan out over` };
    value = rec.value;
  }
  const path = fe.path?.replace(/^\$\.?/, '');
  const list = path ? atPath(value, path) : value;
  if (!Array.isArray(list)) return { code: 'LIST_NOT_ARRAY', message: `${where}${path ? ` at "${path}"` : ''} is not a list` };
  return { list };
}

/**
 * Before a fan-out step is dispatched: its branches, from the list. `go` when branches wait to be
 * dispatched (read now, or kept from an earlier attempt, whose green branches stay green), `empty` when
 * the list was empty and the step is skipped, `failed` when the step failed `input-red` (the engine then
 * skips what comes after it and tells the owner).
 */
export async function prepareBranches(run: WorkflowRun, step: WorkflowStep, r: ResolvedStep | undefined, ctx: SignalEvalCtx, now: string): Promise<'go' | 'empty' | 'failed'> {
  const rs = run.steps[step.id]!;
  if (rs.branches?.some(b => b.state === 'pending')) return 'go';
  const fe = step.for_each!;
  const fail = (f: StepFailureInput): 'failed' => { rs.state = 'input-red'; rs.endedAt = now; setFailure(rs, f, now); return 'failed'; };
  const reads = new Set<string>(rs.reads);
  const got = await readList(run, step, ctx, reads);
  rs.reads = [...reads];
  if (!('list' in got)) return fail(got);
  const list = got.list;
  if (!list.length) { rs.state = 'skipped'; rs.skipReason = 'empty-list'; rs.endedAt = now; rs.branches = []; return 'empty'; }
  if (list.length > fe.max) return fail({ code: 'LIST_TOO_LONG', message: `The list has ${list.length} items and the step allows ${fe.max} branches (for_each.max), so nothing was dispatched` });
  const values = list.map(itemValue);
  const big = values.findIndex(v => v.length > BRANCH_VALUE_MAX);
  if (big >= 0) return fail({ code: 'LIST_ITEM_TOO_LARGE', message: `Item ${big} is ${values[big]!.length} characters; an item of a fan-out list is at most ${BRANCH_VALUE_MAX}` });
  const need = joinNeed(fe.join, values.length);
  if (need > values.length) return fail({ code: 'JOIN_UNREACHABLE', message: `The step needs ${need} branches to produce and the list has ${values.length} items` });
  // An item completes the step's keys: none may hold a star (a pattern) or "::" (another namespace),
  // and none may make a key the node trusts (store.ts reservedStepKeys, judged again with the item in).
  if (keyTemplates(step, r).some(t => t.includes(`{${fe.as}}`))) {
    const bad = values.findIndex(v => isKeyPattern(v) || v.includes('::'));
    if (bad >= 0) return fail({ code: 'BRANCH_KEY_REFUSED', message: `Item ${bad} completes the step's keys and holds "*" or "::", which a key may not hold` });
  }
  // Two branches with one output key would let one output satisfy both (security review of L4, F5).
  const br = branchResolved(step, r);
  const outputs = [br?.deliverableKey, ...collectSignalKeys(br?.success_signal)].filter((k): k is string => !!k && !isKeyPattern(k) && k.includes(`{${fe.as}}`));
  const firstOf = new Map<string, number>();
  for (let i = 0; i < values.length; i++) {
    for (const t of new Set(outputs)) {
      const key = template(t, { ...(run.vars ?? {}), ...branchVars(fe, { index: i, value: values[i]! }) });
      const j = firstOf.get(key);
      if (j !== undefined) return fail({ code: 'BRANCH_KEY_REFUSED', message: `Item ${i} gives the step the same output key as item ${j}, so one output would count for both; make the items unique or name {${fe.as}_index} in the key` });
      firstOf.set(key, i);
    }
  }
  for (let i = 0; i < values.length; i++) {
    const hits = reservedStepKeys([step], r ? [r] : [], { ...(run.vars ?? {}), ...branchVars(fe, { index: i, value: values[i]! }) }, run.keyPrefix ?? '');
    if (hits.length) return fail({ code: 'BRANCH_KEY_REFUSED', message: reservedStepKeyErrors(hits)[0]! });
  }
  rs.branches = values.map((value, index) => ({ index, value, state: 'pending' as const }));
  return 'go';
}

/**
 * Work of a step, or of one branch of it, that runs on this node (a model call, an extension action, a
 * package publish, a call of a connected app), marked on the run and not started yet: the engine's pass
 * starts it once the run is saved (engine-pass.ts). `call` is its id, by which its hold is given back when
 * it is never started.
 */
export interface NodeWork { step: WorkflowStep; call: number; branch?: number; start: () => void | Promise<void> }
/** Takes work to start after the save. Without one it starts at once. */
export type Defer = (work: NodeWork) => void;

/**
 * Dispatch every branch that waits: an agent step's tasks with the branch's variables, deliverable key
 * and `workflow-branch` in their scope, an ai step's model call with the branch's variables in its
 * templates, which `defer` gets to start after the save. Returns every task id of the step's branches,
 * which become the step's taskIds.
 */
export async function dispatchBranches(deps: StepDeps, ownerGhii: string, run: WorkflowRun, step: WorkflowStep, r: ResolvedStep | undefined, onPushTerminal: OnPushTerminal, defer?: Defer): Promise<string[]> {
  const rs = run.steps[step.id]!;
  const now = new Date().toISOString();
  const br = branchResolved(step, r);
  // Under a cost cap (its own, or its tree's) an ai step's branch starts only once admitAiStep gave its call a hold (run-cost.ts).
  const staged = step.action?.kind === 'ai' && runCapUsd(run) !== null;
  // A sub-workflow step starts at most CHILD_STARTS_PER_PASS child runs in one pass, and asks for another pass for the rest.
  let starts = step.action?.kind === 'workflow' ? CHILD_STARTS_PER_PASS : Infinity;
  for (const b of rs.branches ?? []) {
    if (b.state !== 'pending' || (staged && !branchCallOpen(rs, b.index))) continue;
    if (starts-- <= 0) { deps.again?.(ownerGhii, run); break; }
    const view = branchRunView(run, step, b.index);
    const onBranch: OnPushTerminal = (o, w, rid, s, ok, cost, call, write, info) => onPushTerminal(o, w, rid, s, ok, cost, call, write, info, b.index);
    if (step.action?.kind === 'ai') {
      const action = step.action;
      markCallOpen(rs, b.index);
      const start = (): void => dispatchAiStep(deps, ownerGhii, view, step, action, onBranch, b.index);
      if (defer) defer({ step, call: callIdOf(rs), branch: b.index, start }); else start();
      delete b.taskIds;
    } else {
      b.taskIds = await dispatchStep(deps, ownerGhii, view, step, br, onBranch, b.index);
    }
    b.state = 'dispatched'; b.startedAt = now;
    delete b.endedAt; delete b.failure;
  }
  return (rs.branches ?? []).flatMap(b => b.taskIds ?? []);
}

/**
 * After a pass of the engine: a dispatched fan-out ai step under a cost cap whose branches wait for room
 * starts the ones that fit now (admitAiStep), each answer having given its hold back. `may` asks the
 * run's principal before a dispatch, as for any step. Returns whether a branch was dispatched, and the
 * steps whose branches still wait with nothing admitted, which the engine hands to stopWhenNoRoomComes.
 */
export async function dispatchWaitingBranches(
  deps: StepDeps, ownerGhii: string, run: WorkflowRun, resolved: Map<string, ResolvedStep>, onPushTerminal: OnPushTerminal,
  may: (step: WorkflowStep) => Promise<boolean>, defer?: Defer,
): Promise<{ dispatched: boolean; waiting: string[] }> {
  const out = { dispatched: false, waiting: [] as string[] };
  // A fan-out sub-workflow step whose next child runs wait for this pass (CHILD_STARTS_PER_PASS in dispatchBranches).
  for (const step of run.defSnapshot.steps) {
    const rs = run.steps[step.id];
    if (!step.for_each || step.action?.kind !== 'workflow' || rs?.state !== 'dispatched' || !rs.branches?.some(b => b.state === 'pending')) continue;
    if (!(await may(step))) return out;
    await dispatchBranches(deps, ownerGhii, run, step, resolved.get(step.id), onPushTerminal, defer);
    out.dispatched = true;
  }
  if (runCapUsd(run) === null) return out;
  for (const step of run.defSnapshot.steps) {
    const rs = run.steps[step.id];
    if (!step.for_each || step.action?.kind !== 'ai' || rs?.state !== 'dispatched' || !rs.branches?.some(b => b.state === 'pending')) continue;
    // Asked before the admission: a hold taken for a branch that may not start would keep its room for good.
    if (!(await may(step))) return out;
    if (deps.admitPaid ? await deps.admitPaid(ownerGhii, run, step) : admitAiStep(run, step.id) === 'wait') { out.waiting.push(step.id); continue; }
    const before = rs.branches.filter(b => b.state === 'dispatched').length;
    await dispatchBranches(deps, ownerGhii, run, step, resolved.get(step.id), onPushTerminal, defer);
    if (rs.branches.filter(b => b.state === 'dispatched').length > before) out.dispatched = true;
  }
  return out;
}

/**
 * The step's join over its branches, after a branch ended: `green` (enough produced; with `rest: cancel`
 * the open ones are skipped), `retry` (it can no longer hold, a retry is left and no branch is open: the
 * failed branches wait to be dispatched again), `red` (it can no longer hold: output-red, JOIN_UNREACHABLE),
 * or null (it waits for more branches).
 */
export function decideBranches(step: WorkflowStep, rs: WorkflowRunStep, now: string): 'green' | 'red' | 'retry' | null {
  const open = (rs.branches ?? []).filter(b => OPEN.has(b.state));
  const said = decided(step, rs, now);
  if (said && rs.waitingComputer) {
    // The branches the join let go have tasks the computer has not started: the run's save ends them (computer-wait.ts endClosedTasks).
    const letGo = open.filter(b => b.state === 'skipped').flatMap(b => b.taskIds ?? []);
    if (letGo.length) rs.tasksToEnd = [...(rs.tasksToEnd ?? []), ...letGo];
    // The sweep brings the wait for the agent's computer up to now only while the step is dispatched, so a mark
    // left on a decided step would hold its open branches for good.
    delete rs.waitingComputer;
  }
  return said;
}

function decided(step: WorkflowStep, rs: WorkflowRunStep, now: string): 'green' | 'red' | 'retry' | null {
  const fe = step.for_each;
  const bs = rs.branches ?? [];
  if (!fe || rs.state !== 'dispatched') return null;
  const need = joinNeed(fe.join, bs.length);
  const green = bs.filter(b => b.state === 'green').length;
  const open = bs.filter(b => OPEN.has(b.state)).length;
  const skipOpen = (reason: string): void => {
    for (const b of bs) if (OPEN.has(b.state)) { b.state = 'skipped'; b.skipReason = reason; b.endedAt = now; }
  };
  if (green >= need) {
    // A branch never started (waiting for room under the cost cap) does not start once the step is done.
    for (const b of bs) if (b.state === 'pending') { b.state = 'skipped'; b.skipReason = 'join-met'; b.endedAt = now; }
    if (fe.join?.rest === 'cancel') skipOpen('join-cancelled');
    rs.state = 'green'; rs.endedAt = now;
    return 'green';
  }
  if (green + open >= need) return null;
  const retry = !!step.retry && rs.attempt < step.retry.max;
  // Let the branches still open finish before the failed ones are dispatched again.
  if (retry && open > 0) return null;
  const failed = bs.filter(b => FAILED.has(b.state));
  const failure = {
    code: 'JOIN_UNREACHABLE',
    message: `${green} of ${bs.length} branches produced and the step needs ${need}; failed: ${failed.slice(0, 5).map(b => `#${b.index} ${b.failure?.code ?? b.state}`).join(', ')}${failed.length > 5 ? ', ...' : ''}`,
  };
  setFailure(rs, failure, now);
  if (retry) {
    rs.attempt += 1; rs.state = 'pending'; rs.taskIds = undefined;
    rs.notBefore = new Date(Date.now() + step.retry!.backoff_min * 60_000).toISOString();
    for (const b of failed) { b.state = 'pending'; delete b.taskIds; }
    return 'retry';
  }
  skipOpen('step-failed');
  rs.state = 'output-red'; rs.endedAt = now;
  return 'red';
}

/** Decide the step after a branch changed, and fail its subtree and tell the owner when it went red. */
async function settleStep(fd: FanDeps, step: WorkflowStep, rs: WorkflowRunStep, now: string): Promise<void> {
  if (decideBranches(step, rs, now) !== 'red') return;
  failDownstream(fd.run, step.id);
  await onStepFail(fd, fd.ownerGhii, fd.run, step.id, 'output-red');
}

/**
 * Judge one branch whose work answered: green when `ok`, nothing `blocks` it and the step's success
 * signal holds with the branch's variables; else failed, with `why`. A check that cannot be read fails
 * the branch, never the engine. Answers `held` when the check has no verdict now (the branch keeps its
 * state) and `key` when its key cannot be built, which no later look changes. A run that ended before the
 * answer came (`rest: continue`) is not changed by it: the check then asks no judge, whose call could stop or refuse
 * the run, and an llm leaf passes as it does in a workflow without a judge.
 */
async function judgeBranch(
  fd: FanDeps, step: WorkflowStep, rs: WorkflowRunStep, b: WorkflowRunBranch, ok: boolean,
  why: (observed: unknown) => StepFailureInput, blocks?: StepFailureInput | null,
): Promise<'judged' | 'held' | 'key'> {
  const now = new Date().toISOString();
  const r = branchResolved(step, fd.resolved.get(step.id));
  const vars = { ...(fd.run.vars ?? {}), ...branchVars(step.for_each!, b) };
  const over = !LIVE_RUN_STATES.has(fd.run.status);
  let output: Observed;
  try {
    const reads = new Set<string>(rs.reads);
    output = await evalSignal(r?.success_signal, { ...fd.ctx, vars, ...(over ? { llm: null } : {}) }, reads, rs);
    // A judge call that did not fit the cap stopped the run or put the step on hold: the branch keeps its state (cost-guards.ts).
    if ((!over && judgeHeld(fd.run, rs)) || (output.held && ok)) return 'held';
    rs.reads = [...reads].slice(0, 200);
    const refused = output.keyRefused;
    if (refused) why = () => failureOf('BRANCH_CHECK_FAILED', refused);
  } catch (err) {
    output = { ok: false, observed: null };
    why = () => failureOf('BRANCH_CHECK_FAILED', err);
  }
  b.endedAt = now;
  if (ok && output.ok && !blocks) {
    b.state = 'green';
    if (r?.deliverableKey) rs.writes = [...new Set([...rs.writes, template(r.deliverableKey, vars)])];
    return 'judged';
  }
  const f = (output.ok && blocks) || why(output.observed);
  b.state = 'failed';
  b.failure = { code: f.code, message: cleanFailureMessage(f.message), at: now };
  return output.keyRefused ? 'key' : 'judged';
}

/**
 * An ai step's branch answered (engine.ts onPushTerminal, with the answer's branch). Only the answer of
 * a branch still waiting, of the step's current attempt, decides anything; then the answer's write is
 * made, the branch judged and the step's join asked. Returns whether the run changed beyond the call's cost.
 */
export async function branchAnswered(
  fd: FanDeps, stepId: string, index: number,
  a: { ok: boolean; call?: number; write?: ResultWrite; info?: AnswerInfo }, label: string,
): Promise<boolean> {
  const rs = fd.run.steps[stepId];
  const step = fd.run.defSnapshot.steps.find(s => s.id === stepId);
  const b = rs?.branches?.find(x => x.index === index);
  // A branch still waiting for its answer: of a step that waits, or of a step already green whose join let
  // the others go on (rest continue). The late answer is paid for, so its result is written and judged and
  // the step stays as it is (security review of L4, F6).
  const late = rs?.state === 'green';
  if (!rs || !step || !b || (rs.state !== 'dispatched' && !late) || b.state !== 'dispatched') return false;
  if ((a.call !== undefined && a.call !== callIdOf(rs)) || staleCall(rs, a.call)) return false;
  let ok = a.ok;
  const unwritten = ok ? await writeResultFailure(a.write, `${label} branch ${index}`) : null;
  if (unwritten) ok = false;
  if (!late) noteAnswer(rs, a.info, b);
  await judgeBranch(fd, step, rs, b, ok, observed => unwritten
    ?? (ok ? checkFailure('OUTPUT_MISSING', 'The branch\'s work ended and the step\'s output check did not hold for it', observed)
      : a.info?.failure ?? { code: 'STEP_FAILED', message: 'The branch\'s work did not succeed.' }));
  await settleStep(fd, step, rs, new Date().toISOString());
  return true;
}

/** Can a task that ends still decide something on this step: the step itself, or a branch that goes on after the step is green (`rest: continue`)? */
export function waitsForTasks(rs: Pick<WorkflowRunStep, 'state' | 'branches'>): boolean {
  return rs.state === 'dispatched' || (rs.state === 'green' && !!rs.branches?.some(b => b.state === 'dispatched'));
}

/**
 * An agent task of a fan-out step ended (engine.ts onTaskTerminal). When every task of its branch has
 * ended, the branch is judged and the step's join asked. A step already green stays as it is, its model
 * included: its late branch gets its own end and the cost its agent reported. Returns whether the run changed.
 */
export async function branchTaskEnded(fd: FanDeps, stepId: string, task: AgentTaskRecord): Promise<boolean> {
  const rs = fd.run.steps[stepId];
  const step = fd.run.defSnapshot.steps.find(s => s.id === stepId);
  const b = rs?.branches?.find(x => (x.taskIds ?? []).includes(task.id));
  if (!rs || !step || !b || b.state !== 'dispatched') return false;
  const tasks: AgentTaskRecord[] = [];
  for (const tid of b.taskIds ?? []) {
    const t = await fd.storage.getAgentTask(tid);
    if (t && !isTerminalTaskStatus(t.status)) return false;
    if (t) tasks.push(t);
  }
  // The model the agent reported, and the workspace rule that may require it (agent-step-report.ts).
  const model = rs.model;
  const required = await agentStepReport(fd, fd.run, rs, tasks);
  if (rs.state === 'green') { if (model) rs.model = model; else delete rs.model; }
  await judgeBranch(fd, step, rs, b, true, observed => agentTaskFailure(tasks, observed), required);
  await settleStep(fd, step, rs, new Date().toISOString());
  return true;
}

/**
 * The watchdog's pass over a dispatched fan-out step: a branch whose output arrived is green (unless the
 * call of its current attempt is still open, whose answer decides it), and once the step's timeout_min
 * has passed since it was dispatched, the branches still open time out. Returns whether anything changed.
 *
 * A branch that goes on after its step is green (`rest: continue`), in a live run or an ended one, is
 * looked at once, when its time is up: green when its output is there, else timed out. The step and the
 * run stay as they ended. An ended run asks no judge, so a check a judge decides says nothing here.
 */
export async function sweepBranches(fd: FanDeps, step: WorkflowStep, nowMs: number): Promise<boolean> {
  const rs = fd.run.steps[step.id];
  if (!rs?.branches || !waitsForTasks(rs)) return false;
  const goesOn = rs.state === 'green';
  const unjudged = goesOn && !LIVE_RUN_STATES.has(fd.run.status) && hasLlmLeaf(fd.resolved.get(step.id)?.success_signal);
  const nowIso = new Date(nowMs).toISOString();
  let changed = false;
  const window = (step.timeout_min ?? 60) * 60_000;
  // No branch is late while the agent's computer is away, and its time counts from the computer's return (computer-wait.ts).
  const back = rs.computerBackAt ? new Date(rs.computerBackAt).getTime() : 0;
  const late = (b: WorkflowRunBranch): boolean => !rs.waitingComputer && nowMs >= Math.max(new Date(b.startedAt ?? rs.startedAt ?? nowIso).getTime(), back) + window;
  // The branches with their output there and no report of the model their workspace requires.
  const unreported = new Map<number, StepFailureInput>();
  for (const b of rs.branches) {
    if (b.state !== 'dispatched' || branchCallOpen(rs, b.index) || (goesOn && (unjudged || !late(b)))) continue;
    // Output alone does not end a branch whose workspace requires the model report: its task's end does (agent-step-report.ts).
    const missing = await modelReportMissing(fd, fd.run, b.taskIds);
    const said = await judgeBranch(fd, step, rs, b, true, () => ({ code: 'OUTPUT_MISSING', message: '' }), missing);
    // No verdict now: the run ended or waits at its cap, or the judge may not be asked. The time is not counted out either.
    if (said === 'held') { if (judgeHeld(fd.run, rs)) return true; if (changed) await settleStep(fd, step, rs, nowIso); return changed; }
    if ((b.state as WorkflowRunBranch['state']) === 'green' || said === 'key') { changed = true; continue; }
    if (missing && b.failure?.code === missing.code) unreported.set(b.index, missing);
    // Not there yet: the branch stays open until its answer or the timeout.
    b.state = 'dispatched'; delete b.failure; delete b.endedAt;
  }
  // Each branch has its own time from its own dispatch: under a cost cap branches start in stages.
  for (const b of rs.branches) {
    if (b.state !== 'dispatched' || !late(b)) continue;
    b.state = 'timed-out'; b.endedAt = nowIso;
    const missing = unreported.get(b.index);
    b.failure = missing ? { ...missing, at: nowIso }
      : { code: 'TIMED_OUT', message: `The branch produced nothing its output check accepts within ${step.timeout_min ?? 60} minutes`, at: nowIso };
    changed = true;
  }
  if (changed) await settleStep(fd, step, rs, nowIso);
  return changed;
}
