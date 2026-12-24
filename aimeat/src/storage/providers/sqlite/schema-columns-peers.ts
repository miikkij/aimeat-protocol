/**
 * @file sqlite/schema-columns-peers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The columns of federation_peers and genesis_peers added after the tables, for existing
 *   SQLite databases: the peer's policy and tier, its uptime, its software version and its pinned keys.
 *   Called by initializeSchema where these columns were always added.
 * @structure applyPeerColumns
 * @usage applyPeerColumns(safeAddColumn);
 * @version-history
 *   2026-12-23 — federation_peers.depeerGraceEnd and reachedPublicAt (migration 0180; security review portion 48).
 *   2026-12-22 — Moved out of schema.ts unchanged (max-file-lines).
 */
import type { SafeAddColumn } from './schema-columns-scheduler.js';

export function applyPeerColumns(safeAddColumn: SafeAddColumn): void {
  // Federation Mesh Phase 1 — peer policy fields
  safeAddColumn('federation_peers', 'shareCatalogue', 'INTEGER NOT NULL DEFAULT 1');
  safeAddColumn('federation_peers', 'replicateMemory', 'INTEGER NOT NULL DEFAULT 1');
  safeAddColumn('federation_peers', 'allowRouting', 'INTEGER NOT NULL DEFAULT 1');
  safeAddColumn('federation_peers', 'peerMode', "TEXT NOT NULL DEFAULT 'federation'");
  // Visiting-node tier (lightweight federation join). Legacy peers default to 'member'.
  safeAddColumn('federation_peers', 'tier', "TEXT NOT NULL DEFAULT 'member'");
  safeAddColumn('federation_peers', 'availability', 'TEXT');
  safeAddColumn('federation_peers', 'expiresAt', 'TEXT');
  // Phase B — heartbeat uptime measurement
  safeAddColumn('federation_peers', 'heartbeatOk', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('federation_peers', 'heartbeatTotal', 'INTEGER NOT NULL DEFAULT 0');
  safeAddColumn('federation_peers', 'availabilityWindow', 'TEXT');
  safeAddColumn('federation_peers', 'availabilityPct', 'INTEGER');
  // Federation book / version visibility — peer software version + node-card hash
  safeAddColumn('federation_peers', 'softwareVersion', 'TEXT');
  safeAddColumn('federation_peers', 'nodeCardHash', 'TEXT');
  // NULL, deliberately, for every existing row: it means "this peer has never proved it can sign a
  // relay claim", which is exactly true of a peer that predates the column.
  safeAddColumn('federation_peers', 'relayClaimAt', 'TEXT');
  // The peer's own answer to federation.relay_claim (NULL follows the node), and when it last relayed
  // here with a verified claim and without one. Mirrors Postgres 0083.
  safeAddColumn('federation_peers', 'relayClaim', 'TEXT');
  safeAddColumn('federation_peers', 'lastClaimedRelayAt', 'TEXT');
  safeAddColumn('federation_peers', 'lastUnclaimedRelayAt', 'TEXT');
  // The delivery-proof pin, NULL until a peer's first verified proof (Postgres 0100; secaudit 2026-10-10 I21).
  safeAddColumn('federation_peers', 'deliveryProofAt', 'TEXT');
  safeAddColumn('genesis_peers', 'deliveryProofAt', 'TEXT');
  // The peer's pinned ML-DSA-65 key and when it was pinned, NULL until its first verified
  // post-quantum request signature (Postgres 0141; auth/pq-request.ts).
  safeAddColumn('federation_peers', 'pqPublicKey', 'TEXT');
  safeAddColumn('federation_peers', 'pqPinnedAt', 'TEXT');
  // When the grace of a peer being removed ends, and when this node first reached the peer at a
  // public address (Postgres 0180).
  safeAddColumn('federation_peers', 'depeerGraceEnd', 'TEXT');
  safeAddColumn('federation_peers', 'reachedPublicAt', 'TEXT');
  safeAddColumn('genesis_peers', 'pqPublicKey', 'TEXT');
  safeAddColumn('genesis_peers', 'pqPinnedAt', 'TEXT');
}
