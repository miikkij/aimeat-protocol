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
 * @structure trackComputerWait() · endWaitingTasks() · waitHours()
 * @usage const wait = await trackComputerWait(deps, run, ownerName, step, rs, now); if (wait.waiting) continue;
 * @version-history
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
import { anyAgentReachable, isAgentStep } from './engine-reachability.js';
import { doerOwnerOf, doerStanding, teamScopeOf } from './team-doer.js';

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
async function endTasksOf(storage: Storage, rs: WorkflowRunStep, now: string, why: string): Promise<void> {
  const ids = new Set([...(rs.taskIds ?? []), ...(rs.branches ?? []).flatMap(b => b.taskIds ?? [])]);
  for (const id of ids) {
    const moved = await storage.updateAgentTaskIf(id, { status: ['active', 'queued'] }, { status: 'failed', updatedAt: now, lastEventAt: now });
    if (moved) await storage.appendTaskEvent({ id: randomUUID(), taskId: id, type: 'failed', message: why, timestamp: now });
  }
}

/** The run was cancelled: the tasks of the steps that wait for a computer end. A task an agent has in hand is left alone. */
export async function endWaitingTasks(storage: Storage, run: WorkflowRun, now: string): Promise<void> {
  for (const rs of Object.values(run.steps)) {
    if (rs.waitingComputer) await endTasksOf(storage, rs, now, 'The workflow run was cancelled before the agent\'s computer came back.');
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
  if (reachable) { rs.computerBackAt = new Date(nowMs).toISOString(); delete rs.computerWaitFrom; }
  else await endTasksOf(deps.storage, rs, new Date(nowMs).toISOString(), 'The workflow step stopped waiting before the agent\'s computer came back.');
  return { waiting: false, changed: true };
}
