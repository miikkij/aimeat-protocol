/**
 * @file src/services/task/internal/manage-rule.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description May this caller steer a task its owner gave an agent: release a draft, pause it, ask for
 *   changes to its plan, start it again after a pause or a stall? The owner in person may, and so may
 *   another agent of the same owner that holds task:write and agent:write, the pair that already reads
 *   and removes a sibling's tasks (services/agent/task-rules.ts mayManageSiblingTasks). One rule for
 *   the four moves (Jouni, 2026-12-25; until then they answered "Only the owner").
 *
 *   KEPT: the agent the task is for never does any of them on its own task, so it does not pause
 *   around a wait or let itself go on. A task the floor or a declared effect holds starts on the
 *   owner's own Start, or on that of an agent that also holds the permissions it is held for
 *   (start-op.ts holdRefusal). task:write without agent:write starts a waiting task, as
 *   before, and nothing here. A task given to a person is that person's, not an agent's.
 * @structure MANAGE_TASK_SCOPES · taskManageRefusal(deps, by, task, what)
 * @usage
 *   const refused = await taskManageRefusal(deps, by, task, 'Pausing a task');
 *   if (refused) return refused;
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, item E1.4).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, AgentTaskRecord } from '../../../storage/interface.js';
import { isValidGAII } from '../../../utils/gaii.js';
import type { CallerContext } from '../../caller-context.js';
import { siblingActRefusal, type SiblingActRefusal } from '../../agent/sibling-act.js';

/** What an agent holds to steer another agent's task. */
export const MANAGE_TASK_SCOPES = ['task:write', 'agent:write'] as const;

/** Null when `by` may steer `task`, a task already known to be of the caller's own account. */
export async function taskManageRefusal(
  deps: { storage: Storage; config: AimeatConfig }, by: CallerContext, task: Pick<AgentTaskRecord, 'agentGaii'>, what: string,
): Promise<SiblingActRefusal | null> {
  if (by.inPerson) return null;
  if (!isValidGAII(task.agentGaii)) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: `${what} is for the person it was given to. Nothing was changed.` };
  }
  return siblingActRefusal(deps, by, task.agentGaii, MANAGE_TASK_SCOPES, {
    what, code: 'FORBIDDEN',
    own: `${what} is not for the agent the task was given to.`,
  });
}
