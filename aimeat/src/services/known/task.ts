/**
 * @file src/services/known/task.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that an agent's task exists. A task of another account answers a stranger
 *   exactly as an id that names nothing: the same status, code and message, after the same lookups
 *   (Jouni, 2026-12-25).
 *
 *   KNOWN means any relation, never a right: the account the task is filed under with everything that
 *   acts for it, the account of the agent that does it, the account of whoever ordered it, and the
 *   node's operator with what acts for them. Such a caller meets the refusal of the read or the move as
 *   before. What a known caller may DO is decided by the checks behind this one
 *   (services/agent/task-access.ts and services/task/).
 * @structure TaskAsker · knownTask(storage, nodeId, who, id) → the task or null
 * @usage const task = await knownTask(storage, config.nodeId, { principal: auth.sub, owner: auth.owner, auth }, id);
 *   if (!task) return { ok: false, code: 'NOT_FOUND' };   // hidden and missing are one answer
 * @version-history
 *   2026-12-26 — Moved from services/task/known-to.ts.
 *   2026-12-26 — Initial (consumer accounts phase 3).
 */
import type { AgentTaskRecord, Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { actsForOperatorAccount, type OperatorAuth } from '../operator/override.js';

/** Who asks: the exact principal, the account behind it (a bare name here), and the session when the caller has it. */
export interface TaskAsker {
  principal: string;
  owner: string | undefined;
  /** Asked for the operator only. Left out, the operator is recognised by `principal` and `owner`. */
  auth?: OperatorAuth | null | undefined;
}

/** The task when the caller may know of it, else null, whether it exists or not. */
export async function knownTask(storage: Storage, nodeId: string, who: TaskAsker, id: string): Promise<AgentTaskRecord | null> {
  // A visitor from another node carries its home identity as `owner`, so it never matches a local account.
  const account = who.owner ? (who.owner.includes('@') ? who.owner : `${who.owner}@${nodeId}`) : ownerGhiiOf(who.principal);
  const [task, operator] = await Promise.all([storage.getAgentTask(id), actsForOperatorAccount(storage, who.auth, who)]);
  if (!task) return null;
  const related = [task.ownerGaii, task.agentGaii, task.createdBy].some(side => !!side && (side === who.principal || ownerGhiiOf(side) === account));
  return related || operator ? task : null;
}
