/**
 * @file src/services/workflow/internal/engine-sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The watchdog's pass over the steps of one run: a waiting question's timeout policy, a
 *   dispatched step whose output arrived late (green), an agent that is offline, and a step that stalled
 *   past its timeout (a retry or timed-out). Moved out of engine.ts (WorkflowEngine.sweepRun's step loop)
 *   unchanged on 2026-12-08 (max-file-lines); the engine holds the run lock, saves and ticks after it.
 * @structure sweepSteps · sweepWhatGoesOn
 * @usage const changed = await sweepSteps(this.stepDeps(), ownerGhii, run, this.resolvedMap(run), ctx);
 * @version-history
 *   2026-12-29 — A step waits for its agent's computer when agents.wait_for_computer_hours says so (computer-wait.ts).
 *   v1.5.0 -- 2026-12-25 -- A branch that goes on after its step is green has its time limit too, in a live run and in
 *     one that has ended (sweepWhatGoesOn).
 *   v1.4.0 -- 2026-12-23 -- Security review portion 39: a check key that cannot be built ends the step with its reason
 *     (F-19cbc959ce); an agent step whose workspace requires the model report is left to its task's end
 *     (F-70a0d9df8a); a record that did not change is not judged again (F-d0051034e2).
 *   v1.3.0 -- 2026-12-09 -- A sub-workflow step is decided by its child run, never by its output: the pass settles the
 *     children that ended (engine-child.ts settleChildren) and leaves the step otherwise as it is (L5).
 *   v1.2.0 -- 2026-12-08 -- The question at the cost cap (human.cost, cost-guards.ts) has no timeout either (L4b); a
 *     re-check whose judge call did not fit the cap applies no verdict (judgeHeld; security review of L4b, F2).
 *   v1.1.0 -- 2026-12-08 -- A fan-out step's branches are swept by engine-fanout.ts sweepBranches (L4).
 *   v1.0.0 -- 2026-12-08 -- Moved from engine.ts, unchanged, except that a loop's limit question (human.loop,
 *     engine-loops.ts) has no timeout and the watchdog leaves it to its owner (workflow pipelines plan, L3).
 */
import { localAccountName } from '../../../utils/gaii.js';
import type { WorkflowRun } from '../../../models/workflow-schemas.js';
import type { SignalEvalCtx } from '../signal-eval.js';
import type { ResolvedStep } from '../store.js';
import { evalSignal, keyFailure, recordProgress } from './engine-observe.js';
import { modelReportMissing } from './agent-step-report.js';
import { sweepHumanStep } from '../engine-human.js';
import { currentCallOpen } from '../run-cost.js';
import { template } from '../../workflow-authority/engine-util.js';
import { isAgentStep, anyAgentReachable, AGENT_OFFLINE_GRACE_MS } from './engine-reachability.js';
import { computerWaitOver, trackComputerWait } from './computer-wait.js';
import { doerOwnerOf } from './team-doer.js';
import { failDownstream } from './engine-readiness.js';
import { setFailure, checkFailure } from './step-outcome.js';
import { maybeAlertAgentOffline, onStepFail, type StepDeps } from './engine-steps.js';
import { sweepBranches, waitsForTasks, type FanDeps } from './engine-fanout.js';
import { judgeHeld } from './cost-guards.js';
import { settleChildren } from './engine-child.js';

/**
 * The watchdog's pass over a run that has ended while branches of it go on (`rest: continue`): a child run that ended
 * is settled, and a branch whose time is up ends. Nothing starts, and the run keeps its status. The caller saves it.
 */
export async function sweepWhatGoesOn(fd: FanDeps): Promise<boolean> {
  let changed = await settleChildren(fd);
  for (const step of fd.run.defSnapshot.steps) {
    // Only the child's end decides a sub-workflow branch, as while the run was live.
    if (step.action?.kind !== 'workflow' && await sweepBranches(fd, step, Date.now())) changed = true;
  }
  return changed;
}

/** One watchdog pass over a run's steps. Returns whether a step changed; the caller saves and ticks. */
export async function sweepSteps(
  deps: StepDeps, ownerGhii: string, r: WorkflowRun, resolved: Map<string, ResolvedStep>, ctx: SignalEvalCtx,
): Promise<boolean> {
  const now = Date.now();
  const nowIso = new Date().toISOString();
  const ownerName = localAccountName(ownerGhii);
  // A sub-workflow step whose child ended while nobody was told (a restart, a lost notice) is settled first.
  let changed = await settleChildren({ ...deps, ownerGhii, run: r, resolved, ctx });

  for (const step of r.defSnapshot.steps) {
    const rs = r.steps[step.id];
    // A sub-workflow step waits for its child run: only the child's end decides it (engine-child.ts).
    if (step.action?.kind === 'workflow' && waitsForTasks(rs)) continue;

    // waiting-human: no progress tracking, no offline logic — just the on_timeout policy once
    // timeout_min (default 24h for human steps) has elapsed since the question was asked.
    if (rs.state === 'waiting-human' && rs.human) {
      // A loop's limit question, and the question at the cost cap, wait for their owner: only an answer or a cancel ends them.
      if (rs.human.loop || rs.human.cost) continue;
      const timedOut = () => onStepFail(deps, ownerGhii, r, step.id, 'timed-out');
      if (await sweepHumanStep(deps.storage, deps.config, ownerGhii, r, step, now, nowIso, timedOut)) changed = true;
      continue;
    }

    if (!waitsForTasks(rs) || !rs.startedAt) continue;
    // A fan-out step: each branch's late output and the timeout of the branches still open (engine-fanout.ts).
    if (rs.branches) {
      // While the agent's computer is away no branch's time runs (sweepBranches reads the mark set here).
      if (rs.state === 'dispatched') {
        const away = await trackComputerWait(deps, r, ownerName, step, rs, now);
        if (away.changed) changed = true;
        if (away.starts) await maybeAlertAgentOffline(deps, ownerGhii, r, step);
      }
      if (await sweepBranches({ ...deps, ownerGhii, run: r, resolved, ctx }, step, now)) changed = true;
      continue;
    }

    // Re-evaluate the success signal against CURRENT memory. The task-runner crew runs on its own
    // clock and does not abort when we stop waiting — a merely-slow step may have filled its
    // leaves after we parked. Re-check-before-failing recovers it instead of discarding the work.
    const rdef = resolved.get(step.id);
    const reads = new Set<string>(rs.reads);
    const output = await evalSignal(rdef?.success_signal, ctx, reads, rs);
    // A judge call that did not fit the cap stopped the run or put the step on hold: no verdict (cost-guards.ts).
    if (judgeHeld(r, rs)) { changed = true; if (r.status === 'stopped' || r.status === 'refused') break; continue; }
    // The judge may not be asked now (the account is deactivated): the step waits as it is (dispatch-authority.ts askFirst).
    if (output.held) continue;
    rs.reads = [...reads];
    // Its check names a key this run cannot build, so no later round finds it: the step ends with the reason,
    // the run with it, and the owner is told. A call still open decides by its own answer first.
    const unread = currentCallOpen(rs) ? null : keyFailure(output, 'output');
    if (unread) {
      rs.state = 'output-red'; rs.endedAt = nowIso; rs.outputObserved = output.observed; setFailure(rs, unread, nowIso);
      failDownstream(r, step.id);
      await onStepFail(deps, ownerGhii, r, step.id, 'output-red');
      changed = true;
      continue;
    }

    // Track fill progress (count_nonempty leaves). A rising count = the crew is still filling
    // keys (in-progress); a flat count = stuck.
    const increased = recordProgress(rs, output.observed);
    if (increased) changed = true;

    // While the call of the step's current attempt is open (an ai, extension or datapackage step),
    // the output belongs to that call's answer: only the answer or the timeout below ends the step.
    // An agent step whose workspace requires the model report waits for it: its task's end decides, or its time limit.
    const unreported = output.ok && isAgentStep(step) ? await modelReportMissing(deps, r, rs.taskIds) : null;
    if (output.ok && !currentCallOpen(rs) && !unreported) {
      // Recovered: the deliverable is present. Green retroactively; tick un-blocks dependents so a
      // slow edition's downstream (features/editorial) runs instead of being skipped.
      rs.state = 'green'; rs.endedAt = nowIso; rs.outputObserved = output.observed;
      computerWaitOver(rs, nowIso);
      if (rdef?.deliverableKey) rs.writes = [...new Set([...rs.writes, template(rdef.deliverableKey, r.vars)])];
      changed = true;
      continue;
    }
    rs.outputObserved = output.observed;

    // The agent's computer is away, and this node waits for it: neither the grace nor the time limit below runs.
    const away = await trackComputerWait(deps, r, ownerName, step, rs, now);
    if (away.changed) changed = true;
    if (away.starts) await maybeAlertAgentOffline(deps, ownerGhii, r, step);
    if (away.waiting) continue;

    // agent-offline fast-fail: an agent step that has produced NOTHING and whose agent is
    // unreachable won't complete — fail it at the offline grace (not the full timeout_min) with a
    // distinct state. A step that made ANY progress, or whose agent is reachable (working but slow),
    // falls through to the timeout policy below.
    const producedNothing = (rs.progress?.count ?? 0) === 0 && !unreported;
    const sinceDispatch = now - new Date(rs.startedAt).getTime();
    if (isAgentStep(step) && producedNothing && sinceDispatch >= AGENT_OFFLINE_GRACE_MS
        && !(await anyAgentReachable(deps.storage, deps.config, doerOwnerOf(r, step) ?? ownerName, step))) {
      rs.state = 'agent-offline'; rs.endedAt = nowIso;
      setFailure(rs, { code: 'AGENT_OFFLINE', message: 'The step\'s agent could not be reached and produced nothing within the offline grace.' }, nowIso);
      failDownstream(r, step.id);
      await onStepFail(deps, ownerGhii, r, step.id, 'agent-offline');
      changed = true;
      continue;
    }

    // Not satisfied yet — slow (still progressing) vs stuck (no new keys for timeout_min). The
    // no-progress deadline slides to lastProgressAt + timeout_min; a step that never progressed
    // anchors at startedAt, so it times out exactly as before. A step that waited for its agent's computer
    // counts from the moment the agent was back.
    const anchorMs = Math.max(new Date(rs.progress?.lastProgressAt ?? rs.startedAt).getTime(), rs.computerBackAt ? new Date(rs.computerBackAt).getTime() : 0);
    const stallDeadline = anchorMs + (step.timeout_min ?? 60) * 60_000;
    if (now < stallDeadline) continue; // still within the wait window — keep waiting.

    // Stalled past timeout_min with no new keys → the existing retry-or-timed-out policy.
    const stalled = unreported ?? checkFailure('TIMED_OUT', `The step produced nothing its output check accepts within ${step.timeout_min ?? 60} minutes`, output.observed);
    if (step.retry && rs.attempt < step.retry.max) {
      // Re-dispatch; idempotent crew stages make this a gap-fill (only absent keys get written).
      setFailure(rs, stalled, nowIso);
      rs.attempt += 1; rs.state = 'pending'; rs.taskIds = undefined;
      rs.notBefore = new Date(now + step.retry.backoff_min * 60_000).toISOString();
    } else {
      rs.state = 'timed-out'; rs.endedAt = nowIso; setFailure(rs, stalled, nowIso);
      failDownstream(r, step.id);
      await onStepFail(deps, ownerGhii, r, step.id, 'timed-out');
    }
    changed = true;
  }
  return changed;
}
