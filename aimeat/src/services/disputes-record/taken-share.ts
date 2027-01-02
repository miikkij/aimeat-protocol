/**
 * @file src/services/disputes-record/taken-share.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The morsels an accepted fault takes from the provider before the requester's server is asked
 *   to credit them (Core FED-48: the provider's node takes the share back before the home credits the
 *   requester). The `asked` record of the dispute says how many were taken (`taken`, across-records.ts).
 *
 *   THE SHARE GOES BACK WHEN THE REFUND WAS NOT MADE. The record and the share end together, in one
 *   transaction with the dispute locked: a refusal of the other server, a step that never left, a dispute
 *   the requester's server ended another way, and the emergency removal of that server (Core FED-15). While
 *   nobody knows whether the refund was made, the share stays out: given back then, the requester could
 *   have it on the other server and the provider here.
 * @structure giveBackTaken() · endAskedUnmade() · endAskedWith() · givenBackSince()
 * @usage await endAskedUnmade(storage, work, disputeId);   // inside a transaction, with the dispute locked
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial (Core 2027-01 FED-48).
 */
import { randomUUID } from 'node:crypto';
import type { Storage, WorkRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { ACTIVE_DISPUTE, appendAuditEntry } from './audit.js';
import { askedRefund, dropAsked, listAsked, type AskedRefund } from './across-records.js';

/**
 * Credit the provider of `work` what `asked` says was taken, with the ledger line that answers the debit's.
 * Call it in the transaction that ends the record, so the share goes back once.
 */
export async function giveBackTaken(storage: Storage, work: WorkRecord, asked: AskedRefund | null): Promise<void> {
  const taken = asked?.taken ?? 0;
  if (taken <= 0) return;
  if (!await storage.creditBalance(work.providerGaii, taken)) {
    // The account was erased, and its balance with it.
    logger.warn('A share taken for a refund has no account to go back to', { tracking_code: work.trackingCode, morsels: taken });
    return;
  }
  await storage.addTransaction({
    id: `tx-${randomUUID()}`, gaii: work.providerGaii, type: 'dispute_refund', amount: taken,
    counterpartyGaii: work.requesterGaii, trackingCode: work.trackingCode, timestamp: new Date().toISOString(),
  });
}

/** The refund the other server was asked for is not made: its record goes, and what was taken for it goes back. */
export async function endAskedUnmade(storage: Storage, work: WorkRecord, disputeId: string): Promise<void> {
  const asked = await askedRefund(storage, disputeId);
  if (!asked) return;
  await giveBackTaken(storage, work, asked);
  await dropAsked(storage, disputeId);
}

/**
 * The server `nodeId` was removed in an emergency, so no answer comes from it: every share taken for a
 * refund it was asked for goes back to its provider. Answers how many.
 */
export async function endAskedWith(storage: Storage, nodeId: string): Promise<number> {
  let ended = 0;
  for (const asked of await listAsked(storage)) {
    if (asked.taken === undefined) continue;
    const work = await storage.getWork(asked.tracking_code);
    if (work?.federation?.peerNode !== nodeId) continue;
    const done = await storage.transaction(async () => {
      const dispute = await storage.lockDispute(asked.dispute_id);
      if (!dispute || !ACTIVE_DISPUTE.includes(dispute.status) || !await askedRefund(storage, asked.dispute_id)) return false;
      await endAskedUnmade(storage, work, asked.dispute_id);
      await appendAuditEntry(storage, asked.dispute_id, 'refund_unanswered', 'system', { to_requester: asked.to_requester, burned: asked.burned, across: nodeId, given_back: asked.taken });
      return true;
    }, { againOnDeadlock: true });
    if (done) ended++;
  }
  return ended;
}

/**
 * Did a removal of the other server (endAskedWith) give the share of this dispute back at `since` or after?
 * A call that began at `since` and ends without an answer asks this before it takes the share again. Call
 * it with the dispute locked.
 */
export async function givenBackSince(storage: Storage, disputeId: string, since: string): Promise<boolean> {
  const entries = await storage.getDisputeAuditLog(disputeId, { events: ['refund_unanswered'] });
  return entries.some(e => e.data.given_back !== undefined && Date.parse(e.timestamp) >= Date.parse(since));
}
