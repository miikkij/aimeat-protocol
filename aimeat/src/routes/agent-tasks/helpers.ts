/**
 * @file src/routes/agent-tasks/helpers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared helper-closure interface + shared types for the agent-tasks route modules. Extracted from agent-tasks.ts to satisfy max-file-lines.
 * @version-history
 *   v1.0.0 — 2026-07-13 — Extracted from agent-tasks.ts (max-file-lines)
 *   v1.1.0 — 2026-08-09 — reclaimTaskLiveTrace(): drop the agent's live-progress record when a task
 *     completes, so a finished task stops holding a key forever (memory-key-shape audit).
 *   v1.2.0 — 2026-10-02 — startCallerOf(): the session as the start rules read it
 *     (services/agent-task-rules.ts mayLoosenStart / mayStartWaitingTask).
 *   2026-11-13 — reclaimTaskLiveTrace() moved unchanged to services/agent-tasks/live-trace.ts, so the
 *     task fan-out service no longer imports a route file (structure programme 2026-11, unit 4).
 *   2026-11-13 — refuseTaskAccess(): the 404 and 403 a taskToActOn refusal answers with
 *     (services/agent/task-access.ts; structure programme 2026-11, unit 2b).
 *   2026-11-19 — startCallerOf() carries the app grant's id, so an app's start can name the app to
 *     the owner (services/task/internal/app-start-notice.ts).
 *   2026-12-16 — taskAgentResource(): the MCP resource of a task change, named by the task's own agent
 *     and not by the path (security review portion 20, F-2617bdc2c3).
 *   2027-01-02 — refuseTaskAccess() names task:write to an app that lacks it. canAccessTask and
 *     canReadTask left the bundle: every route asks services/agent/task-access.ts itself.
 */

import type { Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { AgentTaskRecord } from '../../storage/interface.js';
import { error } from '../../middleware/envelope.js';
import { refuseNotYours, refuseNeedsPermission } from '../../middleware/refusals.js';
import type { createWebhookDispatcher } from '../../services/webhook-dispatcher.js';
import { isOwnerInPerson, heldScopes } from '../../auth/effective-scopes.js';
import type { StartCaller } from '../../services/agent/task-rules.js';
import { parseGAII } from '../../utils/gaii.js';

export type WebhookDispatcher = ReturnType<typeof createWebhookDispatcher>;

/**
 * The session as the start rules read it. `principal` is the resolved identity (the route's
 * `resolve`), so an agent compares as its GAII and never as its owner's bare name.
 */
export function startCallerOf(
  auth: { roles: string[]; scopes?: string[]; federated?: boolean; app_grant?: string },
  principal: string,
): StartCaller {
  return {
    ownerInPerson: isOwnerInPerson(auth),
    app: auth.roles.includes('app'),
    appGrant: auth.app_grant ?? null,
    principal,
    scopes: heldScopes(auth),
  };
}
/**
 * The answer to a taskToActOn refusal (services/agent/task-access.ts): 404 for a task that does not
 * exist or belongs to an account the caller has no relation to, the not-yours 403 for one of their own
 * account they may not act on, and the 403 that names task:write for an app that lacks it.
 */
export function refuseTaskAccess(
  res: Response, config: AimeatConfig, code: 'NOT_FOUND' | 'NOT_YOURS' | 'APP_NEEDS_SCOPE',
): void {
  if (code === 'NOT_FOUND') {
    res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Task not found'));
    return;
  }
  if (code === 'APP_NEEDS_SCOPE') {
    res.status(403).json(refuseNeedsPermission(config, { want: 'work on your tasks', scope: 'task:write' }));
    return;
  }
  res.status(403).json(refuseNotYours(config, { thing: 'task', action: 'open', listUrl: '/v1/agents' }));
}

/**
 * The MCP resource a task change is announced on, named by the task's own agent. The route's `:name`
 * may name another agent (the task is found by its id), so the address is read from the task, never
 * from the path (security review portion 20, F-2617bdc2c3 remarks 7 and 8).
 */
export function taskAgentResource(task: Pick<AgentTaskRecord, 'agentGaii'>, leaf: 'tasks' | 'messages'): string {
  return `aimeat://agents/${parseGAII(task.agentGaii)?.agent ?? task.agentGaii}/${leaf}`;
}

export type TaskBucket = 'recent' | 'keep' | 'archive';

/**
 * The bundle of per-request helper closures (defined in agentTasksRouter, closing over `config`)
 * plus deriveTaskBucket and the webhook dispatcher, passed to each register* function so the
 * extracted handler bodies stay byte-identical. Each module destructures only what it uses.
 */
export interface TaskRouteHelpers {
  resolve: (req: Express.Request) => string;
  resolveAgentGaii: (req: Express.Request, agentName: string) => string;
  tokenHasScope: (req: Express.Request, scope: string) => boolean;
  deriveTaskBucket: (task: AgentTaskRecord, nowMs: number, autoArchive: boolean, windowHours: number) => TaskBucket;
  webhookDispatcher?: WebhookDispatcher;
}
