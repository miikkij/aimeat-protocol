/**
 * @file src/services/work/known-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that a work item exists. A tracking code of somebody else's work answers a
 *   stranger exactly as a code that names nothing: the same status, code and message, after the same
 *   lookups (Jouni, 2026-12-25).
 *
 *   KNOWN means any relation, never a right: the account of the requester or of the provider and
 *   everything that acts for it, and the node's operator with what acts for them. Such a caller meets the
 *   refusal of the move as before ("Only the provider can accept work"). What a known caller may DO is
 *   decided by the checks behind this one.
 * @structure WorkAsker · workNotFound(trackingCode) · knownWork(storage, trackingCode, who) → the item or null
 * @usage const work = await knownWork(storage, tc, { principal, auth: req.auth });
 *   if (!work) return refuse(404, 'NOT_FOUND', workNotFound(tc));   // hidden and missing are one answer
 * @version-history
 *   2026-12-26 — Initial (consumer accounts phase 3).
 */
import type { Storage, WorkRecord } from '../../storage/interface.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { actsForOperatorAccount, type OperatorAuth } from '../operator/override.js';

/** Who asks: the resolved identity (resolveIdentity), and the session when the caller has it. */
export interface WorkAsker {
  principal: string;
  /** Asked for the operator only. Left out, the operator is recognised by `principal`. */
  auth?: OperatorAuth | null | undefined;
}

/** The sentence a hidden and a missing work item share. */
export const workNotFound = (trackingCode: string): string => `Work item not found: ${trackingCode}`;

/** The work item when the caller may know of it, else null, whether it exists or not. */
export async function knownWork(storage: Storage, trackingCode: string, who: WorkAsker): Promise<WorkRecord | null> {
  const account = ownerGhiiOf(who.principal);
  const [work, operator] = await Promise.all([
    storage.getWork(trackingCode),
    actsForOperatorAccount(storage, who.auth, { principal: who.principal, owner: localAccountName(account) }),
  ]);
  if (!work) return null;
  const party = [work.providerGaii, work.requesterGaii].some(side => side === who.principal || ownerGhiiOf(side) === account);
  return party || operator ? work : null;
}
