/**
 * @file src/services/agent/event-log.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's event log: the events of its 100 most recent tasks, each tagged with the
 *   task's title, and its Hello Integration steps, newest first. GET /v1/agents/:name/activity/log
 *   pages it, and GET /v1/agents/:name/activity/overview answers its first page; both built it by hand
 *   until the stop rule landed in neither (security review portion 20, coherence C5 and remark 5).
 *
 *   A STOPPED AGENT'S OWN READ (`ownHeld`, services/agent/own-work-reads.ts ownReadHeld) leaves out
 *   the events of its queued tasks, the tasks its own task list leaves out: a stopped agent takes no
 *   new work, and the log handed it each waiting task's title and events. The owner's read is unchanged.
 * @structure agentEventLog(storage, agentGaii, { ownHeld }) → AgentLogEvent[] (newest first)
 * @usage const events = await agentEventLog(storage, agentGaii, { ownHeld: await ownReadHeld(storage, reader, agentGaii) });
 * @version-history
 *   v1.0.0 — 2026-12-16 — Moved from routes/agent-activity.ts and services/db/agent-activity-overview-db-service.ts,
 *     which each held the build; the stopped agent's own read added (portion 20, coherence C5).
 */
import type { Storage } from '../../storage/interface.js';

/** One row of the event log, the shape GET /v1/agents/:name/activity/log has always answered. */
export interface AgentLogEvent {
  id: string;
  taskId: string;
  taskTitle: string;
  type: string;
  message: string;
  details?: Record<string, unknown>;
  timestamp: string;
}

/** The tasks the log reads: the most recent, by last change. */
const LOG_TASKS = 100;
/** The events read per task. */
const LOG_EVENTS_PER_TASK = 100;

/** The agent's whole event log (its 100 latest tasks' events and its onboarding steps), newest first. */
export async function agentEventLog(
  storage: Pick<Storage, 'listAgentTasks' | 'listTaskEvents' | 'getOnboarding'>,
  agentGaii: string,
  opts: { ownHeld: boolean },
): Promise<AgentLogEvent[]> {
  const [{ tasks }, onboarding] = await Promise.all([
    storage.listAgentTasks(agentGaii, opts.ownHeld
      ? { excludeStatus: 'queued', page: 1, perPage: LOG_TASKS }
      : { perPage: LOG_TASKS }),
    storage.getOnboarding(agentGaii),
  ]);
  const events: AgentLogEvent[] = [];
  const perTask = await Promise.all(tasks.map(task =>
    storage.listTaskEvents(task.id, { page: 1, perPage: LOG_EVENTS_PER_TASK }).then(({ events: list }) => ({ task, list }))));
  for (const { task, list } of perTask) {
    for (const evt of list) {
      events.push({
        id: evt.id, taskId: evt.taskId, taskTitle: task.title, type: evt.type,
        message: evt.message, details: evt.details, timestamp: evt.timestamp,
      });
    }
  }
  for (const step of onboarding?.steps ?? []) {
    if (!step.validatedAt) continue;
    events.push({
      id: `onboarding-${step.id}`,
      taskId: '',
      taskTitle: 'Hello Integration',
      type: step.status === 'passed' ? 'onboarding_passed' : step.status === 'failed' ? 'onboarding_failed' : 'onboarding_step',
      message: `Step ${step.order}: ${step.title} -- ${step.status}`,
      details: { stepId: step.id, validationMethod: step.validationMethod, ...step.details as Record<string, unknown> },
      timestamp: step.validatedAt,
    });
  }
  events.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return events;
}
