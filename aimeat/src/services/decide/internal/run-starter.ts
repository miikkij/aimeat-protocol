/**
 * @file src/services/decide/internal/run-starter.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The caller of a decision run as it is now, asked before every item: may it go on, and with
 *   which of its permissions.
 *
 *   Whether it may go on is the one answer for background work (workflow-authority/starter-now.ts), which a refinery
 *   batch asks too. What the owner took away since the start is taken from the caller here, and nothing is
 *   added to what the start had.
 *
 *   The owner in person and a visitor are not asked again. A read that fails lets the item run as before.
 * @structure RunCallerNow · runCallerNow(storage, caller, startedAt)
 * @usage const now = await runCallerNow(storage, caller, startedAt); if ('stop' in now) { … } else caller = now.caller;
 * @version-history
 *   v1.1.0 — 2026-12-23 — The question moved to workflow-authority/starter-now.ts, for a refinery batch too, and a new
 *     agent of the same name no longer carries on the run of the removed one (coherence review of portion
 *     42, C3). starterNow is runCallerNow here.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42).
 */
import type { Storage } from '../../../storage/interface.js';
import { intersectScopes } from '../../../auth/effective-scopes.js';
import { READ_AS_OWNER_SCOPE, scopeIsCovered } from '../../../utils/scope-coverage.js';
import { starterNow, type StarterTerms } from '../../workflow-authority/starter-now.js';
import type { DecideCaller } from '../service.js';

/** `stop`: the run sends nothing more, and this is what its record says. `gone`: the starter does not exist any more. */
export type RunCallerNow = { caller: DecideCaller } | { stop: string; gone: boolean };

const TERMS: StarterTerms = {
  needs: [{ scope: 'ai:use', to: 'to use AI' }],
  after: {
    reactivated: 'Resume the run after the operator reactivates it.',
    gone: 'The owner can resume it.',
    lost: 'Give the permission again and resume the run, or resume it yourself.',
  },
};

export async function runCallerNow(storage: Storage, caller: DecideCaller, startedAt: string): Promise<RunCallerNow> {
  const now = await starterNow(storage, {
    ownerGhii: caller.gaii, principal: caller.principal, inPerson: caller.isOwner, startedAt, ...(caller.appRef ? { appRef: caller.appRef } : {}),
  }, TERMS);
  if ('stop' in now) return now;
  // An app grant reads as the owner by a standing rule, whatever its scopes (owner-scope/scope-read.ts).
  if (!now.scopes) return { caller };
  return { caller: {
    ...caller,
    readsAll: caller.readsAll === true && scopeIsCovered(now.scopes, READ_AS_OWNER_SCOPE),
    ...(caller.readerAs ? { readerAs: { ...caller.readerAs, scopes: intersectScopes(caller.readerAs.scopes, now.scopes) } } : {}),
  } };
}
