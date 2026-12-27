/**
 * @file src/services/agent/v2-tasks-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The authorised operations behind Agent v2 tasks. Every door — REST, node MCP,
 *   connector MCP, CLI dispatch — calls these, so the fences are written once.
 *
 *   WHO MAY DO WHAT, AND WHY THE THREE ANSWERS DIFFER:
 *     create   any principal of the account, for any other principal of the account.
 *     status   the ASSIGNEE, and the account holder. Not the caller: a caller that could mark its
 *              own request completed could report work that was never done, and the whole point of
 *              a handle is that its status is the worker's testimony.
 *     cancel   the CALLER, and the account holder. Not the assignee: a worker that could cancel
 *              what it was asked to do would be refusing by a door meant for changing one's mind.
 *              A worker that will not do the work says so with `failed`, which records a reason.
 *
 *   A TERMINAL TASK NEVER MOVES. Every write goes through `settleAgentV2Task`, which is conditional
 *   on the current status: a worker completing while the caller cancels is a real race, and a read
 *   followed by a write lets both through and discards whichever lost in silence. The conditional
 *   update answers which call actually moved it, and the loser is told so rather than being told
 *   nothing.
 *
 * @structure deliveryId() · createTask() · listTasks() · getTask() · mayReadV2Task() · V2_TASK_NOT_YOURS · readV2Task() ·
 *   listReadableV2Tasks() · setTaskStatus() · cancelTask() · announceTasksCancelled()
 * @usage const out = await createTask(storage, config, req.auth!, req.body);
 * @version-history
 *   2026-12-25 — createTask gives the push the node's config: a target's secrets are stored sealed
 *     (outbound-secrets.ts; security review portion 61b, F-7edfe092d0).
 *   2026-12-21 — A task for a connector's anchor is refused 409 AGENT_IS_ANCHOR (services/agent-record/anchor.ts).
 *   2026-12-21 — notify() gives an update its own delivery id (deliveryId): it went out under the task id,
 *     which the tunnel had already marked acknowledged for the assignment, so a connected assignee never
 *     heard a cancel and a caller heard only the first update of a task (suositus 12 part D).
 *   2026-12-16 — readV2Task and listReadableV2Tasks: the REST and MCP task reads ask mayReadV2Task, as
 *     the A2A reads do (decision-a2a-task-reads-ask-the-same-rule-as-rest; security review portion 20,
 *     F-93b62d6a59).
 *   2026-12-16 — mayReadV2Task and V2_TASK_NOT_YOURS: the classic task rule for a v2 task read, which the
 *     A2A task reads ask (Lifecycle Central decision decision-a2a-task-reads-ask-the-same-rule-as-rest,
 *     security review portion 20).
 *   2026-12-13 — announceTasksCancelled(): the assignee hears of a cancel deleteAgent made.
 *   2026-12-13 — TASK_ASSIGNED_KIND and TASK_UPDATED_KIND are defined in models/agent-v2-task.ts and
 *     re-exported here.
 *   2026-12-12 — createTask tells the assignee's push targets (v2-messaging.ts deliverTaskToPushTargets),
 *     except when the caller files the first turn right after (firstTurnFollows, the A2A message/send).
 *   2026-11-04 — The running connector tunnel manager is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveConnectTunnelManager (codebase analysis 2026-11-03, item D-i).
 *   v1.2.0 — 2026-10-11 — createTask() refuses a task for a stopped agent, AGENT_STOPPED: a v2 task
 *     has no state to wait in (agent-stop-rules.ts).
 *   v1.1.0 — 2026-10-08 — setTaskStatus() stamps the result and closing message of a task that settles
 *     completed or failed, held until the settle wins, and stores the id on the task (migration
 *     0098, aiprov D8). An A2A caller reads the same task.
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V5).
 *   v1.0.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentV2TaskRecord, AgentV2TaskStatus } from '../../storage/interface.js';
import { V2_TASK_STATUSES } from '../../storage/types/agent-v2-tasks.js';
import { resolveIdentity, isOwnerInPerson } from '../../utils/gaii.js';
import { validateTaskInput, validateStatusInput, allowedFrom, isTerminal, TASK_ASSIGNED_KIND, TASK_UPDATED_KIND } from '../../models/agent-v2-task.js';
import { resolveRecipient, type Principal, type OpResult } from './v2-messaging-ops.js';
import { nodeContext } from '../node/context.js';
import { emitDelivery, emitTaskMoved } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { provenanceForWrite, storeHeldProvenance } from '../ai-provenance/provenance.js';
import type { AiProvenanceRecordRow } from '../../storage/interface.js';
import { isStopped } from '../agent-record/stop-rules.js';
import { deliverTaskToPushTargets } from '../agent-messages/v2-messaging.js';
import { mayManageSiblingTasks } from './task-rules.js';
import { credentialKind } from '../caller-facts.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { isAnchor, anchorRefusal } from '../agent-record/anchor.js';

/** The tunnel `deliver` kinds for task news, defined in the model (models/agent-v2-task.ts). */
export { TASK_ASSIGNED_KIND, TASK_UPDATED_KIND };

const MAX_LIST_LIMIT = 200;

/**
 * The delivery id of a task notice. The assignment keeps the task id, which the on-connect replay of a
 * working task also uses (connect-tunnel/push.ts), so a runtime can tell the two apart. Each update is
 * its own event: the tunnel skips an id it has seen acknowledged (connect-tunnel/manager.ts onDelivery), and an
 * update under the task id was skipped after the assignment, and every update after the first.
 */
export function deliveryId(kind: string, task: Pick<AgentV2TaskRecord, 'taskId' | 'status' | 'lastUpdatedAt'>): string {
  return kind === TASK_ASSIGNED_KIND ? task.taskId : `${task.taskId}:${task.status}:${task.lastUpdatedAt}`;
}

/** Tell a principal something happened to a task it cares about. Never fails the operation. */
function notify(target: string, kind: string, task: AgentV2TaskRecord): void {
  // UNCONDITIONAL, and before the tunnel gate. An A2A client streaming this task is not anybody's
  // connector and holds no tunnel, so gating this the way the delivery below is gated would mean a
  // subscriber heard about a task only when some OTHER principal happened to be online. It carries
  // the id and nothing else; the listener re-reads through the same op every other reader uses.
  try {
    emitTaskMoved(task.taskId);
  } catch (err) {
    logger.warn('v2 task: the move event failed; the task is stored and readable', {
      taskId: task.taskId, error: String(err),
    });
  }
  try {
    if (nodeContext().tunnel?.isConnected(target)) {
      emitDelivery({ target, kind, id: deliveryId(kind, task), payload: { taskId: task.taskId, status: task.status, contextId: task.contextId } });
    }
  } catch (err) {
    logger.warn('v2 task: the tunnel notification failed; the task is stored and readable', {
      taskId: task.taskId, target, error: String(err),
    });
  }
}

export async function createTask(
  storage: Storage, config: AimeatConfig, auth: Principal, body: unknown,
  opts: { firstTurnFollows?: boolean } = {},
): Promise<OpResult<AgentV2TaskRecord>> {
  const parsed = validateTaskInput(body);
  if (!parsed.ok || !parsed.task) {
    return {
      ok: false, status: 400, code: 'INVALID_TASK',
      message: 'This task cannot be created as written. Every defect is listed in details.defects.',
      details: { defects: parsed.defects },
    };
  }
  const input = parsed.task;
  const assignee = await resolveRecipient(storage, config.nodeId, auth.owner, input.assignedTo);
  if (!assignee.ok) return assignee;
  // A v2 task is born `working` and has no state to wait in, so one for a STOPPED agent is refused
  // and not stored: the caller learns now, where a task nobody picks up would say nothing
  // (services/agent-record/stop-rules.ts). A classic agent task (routes/agent-tasks) is held in `queued` instead.
  const assigneeRecord = assignee.value.includes('#') ? await storage.getAgent(assignee.value) : null;
  if (assigneeRecord && isStopped(assigneeRecord)) {
    return {
      ok: false, status: 409, code: 'AGENT_STOPPED',
      message: `${assignee.value.split('#')[0]} is stopped and takes no new work. Start the agent, then send the task again.`,
    };
  }
  // A connector's anchor does no work (services/agent-record/anchor.ts).
  if (isAnchor(assigneeRecord)) return { ok: false, ...anchorRefusal(assigneeRecord!) };

  const now = new Date().toISOString();
  const taskId = randomUUID();
  const task: AgentV2TaskRecord = {
    taskId,
    // Created, not started: `startedAt` stays null until somebody picks it up, and that is the
    // distinction A2A calls `submitted` and MCP has no status for.
    status: 'working',
    statusMessage: input.statusMessage,
    contextId: input.contextId?.trim() || taskId,
    owner: auth.owner,
    createdBy: resolveIdentity(auth, config.nodeId),
    assignedTo: input.assignedTo,
    input: input.input,
    result: null,
    error: null,
    createdAt: now,
    lastUpdatedAt: now,
    startedAt: null,
    completedAt: null,
    ttlMs: input.ttlMs,
    pollIntervalMs: input.pollIntervalMs,
    metadata: input.metadata,
  };
  await storage.createAgentV2Task(task);
  notify(task.assignedTo, TASK_ASSIGNED_KIND, task);
  // The assignee's push targets hear about the task as they hear about a turn, so a runtime that
  // wakes on its push target starts it now. Not when the caller files the first turn right after
  // (the A2A message/send): that turn's own push wakes it, and two POSTs would say one thing twice.
  if (!opts.firstTurnFollows) {
    void deliverTaskToPushTargets(storage, {
      owner: task.owner, to: task.assignedTo, taskId: task.taskId, title: task.statusMessage ?? '',
      status: task.status, from: task.createdBy, createdAt: task.createdAt, family: 'v2',
    }, config);
  }
  return { ok: true, value: task };
}

export interface TaskFilter {
  context_id?: string;
  assigned_to?: string;
  created_by?: string;
  /** CSV or array of MCP statuses. An unrecognised one is refused rather than ignored. */
  status?: string | string[];
  limit?: number;
}

export async function listTasks(
  storage: Storage, auth: Principal, filter: TaskFilter,
): Promise<OpResult<AgentV2TaskRecord[]>> {
  let statuses: AgentV2TaskStatus[] | undefined;
  if (filter.status !== undefined) {
    const asked = Array.isArray(filter.status) ? filter.status : String(filter.status).split(',');
    const cleaned = asked.map(s => s.trim()).filter(s => s !== '');
    const bad = cleaned.filter(s => !(V2_TASK_STATUSES as readonly string[]).includes(s));
    if (bad.length > 0) {
      // Refused rather than dropped: a filter that does not filter returns everything and reads as
      // a working query, which is how a roster loop silently starts picking up finished work.
      return {
        ok: false, status: 400, code: 'INVALID_STATUS',
        message: `Not a task status: ${bad.join(', ')}. Use one or more of ${V2_TASK_STATUSES.join(', ')}.`,
      };
    }
    if (cleaned.length > 0) statuses = cleaned as AgentV2TaskStatus[];
  }
  const raw = Number(filter.limit ?? 50);
  const limit = Number.isFinite(raw) ? Math.min(MAX_LIST_LIMIT, Math.max(1, Math.trunc(raw))) : 50;

  const tasks = await storage.listAgentV2Tasks(auth.owner, {
    contextId: filter.context_id,
    assignedTo: filter.assigned_to,
    createdBy: filter.created_by,
    status: statuses,
    limit,
  });
  return { ok: true, value: tasks };
}

export async function getTask(storage: Storage, auth: Principal, taskId: string): Promise<OpResult<AgentV2TaskRecord>> {
  const task = await storage.getAgentV2Task(auth.owner, taskId);
  if (!task) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such task on this account.' };
  return { ok: true, value: task };
}

/**
 * May this caller read this Agent v2 task? The classic task rule (task-access.ts mayReadTask,
 * task-rules.ts mayManageSiblingTasks): the account holder in person; a same-owner app grant holding
 * task:read; the principal that created the task or works on it; another agent of the same owner
 * holding task:read and agent:write, for a task an agent of that owner works on. An ecosystem app and
 * a visitor read only the tasks they created or work on. The caller's own task:read is asked by the
 * surface before this (the A2A handler; Lifecycle Central decision of 2026-12-16).
 */
export function mayReadV2Task(auth: Principal, nodeId: string, task: Pick<AgentV2TaskRecord, 'createdBy' | 'assignedTo'>): boolean {
  if (isOwnerInPerson(auth)) return true;
  const scopes = Array.isArray(auth.scopes) ? auth.scopes : [];
  if (credentialKind(auth) === 'app') return scopeIsCovered(scopes, 'task:read');
  const self = resolveIdentity(auth, nodeId);
  if (task.createdBy === self || task.assignedTo === self) return true;
  if (credentialKind(auth) !== 'agent') return false;
  return mayManageSiblingTasks({ ownerInPerson: false, app: false, principal: self, scopes }, task.assignedTo, 'task:read');
}

/** The refusal of a task the caller may not read (mayReadV2Task), naming the words that would let it. */
export const V2_TASK_NOT_YOURS = {
  ok: false as const, status: 403, code: 'ACCESS_DENIED',
  message: 'This task is between other principals of this account. An agent reads the tasks it created or works on; another agent\'s tasks need task:read and agent:write. The account holder gives these on the agent\'s page.',
};

/**
 * One task by its id, read under the classic task rule (mayReadV2Task). GET
 * /v1/agents/v2/tasks/:taskId and aimeat_v2_task_get read through it, as the A2A tasks/get does
 * (decision-a2a-task-reads-ask-the-same-rule-as-rest, 2026-12-16; security review portion 20,
 * F-93b62d6a59): they asked only task:read, so any agent of the account read every task on it.
 */
export async function readV2Task(storage: Storage, nodeId: string, auth: Principal, taskId: string): Promise<OpResult<AgentV2TaskRecord>> {
  const out = await getTask(storage, auth, taskId);
  if (!out.ok) return out;
  if (!mayReadV2Task(auth, nodeId, out.value)) return V2_TASK_NOT_YOURS;
  return out;
}

/**
 * The roster under the same rule: the tasks of the account the caller may read (mayReadV2Task). GET
 * /v1/agents/v2/tasks and aimeat_v2_task_list read through it. The account holder, an app grant with
 * task:read and an agent holding task:read and agent:write keep the whole roster of the agents' work;
 * any other agent lists the tasks it created or works on, so its page can be shorter than `limit`.
 */
export async function listReadableV2Tasks(
  storage: Storage, nodeId: string, auth: Principal, filter: TaskFilter,
): Promise<OpResult<AgentV2TaskRecord[]>> {
  const out = await listTasks(storage, auth, filter);
  if (!out.ok) return out;
  return { ok: true, value: out.value.filter(t => mayReadV2Task(auth, nodeId, t)) };
}

/**
 * Move a task. Only the assignee or the account holder may: the status is the worker's testimony
 * about the work, and a caller able to write it could report work that never happened.
 */
export async function setTaskStatus(
  storage: Storage, config: AimeatConfig, auth: Principal, taskId: string, body: unknown,
): Promise<OpResult<AgentV2TaskRecord>> {
  const parsed = validateStatusInput(body);
  if (!parsed.ok || !parsed.change) {
    return {
      ok: false, status: 400, code: 'INVALID_STATUS_CHANGE',
      message: 'This status change cannot be made as written. Every defect is listed in details.defects.',
      details: { defects: parsed.defects },
    };
  }
  const change = parsed.change;
  const task = await storage.getAgentV2Task(auth.owner, taskId);
  if (!task) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such task on this account.' };

  const self = resolveIdentity(auth, config.nodeId);
  if (task.assignedTo !== self && !isOwnerInPerson(auth)) {
    return {
      ok: false, status: 403, code: 'ACCESS_DENIED',
      message: 'A task\'s status is the assignee\'s to report. To stop work you asked for, cancel it instead.',
    };
  }
  if (isTerminal(task.status)) {
    return {
      ok: false, status: 409, code: 'TASK_SETTLED',
      message: `This task is already ${task.status} and does not move again.`,
    };
  }

  const now = new Date().toISOString();
  const terminal = isTerminal(change.status);
  // How the answer was made (aiprov D8). A task that settles completed or failed with a result or a
  // closing message hands back something its caller acts on, and an A2A caller reads the same
  // record. The record is HELD and stored only if this call is the one that settles the task: the
  // loser of the race below must not leave a record about an answer nobody kept.
  const held: AiProvenanceRecordRow[] = [];
  const aiProvenanceId = terminal && change.status !== 'cancelled' && (change.result || change.statusMessage)
    ? await provenanceForWrite(storage, {
      principal: self,
      content: `${JSON.stringify(change.result ?? null)}\n\n${change.statusMessage ?? ''}`,
      pipeline: 'agent-v2.task_status',
      surface: { visibility: 'private', humanAudience: true },
      labelPolicy: config.aiLabelPublic,
      nodeId: config.nodeId,
      baseUrl: config.baseUrl,
      enabled: config.aiProvenance,
      held,
    })
    : undefined;
  const moved = await storage.settleAgentV2Task(auth.owner, taskId, allowedFrom(), {
    status: change.status,
    statusMessage: change.statusMessage ?? task.statusMessage,
    result: change.result ?? undefined,
    error: change.error ?? undefined,
    // The first move by the assignee is what "started" means. A2A reads a task with no startedAt as
    // `submitted`, so this is the write that turns it into `working`.
    startedAt: task.startedAt ?? now,
    completedAt: terminal ? now : undefined,
    ttlMs: change.ttlMs ?? undefined,
    pollIntervalMs: change.pollIntervalMs ?? undefined,
    ...(aiProvenanceId ? { aiProvenanceId } : {}),
  }, now);
  if (moved) await storeHeldProvenance(storage, held);

  if (!moved) {
    // Somebody else settled it between the read and the write. Saying so is the point: the loser of
    // this race must not believe it wrote.
    return {
      ok: false, status: 409, code: 'TASK_SETTLED',
      message: 'This task settled while the change was in flight. Read it again to see what it became.',
    };
  }

  const after = await storage.getAgentV2Task(auth.owner, taskId);
  if (after) notify(after.createdBy, TASK_UPDATED_KIND, after);
  return { ok: true, value: after ?? task };
}

/**
 * Cancel. Only the caller or the account holder may: a worker refusing what it was asked to do says
 * so with `failed`, which records a reason, rather than through a door meant for changing one's
 * mind.
 */
export async function cancelTask(
  storage: Storage, config: AimeatConfig, auth: Principal, taskId: string, reason?: string,
): Promise<OpResult<AgentV2TaskRecord>> {
  const task = await storage.getAgentV2Task(auth.owner, taskId);
  if (!task) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such task on this account.' };

  const self = resolveIdentity(auth, config.nodeId);
  if (task.createdBy !== self && !isOwnerInPerson(auth)) {
    return {
      ok: false, status: 403, code: 'ACCESS_DENIED',
      message: 'Cancelling belongs to whoever asked for the work. If you will not do it, report it failed with a reason.',
    };
  }
  if (isTerminal(task.status)) {
    return {
      ok: false, status: 409, code: 'TASK_SETTLED',
      message: `This task is already ${task.status} and does not move again.`,
    };
  }

  const now = new Date().toISOString();
  const moved = await storage.settleAgentV2Task(auth.owner, taskId, allowedFrom(), {
    status: 'cancelled',
    statusMessage: reason && reason.trim() !== '' ? reason.trim() : 'Cancelled by whoever asked for it.',
    completedAt: now,
  }, now);
  if (!moved) {
    return {
      ok: false, status: 409, code: 'TASK_SETTLED',
      message: 'This task settled while the cancel was in flight. Read it again to see what it became.',
    };
  }

  const after = await storage.getAgentV2Task(auth.owner, taskId);
  if (after) notify(after.assignedTo, TASK_UPDATED_KIND, after);
  return { ok: true, value: after ?? task };
}

/**
 * Tell the assignee of each task that it was cancelled, as cancelTask does. For a cancel the
 * storage layer made without this module (deleteAgent cancels the open tasks the deleted agent asked
 * for; services/agents/remove-agent.ts), so the worker learns now and not at its next read.
 */
export async function announceTasksCancelled(storage: Storage, owner: string, taskIds: string[]): Promise<void> {
  for (const taskId of taskIds) {
    const after = await storage.getAgentV2Task(owner, taskId).catch(err => {
      logger.warn('v2 task: the cancel notice was not sent; the task is cancelled and readable', { taskId, error: String(err) });
      return null;
    });
    if (after && after.status === 'cancelled') notify(after.assignedTo, TASK_UPDATED_KIND, after);
  }
}
