/**
 * @file src/storage/providers/sqlite/methods/federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/federation.ts (federationMethods), so
 *   a fix in one provider finds its twin by file name. Bodies moved verbatim from the files named in the
 *   version history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure federationMethods · rowToFederationPeer(row)
 * @usage Object.assign(SqliteStorage.prototype, federationMethods) in ../index.ts
 * @version-history
 *   2026-12-25 — updatePeeringRequest and updateGenesisPeer read the row they write with no await between
 *     them (security review portion 58, coherence C6).
 *   v1.5.0 — 2026-12-22 — createMailboxItemWithinQuota(): one conditional add of the size and the insert in
 *     one transaction. Two deletes of one item subtract its size once, and updatePersonalNode keeps the
 *     used size (security review portion 37, F-d955a71de0).
 *   v1.5.0 — 2026-12-23 — saveFederationPeer takes a patch: some fields of a row that is still there;
 *     depeerGraceEnd and reachedPublicAt (migration 0180; security review portion 46).
 *   v1.4.0 — 2026-12-03 — countPeerPqPins(): active federation and genesis peers, and the pinned ones.
 *   v1.3.0 — 2026-12-03 — pqPublicKey and pqPinnedAt on a federation peer; a save without them keeps
 *     the stored pin while the peer's Ed25519 key is unchanged (migration 0141).
 *   v1.2.0 — 2026-11-28 — getFederationPeer(nodeId): one peer by its node id, so a caller that needs
 *     the peers of named node ids reads no whole table; the row mapper is rowToFederationPeer, shared
 *     with listFederationPeers (secaudit2026nov26).
 *   v1.1.0 — 2026-10-10 — deliveryProofAt on federation and genesis peers; a federation peer saved
 *     without it keeps the stored pin (migration 0100; secaudit 2026-10-10 I21).
 *   v1.0.0 — 2026-10-05 — 21 methods (createPeeringRequest, getPeeringRequest, listPeeringRequests, …) moved
 *     here from identity-nodes.ts; createGenesisPeer, getGenesisPeer, getGenesisPeerByNodeId,
 *     listGenesisPeers, updateGenesisPeer, deleteGenesisPeer, deserializeGenesisPeer moved here from
 *     community.ts; saveFederationPeer, listFederationPeers, deleteFederationPeer moved here from
 *     federation-oauth.ts so the file mirrors postgres-kysely/methods/federation.ts (secaudit 2026-10, M8).
 */
import type {
  PeeringRequestRecord, PersonalNodeRecord, MailboxItemRecord, GenesisPeerRecord, FederationPeerRecord,
} from '../../../interface.js';
import type { FederationPeerPatch, PeerPqPinCounts } from '../../../repositories/federation.repository.js';
import type { SqliteStorage } from '../index.js';

export const federationMethods = {
  // ══════════════════════════════════════════════════════════
  // ── Peering Requests ──
  // ══════════════════════════════════════════════════════════

  async createPeeringRequest(this: SqliteStorage, req: PeeringRequestRecord): Promise<PeeringRequestRecord> {
    this.db.prepare(
      `INSERT INTO peering_requests (id, fromNodeUrl, fromNodeId, toNodeId, targetUrl, publicKey, message, status, tier, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      req.id, req.fromNodeUrl, req.fromNodeId ?? null,
      req.toNodeId ?? null, req.targetUrl ?? null,
      req.publicKey ?? null, req.message ?? null,
      req.status, req.tier ?? null, req.createdAt, req.updatedAt,
    );
    return req;
  },

  async getPeeringRequest(this: SqliteStorage, id: string): Promise<PeeringRequestRecord | null> {
    const row = this.db.prepare('SELECT * FROM peering_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializePeeringRequest(row) : null;
  },

  async listPeeringRequests(this: SqliteStorage, status?: string): Promise<PeeringRequestRecord[]> {
    let sql = 'SELECT * FROM peering_requests';
    const params: unknown[] = [];
    if (status) { sql += ' WHERE status = ?'; params.push(status); }
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializePeeringRequest(r));
  },

  async updatePeeringRequest(this: SqliteStorage, id: string, updates: Partial<PeeringRequestRecord>): Promise<PeeringRequestRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM peering_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const updated = { ...this.deserializePeeringRequest(row), ...updates };
    this.db.prepare(
      `UPDATE peering_requests SET fromNodeUrl = ?, fromNodeId = ?, toNodeId = ?, targetUrl = ?,
       publicKey = ?, message = ?, status = ?, tier = ?, createdAt = ?, updatedAt = ? WHERE id = ?`
    ).run(
      updated.fromNodeUrl, updated.fromNodeId ?? null,
      updated.toNodeId ?? null, updated.targetUrl ?? null,
      updated.publicKey ?? null, updated.message ?? null,
      updated.status, updated.tier ?? null, updated.createdAt, updated.updatedAt, id,
    );
    return updated;
  },

  async deletePeeringRequest(this: SqliteStorage, id: string): Promise<boolean> {
    const result = this.db.prepare('DELETE FROM peering_requests WHERE id = ?').run(id);
    return result.changes > 0;
  },

  deserializePeeringRequest(this: SqliteStorage, row: Record<string, unknown>): PeeringRequestRecord {
    const record: PeeringRequestRecord = {
      id: row.id as string,
      fromNodeUrl: row.fromNodeUrl as string,
      status: row.status as PeeringRequestRecord['status'],
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
    };
    if (row.fromNodeId) record.fromNodeId = row.fromNodeId as string;
    if (row.toNodeId) record.toNodeId = row.toNodeId as string;
    if (row.targetUrl) record.targetUrl = row.targetUrl as string;
    if (row.publicKey) record.publicKey = row.publicKey as string;
    if (row.message) record.message = row.message as string;
    if (row.tier) record.tier = row.tier as PeeringRequestRecord['tier'];
    return record;
  },

  // ══════════════════════════════════════════════════════════
  // ── Personal Nodes ──
  // ══════════════════════════════════════════════════════════

  async createPersonalNode(this: SqliteStorage, node: PersonalNodeRecord): Promise<PersonalNodeRecord> {
    this.db.prepare(
      `INSERT INTO personal_nodes (nodeId, ownerName, anchorNodeId, publicKey, status, agentGaiis,
       lastSeen, mailboxQuotaBytes, mailboxUsedBytes, visibility, createdAt, updatedAt, semantic)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      node.nodeId, node.ownerName, node.anchorNodeId, node.publicKey,
      node.status, JSON.stringify(node.agentGaiis), node.lastSeen,
      node.mailboxQuotaBytes, node.mailboxUsedBytes, node.visibility,
      node.createdAt, node.updatedAt,
      node.semantic ? JSON.stringify(node.semantic) : null,
    );
    return { ...node };
  },

  async getPersonalNode(this: SqliteStorage, nodeId: string): Promise<PersonalNodeRecord | null> {
    const row = this.db.prepare('SELECT * FROM personal_nodes WHERE nodeId = ?').get(nodeId) as Record<string, unknown> | undefined;
    return row ? this.deserializePersonalNode(row) : null;
  },

  async getPersonalNodeByOwner(this: SqliteStorage, ownerName: string): Promise<PersonalNodeRecord | null> {
    const row = this.db.prepare('SELECT * FROM personal_nodes WHERE ownerName = ?').get(ownerName) as Record<string, unknown> | undefined;
    return row ? this.deserializePersonalNode(row) : null;
  },

  async listPersonalNodes(this: SqliteStorage, opts?: { status?: string }): Promise<PersonalNodeRecord[]> {
    let sql = 'SELECT * FROM personal_nodes';
    const params: unknown[] = [];
    if (opts?.status) { sql += ' WHERE status = ?'; params.push(opts.status); }
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializePersonalNode(r));
  },

  async updatePersonalNode(this: SqliteStorage, nodeId: string, updates: Partial<PersonalNodeRecord>): Promise<PersonalNodeRecord | null> {
    // Read and written with nothing awaited between: every column is written back, the used size included,
    // and an item stored in between would lose its size.
    const row = this.db.prepare('SELECT * FROM personal_nodes WHERE nodeId = ?').get(nodeId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const updated = { ...this.deserializePersonalNode(row), ...updates, updatedAt: new Date().toISOString() };
    this.db.prepare(
      `UPDATE personal_nodes SET ownerName = ?, anchorNodeId = ?, publicKey = ?, status = ?,
       agentGaiis = ?, lastSeen = ?, mailboxQuotaBytes = ?, mailboxUsedBytes = ?,
       visibility = ?, createdAt = ?, updatedAt = ?, semantic = ? WHERE nodeId = ?`
    ).run(
      updated.ownerName, updated.anchorNodeId, updated.publicKey, updated.status,
      JSON.stringify(updated.agentGaiis), updated.lastSeen,
      updated.mailboxQuotaBytes, updated.mailboxUsedBytes,
      updated.visibility, updated.createdAt, updated.updatedAt,
      updated.semantic ? JSON.stringify(updated.semantic) : null,
      nodeId,
    );
    return { ...updated };
  },

  async deletePersonalNode(this: SqliteStorage, nodeId: string): Promise<boolean> {
    const result = this.db.prepare('DELETE FROM personal_nodes WHERE nodeId = ?').run(nodeId);
    return result.changes > 0;
  },

  deserializePersonalNode(this: SqliteStorage, row: Record<string, unknown>): PersonalNodeRecord {
    const record: PersonalNodeRecord = {
      nodeId: row.nodeId as string,
      ownerName: row.ownerName as string,
      anchorNodeId: row.anchorNodeId as string,
      publicKey: row.publicKey as string,
      status: row.status as PersonalNodeRecord['status'],
      agentGaiis: JSON.parse(row.agentGaiis as string) as string[],
      lastSeen: row.lastSeen as string,
      mailboxQuotaBytes: row.mailboxQuotaBytes as number,
      mailboxUsedBytes: row.mailboxUsedBytes as number,
      visibility: row.visibility as PersonalNodeRecord['visibility'],
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
    };
    if (row.semantic) record.semantic = JSON.parse(row.semantic as string);
    return record;
  },

  // ══════════════════════════════════════════════════════════
  // ── Mailbox ──
  // ══════════════════════════════════════════════════════════

  async createMailboxItem(this: SqliteStorage, item: MailboxItemRecord): Promise<MailboxItemRecord> {
    this.db.prepare(
      `INSERT INTO mailbox_items (id, personalNodeId, type, fromGaii, toGaii, payload, sizeBytes, retentionDays, expiresAt, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      item.id, item.personalNodeId, item.type, item.fromGaii, item.toGaii,
      item.payload, item.sizeBytes, item.retentionDays, item.expiresAt, item.createdAt,
    );
    // Update the personal node's mailbox usage
    this.db.prepare(
      'UPDATE personal_nodes SET mailboxUsedBytes = mailboxUsedBytes + ? WHERE nodeId = ?'
    ).run(item.sizeBytes, item.personalNodeId);
    return { ...item };
  },

  async createMailboxItemWithinQuota(this: SqliteStorage, item: MailboxItemRecord): Promise<MailboxItemRecord | null> {
    return this.db.transaction((): MailboxItemRecord | null => {
      const fits = this.db.prepare(
        'UPDATE personal_nodes SET mailboxUsedBytes = mailboxUsedBytes + ? WHERE nodeId = ? AND mailboxUsedBytes + ? <= mailboxQuotaBytes'
      ).run(item.sizeBytes, item.personalNodeId, item.sizeBytes).changes > 0;
      if (!fits) return null;
      this.db.prepare(
        `INSERT INTO mailbox_items (id, personalNodeId, type, fromGaii, toGaii, payload, sizeBytes, retentionDays, expiresAt, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        item.id, item.personalNodeId, item.type, item.fromGaii, item.toGaii,
        item.payload, item.sizeBytes, item.retentionDays, item.expiresAt, item.createdAt,
      );
      return { ...item };
    })();
  },

  async getMailboxItem(this: SqliteStorage, id: string): Promise<MailboxItemRecord | null> {
    const row = this.db.prepare('SELECT * FROM mailbox_items WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializeMailboxItem(row) : null;
  },

  async listMailboxItems(this: SqliteStorage, personalNodeId: string, opts?: { type?: string; limit?: number }): Promise<MailboxItemRecord[]> {
    let sql = 'SELECT * FROM mailbox_items WHERE personalNodeId = ?';
    const params: unknown[] = [personalNodeId];
    if (opts?.type) { sql += ' AND type = ?'; params.push(opts.type); }
    sql += ' ORDER BY createdAt ASC';
    if (opts?.limit) { sql += ' LIMIT ?'; params.push(opts.limit); }
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializeMailboxItem(r));
  },

  async deleteMailboxItem(this: SqliteStorage, id: string): Promise<boolean> {
    // The size of the row this call deleted, so two deletes of one item subtract once.
    const item = this.db.prepare('DELETE FROM mailbox_items WHERE id = ? RETURNING personalNodeId, sizeBytes')
      .get(id) as { personalNodeId: string; sizeBytes: number } | undefined;
    if (!item) return false;
    // Update the personal node's mailbox usage
    this.db.prepare(
      'UPDATE personal_nodes SET mailboxUsedBytes = MAX(0, mailboxUsedBytes - ?) WHERE nodeId = ?'
    ).run(item.sizeBytes, item.personalNodeId);
    return true;
  },

  async deleteMailboxItemsByNode(this: SqliteStorage, personalNodeId: string): Promise<number> {
    const result = this.db.prepare('DELETE FROM mailbox_items WHERE personalNodeId = ?').run(personalNodeId);
    this.db.prepare(
      'UPDATE personal_nodes SET mailboxUsedBytes = 0 WHERE nodeId = ?'
    ).run(personalNodeId);
    return result.changes;
  },

  async getMailboxStats(this: SqliteStorage, personalNodeId: string): Promise<{ count: number; totalBytes: number }> {
    const row = this.db.prepare(
      'SELECT COUNT(*) as count, COALESCE(SUM(sizeBytes), 0) as totalBytes FROM mailbox_items WHERE personalNodeId = ?'
    ).get(personalNodeId) as Record<string, unknown>;
    return {
      count: row.count as number,
      totalBytes: row.totalBytes as number,
    };
  },

  async cleanExpiredMailboxItems(this: SqliteStorage): Promise<number> {
    const now = new Date().toISOString();
    // Get expired items to update personal node usage
    const expiredItems = this.db.prepare(
      'SELECT personalNodeId, sizeBytes FROM mailbox_items WHERE expiresAt < ?'
    ).all(now) as Record<string, unknown>[];

    // Aggregate by personalNodeId
    const bytesPerNode = new Map<string, number>();
    for (const item of expiredItems) {
      const nodeId = item.personalNodeId as string;
      bytesPerNode.set(nodeId, (bytesPerNode.get(nodeId) ?? 0) + (item.sizeBytes as number));
    }

    // Delete expired items
    const result = this.db.prepare('DELETE FROM mailbox_items WHERE expiresAt < ?').run(now);

    // Update personal node usage
    for (const [nodeId, bytes] of bytesPerNode) {
      this.db.prepare(
        'UPDATE personal_nodes SET mailboxUsedBytes = MAX(0, mailboxUsedBytes - ?) WHERE nodeId = ?'
      ).run(bytes, nodeId);
    }

    return result.changes;
  },

  deserializeMailboxItem(this: SqliteStorage, row: Record<string, unknown>): MailboxItemRecord {
    return {
      id: row.id as string,
      personalNodeId: row.personalNodeId as string,
      type: row.type as MailboxItemRecord['type'],
      fromGaii: row.fromGaii as string,
      toGaii: row.toGaii as string,
      payload: row.payload as string,
      sizeBytes: row.sizeBytes as number,
      retentionDays: row.retentionDays as number,
      expiresAt: row.expiresAt as string,
      createdAt: row.createdAt as string,
    };
  },

  // ══════════════════════════════════════════════════════════
  // ── Genesis Peers ──
  // ══════════════════════════════════════════════════════════

  async createGenesisPeer(this: SqliteStorage, record: GenesisPeerRecord): Promise<GenesisPeerRecord> {
    this.db.prepare(
      `INSERT INTO genesis_peers (id, genesisNodeId, genesisUrl, publicKey, status, lastSyncAt, catalogueHash, createdAt, updatedAt, deliveryProofAt, pqPublicKey, pqPinnedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.genesisNodeId, record.genesisUrl, record.publicKey,
      record.status, record.lastSyncAt, record.catalogueHash,
      record.createdAt, record.updatedAt, record.deliveryProofAt ?? null,
      record.pqPublicKey ?? null, record.pqPinnedAt ?? null,
    );
    return record;
  },

  async getGenesisPeer(this: SqliteStorage, id: string): Promise<GenesisPeerRecord | null> {
    const row = this.db.prepare('SELECT * FROM genesis_peers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializeGenesisPeer(row) : null;
  },

  async getGenesisPeerByNodeId(this: SqliteStorage, nodeId: string): Promise<GenesisPeerRecord | null> {
    const row = this.db.prepare('SELECT * FROM genesis_peers WHERE genesisNodeId = ?').get(nodeId) as Record<string, unknown> | undefined;
    return row ? this.deserializeGenesisPeer(row) : null;
  },

  async listGenesisPeers(this: SqliteStorage, opts?: { status?: string }): Promise<GenesisPeerRecord[]> {
    let sql = 'SELECT * FROM genesis_peers';
    const params: unknown[] = [];
    if (opts?.status) { sql += ' WHERE status = ?'; params.push(opts.status); }
    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializeGenesisPeer(r));
  },

  async updateGenesisPeer(this: SqliteStorage, id: string, updates: Partial<GenesisPeerRecord>): Promise<GenesisPeerRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM genesis_peers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const existing = this.deserializeGenesisPeer(row);
    const updated = { ...existing, ...updates };
    // A new Ed25519 key drops the ML-DSA-65 pin, which was derived from the old one's seed.
    if (updates.publicKey !== undefined && updates.publicKey !== existing.publicKey && updates.pqPublicKey === undefined) {
      updated.pqPublicKey = null;
      updated.pqPinnedAt = null;
    }
    this.db.prepare(
      `UPDATE genesis_peers SET genesisNodeId = ?, genesisUrl = ?, publicKey = ?, status = ?,
       lastSyncAt = ?, catalogueHash = ?, createdAt = ?, updatedAt = ?, deliveryProofAt = ?, pqPublicKey = ?, pqPinnedAt = ? WHERE id = ?`
    ).run(
      updated.genesisNodeId, updated.genesisUrl, updated.publicKey, updated.status,
      updated.lastSyncAt, updated.catalogueHash, updated.createdAt, updated.updatedAt,
      updated.deliveryProofAt ?? null, updated.pqPublicKey ?? null, updated.pqPinnedAt ?? null, id,
    );
    return updated;
  },

  async deleteGenesisPeer(this: SqliteStorage, id: string): Promise<boolean> {
    const result = this.db.prepare('DELETE FROM genesis_peers WHERE id = ?').run(id);
    return result.changes > 0;
  },

  deserializeGenesisPeer(this: SqliteStorage, row: Record<string, unknown>): GenesisPeerRecord {
    return {
      id: row.id as string,
      genesisNodeId: row.genesisNodeId as string,
      genesisUrl: row.genesisUrl as string,
      publicKey: row.publicKey as string,
      status: row.status as GenesisPeerRecord['status'],
      lastSyncAt: row.lastSyncAt as string,
      catalogueHash: row.catalogueHash as string,
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
      deliveryProofAt: (row.deliveryProofAt as string) ?? null,
      pqPublicKey: (row.pqPublicKey as string) ?? null,
      pqPinnedAt: (row.pqPinnedAt as string) ?? null,
    };
  },

  // ══════════════════════════════════════════════════════════
  // ── Federation Peers (persisted active peer connections) ──
  // ══════════════════════════════════════════════════════════

  async saveFederationPeer(this: SqliteStorage, peer: FederationPeerRecord, patch?: FederationPeerPatch): Promise<void | boolean> {
    if (patch) {
      // The column names come from the fixed map below, never from the caller's list.
      const row = federationPeerColumns(peer);
      const named = new Set<string>(patch.fields);
      const sets = Object.keys(row).filter(c => named.has(c));
      if (sets.length === 0) return true;
      const where = ['nodeId = ?', 'publicKey = ?', ...(patch.whileStatus ? [`status IN (${patch.whileStatus.map(() => '?').join(', ')})`] : [])];
      return this.db.prepare(`UPDATE federation_peers SET ${sets.map(c => `${c} = ?`).join(', ')} WHERE ${where.join(' AND ')}`)
        .run(...sets.map(c => row[c]), peer.nodeId, patch.heldKey ?? peer.publicKey, ...(patch.whileStatus ?? [])).changes > 0;
    }
    this.db.prepare(
      // deliveryProofAt keeps the stored pin when the record carries none: a peer record built
      // without it (a tier change, a re-add) must not undo the pin (secaudit 2026-10-10 I21). The
      // subquery reads the row before REPLACE deletes it.
      // The ML-DSA-65 pin likewise, but only while the stored Ed25519 key is the one saved: the
      // ML-DSA key is derived from the same seed, so a new node key brings a new key to learn.
      `INSERT OR REPLACE INTO federation_peers (nodeId, url, publicKey, status, addedAt, lastSeen, shareCatalogue, replicateMemory, allowRouting, allowMessaging, allowBroadcast, allowSettlement, supportUpstream, peerMode, allowFederatedAuth, federationAuthScopes, tier, availability, expiresAt, heartbeatOk, heartbeatTotal, availabilityWindow, availabilityPct, softwareVersion, nodeCardHash, relayClaimAt, relayClaim, lastClaimedRelayAt, lastUnclaimedRelayAt, depeerGraceEnd, reachedPublicAt, deliveryProofAt, pqPublicKey, pqPinnedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         COALESCE(?, (SELECT deliveryProofAt FROM federation_peers WHERE nodeId = ?)),
         COALESCE(?, (SELECT pqPublicKey FROM federation_peers WHERE nodeId = ? AND publicKey = ?)),
         COALESCE(?, (SELECT pqPinnedAt FROM federation_peers WHERE nodeId = ? AND publicKey = ?)))`
    ).run(peer.nodeId, peer.url, peer.publicKey, peer.status, peer.addedAt, peer.lastSeen,
      peer.shareCatalogue ? 1 : 0, peer.replicateMemory ? 1 : 0, peer.allowRouting ? 1 : 0,
      peer.allowMessaging ? 1 : 0, peer.allowBroadcast ? 1 : 0, peer.allowSettlement ? 1 : 0,
      peer.supportUpstream ? 1 : 0,
      peer.peerMode || 'federation', peer.allowFederatedAuth ? 1 : 0,
      (peer.federationAuthScopes ?? []).join(','),
      peer.tier ?? 'member', peer.availability ?? null, peer.expiresAt ?? null,
      peer.heartbeatOk ?? 0, peer.heartbeatTotal ?? 0, peer.availabilityWindow ?? null, peer.availabilityPct ?? null,
      peer.softwareVersion ?? null, peer.nodeCardHash ?? null, peer.relayClaimAt ?? null,
      peer.relayClaim ?? null, peer.lastClaimedRelayAt ?? null, peer.lastUnclaimedRelayAt ?? null,
      peer.depeerGraceEnd ?? null, peer.reachedPublicAt ?? null,
      peer.deliveryProofAt ?? null, peer.nodeId,
      peer.pqPublicKey ?? null, peer.nodeId, peer.publicKey,
      peer.pqPinnedAt ?? null, peer.nodeId, peer.publicKey);
  },

  async listFederationPeers(this: SqliteStorage): Promise<FederationPeerRecord[]> {
    const rows = this.db.prepare('SELECT * FROM federation_peers').all() as Record<string, unknown>[];
    return rows.map(rowToFederationPeer);
  },

  async getFederationPeer(this: SqliteStorage, nodeId: string): Promise<FederationPeerRecord | null> {
    const row = this.db.prepare('SELECT * FROM federation_peers WHERE nodeId = ?').get(nodeId) as Record<string, unknown> | undefined;
    return row ? rowToFederationPeer(row) : null;
  },

  async countPeerPqPins(this: SqliteStorage): Promise<PeerPqPinCounts> {
    // Two fixed queries: a read whose table is chosen at run time is one no reader can check (check:runtime-read-targets).
    const f = this.db.prepare(`SELECT COUNT(*) AS active, COUNT(pqPublicKey) AS pinned FROM federation_peers WHERE status = 'active'`).get() as { active: number; pinned: number };
    const g = this.db.prepare(`SELECT COUNT(*) AS active, COUNT(pqPublicKey) AS pinned FROM genesis_peers WHERE status = 'active'`).get() as { active: number; pinned: number };
    return { federation: { active: f.active, pinned: f.pinned }, genesis: { active: g.active, pinned: g.pinned } };
  },

  async deleteFederationPeer(this: SqliteStorage, nodeId: string): Promise<boolean> {
    const result = this.db.prepare('DELETE FROM federation_peers WHERE nodeId = ?').run(nodeId);
    return result.changes > 0;
  },
};

/** The columns a patch of a peer row may write, with the record's values as SQLite stores them. */
function federationPeerColumns(peer: FederationPeerRecord): Record<string, string | number | null> {
  return {
    url: peer.url, publicKey: peer.publicKey, status: peer.status, addedAt: peer.addedAt, lastSeen: peer.lastSeen,
    shareCatalogue: peer.shareCatalogue ? 1 : 0, replicateMemory: peer.replicateMemory ? 1 : 0,
    allowRouting: peer.allowRouting ? 1 : 0, allowMessaging: peer.allowMessaging ? 1 : 0,
    allowBroadcast: peer.allowBroadcast ? 1 : 0, allowSettlement: peer.allowSettlement ? 1 : 0,
    supportUpstream: peer.supportUpstream ? 1 : 0, peerMode: peer.peerMode || 'federation',
    allowFederatedAuth: peer.allowFederatedAuth ? 1 : 0, federationAuthScopes: (peer.federationAuthScopes ?? []).join(','),
    tier: peer.tier ?? 'member', availability: peer.availability ?? null, expiresAt: peer.expiresAt ?? null,
    heartbeatOk: peer.heartbeatOk ?? 0, heartbeatTotal: peer.heartbeatTotal ?? 0,
    availabilityWindow: peer.availabilityWindow ?? null, availabilityPct: peer.availabilityPct ?? null,
    softwareVersion: peer.softwareVersion ?? null, nodeCardHash: peer.nodeCardHash ?? null,
    relayClaimAt: peer.relayClaimAt ?? null, relayClaim: peer.relayClaim ?? null,
    lastClaimedRelayAt: peer.lastClaimedRelayAt ?? null, lastUnclaimedRelayAt: peer.lastUnclaimedRelayAt ?? null,
    depeerGraceEnd: peer.depeerGraceEnd ?? null, reachedPublicAt: peer.reachedPublicAt ?? null,
    deliveryProofAt: peer.deliveryProofAt ?? null, pqPublicKey: peer.pqPublicKey ?? null, pqPinnedAt: peer.pqPinnedAt ?? null,
  };
}

/** One federation_peers row as the record both providers return. */
function rowToFederationPeer(r: Record<string, unknown>): FederationPeerRecord {
    return {
      nodeId: r.nodeId as string,
      url: r.url as string,
      publicKey: r.publicKey as string,
      status: r.status as string,
      addedAt: r.addedAt as string,
      lastSeen: r.lastSeen as string,
      shareCatalogue: r.shareCatalogue === 1,
      replicateMemory: r.replicateMemory === 1,
      allowRouting: r.allowRouting === 1,
      // The migration backfills these three to 1 and supportUpstream to 0, so a peer that predates
      // the columns keeps exactly what it could already do and gains no support routing.
      allowMessaging: r.allowMessaging === 1,
      allowBroadcast: r.allowBroadcast === 1,
      allowSettlement: r.allowSettlement === 1,
      supportUpstream: r.supportUpstream === 1,
      peerMode: (r.peerMode as FederationPeerRecord['peerMode']) || 'federation',
      allowFederatedAuth: r.allowFederatedAuth === 1,
      federationAuthScopes: ((r.federationAuthScopes as string) || '').split(',').filter(Boolean),
      tier: (r.tier as FederationPeerRecord['tier']) || 'member',
      availability: (r.availability as FederationPeerRecord['availability']) ?? null,
      expiresAt: (r.expiresAt as string) ?? null,
      heartbeatOk: (r.heartbeatOk as number) ?? 0,
      heartbeatTotal: (r.heartbeatTotal as number) ?? 0,
      availabilityWindow: (r.availabilityWindow as string) ?? null,
      availabilityPct: r.availabilityPct == null ? null : (r.availabilityPct as number),
      softwareVersion: (r.softwareVersion as string) ?? null,
      nodeCardHash: (r.nodeCardHash as string) ?? null,
      relayClaimAt: (r.relayClaimAt as string) ?? null,
      // Only the two words the gate knows; anything else follows the node, like a row without one.
      relayClaim: r.relayClaim === 'optional' || r.relayClaim === 'required' ? r.relayClaim : null,
      lastClaimedRelayAt: (r.lastClaimedRelayAt as string) ?? null,
      lastUnclaimedRelayAt: (r.lastUnclaimedRelayAt as string) ?? null,
      deliveryProofAt: (r.deliveryProofAt as string) ?? null,
      pqPublicKey: (r.pqPublicKey as string) ?? null,
      pqPinnedAt: (r.pqPinnedAt as string) ?? null,
      depeerGraceEnd: (r.depeerGraceEnd as string) ?? null,
      reachedPublicAt: (r.reachedPublicAt as string) ?? null,
    };
}
