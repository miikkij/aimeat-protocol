/**
 * @file src/services/federation/internal/open-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description End the open work this node shares with one server: the emergency removal and the ban of a
 *   peer ask it, and the end of an ordinary removal's grace is meant to ask it too. Open is
 *   OPEN_WORK_STATUSES (storage/erased-party.ts), the statuses an erasure cancels: until 2026-12-23 the
 *   emergency removal left work that was `in_progress`, and the morsels held for it stayed held. Disputed
 *   work is not open; only what an accepted fault took for a refund that server never answered goes back
 *   (disputes-record/taken-share.ts).
 * @structure endOpenWorkWith(storage, nodeId)
 * @version-history
 *   v1.1.0 — 2027-01-02 — The share an accepted fault took goes back to its provider (Core 2027-01 FED-15, FED-48).
 *   v1.0.0 — 2026-12-23 — Moved out of peer-remove.ts with every open status (security review portion 48).
 */
import type { Storage } from '../../../storage/interface.js';
import { OPEN_WORK_STATUSES } from '../../../storage/erased-party.js';
import { parseGaiiLoose } from '../../../utils/gaii.js';
import { returnEscrow } from '../../morsel/morsel.js';
import { endAskedWith } from '../../disputes-record/taken-share.js';

/**
 * Cancel every open work item whose provider or requester is on `nodeId`, and give back what was held
 * for it. Answers how many ended. Asked again, it ends only what is still open, so a second call
 * finishes a first one that stopped part way.
 */
export async function endOpenWorkWith(storage: Storage, nodeId: string): Promise<number> {
  const isOfNode = (identity: string): boolean => parseGaiiLoose(identity).node === nodeId;
  let ended = 0;
  for (const work of await storage.listAllWork()) {
    if (!OPEN_WORK_STATUSES.includes(work.status)) continue;
    if (!isOfNode(work.providerGaii) && !isOfNode(work.requesterGaii)) continue;
    // Moved on its status before the refund, so a delivery or an expiry at the same moment pays or
    // returns what is held once (secaudit2026oct22).
    const moved = await storage.transaction(async () => {
      if (!await storage.transitionWorkStatus(work.trackingCode, OPEN_WORK_STATUSES, 'cancelled', new Date().toISOString())) return false;
      await returnEscrow(storage, work);
      return true;
    });
    if (moved) ended++;
  }
  await endAskedWith(storage, nodeId);
  return ended;
}
