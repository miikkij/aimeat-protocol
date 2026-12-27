/**
 * @file src/services/ai/account-watch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the account an AI call is made for is still there when the model has answered.
 *
 *   A model works for seconds or minutes, and the account can be erased meanwhile. What the call
 *   leaves (the usage record, the allowance, the ledger row, the provenance record, the picture, a
 *   job's answer) was then written again under the erased name, and the next person who registers that
 *   name found it as their own. It is the rule the workflow engine follows since commit c1675777d2:
 *   when the account is gone, nothing is stored under it.
 *
 *   THE ACCOUNT IS READ TWICE, when the call starts and when it is settled. An identity with no account
 *   row at both times is a visitor from another node or an identity of the node, and is recorded as
 *   before. The account is gone only when it was there and is not, when the row is an erasure's
 *   reservation of the name, or when it is another account by its creation time.
 *
 *   A store that cannot answer says nothing about the account, so the call is recorded.
 *
 *   WORK THAT MAKES MORE THAN ONE CALL, OR GOES ON AFTER A FAILED ONE, keeps a watch of its own from
 *   its start. The call's own watch ends with the call: the next call of a loop starts for a name with
 *   no account row and is a visitor's call, and a caller that takes ACCOUNT_GONE for an ordinary
 *   failure writes that failure under the freed name. So such work asks `mustBeThere()`
 *     - first in a `catch` around the call, before the failure is written, told or tried again;
 *     - before the next call of a loop or a second attempt;
 *     - before it writes what the calls gave.
 * @structure ACCOUNT_GONE · accountGoneError · AccountWatch · watchAccount
 * @usage
 *   const account = watchAccount(storage, gaii); // when the work starts, before the provider is asked
 *   await account.mustBeThere();                 // before a write, a retry or the next call
 * @version-history
 *   v1.1.0 — 2026-12-22 — mustBeThere, for the work around the calls (security review portion 31).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31).
 */
import type { OwnerRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { isErasureReservation } from '../account/erasure-reservation.js';
import { AiCompletionError } from '../ai-record/errors.js';

/** The code of a call whose account was removed while it ran. */
export const ACCOUNT_GONE = 'ACCOUNT_GONE';

export function accountGoneError(): AiCompletionError {
  return new AiCompletionError(ACCOUNT_GONE, 410, 'The account this call was made for was removed while the call ran, so nothing of it is stored.');
}

export interface AccountWatch {
  /** Is the account the call started for no longer there? Asks the store each time, until it is gone. */
  gone(): Promise<boolean>;
  /** The same question for work that has more to do: throws ACCOUNT_GONE when the account is gone. */
  mustBeThere(): Promise<void>;
}

/** Watch the account behind `principal` from now on. */
export function watchAccount(storage: Pick<Storage, 'getOwner'>, principal: string): AccountWatch {
  const name = localAccountOf(ownerGhiiOf(principal));
  if (!name) return { gone: async () => false, mustBeThere: async () => {} };
  const read = async (): Promise<OwnerRecord | null | undefined> => {
    try { return await storage.getOwner(name); } catch (err) {
      logger.warn('[ai] the account of a call could not be read; the call is recorded', { error: String(err) });
      return undefined;
    }
  };
  const atStart = read();
  let known = false;
  const gone = async (): Promise<boolean> => {
    if (known) return true;
    const before = await atStart;
    if (!before || isErasureReservation(before)) return false;
    const now = await read();
    if (now === undefined) return false;
    known = !now || isErasureReservation(now) || now.createdAt !== before.createdAt;
    return known;
  };
  return { gone, mustBeThere: async () => { if (await gone()) throw accountGoneError(); } };
}
