/**
 * @file src/services/task/manage-op.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Steering a task that exists: release a draft to its agent, pause it, ask for changes to
 *   the proposed plan. One implementation behind POST /v1/agents/:name/tasks/:id/queue, /pause and
 *   /request-changes and the aimeat_task_start actions `release`, `pause` and `request_changes`
 *   (extracted from routes/agent-tasks/lifecycle.ts). Starting is services/task/start-op.ts.
 *
 *   WHO. The owner in person, and another of the owner's agents holding task:write and agent:write
 *   (manage-rule.ts), which names itself in the task's history, as the sender of the message and on
 *   the owner's feed. An app the owner granted task:write releases a draft, as before, and does
 *   neither of the other two. Never the agent the task is for.
 * @structure TaskManageDeps · releaseDraftTask() · pauseTask() · requestTaskChanges()
 * @usage
 *   const out = await pauseTask({ storage, config, webhook }, callerOf(req, config.nodeId, storage), id);
 *   if (!out.ok) return refuse(res, out);
 * @version-history
 *   2026-12-30 — taskWakeId comes from services/agent-record/task-wake.ts.
 *   2026-12-26 — A task of an account the caller has no relation to reads as missing (consumer accounts phase 3).
 *   v1.0.1 — 2026-12-26 — Request changes writes only on the version of the task it read, so a plan the
 *     agent proposed meanwhile answers 409 instead of being marked outdated unseen (security review
 *     portion 70, F-eb34792410).
 *   v1.0.0 — 2026-12-25 — Initial: the three routes' bodies moved here unchanged for the owner in
 *     person and the app, with the sibling agent added (security review, item E1.4).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentTaskRecord, AgentTaskTodo, AgentMessageRecord } from '../../storage/interface.js';
import type { createWebhookDispatcher } from '../webhook-dispatcher.js';
import { AgentTaskRequestChangesSchema } from '../../models/agent-task-schemas.js';
import { autoStartEvent, decideTaskStart, mayMoveFrom, resolveAutoActivation } from '../agent/task-rules.js';
import { taskWakeId } from '../agent-record/task-wake.js';
import { recordAgentAct, type AgentActName } from '../agent-record/act-feed.js';
import { pushAgentMessage } from '../agent/message-push.js';
import { recordTaskStarted } from '../activity/activity-recorder.js';
import type { CallerContext } from '../caller-context.js';
import { emitChange, emitDelivery } from '../event-bus.js';
import { emitResourceUpdated } from '../resource-events.js';
import { parseGAII } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { knownTask } from '../known/task.js';
import { moveTask } from '../agent-tasks/move.js';
import { taskManageRefusal } from './internal/manage-rule.js';

export interface TaskManageDeps {
  storage: Storage;
  config: AimeatConfig;
  /** The agent webhook fan-out, when the caller holds one (the HTTP router does, MCP does not). */
  webhook?: ReturnType<typeof createWebhookDispatcher>;
}

/** `code` NOT_YOURS is a task of another account; REST answers it with its not-yours body. */
export interface TaskManageRefusal { ok: false; status: number; code: string; message: string; details?: unknown }

const nameOf = (gaii: string): string => parseGAII(gaii)?.agent ?? gaii;

/** The task when `by` may steer it, or why not. `app`: an app grant holding task:write may too. */
async function taskToManage(
  deps: TaskManageDeps, by: CallerContext, taskId: string, what: string, app = false,
): Promise<{ ok: true; task: AgentTaskRecord } | TaskManageRefusal> {
  const task = await knownTask(deps.storage, deps.config.nodeId, { principal: by.principal, owner: by.owner, auth: by.auth }, taskId);
  if (!task) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Task not found' };
  if (by.visitor || task.ownerGaii !== by.ownerGhii) {
    return { ok: false, status: 403, code: 'NOT_YOURS', message: 'This task belongs to another account.' };
  }
  if (app && by.kind === 'app' && by.has('task:write')) return { ok: true, task };
  const refused = await taskManageRefusal(deps, by, task, what);
  return refused ?? { ok: true, task };
}

/** The MCP resource notice, named by the task's own agent and never by the path (F-2617bdc2c3). */
function noteResource(task: AgentTaskRecord, leaf: 'tasks' | 'messages'): void {
  try { emitResourceUpdated(task.agentGaii, `aimeat://agents/${nameOf(task.agentGaii)}/${leaf}`); }
  catch (err) { logger.warn('task steering: MCP not connected', { error: String(err) }); }
}

const feed = (deps: TaskManageDeps, by: CallerContext, task: AgentTaskRecord, act: AgentActName) =>
  recordAgentAct(deps, by, { act, name: nameOf(task.agentGaii), what: task.title, subject: task.id });

/**
 * Release a draft to its agent: draft to queued, or straight to active when the agent's start
 * decision says so (the owner has already said that this agent, or this task, begins without asking).
 * A held task then waits for its start (start-op.ts), as one that was created queued does.
 */
export async function releaseDraftTask(
  deps: TaskManageDeps, by: CallerContext, taskId: string,
): Promise<{ ok: true; task: AgentTaskRecord; autoActivated: boolean } | TaskManageRefusal> {
  const { storage } = deps;
  const found = await taskToManage(deps, by, taskId, 'Releasing a draft task', true);
  if (!found.ok) return found;
  const { task } = found;
  if (!mayMoveFrom('queue', task.status)) {
    return { ok: false, status: 409, code: 'INVALID_STATE',
      message: `Only a draft task can be released to the agent (current: ${task.status})` };
  }

  const decision = decideTaskStart(await storage.getAgent(task.agentGaii), { policy: task.startPolicy, todos: task.todos });
  const { autoActivated, effectiveStatus } = resolveAutoActivation(decision, 'queued');
  const now = new Date().toISOString();
  const moved = await moveTask(storage, task, { status: effectiveStatus, lastEventAt: now, updatedAt: now });
  if (!moved.ok) return moved;

  if (autoActivated) {
    await storage.appendTaskEvent({ id: randomUUID(), taskId: task.id, type: 'started', ...autoStartEvent(decision), timestamp: now });
    await recordTaskStarted(storage, task.agentGaii);
  }
  await feed(deps, by, task, 'task_released');
  emitChange('agent-tasks', by.principal);
  noteResource(task, 'tasks');
  // Only a task that is RUNNABLE wakes the daemon. A plain queued task is waiting for its start, and
  // pushing it would have the agent pick up work nobody released to it yet.
  if (autoActivated) emitDelivery({ target: task.agentGaii, kind: 'task_assigned', id: taskWakeId(task.id, 'active', now), payload: moved.task });
  return { ok: true, task: moved.task, autoActivated };
}

/** Pause a running task: active to paused. It stays paused until it is started again. */
export async function pauseTask(
  deps: TaskManageDeps, by: CallerContext, taskId: string,
): Promise<{ ok: true; task: AgentTaskRecord } | TaskManageRefusal> {
  const { storage, webhook } = deps;
  const found = await taskToManage(deps, by, taskId, 'Pausing a task');
  if (!found.ok) return found;
  const { task } = found;
  if (!mayMoveFrom('pause', task.status)) {
    return { ok: false, status: 409, code: 'INVALID_STATE', message: `Only active tasks can be paused (current: ${task.status})` };
  }

  const now = new Date().toISOString();
  const moved = await moveTask(storage, task, { status: 'paused', lastEventAt: now, updatedAt: now });
  if (!moved.ok) return moved;
  await storage.appendTaskEvent({
    id: randomUUID(), taskId: task.id, type: 'message', timestamp: now,
    message: by.inPerson ? 'Task paused by owner' : `Task paused by ${nameOf(by.principal)}, another agent of the owner`,
  });
  await feed(deps, by, task, 'task_paused');
  webhook?.dispatchWebhookEvent(task.agentGaii, 'task.paused', {
    task_id: task.id, title: task.title, status: 'paused', paused_at: now,
  });
  noteResource(task, 'tasks');
  emitChange('agent-tasks', by.principal);
  return { ok: true, task: moved.task };
}

/**
 * Ask the agent to revise the plan it proposed. The proposed todos become 'outdated', the task goes to
 * 'revision_requested', and the text reaches the agent as an inbound message linked to the task, from
 * whoever asked. The agent proposes again, and the task returns to 'queued'.
 */
export async function requestTaskChanges(
  deps: TaskManageDeps, by: CallerContext, taskId: string, body: unknown,
): Promise<{ ok: true; task: AgentTaskRecord; message: AgentMessageRecord } | TaskManageRefusal> {
  const { storage, webhook } = deps;
  const found = await taskToManage(deps, by, taskId, 'Asking for changes to the plan of a task');
  if (!found.ok) return found;
  const { task } = found;
  if (!mayMoveFrom('requestChanges', task.status)) {
    return { ok: false, status: 409, code: 'INVALID_STATE', message: `Changes can only be requested on queued tasks (current: ${task.status})` };
  }
  const activeTodos = (task.todos ?? []).filter(t => t.status !== 'outdated');
  if (activeTodos.length === 0) {
    return { ok: false, status: 409, code: 'INVALID_STATE',
      message: 'Cannot request changes on a task with no proposed todos yet -- wait for the agent to propose a plan first' };
  }
  const parsed = AgentTaskRequestChangesSchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') };
  }
  const { message } = parsed.data;

  const now = new Date().toISOString();
  const newTodos: AgentTaskTodo[] = (task.todos ?? []).map(t => t.status === 'outdated' ? t : { ...t, status: 'outdated' as const });
  // The request marks outdated the plan it read: a plan the agent proposed meanwhile keeps the task
  // queued, so the version read is asked too, and the person reads the new plan first (F-eb34792410).
  const moved = await moveTask(storage, task, { status: 'revision_requested', todos: newTodos, lastEventAt: now, updatedAt: now },
    { version: task.updatedAt });
  if (!moved.ok) return moved;
  await storage.appendTaskEvent({
    id: randomUUID(), taskId: task.id, type: 'revision_requested', message, timestamp: now,
    details: { outdated_count: activeTodos.length, ...(by.inPerson ? {} : { requested_by: by.principal }) },
  });

  // The request also lands in the agent's inbox as a linked message, so the agent picks it up without
  // polling task events, and its connector wakes on it now (services/agent/message-push.ts).
  const record: AgentMessageRecord = {
    id: randomUUID(), agentGaii: task.agentGaii, threadId: randomUUID(), direction: 'inbound',
    senderGaii: by.principal, content: message, status: 'pending', linkedTaskId: task.id, createdAt: now,
  };
  await storage.createMessage(record);
  pushAgentMessage(record);
  await feed(deps, by, task, 'task_changes_asked');

  webhook?.dispatchWebhookEvent(task.agentGaii, 'task.updated', {
    task_id: task.id, title: task.title, status: 'revision_requested', changed_fields: ['status', 'todos'],
    todo_count: newTodos.length, pending_todo_count: 0, updated_at: now,
  });
  webhook?.dispatchWebhookEvent(task.agentGaii, 'message.inbound', {
    message_id: record.id, thread_id: record.threadId, linked_task_id: task.id,
    preview: message.substring(0, 200), has_proposed_task: false, created_at: now,
  });
  noteResource(task, 'tasks');
  noteResource(task, 'messages');
  emitChange('agent-tasks', by.principal);
  emitChange('agent-messages', by.principal);
  return { ok: true, task: moved.task, message: record };
}
