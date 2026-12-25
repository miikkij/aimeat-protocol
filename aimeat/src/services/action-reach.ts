/**
 * @file src/services/action-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who sees a private action (ActionRecord.visibility, an action a private cortex made:
 *   services/cortex/parts.ts): the account that has it, in person and through its agents. Everybody else
 *   gets the answer of an action that does not exist. An app or an ecosystem app the person signed in to
 *   is everybody else here: the action list asks for no permission word, so nothing says the person let
 *   it see what is private.
 * @structure seesAction(auth, action, nodeId)
 * @usage const actions = (await storage.listActions({ includePrivate: true })).filter(a => seesAction(req.auth, a, nodeId));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (Jouni, 2026-12-25).
 */
import type { ActionRecord } from '../storage/interface.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { isForeignPrincipal, isOwnerInPerson, isSameOwner, resolveIdentity } from '../utils/gaii.js';

type Auth = Parameters<typeof resolveIdentity>[0] & { federated?: boolean; anonymous?: boolean };

/** May this caller, or nobody signed in, see `action`? */
export function seesAction(auth: Auth | null | undefined, action: Pick<ActionRecord, 'providerGaii' | 'visibility'>, nodeId: string): boolean {
  if (action.visibility !== 'private') return true;
  if (!auth || isAnonymousPrincipal(auth) || isForeignPrincipal(auth)) return false;
  const roles = auth.roles ?? [];
  const isAgent = roles.includes('agent') && !roles.includes('app') && !roles.includes('ecosystem');
  if (!isOwnerInPerson(auth) && !isAgent) return false;
  return isSameOwner(resolveIdentity(auth, nodeId), action.providerGaii);
}
