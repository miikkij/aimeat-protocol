/**
 * @file src/services/peer/registry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The live federation peer map of one node, made knowing that node's own id, so the gate
 *   every inbound federation route asks (federation-peer-gate.ts gatePeer) can refuse a peer under this
 *   node's own id without each route passing the id along.
 *
 *   WHY. A peer speaks for the people of its node id. Every admission path refuses this node's own id
 *   (secaudit2026oct26), but a path added later, or a row written by hand, would put such a peer in the
 *   map, and then it would speak for every person here. The gate answers for every door at once, so
 *   the check sits there and reads the id from the map it is handed.
 *
 *   One process can serve several nodes (the two-node test suites boot two), so the id is filed per
 *   map, never in module state. A map made with plain `new Map()` (a test, a dry-run copy) has no id
 *   filed and passes the gate as before.
 * @structure LIVENESS_RECOVERABLE · replaceStoredPeer(storage, peer) · peerRegistry(thisNodeId) · ownNodeIdOf(peers) · livePeersOf(nodeId)
 * @usage
 *   const peers = peerRegistry<PeerInfo>(config.nodeId);     // server-bootstrap/service-init.ts
 *   if (sourceNode === ownNodeIdOf(peers)) refuse();          // federation-peer-gate.ts
 * @version-history
 *   v1.3.0 — 2026-12-23 — replaceStoredPeer(): a peer's row is replaced in one transaction, so another
 *     process never reads the list between the delete and the save (security review portion 48).
 *   v1.2.0 — 2026-12-23 — LIVENESS_RECOVERABLE is defined here and exported again by
 *     services/federation.ts, so the gate reads it without importing the heartbeat.
 *   v1.1.0 — 2026-12-14 — livePeersOf(nodeId): each node's live map, filed by its id when it is made,
 *     for a sender with no request in hand (federation phase 5, M4).
 *   v1.0.0 — 2026-10-29 — Initial (secaudit2026oct26 round 8c, federation-07: the gate refuses a peer
 *     under this node's own id).
 */
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';

/** Peer statuses a liveness signal (ping/heartbeat) may lift back to active. A peer parked by an
 * operator decision (depeering, suspended) or still in admission (pending, approved) is NOT here:
 * proving you are up is not the same as being welcome. Audit H-14.
 */
export const LIVENESS_RECOVERABLE = new Set(['active', 'degraded', 'offline', 'unreachable']);

/**
 * Store an admission in place of the row a node id had, with nothing of the old row left on it (its delivery
 * proof pin belongs to the old key). In one transaction: another process that read the list between the two
 * saw a removed peer, and it takes a removed peer's copies away (federation/peer-end.ts refreshPeers).
 */
export function replaceStoredPeer(storage: Storage, peer: PeerInfo): Promise<void> {
    return storage.transaction(async () => {
        await storage.deleteFederationPeer(peer.nodeId);
        await storage.saveFederationPeer(peer);
    });
}

/** Each node's peer map, with the id of the node it belongs to. Weak, so a dropped map is not held. */
const ownIds = new WeakMap<ReadonlyMap<string, unknown>, string>();

/**
 * The live peer map of each node in this process, by node id: the one map server-bootstrap makes.
 * A caller with no request in hand (the welcome message, a help question, a fault report) reads it,
 * instead of an empty map that sent every cross-node message to the retry job first (federation phase 5, M4).
 */
// process-local: each process files the peer map it made at its own boot; a second process files its own, from the same stored peers.
const liveByNode = new Map<string, ReadonlyMap<string, unknown>>();

/** A new, empty peer map for the node `thisNodeId`, filed as that node's live map. */
export function peerRegistry<T>(thisNodeId: string): Map<string, T> {
    const peers = new Map<string, T>();
    ownIds.set(peers, thisNodeId);
    liveByNode.set(thisNodeId, peers);
    return peers;
}

/** The live peer map of the node `nodeId` in this process, or undefined before it booted. */
export function livePeersOf<T>(nodeId: string): ReadonlyMap<string, T> | undefined {
    return liveByNode.get(nodeId) as ReadonlyMap<string, T> | undefined;
}

/** The id of the node that owns this peer map, or undefined for a map made without one. */
export function ownNodeIdOf(peers: ReadonlyMap<string, unknown>): string | undefined {
    return ownIds.get(peers);
}
