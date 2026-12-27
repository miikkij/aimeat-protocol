/**
 * @file src/services/federation/peer-reload.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The federation peers a process keeps in memory, read from storage: at boot
 *   (server-bootstrap/service-init.ts) and again when another process of the node changed them
 *   (services/process/bus-relay.ts). Every inbound peer check reads the in-memory map, so an operator's
 *   emergency de-peering made on one process reached the others only at their next restart, and they
 *   went on accepting the removed peer's signed requests (codebase analysis 2026-11-03, HA 2b).
 *
 *   WHAT A RELOAD TAKES FROM STORAGE. Which peers there are, and everything the operator decides about
 *   each: address, key, tier, permissions, mode, expiry, an operator's status (suspended, depeering,
 *   pending). What it keeps from memory is what this process learns from the peer itself and does not
 *   always write down: when it was last seen, its liveness status (active, degraded, offline,
 *   unreachable) while storage also holds a liveness status, its software version and its heartbeat
 *   counts. The inbound heartbeat route sets those in memory only.
 *
 *   A HOME COMPUTER'S STATUS IS STORAGE'S. One process holds its connection and writes the status
 *   (services/home-link/internal/hub.ts); no ping or heartbeat tells the other processes, so they take what it
 *   wrote. When a reload brings a wrong `offline` to the process with the connection, its next round
 *   writes `active` again.
 *
 *   A PEER THIS PROCESS CHANGED DURING THE READ is left as this process made it: a peer added, replaced
 *   or removed in memory while the storage read was under way is newer than what the read saw. So is one
 *   whose removal had begun when the read started: its row is deleted last (peer-remove.ts).
 * @structure peerInfoFromRow(row) · removingPeer(peers, nodeId) · reloadPeers(storage, peers, nodeId)
 * @usage await reloadPeers(storage, peers, config.nodeId);
 * @version-history
 *   2026-12-27 — A peer that this process is removing is not taken from its row (removingPeer). It came back
 *     to the list, and the next join of the same node was refused with ALREADY_PEER until a restart.
 *   2026-12-24 — The status of a home computer is taken from storage, written by the process with its connection.
 *   v1.2.0 — 2026-12-23 — peerInfoFromRow carries the end of a peer's grace and whether it was reached at
 *     a public address, so both hold over a restart (security review portion 46).
 *   v1.1.0 — 2026-12-03 — peerInfoFromRow carries the pinned ML-DSA-65 key (pqPublicKey, pqPinnedAt).
 *   v1.0.0 — 2026-11-04 — Initial. peerInfoFromRow moved unchanged from service-init.ts (codebase
 *     analysis 2026-11-03, HA stage 2, e2-bus).
 */
import type { FederationPeerRecord, Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { LIVENESS_RECOVERABLE } from '../peer/registry.js';
import { forgetPublic, knownPublic } from '../../utils/public-origin.js';
import { isHomePeer } from '../federation-record/tiers.js';

/** One stored peer row as the in-memory peer. A row written before a column existed keeps what it could already do. */
export function peerInfoFromRow(sp: FederationPeerRecord): PeerInfo {
  return {
    nodeId: sp.nodeId,
    url: sp.url,
    publicKey: sp.publicKey,
    status: sp.status,
    addedAt: sp.addedAt,
    lastSeen: sp.lastSeen,
    shareCatalogue: sp.shareCatalogue ?? true,
    replicateMemory: sp.replicateMemory ?? true,
    allowRouting: sp.allowRouting ?? true,
    // A row written before these columns existed keeps what it could already do. supportUpstream
    // is the opposite default: support routing is never inherited from an absent value.
    allowMessaging: sp.allowMessaging ?? true,
    allowBroadcast: sp.allowBroadcast ?? true,
    allowSettlement: sp.allowSettlement ?? true,
    supportUpstream: sp.supportUpstream ?? false,
    peerMode: sp.peerMode || 'federation',
    allowFederatedAuth: sp.allowFederatedAuth ?? false,
    federationAuthScopes: sp.federationAuthScopes ?? [],
    tier: sp.tier ?? 'member',
    availability: sp.availability ?? undefined,
    expiresAt: sp.expiresAt ?? null,
    heartbeatOk: sp.heartbeatOk ?? 0,
    heartbeatTotal: sp.heartbeatTotal ?? 0,
    availabilityWindow: sp.availabilityWindow ?? null,
    availabilityPct: sp.availabilityPct ?? null,
    softwareVersion: sp.softwareVersion ?? null,
    nodeCardHash: sp.nodeCardHash ?? null,
    relayClaimAt: sp.relayClaimAt ?? null,
    relayClaim: sp.relayClaim ?? null,
    lastClaimedRelayAt: sp.lastClaimedRelayAt ?? null,
    lastUnclaimedRelayAt: sp.lastUnclaimedRelayAt ?? null,
    pqPublicKey: sp.pqPublicKey ?? null,
    pqPinnedAt: sp.pqPinnedAt ?? null,
    depeerGraceEnd: sp.depeerGraceEnd ?? undefined,
    reachedPublicAt: sp.reachedPublicAt ?? null,
  };
}

/** What this process learns from the peer itself; a reload keeps its own copy of these. */
const LEARNED_FIELDS: ReadonlyArray<keyof PeerInfo> = [
  'lastSeen', 'softwareVersion', 'heartbeatOk', 'heartbeatTotal', 'availability', 'availabilityWindow', 'availabilityPct',
];

/** Bring one in-memory peer to the stored row, keeping what this process learned from the peer. */
function mergeStored(cur: PeerInfo, stored: PeerInfo): void {
  const keep: Partial<Record<keyof PeerInfo, unknown>> = {};
  const home = isHomePeer(stored);
  // lastSeen is written with the status, so it is storage's too.
  for (const f of LEARNED_FIELDS) if (!(home && f === 'lastSeen')) keep[f] = cur[f];
  const keepStatus = !home && LIVENESS_RECOVERABLE.has(cur.status) && LIVENESS_RECOVERABLE.has(stored.status) ? cur.status : stored.status;
  Object.assign(cur, stored, keep, { status: keepStatus });
}

/** The peers this process is removing now, per peer list, with the number of removals of each. */
const removals = new WeakMap<Map<string, PeerInfo>, Map<string, number>>();

/** Say that this process removes the peer, until the returned function is called. */
export function removingPeer(peers: Map<string, PeerInfo>, nodeId: string): () => void {
  const running = removals.get(peers) ?? new Map<string, number>();
  removals.set(peers, running);
  running.set(nodeId, (running.get(nodeId) ?? 0) + 1);
  return () => {
    const left = (running.get(nodeId) ?? 1) - 1;
    if (left > 0) running.set(nodeId, left); else running.delete(nodeId);
  };
}

/**
 * Bring the in-memory peers to storage: add the stored peers this process lacks, drop the ones storage
 * no longer has, and take the operator's decisions on each. A row under this node's own id is never
 * loaded (as at boot). Changes the map in place, so every holder of it sees the result.
 */
export async function reloadPeers(storage: Pick<Storage, 'listFederationPeers'>, peers: Map<string, PeerInfo>, nodeId: string): Promise<{ added: number; removed: number }> {
  const before = new Map(peers);
  const leaving = new Set(removals.get(peers)?.keys());
  const rows = await storage.listFederationPeers();
  const stored = new Set<string>();
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.nodeId === nodeId) continue;
    stored.add(row.nodeId);
    const cur = peers.get(row.nodeId);
    if (cur !== before.get(row.nodeId) || leaving.has(row.nodeId)) continue;   // changed here during the read
    // Where another process reached the peer, or that its operator gave the address again there.
    if (row.reachedPublicAt) knownPublic(row.url); else if (cur?.reachedPublicAt) forgetPublic(row.url);
    if (!cur) { peers.set(row.nodeId, peerInfoFromRow(row)); added++; continue; }
    mergeStored(cur, peerInfoFromRow(row));
  }
  for (const [id, was] of before) {
    if (stored.has(id) || peers.get(id) !== was) continue;
    peers.delete(id);
    removed++;
  }
  return { added, removed };
}
