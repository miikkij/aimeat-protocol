/**
 * @file src/services/cortex/action-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who sees a private action (ActionRecord.visibility, an action a private cortex made:
 *   parts.ts): the account that has it, in person and through its agents. Everybody else
 *   gets the answer of an action that does not exist. An app or an ecosystem app the person signed in to
 *   is everybody else here: the action list asks for no permission word, so nothing says the person let
 *   it see what is private. An action the node withholds (moderation/withheld.ts: its provider's account is
 *   closed, or a moderator decided against it) is seen as a private one is.
 * @structure seesAction(caller, action) · readsAction(caller, action)
 * @usage const actions = (await storage.listActions({ includePrivate: true })).filter(a => seesAction(caller, a));
 * @version-history
 *   2026-12-27 — An action the node withholds is seen by its own account only; readsAction (consumer accounts phase 5).
 *   2026-12-26 — Moved from services/; takes the caller, or null for nobody signed in.
 *   v1.0.0 — 2026-12-25 — Initial (Jouni, 2026-12-25).
 */
import type { ActionRecord } from '../../storage/interface.js';
import { isSameOwner } from '../../utils/gaii.js';
import type { CallerContext } from '../caller-context.js';
import { contentWithheld, ownerWithheld } from '../../storage/withheld.js';

/** May this caller, or nobody signed in (null), see `action`? */
export function seesAction(
  caller: Pick<CallerContext, 'anonymous' | 'kind' | 'inPerson' | 'principal'> | null, action: Pick<ActionRecord, 'id' | 'providerGaii' | 'visibility'>,
): boolean {
  if (action.visibility !== 'private' && !contentWithheld(action.providerGaii, 'action', action.id)) return true;
  if (!caller || caller.anonymous || !(caller.inPerson || caller.kind === 'agent')) return false;
  return isSameOwner(caller.principal, action.providerGaii);
}

/** seesAction at the action's own address: the operator reads there what a moderator decided against. */
export async function readsAction(
  caller: Pick<CallerContext, 'anonymous' | 'kind' | 'inPerson' | 'principal' | 'operator'> | null, action: Pick<ActionRecord, 'id' | 'providerGaii' | 'visibility'>,
): Promise<boolean> {
  if (seesAction(caller, action)) return true;
  const decided = action.visibility !== 'private' && !ownerWithheld(action.providerGaii);
  return decided && !!caller && caller.operator();
}
