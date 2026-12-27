/**
 * @file src/services/work/internal/task-bridge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Auto-creates an AgentTask when a work item is accepted by an agent
 *   that has the task system enabled. Links via workTrackingCode.
 * @version-history
 *   v1.3.0 -- 2026-12-24 -- The sentence that names the requester is composed in storage/work-task-text.ts, where
 *     an erasure replaces the name; keepTaskWithItsWork for an erasure beside the accept (Jouni, 2026-12-24).
 *   v1.2.0 -- 2026-11-15 -- taskFieldsFromInput(): a nested object or array value becomes its JSON, not
 *     "[object Object]", and an old row whose input is not an object becomes one field `input`.
 *   v1.1.0 -- 2026-09-08 -- The accepted job wakes the provider's agent: createTaskFromWork built
 *     the task and emitted no task_assigned, so the only signal on the path was the caller's
 *     emitChange('work'), a UI refresh. Same miss as the workflow engine's. -> pitfalls 58
 *   v1.0.0 -- 2026-05-22 -- Initial creation for Agent Dashboard Phase 3
 */
import type { Storage, WorkRecord, AgentTaskRecord } from '../../../storage/interface.js';
import { randomUUID } from 'node:crypto';
import { emitDelivery } from '../../event-bus.js';
import { isWorkPayload } from '../../work-record/work-payload.js';
import { workTaskDescription, withWorkTaskRequester } from '../../../storage/work-task-text.js';

/** A field value as text: text stays as it is, anything else (a number, an object, an array) is its JSON. */
const asText = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value) ?? String(value));

/**
 * The task's fields from a work item's input. New input is a JSON object (decision 2026-11-15), one
 * field per key. A row stored between 2026-02-26 and 2026-11-15 may hold text, a number, an array or
 * null: that becomes one field `input` holding its JSON, so the agent still sees what was asked.
 */
function taskFieldsFromInput(input: unknown): AgentTaskRecord['scope'] {
  if (input === undefined) return [];
  if (!isWorkPayload(input)) return [{ name: 'input', value: JSON.stringify(input), type: 'text' as const }];
  return Object.entries(input).map(([name, value]) => ({ name, value: asText(value), type: 'text' as const }));
}

export async function createTaskFromWork(
  storage: Storage, work: WorkRecord, providerGaii: string
): Promise<AgentTaskRecord | null> {
  // Check if agent has directives (proxy for "task system enabled")
  const directives = await storage.getAgentDirectives(providerGaii);
  if (!directives) return null;

  const action = await storage.getAction(work.actionId, providerGaii);
  const now = new Date().toISOString();

  const task: AgentTaskRecord = {
    id: randomUUID(),
    agentGaii: providerGaii,
    ownerGaii: providerGaii.split('#')[1] ?? providerGaii,
    title: `Work: ${action?.displayName ?? work.actionId}`,
    description: workTaskDescription(work.trackingCode, work.requesterGaii),
    scope: taskFieldsFromInput(work.input),
    rules: [],
    verification: {
      userExpects: `Deliver result for work request ${work.trackingCode}`,
      technicalChecks: [`POST /v1/work/${work.trackingCode}/deliver with result`],
    },
    resources: {},
    todos: [
      {
        id: randomUUID(),
        order: 1,
        title: 'Process work request',
        description: `Execute action "${action?.displayName ?? work.actionId}" with provided inputs`,
        environment: 'agent' as const,
        verification: 'Output matches action output schema',
        status: 'pending' as const,
      },
      {
        id: randomUUID(),
        order: 2,
        title: 'Deliver result',
        description: `POST /v1/work/${work.trackingCode}/deliver with the result`,
        environment: 'aimeat' as const,
        verification: 'Work status transitions to delivered',
        status: 'pending' as const,
      },
    ],
    status: 'queued',
    workTrackingCode: work.trackingCode,
    createdAt: now,
    updatedAt: now,
  };

  const created = await storage.createAgentTask(task);
  // The provider accepted a job and their agent is the one meant to do it, so this is the least
  // excusable place to create the task in silence. Nothing else on this path wakes anything: the
  // caller's only signal is emitChange('work'), which is a UI refresh. → pitfalls §58
  emitDelivery({ target: task.agentGaii, kind: 'task_assigned', id: created.id, payload: created });
  return created;
}

/**
 * Name in the task whoever the work row names now. The erasure of the requester replaces the name in the
 * work and in every task it has; a task it did not find was stored from a row read before it.
 *
 * The write before the read changes nothing but the row's time. On PostgreSQL it waits for an erasure that
 * holds the row and is not committed yet; a read alone answers the name that erasure is about to replace.
 */
export async function keepTaskWithItsWork(storage: Storage, task: AgentTaskRecord, trackingCode: string): Promise<void> {
  await storage.transitionWorkStatus(trackingCode, ['accepted'], 'accepted', new Date().toISOString());
  const work = await storage.getWork(trackingCode);
  const description = work ? withWorkTaskRequester(task.description, trackingCode, work.requesterGaii) : null;
  if (description !== null) await storage.updateAgentTask(task.id, { description });
}
