/**
 * @file src/services/federation/network/links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a change in a network's rules reaches a link the network made (a peer row), on the
 *   member side (member.ts, a new rules version or a fresh credential) and on the hub side
 *   (operations.ts, a published rules version).
 *
 *   A server can always tighten a link and loosens it only within the rules (design doc-mxlf8fkmob3a,
 *   section 4). So the link remembers the tier and flags the network last applied. When the row still
 *   says exactly that, nobody changed it by hand and the new relation is applied as it is, looser or
 *   tighter. When an operator changed it, their choice stands and the new relation may only tighten it
 *   further. A relation that no longer exists (a role removed, roles that stopped connecting) parks the
 *   link.
 * @structure AppliedLink · applyRelation() · appliedOf() · sameAs()
 * @usage
 *   const out = await applyRelation(deps, nodeId, conn.applied, relationBetween(rules, mine, theirs));
 * @version-history
 *   v1.1.0 — 2026-12-23 — A withdrawal or a new relation reaches a link that is down for the moment too:
 *     such a link kept its rights and came back with them (security review portion 47).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1: a renewal and a new rules version reach the links).
 */
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { emitChange } from '../../event-bus.js';
import { LIVENESS_RECOVERABLE } from '../../peer/registry.js';
import type { PeerTier, TierFlags } from '../../federation-record/tiers.js';
import { clampFlagsToTier, coerceTier, tierRank } from '../../federation-record/tiers.js';
import { ROLE_FLAG_NAMES } from './documents.js';

/** What the network last applied to a link. `own`: noted beside a link the operator made themselves (relations.ts). */
export interface AppliedLink { tier: PeerTier; flags: Partial<TierFlags>; own?: true }

/** The part of a relation a link remembers. */
export const appliedOf = (r: { tier: PeerTier; flags: TierFlags }): AppliedLink => ({
  tier: r.tier,
  flags: Object.fromEntries([...ROLE_FLAG_NAMES, 'peerMode'].map(n => [n, r.flags[n as keyof TierFlags]])) as Partial<TierFlags>,
});

/** Whether the row says exactly what the network applied, so nobody changed it by hand. */
export const sameAs = (row: PeerInfo, applied: AppliedLink): boolean =>
  coerceTier(row.tier) === applied.tier
  && ROLE_FLAG_NAMES.every(n => (row[n] === true) === (applied.flags[n] === true))
  && (row.peerMode ?? 'federation') === (applied.flags.peerMode ?? 'federation');

/**
 * Apply `next` to the link with `nodeId`, up or down but not parked. `applied` is what the network applied last; without
 * it the link is treated as untouched. Answers what happened and, when the link stays, what is now
 * applied.
 */
export async function applyRelation(
  deps: { storage: Storage; peers: Map<string, PeerInfo> }, nodeId: string,
  applied: AppliedLink | undefined, next: { tier: PeerTier; flags: TierFlags } | null,
): Promise<{ outcome: 'parked' | 'updated' | 'unchanged' | 'no-link'; applied?: AppliedLink }> {
  const row = deps.peers.get(nodeId) ?? (await deps.storage.getFederationPeer(nodeId) as PeerInfo | null);
  // A link that is only down (degraded, offline, unreachable) comes back when the node answers, so the
  // change reaches it now; the status stays what the heartbeat made it. A parked one is left alone.
  if (!row || !LIVENESS_RECOVERABLE.has(row.status)) return { outcome: 'no-link' };
  if (!next) {
    const parked = { ...row, status: 'suspended' } as PeerInfo;
    deps.peers.set(nodeId, parked);
    await deps.storage.saveFederationPeer(parked);
    emitChange('federation');
    return { outcome: 'parked' };
  }
  let tier = next.tier;
  let flags: TierFlags = next.flags;
  if (applied && (applied.own || !sameAs(row, applied))) {
    // An operator made this link or changed it by hand: the new relation may only tighten their choice.
    const current = coerceTier(row.tier);
    tier = tierRank(current) <= tierRank(next.tier) ? current : next.tier;
    const both = { ...next.flags };
    for (const n of ROLE_FLAG_NAMES) both[n] = row[n] === true && next.flags[n] === true;
    both.peerMode = row.peerMode === 'private' ? 'private' : next.flags.peerMode;
    flags = clampFlagsToTier(tier, { ...both, federationAuthScopes: row.federationAuthScopes ?? [] });
  }
  const nowApplied = appliedOf({ tier, flags });
  if (sameAs(row, nowApplied)) return { outcome: 'unchanged', applied: appliedOf(next) };
  const updated = { ...row, ...flags, federationAuthScopes: row.federationAuthScopes ?? flags.federationAuthScopes, tier } as PeerInfo;
  deps.peers.set(nodeId, updated);
  await deps.storage.saveFederationPeer(updated);
  emitChange('federation');
  return { outcome: 'updated', applied: appliedOf(next) };
}
