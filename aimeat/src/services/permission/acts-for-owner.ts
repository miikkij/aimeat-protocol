/**
 * @file src/services/permission/acts-for-owner.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description May this caller do an act that the account holder does in person? The account holder
 *   may, and so may an agent of theirs that holds the permission of the area, alone and at once
 *   (Jouni, 2026-12-25). An app grant, an outside app, a visitor and the shared anonymous agent may
 *   not, whatever words they carry: they act for the person only in what they were let in for. An agent
 *   an operator service made may not either: it is never an approver (services/operator-services-record/agent-check.ts).
 *
 *   The caller asks this inside the service function REST and MCP share, after the thing itself was
 *   found to be the caller's owner's. What the act may not do on top of it (an agent's own limit, the
 *   question its own call caused) is the area's own rule and stays there.
 * @structure OwnerActRefusal · ownerActRefusal(deps, caller, words, act)
 * @usage
 *   const refused = await ownerActRefusal(deps, caller, [SECRETS_MANAGE_SCOPE], { what: 'Changing the address of a secret' });
 *   if (refused) return refused;
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, items E2.1 to E2.7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { noteStandingUse } from '../ai-standing/use.js';
import { isOperatorServiceAgent } from '../operator-services-record/agent-check.js';
import { serviceAsk } from '../permission-ask.js';

export interface OwnerActRefusal {
  ok: false;
  status: 403;
  code: string;
  message: string;
  details?: { needed: string[]; allow_url?: string };
}

/**
 * Null when the caller may do the act: the owner in person, or their agent holding every one of
 * `words`. A yes to an agent is a line on the owner's feed that names it. `act.what` starts the
 * sentence of the refusal; `act.code` is the code for a caller that is neither.
 */
export async function ownerActRefusal(
  deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, words: readonly string[],
  act: { what: string; code?: string },
): Promise<OwnerActRefusal | null> {
  if (caller.inPerson) return null;
  const code = act.code ?? 'ACCESS_DENIED';
  if (caller.kind !== 'agent' || caller.anonymous) {
    return { ok: false, status: 403, code,
      message: `${act.what} is for the account holder, signed in, and for their own agents that hold the permission. An app does not do it. Nothing was changed.` };
  }
  if (await isOperatorServiceAgent(deps.storage, deps.config, caller.principal)) {
    return { ok: false, status: 403, code,
      message: `${act.what} is not for an agent an operator service set up. The account holder does it, or another agent of theirs that holds the permission. Nothing was changed.` };
  }
  const missing = words.filter(w => !caller.has(w));
  if (missing.length) {
    const ask = serviceAsk(caller.principal, missing, deps.config.baseUrl);
    return { ok: false, status: 403, code: 'SCOPE_DENIED',
      message: `${act.what} needs the permission ${missing.join(' and ')}. ${ask?.text ?? 'The account holder does it, or gives this agent the permission on its page.'}`,
      details: { needed: missing, ...(ask?.allow_url ? { allow_url: ask.allow_url } : {}) } };
  }
  noteStandingUse(caller.principal, words);
  return null;
}
