/**
 * @file src/services/workflow/internal/computer-wait.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A step whose agent cannot be reached waits for the agent's computer instead of failing,
 *   for as many hours as agents.wait_for_computer_hours says. 0, the default, keeps the behaviour every
 *   node had: the step fails after the offline grace (engine-reachability.ts AGENT_OFFLINE_GRACE_MS).
 *
 *   WHY. A person's own computer is switched off at night. The task sent to the agent stays in the store
 *   and reaches it at the next connection, so the work is late and not lost, and a failed run tells the
 *   person to repair something that is not broken.
 *
 *   WHAT IS WAITED FOR. An agent that exists and that nobody stopped. A deleted or a stopped agent does
 *   not come back when a computer is switched on, so its step fails as before.
 *
 *   THE STEP'S OWN TIME LIMIT does not run while it waits: it counts from `computerBackAt`, the moment
 *   the agent was reachable again. The step stays `dispatched`; `waitingComputer` says that it waits.
 *
 *   WHAT THE COMPUTER GETS WHEN IT IS BACK. Its connection brings the agent's newest open tasks only, and the
 *   check of quiet tasks (services/task/stall-detector.ts) marks a task stalled while the computer is away. So
 *   the end of the wait makes the step's stalled tasks active again and delivers each of its tasks once more;
 *   the connector takes a task it already has as the same one.
 * @structure trackComputerWait() · endClosedTasks() · waitHours()
 * @usage const wait = await trackComputerWait(deps, run, ownerName, step, rs, now); if (wait.waiting) continue;
 * @version-history
 *   2026-12-30 — The step's tasks start when the computer is back, also the stalled ones and those past the
 *     backlog's page; a stalled or paused task ends too, and every end of a waiting step ends its tasks, not only a
 *     cancel (endClosedTasks; security reading of the customer's own computer).
 *   2026-12-29 — The hours count over every attempt; no wait for a member who left or withdrew; the tasks of a
 *     wait that ended without the computer, or of a cancelled run, end (security reading of the wait).
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts, phase 8).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowStep, WorkflowRunStep } from '../../../models/workflow-schemas.js';
import { buildGAII } from '../../../utils/gaii.js';
import { isStopped } from '../../agent-record/stop-rules.js';
import { taskWakeId } from '../../agent-record/task-wake.js';
import { emitDelivery } from '../../event-bus.js';
import { anyAgentReachable, isAgentStep } from './engine-reachability.js';
import { doerOwnerOf, doerStanding, teamScopeOf } from './team-doer.js';
import { stepTaskIds } from './join-rule.js';

/** How many hours a step waits for its agent's computer; 0 when it does not. */
export function waitHours(config: AimeatConfig): number {
  return config.agentsWaitForComputerHours ?? 0;
}

/** Can one of the step's agents come back when its computer does: it exists, and nobody stopped it? */
export async function mayComeBack(storage: Storage, config: AimeatConfig, ownerName: string, step: WorkflowStep): Promise<boolean> {
  const names = Array.isArray(step.agent) ? step.agent : (step.agent ? [step.agent] : []);
  for (const name of names) {
    const agent = await storage.getAgent(buildGAII(name, ownerName, config.nodeId));
    if (agent && !isStopped(agent)) return true;
  }
  return false;
}

/** In a workspace workflow: the step's member still belongs to it and still allows it. A step nobody may do any more waits for nobody. */
async function doerStands(deps: { storage: Storage; config: AimeatConfig }, run: Pick<WorkflowRun, 'defSnapshot'>, step: WorkflowStep): Promise<boolean> {
  const scope = teamScopeOf(run);
  if (!scope || !step.by) return true;
  const standing = await doerStanding(deps, run.defSnapshot, scope, step);
  return standing.ok || standing.reason === 'daily-limit';
}

/**
 * The step no longer waits for its agent's computer: its tasks end too, so the computer does not do work
 * nobody waits for when it comes back. A task that ended meanwhile stays as it ended.
 */
async function endTasks(storage: Storage, ids: Iterable<string>, now: string, why: string): Promise<void> {
  for (const id of ids) {
    const moved = await storage.updateAgentTaskIf(id, { status: ['active', 'queued', 'stalled', 'paused'] }, { status: 'failed', updatedAt: now, lastEventAt: now });
    if (moved) await storage.appendTaskEvent({ id: randomUUID(), taskId: id, type: 'failed', message: why, timestamp: now });
  }
}

/**
 * The computer is back: a task that was marked stalled while it was away is active again, and every active task
 * of the step is delivered to its agent. A task that ended, or that the owner paused, is left as it is.
 */
async function wakeTasks(storage: Storage, rs: WorkflowRunStep, now: string): Promise<void> {
  for (const id of stepTaskIds(rs)) {
    let task = await storage.getAgentTask(id);
    if (task?.status === 'stalled') {
      const moved = await storage.updateAgentTaskIf(id, { status: ['stalled'] }, { status: 'active', updatedAt: now, lastEventAt: now });
      if (!moved) continue;
      await storage.appendTaskEvent({ id: randomUUID(), taskId: id, type: 'started', message: 'The agent\'s computer is back, so the task goes on.', timestamp: now });
      task = moved;
    }
    if (task?.status !== 'active') continue;
    emitDelivery({ target: task.agentGaii, kind: 'task_assigned', id: taskWakeId(task.id, task.status, now), payload: task });
  }
}

/**
 * The tasks of the steps that were closed while they waited for a computer end (join-rule.ts closeStep names
 * them): by a cancel, a cost cap, a full log, an answer or a join. A task an agent has in hand is left alone.
 * Asked at the run's save, so every writer of such an end comes here.
 */
export async function endClosedTasks(storage: Storage, run: Pick<WorkflowRun, 'steps'>, now: string): Promise<void> {
  for (const rs of Object.values(run.steps ?? {})) {
    if (!rs?.tasksToEnd) continue;
    await endTasks(storage, rs.tasksToEnd, now, 'The workflow stopped waiting for this step before the agent\'s computer came back.');
    delete rs.tasksToEnd;
  }
}

/**
 * The agent ended its task, or the step's output is there: whatever wait the last pass marked is over. Without
 * this a step that ended before the next pass would keep saying that it waits for a computer.
 */
export function computerWaitOver(rs: WorkflowRunStep, now: string): void {
  if (rs.waitingComputer) rs.computerBackAt = now;
  delete rs.waitingComputer;
  delete rs.computerWaitFrom;
}

/**
 * Bring the step's wait up to now: mark it when its agent's computer is away, and end the wait when the
 * agent is reachable again, when it cannot come back, or when the hours are used. Writes the step only;
 * the caller saves the run when `changed`. `starts` is the step's first wait, the one its owner is told
 * about: a laptop that sleeps many times during one step sends one notice.
 */
export async function trackComputerWait(
  deps: { storage: Storage; config: AimeatConfig }, run: Pick<WorkflowRun, 'defSnapshot'>, ownerName: string, step: WorkflowStep, rs: WorkflowRunStep, nowMs: number,
): Promise<{ waiting: boolean; changed: boolean; starts?: boolean }> {
  const hours = waitHours(deps.config);
  if (!isAgentStep(step) || !rs.startedAt || (hours <= 0 && !rs.waitingComputer)) return { waiting: false, changed: false };
  const reachable = await anyAgentReachable(deps.storage, deps.config, doerOwnerOf(run, step) ?? ownerName, step);
  // The hours count over every attempt until the agent is reachable again, so a retry does not start them over.
  // An absence after the computer was back counts from that moment, so each one gets the whole time.
  const from = rs.computerWaitFrom ?? (rs.computerBackAt && rs.computerBackAt > rs.startedAt ? rs.computerBackAt : rs.startedAt);
  if (!reachable && nowMs - new Date(from).getTime() < hours * 3_600_000
      && await mayComeBack(deps.storage, deps.config, doerOwnerOf(run, step) ?? ownerName, step)
      && await doerStands(deps, run, step)) {
    rs.computerWaitFrom = from;
    if (rs.waitingComputer) return { waiting: true, changed: false };
    rs.waitingComputer = { since: new Date(nowMs).toISOString() };
    return { waiting: true, changed: true, starts: !rs.computerBackAt };
  }
  if (!rs.waitingComputer) return { waiting: false, changed: false };
  delete rs.waitingComputer;
  const now = new Date(nowMs).toISOString();
  if (reachable) { rs.computerBackAt = now; delete rs.computerWaitFrom; await wakeTasks(deps.storage, rs, now); }
  else await endTasks(deps.storage, stepTaskIds(rs), now, 'The workflow step stopped waiting before the agent\'s computer came back.');
  return { waiting: false, changed: true };
}
