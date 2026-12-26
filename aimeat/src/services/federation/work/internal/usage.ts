/**
 * @file src/services/federation/work/internal/usage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage row of work between two servers (federation phase 5.3): both servers write one
 *   for each step, on the surface `federation` that a forwarded tool call uses (phase 3), with the
 *   coordinate `work:<action>@<other server>` and the tracking code. The requester's home counts the
 *   morsels a delivery settled. So the work shows in the usage report on both servers.
 * @structure recordWorkUsage()
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import type { WorkRecord } from '../../../../storage/interface.js';
import { ownerGhiiOf } from '../../../../utils/gaii.js';
import { recordUsageCall } from '../../../usage/usage-buffer.js';
import { usageActorOfPrincipal } from '../../../caller-facts.js';

/** One usage row of a step of `work`, written by this node's `side` about the other server `peerNode`. Never throws. */
export function recordWorkUsage(work: WorkRecord, side: 'requester' | 'provider', peerNode: string, outcome: 'ok' | 'refused' | 'error', reason: string, step: string): void {
  const actor = side === 'requester' ? work.requesterGaii : work.providerGaii;
  const settled = step === 'delivered' && side === 'requester';
  recordUsageCall({
    ownerGhii: ownerGhiiOf(actor), actorGaii: actor, actorKind: usageActorOfPrincipal(actor), surface: 'federation',
    coordinate: `work:${work.actionId}@${peerNode}`, outcome, reason,
    counterpartyGhii: side === 'requester' ? work.providerGaii : work.requesterGaii,
    chargedUnits: settled ? work.cost.total : 0, unit: settled ? 'morsels' : '',
    meta: { tracking_code: work.trackingCode, step, direction: side === 'requester' ? 'out' : 'in' },
  });
}
