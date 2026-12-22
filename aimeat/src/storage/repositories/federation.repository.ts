/**
 * @file src/storage/repositories/federation.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-interface contract for federation persistence: federation peers, peering
 *   requests, registered personal (home) nodes, per-node mailbox items, and genesis-peer records —
 *   implemented per backend (SQLite/Prisma).
 *
 * @structure
 *   - saveFederationPeer / listFederationPeers / getFederationPeer / deleteFederationPeer: approved-peer registry
 *   - *PeeringRequest: peering-request lifecycle
 *   - *PersonalNode: personal-node registration + lookup (by id/owner/status)
 *   - *MailboxItem / getMailboxStats / cleanExpiredMailboxItems: per-node store-and-forward queue
 *   - *GenesisPeer: genesis-peer registry
 *
 * @version-history
 *   v1.3.0 — 2026-12-22 — createMailboxItemWithinQuota(): the quota test and the add are one step
 *     (security review portion 37, F-d955a71de0).
 *   v1.2.0 — 2026-12-03 — countPeerPqPins(): active peers and the ones with a pinned ML-DSA-65 key.
 *   v1.1.0 — 2026-11-28 — getFederationPeer(nodeId): one peer by its node id (secaudit2026nov26).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { PeeringRequestRecord, PersonalNodeRecord, MailboxItemRecord, GenesisPeerRecord, FederationPeerRecord } from '../interface.js';

/** Active peers and the ones with a pinned ML-DSA-65 key, per peer table. */
export interface PeerPqPinCounts {
  federation: { active: number; pinned: number };
  genesis: { active: number; pinned: number };
}

export interface FederationRepository {
  saveFederationPeer(peer: FederationPeerRecord): Promise<void>;
  listFederationPeers(): Promise<FederationPeerRecord[]>;
  /** One peer by its node id, or null. */
  getFederationPeer(nodeId: string): Promise<FederationPeerRecord | null>;
  /**
   * The active federation and genesis peers, and how many of each have a pinned ML-DSA-65 key
   * (pqPublicKey): one aggregate per table, for the security overview's post-quantum block.
   */
  countPeerPqPins(): Promise<PeerPqPinCounts>;
  deleteFederationPeer(nodeId: string): Promise<boolean>;
  createPeeringRequest(req: PeeringRequestRecord): Promise<PeeringRequestRecord>;
  getPeeringRequest(id: string): Promise<PeeringRequestRecord | null>;
  listPeeringRequests(status?: string): Promise<PeeringRequestRecord[]>;
  updatePeeringRequest(id: string, updates: Partial<PeeringRequestRecord>): Promise<PeeringRequestRecord | null>;
  deletePeeringRequest(id: string): Promise<boolean>;
  createPersonalNode(node: PersonalNodeRecord): Promise<PersonalNodeRecord>;
  getPersonalNode(nodeId: string): Promise<PersonalNodeRecord | null>;
  getPersonalNodeByOwner(ownerName: string): Promise<PersonalNodeRecord | null>;
  listPersonalNodes(opts?: { status?: string }): Promise<PersonalNodeRecord[]>;
  updatePersonalNode(nodeId: string, updates: Partial<PersonalNodeRecord>): Promise<PersonalNodeRecord | null>;
  deletePersonalNode(nodeId: string): Promise<boolean>;
  createMailboxItem(item: MailboxItemRecord): Promise<MailboxItemRecord>;
  /**
   * Store an item for a registered personal node when its size still fits the node's quota, and add the
   * size in the same step; null, and nothing stored, when it does not fit or the node is not registered.
   */
  createMailboxItemWithinQuota(item: MailboxItemRecord): Promise<MailboxItemRecord | null>;
  getMailboxItem(id: string): Promise<MailboxItemRecord | null>;
  listMailboxItems(personalNodeId: string, opts?: { type?: string; limit?: number }): Promise<MailboxItemRecord[]>;
  deleteMailboxItem(id: string): Promise<boolean>;
  deleteMailboxItemsByNode(personalNodeId: string): Promise<number>;
  getMailboxStats(personalNodeId: string): Promise<{ count: number; totalBytes: number }>;
  cleanExpiredMailboxItems(): Promise<number>;
  createGenesisPeer(record: GenesisPeerRecord): Promise<GenesisPeerRecord>;
  getGenesisPeer(id: string): Promise<GenesisPeerRecord | null>;
  getGenesisPeerByNodeId(nodeId: string): Promise<GenesisPeerRecord | null>;
  listGenesisPeers(opts?: { status?: string }): Promise<GenesisPeerRecord[]>;
  updateGenesisPeer(id: string, updates: Partial<GenesisPeerRecord>): Promise<GenesisPeerRecord | null>;
  deleteGenesisPeer(id: string): Promise<boolean>;
}
