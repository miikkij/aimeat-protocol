/**
 * @file src/services/agent/sibling-act.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description May this caller change something about THIS agent? The owner in person may, and so may
 *   another agent of the same owner that holds the permission. The agent itself may not: what is
 *   decided about it (its directives and budget, the test it is asked to take, the words it asks
 *   before) would then be decided by the one it binds (Jouni, 2026-12-25).
 *
 *   One rule on top of ownerActRefusal (acts-for-owner.ts), which refuses an app, an outside app, a
 *   visitor and an operator service's agent, and names the missing permission with its address.
 * @structure SiblingActRefusal · siblingActRefusal(deps, caller, agentGaii, words, act)
 * @usage
 *   const refused = await siblingActRefusal(deps, caller, gaii, ['agent:write'], { what: 'Changing the directives of an agent' });
 *   if (refused) return refused;
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, items E1.1 to E1.5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { isSameOwner } from '../../utils/gaii.js';
import type { CallerContext } from '../caller-context.js';
import { ownerActRefusal, type OwnerActRefusal } from '../permission/acts-for-owner.js';

export type SiblingActRefusal = OwnerActRefusal;

/**
 * Null when the caller may do the act on `agentGaii`. `act.what` starts the sentence of the refusal;
 * `act.own` says why the agent itself does not do it; `act.code` is the code of every refusal but the
 * missing permission's (ACCESS_DENIED unless the area answers another).
 */
export async function siblingActRefusal(
  deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, agentGaii: string, words: readonly string[],
  act: { what: string; own: string; code?: string },
): Promise<SiblingActRefusal | null> {
  const code = act.code ?? 'ACCESS_DENIED';
  if (caller.visitor || caller.anonymous || !isSameOwner(agentGaii, caller.ownerGhii)) {
    return { ok: false, status: 403, code,
      message: 'This agent belongs to someone else, so it cannot be changed from here. GET /v1/agents lists your own.' };
  }
  if (!caller.inPerson && caller.principal === agentGaii) {
    return { ok: false, status: 403, code,
      message: `${act.own} Your owner does it, or another of their agents that holds the permission ${words.join(' and ')}.` };
  }
  return ownerActRefusal(deps, caller, words, { what: act.what, code });
}
