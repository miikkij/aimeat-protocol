/**
 * @file src/services/account/paused.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Does the background work of an account wait? It waits while the account is deactivated
 *   and while the operator keeps it read only (./read-only.ts). One read of the account row, asked by the
 *   work that acts in the account's name with no token: a schedule fire, a workflow trigger, a run in
 *   flight, an unattended extension run, an AI job, the goal sweep, the reuse rounds, a weekly team
 *   message, a post that waits, an automatic reply, a living document's pulse, a report subscription, a
 *   payment reminder, the weekly fixer of an app, the monthly answer test, a data product that runs on a
 *   source change and an app's automation. A new job of this kind asks it too.
 *
 *   WHAT IT DOES. The work is SKIPPED with a sentence that names the state. Nothing is deleted or
 *   switched off, so the work goes on at its next time when the operator opens the account. A skip is
 *   not a failure, so the five-failure pause of a schedule (scheduler-failures.ts) does not count it. One
 *   exception: a schedule set to run once has no next time, so when its time passes it is turned off with
 *   a bell entry that says why (services/schedule/failures.ts, oneShotSkippedReason).
 *
 *   WHAT DOES NOT ASK IT. What somebody else does with the account (a sale by contract, an outside
 *   party's key, a receiver, a message to it) asks deactivatedSince (./deactivated.ts): it stops with a
 *   deactivation and goes on for a read-only account, so nobody else loses anything.
 *
 *   An identity that names no local account (a system job, a federated visitor, an identity of another
 *   node) never waits here, and the answer is null.
 * @structure AccountPause · accountPauseOf(storage, identity) · pausedAccountSkip(storage, identity) · pauseSentence(pause)
 * @usage const skip = await pausedAccountSkip(storage, job.ownerScope); if (skip) { ...skip... }
 * @version-history
 *   v1.0.1 — 2026-12-29 — Eight more jobs ask it; the list above names them.
 *   v1.0.0 — 2026-12-27 — Initial: deactivatedAccountSkip and deactivatedAccountOf of ./deactivated.ts, which
 *     also answer for a read-only account (consumer accounts phase 7).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';

export interface AccountPause {
  /** The account name. */
  name: string;
  state: 'deactivated' | 'read_only';
  /** Since when, and which state: "was deactivated on 2026-12-27". Follows the account's name. */
  is: string;
  /** What ends the wait: "the operator reactivates the account". Follows "after". */
  until: string;
}

/** The state that makes the work acting for `identity` wait, or null. `identity` is a GHII, a GAII, a GEAI or a bare account name. */
export async function accountPauseOf(
  storage: Pick<Storage, 'getOwner'>, identity: string | null | undefined,
): Promise<AccountPause | null> {
  const name = identity ? localAccountOf(identity) : null;
  if (!name) return null;
  const owner = await storage.getOwner(name);
  if (owner?.disabledAt) {
    return { name, state: 'deactivated', is: `was deactivated on ${owner.disabledAt.slice(0, 10)}`, until: 'the operator reactivates the account' };
  }
  if (owner?.readOnlyAt) {
    return { name, state: 'read_only', is: `has been read only since ${owner.readOnlyAt.slice(0, 10)}`, until: 'the operator lets the account write again' };
  }
  return null;
}

/** The sentence that says why work acting for `identity` is skipped, or null when it runs. */
export async function pausedAccountSkip(storage: Pick<Storage, 'getOwner'>, identity: string | null | undefined): Promise<string | null> {
  const pause = await accountPauseOf(storage, identity);
  return pause && pauseSentence(pause);
}

/** The same sentence, for a caller that also reads which state it is. */
export function pauseSentence(pause: AccountPause): string {
  return `Skipped: the account "${pause.name}" ${pause.is}. `
    + 'Its schedules, workflow triggers and unattended extension runs wait, and nothing is deleted. '
    + `They run again at their next time after ${pause.until}.`;
}
