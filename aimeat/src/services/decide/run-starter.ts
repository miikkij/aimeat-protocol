/**
 * @file src/services/decide/run-starter.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the agent or the app that started (or resumed) a decision run may go on with it,
 *   asked before every item.
 *
 *   A run works for minutes in the background and kept the caller with the permissions of the start. An
 *   agent the owner removed, or took "ai:use" from, went on asking paid questions about the owner's
 *   records to the last item (security review portion 42, F-b9de6a9a78). The answer comes from the record
 *   the owner edits, through the function that also answers for a workflow's trigger and an AI job
 *   (workflow/trigger-authority.ts saverAuthority). What the owner took away since the start is taken from
 *   the caller, and nothing is added to what the start had.
 *
 *   The owner in person and a visitor are not asked again. A read that fails lets the item run as before.
 * @structure StarterNow · starterNow(storage, caller)
 * @usage const now = await starterNow(storage, caller); if ('stop' in now) { … } else caller = now.caller;
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42).
 */
import type { Storage } from '../../storage/interface.js';
import { intersectScopes } from '../../auth/effective-scopes.js';
import { isGEAI, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { READ_AS_OWNER_SCOPE, scopeIsCovered } from '../../utils/scope-coverage.js';
import { deactivatedAccountOf } from '../account/deactivated.js';
import { saverAuthority, type SaverNow } from '../workflow/trigger-authority.js';
import type { DecideCaller } from './service.js';

/** `stop`: the run sends nothing more, and this is what its record says. `gone`: the starter does not exist any more. */
export type StarterNow = { caller: DecideCaller } | { stop: string; gone: boolean };

async function authorityOf(storage: Storage, caller: DecideCaller): Promise<SaverNow> {
  if (caller.appRef) {
    // The credential names the app and not the grant: a revoked grant is no live grant.
    const grant = await storage.getAppGrantByOwnerAndApp(localAccountName(caller.gaii), caller.appRef);
    if (!grant) return { name: caller.appRef, gone: true, scopes: [], approveLink: '' };
    return saverAuthority(storage, { kind: 'app', id: grant.grantId });
  }
  return saverAuthority(storage, { kind: isGEAI(caller.principal) ? 'ecosystem' : 'agent', id: caller.principal });
}

export async function starterNow(storage: Storage, caller: DecideCaller): Promise<StarterNow> {
  try {
    const off = await deactivatedAccountOf(storage, caller.gaii);
    if (off) return { stop: 'The account was deactivated, so nothing more was sent. Resume the run after the operator reactivates it.', gone: false };
    if (caller.isOwner || caller.principal === caller.gaii) return { caller };
    const now = await authorityOf(storage, caller);
    if (now.gone) {
      return { stop: `This run was started by ${now.name}, which is no longer connected to this account, so nothing more was sent. The owner can resume it.`, gone: true };
    }
    if (!scopeIsCovered(now.scopes, 'ai:use')) {
      return { stop: `This run was started by ${now.name}, which no longer has your permission to use AI ("ai:use"), so nothing more was sent. Give the permission again and resume the run, or resume it yourself.`, gone: false };
    }
    // An app grant reads as the owner by a standing rule, whatever its scopes (owner/scope-read.ts).
    if (caller.appRef) return { caller };
    return { caller: {
      ...caller,
      readsAll: caller.readsAll === true && scopeIsCovered(now.scopes, READ_AS_OWNER_SCOPE),
      ...(caller.readerAs ? { readerAs: { ...caller.readerAs, scopes: intersectScopes(caller.readerAs.scopes, now.scopes) } } : {}),
    } };
  } catch (err) {
    logger.warn('[decide] whether the starter of a run may go on could not be read; the item runs', { owner: caller.gaii, starter: caller.principal, error: String(err) });
    return { caller };
  }
}
