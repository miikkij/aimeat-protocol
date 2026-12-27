/**
 * @file src/services/app/member-end.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one end of an app membership: the row goes (removeMember) and every free grant the
 *   member holds under the app is taken back, whatever the row listed. The owner's or a manager's
 *   removal (roster-write.ts removeRosterMember), a refund (commerce/membership-end.ts) and the
 *   term-end sweep (member-sweep.ts) call it; each keeps its own notice and audit row.
 *
 *   WHY ONE FUNCTION. The removal took the grants back unconditionally since 2026-10-01: the row's own
 *   list can be empty while grants issued another way (an earlier approval that named offerings, an
 *   owner's grant made with the app as its reason, a plan that changed since) are still live. The
 *   refund was written the same way; the sweep kept the old test `rec.offerings.length` and its own
 *   copy of the member's address, so a term that ended left those grants live and a member of another
 *   node was told at a wrong address (security review portion 24, coherence C3 and remark 12).
 * @structure EndedMembership · endMembership
 * @usage const ended = await endMembership(storage, config.nodeId, appId, 'bob', { note: 'membership term ended' });
 * @version-history
 *   v1.1.0 — 2026-12-23 — The row and the grants go in one transaction (security review portion 43).
 *   v1.0.0 — 2026-12-17 — Initial (security review portion 24, coherence C3 and remark 12).
 */
import type { Storage } from '../../storage/interface.js';
import { removeMember, accountOf, type AppMemberRecord } from '../app-members/members.js';
import { memberAddress } from './member-approve.js';
import { syncGrantsForMember, type GrantSyncResult } from './grant-sync.js';

export interface EndedMembership {
  /** The row as it was before it went. */
  gone: AppMemberRecord;
  /** The member's identity a notice and a grant name (memberAddress). */
  address: string;
  /** What the grant reconciliation did: every grant under the app is revoked. */
  access: GrantSyncResult;
}

/**
 * End one person's membership of `appId` ("owner/filename"): remove the row, then take back every free
 * grant they hold under the app. Null when there was no row, or `onlyIf` no longer holds for the row
 * as it is stored (the sweep's "the term still ended"); then nothing is taken back. The two are one
 * transaction: in two steps, a purchase made between them lost the free access it had just been given.
 */
export async function endMembership(
  storage: Storage, nodeId: string, appId: string, principal: string,
  opts: { note?: string; onlyIf?: (row: AppMemberRecord) => boolean } = {},
): Promise<EndedMembership | null> {
  const owner = appId.slice(0, Math.max(0, appId.indexOf('/')));
  return storage.transaction(async () => {
    const gone = await removeMember(storage, appId, principal, opts.onlyIf ? { onlyIf: opts.onlyIf } : {});
    if (!gone) return null;
    const address = memberAddress(accountOf(principal), nodeId);
    const access = await syncGrantsForMember(storage, {
      providerOwner: owner.toLowerCase(), providerGhii: `${owner}@${nodeId}`,
      consumer: address, appId, role: gone.role,
      // Nothing carried: the declarative form of "take it all back".
      offeringIds: [],
      ...(opts.note ? { note: opts.note } : {}),
    });
    return { gone, address, access };
  });
}
