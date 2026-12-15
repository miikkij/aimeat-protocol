/**
 * @file src/services/federation/work/cancel.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work between two servers that ends because a party leaves (federation phase 5.3). When an
 *   agent is deleted or an account erased, storage cancels its open work and returns what this node
 *   held (the deletion's own rule, sqlite/repos/work-erasure.ts and its twin). For work with another
 *   server that is half the item: the other server holds the other row, and the requester's escrow
 *   when this node is the provider's. So the open items are read before the deletion
 *   (openAcrossOf), and after it the other server is sent the signed `cancelled` status step
 *   (tellAcrossCancelled): the requester's home returns the escrow there, and a provider's server
 *   cancels its row. A server that does not answer now is told again later (outbox.ts), and ends the
 *   item at its expiry meanwhile.
 * @structure openAcrossOf() · tellAcrossCancelled()
 * @version-history
 *   v1.1.0 — 2026-12-15 — A cancellation the other server does not take now is sent again later (outbox.ts; federation phase 5.4).
 *   v1.0.0 — 2026-12-15 — Initial (change-prover run of federation phase 5.3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, WorkRecord } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { signWorkStep } from './wire.js';
import { sendWorkStep } from './send.js';
import { enqueueWorkStep, waitsInOutbox } from './outbox.js';

const OPEN = ['pending', 'accepted', 'in_progress'];

/** The open work with another server that any of `identities` asked for or provides. */
export async function openAcrossOf(storage: Storage, identities: string[]): Promise<WorkRecord[]> {
  if (identities.length === 0) return [];
  const [asProvider, asRequester] = await Promise.all([storage.listWorkByProviders(identities), storage.listWorkByRequesters(identities)]);
  const seen = new Set<string>();
  return [...asProvider, ...asRequester].filter(w => {
    if (!w.federation || !OPEN.includes(w.status) || seen.has(w.trackingCode)) return false;
    seen.add(w.trackingCode);
    return true;
  });
}

/** Tell the other server of each item that it is cancelled here, with `reason`. Never throws. */
export async function tellAcrossCancelled(deps: { storage: Storage; config: AimeatConfig }, works: WorkRecord[], reason: string): Promise<void> {
  for (const w of works) {
    const f = w.federation;
    if (!f) continue;
    try {
      const body = { step: 'status' as const, tracking_code: w.trackingCode, to_node: f.peerNode, status: 'cancelled' as const, reason };
      // An earlier move of this item waits in the outbox: this one goes after it, in order.
      if (await waitsInOutbox(deps.storage, w.trackingCode)) { await enqueueWorkStep(deps.storage, f.peerNode, body); continue; }
      const step = await signWorkStep(deps.storage, deps.config.nodeId, body);
      if (!step) return;
      await deps.storage.appendWorkStep(w.trackingCode, step);
      const sent = await sendWorkStep(deps, f.peerNode, step);
      if (!sent.ok || sent.status >= 300 || !sent.ack) {
        logger.warn('The other server was not told that work ended here', { tracking_code: w.trackingCode, node: f.peerNode, status: sent.ok ? sent.status : sent.code });
        // Not reached, or a server error there: sent again later (outbox.ts).
        if (!sent.ok || sent.status >= 500) await enqueueWorkStep(deps.storage, f.peerNode, body);
        continue;
      }
      await deps.storage.appendWorkStep(w.trackingCode, sent.ack.signed);
    } catch (err) {
      logger.warn('The other server was not told that work ended here', { tracking_code: w.trackingCode, error: (err as Error).message });
    }
  }
}
