/**
 * @file src/services/agent/task-push.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent task that becomes runnable reaches the agent's v2 push targets as well as its
 *   tunnel. Every path that gives an agent a task it can start (a task created or approved, a schedule,
 *   a goal's work, a workflow step, an order, a deploy) tells the tunnel with one `task_assigned`
 *   delivery on the event bus. This listener turns each such delivery into one POST to the agent's
 *   registered push targets (v2-messaging.ts deliverTaskToPushTargets), so a runtime that wakes on its
 *   push target starts the task now instead of at its next check. Before, only a v2 message reached a
 *   push target, and an organisation node's Grok agent with a working push target started a task an
 *   hour late, at its hourly check (report 2026-12-12).
 *
 *   ONE POST PER NODE. With several node processes a delivery is relayed to every process; only the
 *   process that produced it posts (isRemoteEvent), so a target hears about a task once.
 * @structure startTaskPush() · stopTaskPush() · taskPushOf()
 * @usage startTaskPush(storage, config);   // server-bootstrap/service-init.ts
 * @version-history
 *   2026-12-25 — startTaskPush takes the node's config: a target's secrets are stored sealed
 *     (outbound-secrets.ts; security review portion 61b, F-7edfe092d0).
 *   v1.0.0 — 2026-12-12 — Initial (wish-teht-v-n-luonti-her-tt-agentin-push-osoitteen-ja-omistaja-as).
 */
import type { Storage } from '../../storage/interface.js';
import { onDeliveryEvent, offDeliveryEvent, isRemoteEvent, type DeliveryEvent } from '../event-bus.js';
import { localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import type { SecretKeyConfig } from '../agent-messages/outbound-secrets.js';
import { deliverTaskToPushTargets, type TaskPush } from '../agent-messages/v2-messaging.js';

/** The tunnel delivery kind every runnable agent task is announced with. */
export const TASK_ASSIGNED_DELIVERY = 'task_assigned';

// process-local: the listener this process registered on its own event bus. Every process registers
// its own and posts only for the deliveries it produced, so nothing breaks with a second process.
let handler: ((evt: DeliveryEvent) => void) | null = null;

/** The push for a `task_assigned` delivery, or null when the payload is not an agent task record. */
export function taskPushOf(evt: Pick<DeliveryEvent, 'kind' | 'target' | 'payload'>): TaskPush | null {
  if (evt.kind !== TASK_ASSIGNED_DELIVERY) return null;
  const task = evt.payload as Record<string, unknown> | null | undefined;
  if (!task || typeof task.id !== 'string' || typeof task.ownerGaii !== 'string') return null;
  const owner = localAccountOf(task.ownerGaii);
  if (!owner) return null;
  return {
    owner,
    to: evt.target,
    taskId: task.id,
    title: typeof task.title === 'string' ? task.title : '',
    status: typeof task.status === 'string' ? task.status : 'queued',
    from: typeof task.createdBy === 'string' ? task.createdBy : null,
    createdAt: typeof task.createdAt === 'string' ? task.createdAt : new Date().toISOString(),
    family: 'agent-task',
  };
}

/** Register the listener once. A second call keeps the first. */
export function startTaskPush(storage: Storage, config: SecretKeyConfig): void {
  if (handler) return;
  handler = (evt: DeliveryEvent) => {
    if (isRemoteEvent(evt)) return;
    const push = taskPushOf(evt);
    if (!push) return;
    deliverTaskToPushTargets(storage, push, config)
      .catch(err => logger.warn('task push: the push targets could not be told', { taskId: push.taskId, error: String(err) }));
  };
  onDeliveryEvent(handler);
}

/** Remove the listener (tests, shutdown). */
export function stopTaskPush(): void {
  if (handler) offDeliveryEvent(handler);
  handler = null;
}
