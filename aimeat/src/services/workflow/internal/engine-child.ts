/**
 * @file src/services/workflow/internal/engine-child.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The engine's half of a sub-workflow step (models/workflow-subflow.ts; workflow pipelines plan 5.4,
 *   landing L5).
 *
 *   THE START. When the step's turn comes, the engine starts a child run of the workflow at the version the step is
 *   bound to: that version's definition, from the kept versions (subflow-validation.ts childDefAt), never the live
 *   one. The child runs exactly as a run of that workflow started by hand there: held by its own holder (the owner,
 *   or for a workspace workflow the member who published it), its steps done by its own doers on their own consent.
 *   Its starter is the parent run's principal, asked again now as a manual run asks it: each word the child's steps
 *   cost (step-authority.ts, inside startRun), and for a workspace child its workspace's read and write rule
 *   (team-store.ts mayRunIn). A start that is refused fails the step CHILD_NOT_STARTED or CHILD_DENIED. The child
 *   run names its parent (WorkflowRun.parent) and the parent step keeps the child (WorkflowRunStep.child, or a
 *   branch's `child` for a fan-out over a list, one child run per item).
 *
 *   THE END. The parent step stays `dispatched` until its child ends. The child's engine pass that ends it tells the
 *   parent (afterPersist, then engine.ts onChildEnded), and the watchdog and the start after a restart settle any child
 *   that ended unseen (settleChildren). `done`: the step is green, its writes are the child's. Any other end:
 *   output-red, failure CHILD_<STATUS> naming the child run in `childRun`, or a retry when the step has one left. A child stopped
 *   at its tree's cost cap stops the parent too, unless the parent asks at its cap (on_cost_limit ask).
 *
 *   THE TREE. A parent that is cancelled, stopped or refused cancels its children that are still open, and
 *   each of them its own; so does a live run whose step no longer waits for its child (orphanChildren). A branch its
 *   step's join let go on (`rest: continue`) keeps its child, also when the parent is done or partial. Cost: the
 *   tree's spend is one record on the root (tree-ledger.ts), so the root's maxCostUsd covers the whole tree.
 * @structure ChildDeps · startChild · settleChildren · openChildren · orphanChildren · cancelChildren · afterPersist
 * @usage await startChild(deps, ownerGhii, run, step);   // engine-steps.ts dispatchStep, engine-fanout.ts per branch
 * @version-history
 *   v1.4.0 -- 2026-12-25 -- With `rest: continue` a branch's child run goes on when the step's join holds and when the run
 *     ends by itself, and its end is settled then (settleChildren, orphanChildren). Before, it was cancelled. A cancelled
 *     run also cancels what goes on of a child that had ended.
 *   v1.3.2 -- 2026-12-23 -- A run stopped by the sub-workflow run of another account tells its own holder (coherence review
 *     of portion 39, remark 10).
 *   v1.3.1 -- 2026-12-23 -- Security review portion 39, coherence: a branch of a run that was stopped is known by the one
 *     list of live states (C1); a child run names the lists its variables came from (C4).
 *   v1.3.0 -- 2026-12-23 -- Security review portion 39: one attempt of a step has one child run id, so a pass cut off
 *     before its save goes on with the child it started (F-8c13c8c0ef); a step whose own check has no verdict now, or a
 *     key that cannot be built, is settled as any step's is (F-52b550b562, F-19cbc959ce).
 *   v1.2.1 -- 2026-12-22 -- A run of an AI function in its owner's name keeps its words in a child run (security review portion 33, C2).
 *   v1.2.0 -- 2026-12-12 -- afterPersist also wakes whoever waits in this process for the run to end (run-end.ts): an
 *     AI function whose body is a workflow (AI functions phase 2).
 *   v1.1.0 -- 2026-12-09 -- Security review of L5: no child below SUBFLOW_MAX_DEPTH at the start (finding 1); the tree's
 *     cost moved to tree-ledger.ts (2); an app's run starts its child as the app of the person who started it, with its
 *     grant (3); a workspace child's rule is asked before the child is looked up (4); a child of another workspace gives
 *     its parent only writes under the parent's workspace and its status without its reason (5); a child nothing waits
 *     for is cancelled when its parent is saved, not at the parent's end (orphanChildren).
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L5).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { localAccountName } from '../../../utils/gaii.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../../models/workflow-schemas.js';
import { CHILD_ENDED, SUBFLOW_MAX_DEPTH, type WorkflowChildAction, type WorkflowChildRef, type WorkflowRunParent } from '../../../models/workflow-subflow.js';
import { wsKeyRoot } from '../team-rules.js';
import type { StartRunOpts, StartRunResult } from './engine-types.js';
import type { StepDeps } from './engine-steps.js';
import { onStepFail } from './engine-steps.js';
import { branchAnswered, waitsForTasks, type FanDeps } from './engine-fanout.js';
import { branchesGoOn, cameToItsEnd, RUN_OVER_STATES } from './join-rule.js';
import { evalSignal, keyFailure } from './engine-observe.js';
import { judgeHeld, tellStoppedAtCap } from './cost-guards.js';
import { template } from '../../workflow-authority/engine-util.js';
import { failDownstream } from './engine-readiness.js';
import { setFailure, checkFailure, type StepFailureInput } from './step-outcome.js';
import { callIdOf, runCapUsd, stopAtCostCap, usd } from '../run-cost.js';
import { spentUsd } from '../../workflow-record/spent.js';
import { findChild, childDefAt } from './subflow-validation.js';
import { readRun } from '../../workflow-authority/run-store.js';
import { listOf, listsAbove } from './run-lists.js';
import { mayRunIn } from '../team-store.js';
import { principalActor } from '../../publish-requests/actors.js';
import { notifyRunEnded } from '../../workflow-authority/run-end.js';

/** What the start of a child needs of the engine beside the step services: its start, and a word to the parent. */
export interface ChildDeps extends StepDeps {
  startRun: (ownerGhii: string, ownerName: string, workflowId: string, opts: StartRunOpts) => Promise<StartRunResult>;
  /** After this pass: the parent's engine settles the child (engine.ts onChildEnded). */
  childEnded: (parent: WorkflowRunParent) => void;
}

/** The id of the child run one attempt of a step (or branch) starts, shaped as a UUID. `reruns`: how often the parent was continued by hand. */
function childRunId(p: WorkflowRunParent, reruns: number): string {
  const h = createHash('sha256').update(`workflow-child\n${p.runId}\n${p.stepId}\n${p.branch ?? ''}\n${p.call}\n${reruns}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Start the child run of a sub-workflow step, or of one branch of it (`run` is then the branch's view, whose
 * variables carry the item). The step's (or branch's) `child` names the child run, or why none started; a start
 * that failed is settled after this pass, through `childEnded`, as an ended child is.
 */
export async function startChild(deps: ChildDeps, ownerGhii: string, run: WorkflowRun, step: WorkflowStep, branch?: number): Promise<void> {
  const rs = run.steps[step.id]!;
  const a = step.action as WorkflowChildAction;
  const now = new Date().toISOString();
  const call = callIdOf(rs);
  const b = branch !== undefined ? rs.branches?.find(x => x.index === branch) : undefined;
  const parent: WorkflowRunParent = {
    runId: run.runId, workflowId: run.workflowId, holderGhii: ownerGhii, stepId: step.id, ...(branch !== undefined ? { branch } : {}), call,
    depth: (run.parent?.depth ?? 0) + 1, root: run.parent?.root ?? { runId: run.runId, workflowId: run.workflowId, holderGhii: ownerGhii },
  };
  const keep = (ref: WorkflowChildRef): void => { if (b) b.child = ref; else rs.child = ref; };
  const fail = (f: StepFailureInput): void => {
    keep({ runId: '', holderGhii: '', workflowId: '', workflow: a.workflow, version: a.version ?? 0, call, startedAt: now, failure: f });
    deps.childEnded(parent);
  };
  try {
    // The child holds the item in its variables, so it names the list the item came from, and the lists above it.
    parent.lists = [...await listsAbove(deps.storage, run), ...(b ? listOf(run, step, ownerGhii) : [])];
    // The tree's depth is asked again at the start, whatever the save checked (security review of L5, finding 1).
    if ((run.parent?.depth ?? 0) >= SUBFLOW_MAX_DEPTH) { fail({ code: 'CHILD_NOT_STARTED', message: `Sub-workflows nest at most ${SUBFLOW_MAX_DEPTH} levels below the top, and this run is at level ${run.parent?.depth ?? 0}` }); return; }
    const scope = run.defSnapshot.scope;
    // The starter is the parent run's principal, asked as a manual run of the child asks it. A person's or an app's
    // run is the person's who started it (startedBy), else the holder's; an app keeps its grant (finding 3).
    const principal = run.principal ?? { kind: 'owner' as const, id: ownerGhii };
    const starterName = principal.kind === 'owner' || principal.kind === 'app' ? (run.startedBy ?? localAccountName(principal.kind === 'owner' ? principal.id : ownerGhii))
      : localAccountName(principal.id);
    const who = (await principalActor(deps.storage, deps.config.nodeId, starterName, principal)).caller;
    // A workspace child: the workspace's rule is asked before anything of it is read, so a starter who may not run
    // there learns nothing of what it holds (finding 4).
    if (scope) {
      const ws = a.ws ?? scope.ws;
      if (a.organism && a.organism !== scope.organism) { fail({ code: 'CHILD_NOT_STARTED', message: 'A sub-workflow is a workflow of the same organism' }); return; }
      const denied = await mayRunIn(deps, who)({ organism: scope.organism, ws });
      if (denied) { fail({ code: 'CHILD_DENIED', message: `${starterName} may not run workflows of workspace "${ws}": ${denied.message}` }); return; }
    }
    const found = await findChild(deps, { holderGhii: ownerGhii, ...(scope ? { where: { organism: scope.organism, ws: scope.ws } } : {}) }, step.id, a);
    if (!found.ok) { fail({ code: 'CHILD_NOT_STARTED', message: found.message }); return; }
    const t = found.target;
    const version = a.version ?? t.version;
    const def = await childDefAt(deps, t, version);
    if (!def) { fail({ code: 'CHILD_NOT_STARTED', message: `Version ${version} of workflow "${a.workflow}" is no longer kept, so no child run started` }); return; }
    const kept = (childId: string): WorkflowChildRef => ({
      runId: childId, holderGhii: t.holderGhii, workflowId: t.workflowId, workflow: a.workflow, version,
      ...(t.organism ? { organism: t.organism } : {}), ...(t.ws ? { ws: t.ws } : {}), call, startedAt: now,
    });
    // The child of one attempt of one step has one id. A pass that started it and was cut off before its own save
    // finds it here and goes on with it: a second child would do, and pay for, the same work again.
    const childId = childRunId(parent, run.reruns?.length ?? 0);
    const before = await readRun(deps.storage, t.holderGhii, t.workflowId, childId);
    if (before?.parent?.runId === parent.runId && before.parent.stepId === step.id) {
      keep(kept(childId));
      if (CHILD_ENDED.has(before.status)) deps.childEnded(parent);
      return;
    }
    const vars = Object.fromEntries(Object.entries(a.vars ?? {}).map(([k, v]) => [k, template(v, run.vars ?? {})]));
    const started = await deps.startRun(t.holderGhii, localAccountName(t.holderGhii), t.workflowId, {
      mode: run.mode === 'full-sandbox' ? 'full-sandbox' : 'full-live', vars,
      caller: { roles: [...who.roles], scopes: [...who.scopes], principal: who.principal, ...(principal.kind === 'app' ? { appGrant: principal.id } : {}),
        // An AI function in its owner's name keeps its words in the child, and the child records them.
        ...(principal.kind === 'owner' && principal.scopes ? { narrowedOwner: true } : {}) },
      ...(t.ws ? { startedBy: starterName } : {}),
      child: { def, version, parent, runId: childId },
    });
    if ('error' in started || started.skipped) {
      const why = 'error' in started ? started.error.join('; ') : started.refused ?? 'the child run did not start';
      fail({ code: 'error' in started && started.denied ? 'CHILD_DENIED' : 'CHILD_NOT_STARTED', message: `Workflow "${a.workflow}" version ${version} did not start: ${why}` });
      return;
    }
    keep(kept(started.runId));
  } catch (err) {
    logger.warn(`workflow ${run.workflowId} run ${run.runId}: step "${step.id}" did not start its child run`, { error: String(err) });
    fail({ code: 'CHILD_NOT_STARTED', message: 'The child run could not be started' });
  }
}

/** How a child ended, read from its run; null while it runs. */
interface ChildEnd { status: string; failure?: StepFailureInput; writes: string[]; treeStopped: boolean }

/**
 * How a child ended. A child in another workspace than its parent's gives the parent only what the parent's readers
 * may see (security review of L5, finding 5): the writes under the parent's own workspace root, and the status
 * without the child's reason; the child's own run says the rest to its own readers.
 */
async function childEnd(storage: Storage, ref: WorkflowChildRef, parent: WorkflowRun): Promise<ChildEnd | null> {
  if (ref.failure) return { status: 'not-started', failure: ref.failure, writes: [], treeStopped: false };
  const child = await readRun(storage, ref.holderGhii, ref.workflowId, ref.runId);
  // The run id goes in failure.childRun: a message's redaction cuts any 32-character token, a run id included.
  if (!child) return { status: 'gone', failure: { code: 'CHILD_GONE', message: `The child run (failure.childRun) of workflow "${ref.workflow}" is gone` }, writes: [], treeStopped: false };
  if (!CHILD_ENDED.has(child.status)) return null;
  const scope = parent.defSnapshot.scope;
  const foreign = !!ref.ws && !!scope && ref.ws !== scope.ws;
  const all = [...new Set(Object.values(child.steps ?? {}).flatMap(s => s.writes ?? []))];
  const writes = (foreign ? all.filter(k => k.startsWith(wsKeyRoot(scope))) : all).slice(0, 200);
  const reason = !foreign && child.reason ? `: ${child.reason}` : '';
  return {
    status: child.status, writes,
    treeStopped: child.status === 'stopped' && !!child.costCap && typeof child.treeCost?.capUsd === 'number',
    ...(child.status === 'done' ? {} : { failure: {
      code: `CHILD_${child.status.toUpperCase()}`,
      message: `The child run (failure.childRun) of workflow "${ref.workflow}" version ${ref.version} ended ${child.status}${reason}`,
    } }),
  };
}

/**
 * A non-branch step whose child ended: green with the child's writes, a retry, or output-red with why. False when
 * the step's own check has no verdict now (its judge did not fit the cap, or may not be asked): the step stays as it is.
 */
async function settleStep(fd: FanDeps, step: WorkflowStep, rs: WorkflowRunStep, end: ChildEnd, now: string): Promise<boolean> {
  let failure = end.failure;
  let unread: StepFailureInput | null = null;
  if (end.status === 'done') {
    // The step's own success_signal, when it names one, is asked as for any step; none: the child's end decides.
    const reads = new Set<string>(rs.reads);
    const output = await evalSignal(fd.resolved.get(step.id)?.success_signal, fd.ctx, reads, rs);
    if (output.held || judgeHeld(fd.run, rs)) return false;
    rs.writes = [...new Set([...rs.writes, ...end.writes])].slice(0, 200);
    rs.reads = [...reads];
    rs.outputObserved = output.observed;
    if (output.ok) { rs.state = 'green'; rs.endedAt = now; return true; }
    unread = keyFailure(output, 'output');
    failure = unread ?? checkFailure('OUTPUT_MISSING', 'The child run ended done and the step\'s output check did not hold', output.observed);
  }
  const childRun = rs.child?.runId;
  // A check key that cannot be built holds in no attempt, so another child run is not started for it.
  if (step.retry && rs.attempt < step.retry.max && !unread) {
    setFailure(rs, failure!, now);
    if (childRun) rs.failure!.childRun = childRun;
    rs.attempt += 1; rs.state = 'pending';
    rs.notBefore = new Date(Date.now() + step.retry.backoff_min * 60_000).toISOString();
    return true;
  }
  rs.state = 'output-red'; rs.endedAt = now; setFailure(rs, failure!, now);
  if (childRun) rs.failure!.childRun = childRun;
  failDownstream(fd.run, step.id);
  await onStepFail(fd, fd.ownerGhii, fd.run, step.id, 'output-red');
  return true;
}

/** A child whose end the step's check could not take in yet is settled again at the next round. */
function notSettled(ref: WorkflowChildRef): void { delete ref.status; delete ref.endedAt; }

/**
 * Settle every sub-workflow step (and branch) of a run whose child ended, or did not start: of a live run, and of an
 * ended one the branches that went on. Returns whether
 * the run changed; the caller saves it and runs a pass. Called under the run's lock.
 */
export async function settleChildren(fd: FanDeps): Promise<boolean> {
  const run = fd.run;
  const over = branchesGoOn(run);
  if (!LIVE.has(run.status) && !over) return false;
  let changed = false;
  const now = new Date().toISOString();
  for (const step of run.defSnapshot.steps) {
    if (step.action?.kind !== 'workflow') continue;
    const rs = run.steps[step.id];
    if (!rs || !waitsForTasks(rs)) continue;
    let treeStopped = false;
    /** This run's own account holds a child that stopped, so it was told there. */
    let toldHere = false;
    if (rs.branches) {
      for (const b of rs.branches) {
        // A run stopped by an earlier branch of this pass closed its branches; a child of theirs that ended still says how.
        if (!b.child || b.child.status || (b.state !== 'dispatched' && (over || LIVE.has(run.status)))) continue;
        const end = await childEnd(fd.storage, b.child, run);
        if (!end) continue;
        b.child.status = end.status; b.child.endedAt = now;
        if (end.status === 'done') rs.writes = [...new Set([...rs.writes, ...end.writes])].slice(0, 200);
        await branchAnswered(fd, step.id, b.index, { ok: end.status === 'done', call: b.child.call, ...(end.failure ? { info: { failure: end.failure } } : {}) },
          `workflow ${run.workflowId} run ${run.runId}: step "${step.id}"`);
        if ((b.state as string) === 'dispatched' && (over || LIVE.has(run.status))) notSettled(b.child);
        treeStopped ||= end.treeStopped;
        toldHere ||= end.treeStopped && b.child.holderGhii === fd.ownerGhii;
        changed = true;
      }
    } else if (rs.child && !rs.child.status && rs.child.call === callIdOf(rs)) {
      const end = await childEnd(fd.storage, rs.child, run);
      if (!end) continue;
      rs.child.status = end.status; rs.child.endedAt = now;
      if (!await settleStep(fd, step, rs, end, now) && LIVE.has(run.status)) notSettled(rs.child);
      treeStopped = end.treeStopped;
      toldHere = rs.child.holderGhii === fd.ownerGhii;
      changed = true;
    }
    // A child stopped at the tree's cost cap: this run is at the same cap, and stops too unless it asks at its cap.
    if (treeStopped && run.defSnapshot.on_cost_limit !== 'ask' && (run.status === 'running' || run.status === 'waiting-step')) {
      const cap = runCapUsd(run) ?? 0;
      stopAtCostCap(run, step.id, now, cap, spentUsd(run));
      run.reason = `cost-cap-reached: a sub-workflow run of step "${step.id}" stopped at the cost limit of this run and its sub-workflows, ${usd(cap)} (maxCostUsd), so this run stopped too.`;
      if (!toldHere) await tellStoppedAtCap(fd, fd.ownerGhii, run, { stepId: step.id, capUsd: cap, spentUsd: run.costCap?.spentUsd ?? spentUsd(run) });
    }
  }
  return changed;
}

/** The child runs a run started that it has not seen end. */
export function openChildren(run: WorkflowRun): WorkflowChildRef[] {
  const out: WorkflowChildRef[] = [];
  for (const rs of Object.values(run.steps ?? {})) {
    if (rs.child?.runId && !rs.child.status) out.push(rs.child);
    for (const b of rs.branches ?? []) if (b.child?.runId && !b.child.status) out.push(b.child);
  }
  return out;
}

const LIVE = new Set<WorkflowRun['status']>(['running', 'waiting-step']);

/**
 * The open child runs nothing waits for any more, marked `cancelled` before the run is saved: every one of a run that
 * was stopped, and else the child of a step or a branch that is no longer dispatched (a join with `rest: cancel`, a
 * rerun's reset). A branch that goes on after its step is green (`rest: continue`) keeps its child, also when the run is
 * done or partial. A cancelled run names its children that are done or partial as well: one may have branches that go on.
 * engine.ts persist calls it before the save and hands the list to afterPersist, which cancels them, each with its own
 * descendants (security review of L5, open point).
 */
export function orphanChildren(run: WorkflowRun): WorkflowChildRef[] {
  if (run.mode === 'signals-only') return [];
  const live = LIVE.has(run.status);
  const mayGoOn = live || RUN_OVER_STATES.has(run.status);
  const out: WorkflowChildRef[] = [];
  const now = new Date().toISOString();
  const drop = (ref: WorkflowChildRef | undefined, waited: boolean): void => {
    if (!ref?.runId) return;
    if (run.status === 'cancelled' && cameToItsEnd(ref.status)) { out.push({ ...ref }); return; }
    if (ref.status || waited) return;
    ref.status = 'cancelled'; ref.endedAt = now; out.push({ ...ref });
  };
  for (const rs of Object.values(run.steps ?? {})) {
    drop(rs.child, live && rs.state === 'dispatched' && !rs.branches && rs.child?.call === callIdOf(rs));
    for (const b of rs.branches ?? []) drop(b.child, b.state === 'dispatched' && ((live && rs.state === 'dispatched') || (mayGoOn && rs.state === 'green')));
  }
  return out;
}

type CancelRun = (holderGhii: string, workflowId: string, runId: string) => Promise<boolean>;

/** Cancel these child runs after this pass, outside its lock, so that each child's lock is free. */
export function cancelChildren(cancelRun: CancelRun, children: readonly WorkflowChildRef[]): void {
  if (!children.length) return;
  setImmediate(() => {
    for (const c of children) {
      cancelRun(c.holderGhii, c.workflowId, c.runId)
        .catch(err => logger.warn('workflow: a child run nothing waits for was not cancelled', { runId: c.runId, error: String(err) }));
    }
  });
}

/**
 * After a run is saved (engine.ts persist): a child run that ended tells its parent, and the children `orphans`
 * names (orphanChildren) are cancelled. Both after this pass, outside its lock, so the parent's or the child's
 * lock is free.
 */
export function afterPersist(
  hooks: { onChildEnded: (p: WorkflowRunParent) => Promise<void>; cancelRun: CancelRun },
  run: WorkflowRun, orphans: WorkflowChildRef[] = [],
): void {
  notifyRunEnded(run); // an AI function's workflow body waits for its run (run-end.ts)
  const parent = run.parent;
  if (parent && !LIVE.has(run.status) && run.mode !== 'signals-only') setImmediate(() => { hooks.onChildEnded(parent).catch(err => logger.warn('workflow: a parent run was not told its child ended', { runId: parent.runId, error: String(err) })); });
  cancelChildren(hooks.cancelRun, orphans);
}
