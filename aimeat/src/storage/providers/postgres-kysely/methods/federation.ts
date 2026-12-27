/**
 * @file src/storage/providers/postgres-kysely/methods/federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation domain for the Postgres+Kysely backend: approved-peer registry
 *   (FederationPeer, PK = nodeId), peering-request lifecycle (PeeringRequest, business key
 *   `requestId` ↔ record `id`), personal-node registration + per-node mailbox store-and-forward
 *   queue (with best-effort mailboxUsedBytes accounting), and the genesis-peer registry. Translated
 *   1:1 from the Prisma (Mongo) provider against the same tables.
 * @version-history
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   v1.7.0 — 2026-12-22 — createMailboxItemWithinQuota(): one conditional add of the size and the insert in
 *     one transaction. A delete takes away the size of the rows it deleted, so two deletes of one item
 *     subtract once (security review portion 37, F-d955a71de0).
 *   v1.7.0 — 2026-12-23 — saveFederationPeer takes a patch: some fields of a row that is still there;
 *     depeerGraceEnd and reachedPublicAt (migration 0180; security review portion 46).
 *   v1.6.0 — 2026-12-22 — updatePeeringRequest writes every field it is given, as the SQLite provider does;
 *     it wrote only status, so a join asked again at another tier kept the first tier on PostgreSQL.
 *   v1.5.0 — 2026-12-03 — countPeerPqPins(): active federation and genesis peers, and the pinned ones.
 *   v1.4.0 — 2026-12-03 — pqPublicKey and pqPinnedAt on a federation peer; a save without them keeps
 *     the stored pin while the peer's Ed25519 key is unchanged (migration 0141).
 *   v1.3.0 — 2026-11-28 — getFederationPeer(nodeId): one peer by its node id, so a caller that needs
 *     the peers of named node ids reads no whole table (secaudit2026nov26).
 *   v1.2.0 — 2026-10-10 — deliveryProofAt on federation and genesis peers; a federation peer saved
 *     without it keeps the stored pin (migration 0100; secaudit 2026-10-10 I21).
 *   v1.1.0 — 2026-09-25 — A peer's own relay-claim setting and its last claimed and unclaimed relay
 *     times (migration 0083).
 *   v1.0.0 — 2026-07-15 — Phase 5: federation on Postgres+Kysely.
 */
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import type {
  FederationPeerRecord, PeeringRequestRecord, PersonalNodeRecord, MailboxItemRecord, GenesisPeerRecord,
} from '../../../interface.js';
import type { FederationPeer, PeeringRequest, PersonalNode, MailboxItem, GenesisPeer } from '../db-types.js';
import { dbError, jsonb } from '../helpers.js';
import { logger } from '../../../../utils/logger.js';
import type { PostgresKyselyStorage } from '../index.js';
import type { FederationPeerPatch, PeerPqPinCounts } from '../../../repositories/federation.repository.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

function toFederationPeer(r: Selectable<FederationPeer>): FederationPeerRecord {
  return {
    nodeId: r.nodeId, url: r.url, publicKey: r.publicKey, status: r.status,
    addedAt: iso(r.addedAt), lastSeen: iso(r.lastSeen),
    shareCatalogue: r.shareCatalogue ?? true, replicateMemory: r.replicateMemory ?? true, allowRouting: r.allowRouting ?? true,
    // A row written before these columns existed keeps what it could already do: messaging,
    // broadcasting and settling were ungated, so absent means true. supportUpstream is the opposite:
    // nobody's support routing may be invented by a migration, so absent means false.
    allowMessaging: r.allowMessaging ?? true,
    allowBroadcast: r.allowBroadcast ?? true,
    allowSettlement: r.allowSettlement ?? true,
    supportUpstream: r.supportUpstream ?? false,
    peerMode: (r.peerMode || 'federation') as FederationPeerRecord['peerMode'],
    allowFederatedAuth: r.allowFederatedAuth ?? false,
    federationAuthScopes: r.federationAuthScopes ?? [],
    tier: (r.tier ?? 'member') as FederationPeerRecord['tier'],
    availability: (r.availability ?? null) as FederationPeerRecord['availability'],
    expiresAt: r.expiresAt ? iso(r.expiresAt) : null,
    heartbeatOk: r.heartbeatOk ?? 0, heartbeatTotal: r.heartbeatTotal ?? 0,
    availabilityWindow: r.availabilityWindow ?? null,
    availabilityPct: r.availabilityPct ?? null,
    softwareVersion: r.softwareVersion ?? null,
    nodeCardHash: r.nodeCardHash ?? null,
    relayClaimAt: r.relayClaimAt ? iso(r.relayClaimAt) : null,
    // Only the two words the gate knows. Anything else in the column follows the node, which is
    // what a row with no setting of its own does.
    relayClaim: r.relayClaim === 'optional' || r.relayClaim === 'required' ? r.relayClaim : null,
    lastClaimedRelayAt: r.lastClaimedRelayAt ? iso(r.lastClaimedRelayAt) : null,
    lastUnclaimedRelayAt: r.lastUnclaimedRelayAt ? iso(r.lastUnclaimedRelayAt) : null,
    deliveryProofAt: r.deliveryProofAt ? iso(r.deliveryProofAt) : null,
    pqPublicKey: r.pqPublicKey ?? null,
    pqPinnedAt: r.pqPinnedAt ? iso(r.pqPinnedAt) : null,
    depeerGraceEnd: r.depeerGraceEnd ? iso(r.depeerGraceEnd) : null,
    reachedPublicAt: r.reachedPublicAt ? iso(r.reachedPublicAt) : null,
  };
}
function toPeeringRequest(r: Selectable<PeeringRequest>): PeeringRequestRecord {
  return {
    id: r.requestId, fromNodeUrl: r.fromNodeUrl, fromNodeId: r.fromNodeId ?? undefined, toNodeId: r.toNodeId ?? undefined,
    targetUrl: r.targetUrl ?? undefined, publicKey: r.publicKey ?? undefined, message: r.message ?? undefined,
    status: r.status as PeeringRequestRecord['status'],
    tier: (r.tier ?? undefined) as PeeringRequestRecord['tier'],
    createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
  };
}
function toPersonalNode(r: Selectable<PersonalNode>): PersonalNodeRecord {
  return {
    nodeId: r.id, ownerName: r.ownerName, anchorNodeId: r.anchorNodeId, publicKey: r.publicKey,
    status: r.status as PersonalNodeRecord['status'], agentGaiis: r.agentGaiis ?? [], lastSeen: iso(r.lastSeen),
    mailboxQuotaBytes: r.mailboxQuotaBytes, mailboxUsedBytes: r.mailboxUsedBytes,
    visibility: r.visibility as PersonalNodeRecord['visibility'], createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    ...(r.semantic ? { semantic: r.semantic as PersonalNodeRecord['semantic'] } : {}),
  };
}
function toMailboxItem(r: Selectable<MailboxItem>): MailboxItemRecord {
  return {
    id: r.id, personalNodeId: r.personalNodeId, type: r.type as MailboxItemRecord['type'], fromGaii: r.fromGaii,
    toGaii: r.toGaii, payload: r.payload, sizeBytes: r.sizeBytes, retentionDays: r.retentionDays,
    expiresAt: iso(r.expiresAt), createdAt: iso(r.createdAt),
  };
}
function toGenesisPeer(r: Selectable<GenesisPeer>): GenesisPeerRecord {
  return {
    id: r.id, genesisNodeId: r.genesisNodeId, genesisUrl: r.genesisUrl, publicKey: r.publicKey,
    status: r.status as GenesisPeerRecord['status'], lastSyncAt: iso(r.lastSyncAt), catalogueHash: r.catalogueHash,
    createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    deliveryProofAt: r.deliveryProofAt ? iso(r.deliveryProofAt) : null,
    pqPublicKey: r.pqPublicKey ?? null,
    pqPinnedAt: r.pqPinnedAt ? iso(r.pqPinnedAt) : null,
  };
}

export const federationMethods = {
  // ── Federation Peers (persisted active peer connections; PK = nodeId) ──
  async saveFederationPeer(this: PostgresKyselyStorage, peer: FederationPeerRecord, patch?: FederationPeerPatch): Promise<void | boolean> {
    const shared = {
      url: peer.url, publicKey: peer.publicKey, status: peer.status, lastSeen: new Date(peer.lastSeen),
      shareCatalogue: peer.shareCatalogue, replicateMemory: peer.replicateMemory, allowRouting: peer.allowRouting,
      allowMessaging: peer.allowMessaging, allowBroadcast: peer.allowBroadcast, allowSettlement: peer.allowSettlement,
      supportUpstream: peer.supportUpstream ?? false,
      peerMode: peer.peerMode || 'federation', allowFederatedAuth: peer.allowFederatedAuth ?? false,
      federationAuthScopes: peer.federationAuthScopes ?? [], tier: peer.tier ?? 'member',
      availability: peer.availability ?? null, expiresAt: peer.expiresAt ? new Date(peer.expiresAt) : null,
      heartbeatOk: peer.heartbeatOk ?? 0, heartbeatTotal: peer.heartbeatTotal ?? 0,
      availabilityWindow: peer.availabilityWindow ?? null, availabilityPct: peer.availabilityPct ?? null,
      softwareVersion: peer.softwareVersion ?? null, nodeCardHash: peer.nodeCardHash ?? null,
      relayClaimAt: peer.relayClaimAt ? new Date(peer.relayClaimAt) : null,
      relayClaim: peer.relayClaim ?? null,
      lastClaimedRelayAt: peer.lastClaimedRelayAt ? new Date(peer.lastClaimedRelayAt) : null,
      lastUnclaimedRelayAt: peer.lastUnclaimedRelayAt ? new Date(peer.lastUnclaimedRelayAt) : null,
      depeerGraceEnd: peer.depeerGraceEnd ? new Date(peer.depeerGraceEnd) : null,
      reachedPublicAt: peer.reachedPublicAt ? new Date(peer.reachedPublicAt) : null,
    };
    // The delivery-proof pin is only ever set: a record without it keeps the stored one, so a peer
    // record built without the field (a tier change, a re-add) cannot undo it (secaudit 2026-10-10 I21).
    const deliveryProofAt = peer.deliveryProofAt ? new Date(peer.deliveryProofAt) : null;
    // The ML-DSA-65 pin likewise, but only while the peer's Ed25519 key is the same one: the ML-DSA
    // key is derived from the same seed, so a new node key brings a new ML-DSA key to learn.
    const pqPublicKey = peer.pqPublicKey ?? null;
    const pqPinnedAt = peer.pqPinnedAt ? new Date(peer.pqPinnedAt) : null;
    if (patch) {
      const named = new Set<string>(patch.fields);
      const all: Record<string, unknown> = { ...shared, addedAt: new Date(peer.addedAt), deliveryProofAt, pqPublicKey, pqPinnedAt };
      const set = Object.fromEntries(Object.entries(all).filter(([c]) => named.has(c)));
      if (Object.keys(set).length === 0) return true;
      const r = await this.db.updateTable('FederationPeer').set(set)
        .where('nodeId', '=', peer.nodeId).where('publicKey', '=', patch.heldKey ?? peer.publicKey)
        .$if(!!patch.whileStatus, q => q.where('status', 'in', [...patch.whileStatus!])).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await this.db.insertInto('FederationPeer').values({ nodeId: peer.nodeId, addedAt: new Date(peer.addedAt), ...shared, deliveryProofAt, pqPublicKey, pqPinnedAt } as any)
      .onConflict(oc => oc.column('nodeId').doUpdateSet({
        ...shared,
        deliveryProofAt: sql`COALESCE(EXCLUDED."deliveryProofAt", "FederationPeer"."deliveryProofAt")`,
        pqPublicKey: sql`COALESCE(EXCLUDED."pqPublicKey", CASE WHEN "FederationPeer"."publicKey" = EXCLUDED."publicKey" THEN "FederationPeer"."pqPublicKey" END)`,
        pqPinnedAt: sql`COALESCE(EXCLUDED."pqPinnedAt", CASE WHEN "FederationPeer"."publicKey" = EXCLUDED."publicKey" THEN "FederationPeer"."pqPinnedAt" END)`,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any)).execute();
  },
  async listFederationPeers(this: PostgresKyselyStorage): Promise<FederationPeerRecord[]> {
    return (await this.db.selectFrom('FederationPeer').selectAll().orderBy('addedAt').orderBy('nodeId').execute()).map(toFederationPeer);
  },
  async getFederationPeer(this: PostgresKyselyStorage, nodeId: string): Promise<FederationPeerRecord | null> {
    const r = await this.db.selectFrom('FederationPeer').selectAll().where('nodeId', '=', nodeId).limit(1).executeTakeFirst();
    return r ? toFederationPeer(r) : null;
  },
  async countPeerPqPins(this: PostgresKyselyStorage): Promise<PeerPqPinCounts> {
    const f = await this.db.selectFrom('FederationPeer').where('status', '=', 'active')
      .select(eb => [eb.fn.countAll<string>().as('active'), eb.fn.count<string>('pqPublicKey').as('pinned')]).limit(1).executeTakeFirst();
    const g = await this.db.selectFrom('GenesisPeer').where('status', '=', 'active')
      .select(eb => [eb.fn.countAll<string>().as('active'), eb.fn.count<string>('pqPublicKey').as('pinned')]).limit(1).executeTakeFirst();
    return {
      federation: { active: Number(f?.active ?? 0), pinned: Number(f?.pinned ?? 0) },
      genesis: { active: Number(g?.active ?? 0), pinned: Number(g?.pinned ?? 0) },
    };
  },
  async deleteFederationPeer(this: PostgresKyselyStorage, nodeId: string): Promise<boolean> {
    const r = await this.db.deleteFrom('FederationPeer').where('nodeId', '=', nodeId).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  // ── Peering Requests (business key = requestId; DB `id` is a surrogate) ──
  async createPeeringRequest(this: PostgresKyselyStorage, req: PeeringRequestRecord): Promise<PeeringRequestRecord> {
    await this.db.insertInto('PeeringRequest').values({
      requestId: req.id, fromNodeUrl: req.fromNodeUrl, fromNodeId: req.fromNodeId ?? null, toNodeId: req.toNodeId ?? null,
      targetUrl: req.targetUrl ?? null, publicKey: req.publicKey ?? null, message: req.message ?? null, status: req.status,
      tier: req.tier ?? null,
      createdAt: new Date(req.createdAt), updatedAt: new Date(req.updatedAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return req;
  },
  async getPeeringRequest(this: PostgresKyselyStorage, id: string): Promise<PeeringRequestRecord | null> {
    const r = await this.db.selectFrom('PeeringRequest').selectAll().where('requestId', '=', id).executeTakeFirst();
    return r ? toPeeringRequest(r) : null;
  },
  async listPeeringRequests(this: PostgresKyselyStorage, status?: string): Promise<PeeringRequestRecord[]> {
    let q = this.db.selectFrom('PeeringRequest').selectAll();
    if (status) q = q.where('status', '=', status);
    return (await q.orderBy('createdAt').orderBy('id').execute()).map(toPeeringRequest);
  },
  async updatePeeringRequest(this: PostgresKyselyStorage, id: string, updates: Partial<PeeringRequestRecord>): Promise<PeeringRequestRecord | null> {
    try {
      const data: Record<string, unknown> = { updatedAt: updates.updatedAt ? new Date(updates.updatedAt) : new Date() };
      // Every field given, as the SQLite provider merges them; the id and createdAt stay.
      if (updates.status !== undefined) data.status = updates.status;
      if (updates.tier !== undefined) data.tier = updates.tier;
      if (updates.fromNodeUrl !== undefined) data.fromNodeUrl = updates.fromNodeUrl;
      if (updates.fromNodeId !== undefined) data.fromNodeId = updates.fromNodeId;
      if (updates.toNodeId !== undefined) data.toNodeId = updates.toNodeId;
      if (updates.targetUrl !== undefined) data.targetUrl = updates.targetUrl;
      if (updates.publicKey !== undefined) data.publicKey = updates.publicKey;
      if (updates.message !== undefined) data.message = updates.message;
      const rows = await this.db.updateTable('PeeringRequest').set(data as never).where('requestId', '=', id).returningAll().execute();
      return rows[0] ? toPeeringRequest(rows[0]) : null;
    } catch (err) { throw dbError('updatePeeringRequest', err); }
  },
  async deletePeeringRequest(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('PeeringRequest').where('requestId', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  // ── Personal Nodes (business key = nodeId ↔ DB `id`) ──
  async createPersonalNode(this: PostgresKyselyStorage, node: PersonalNodeRecord): Promise<PersonalNodeRecord> {
    await this.db.insertInto('PersonalNode').values({
      id: node.nodeId, ownerName: node.ownerName, anchorNodeId: node.anchorNodeId, publicKey: node.publicKey,
      status: node.status, agentGaiis: node.agentGaiis, lastSeen: new Date(node.lastSeen),
      mailboxQuotaBytes: node.mailboxQuotaBytes, mailboxUsedBytes: node.mailboxUsedBytes, visibility: node.visibility,
      semantic: jsonb(node.semantic ?? null),
      createdAt: new Date(node.createdAt), updatedAt: new Date(node.updatedAt ?? node.createdAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return node;
  },
  async getPersonalNode(this: PostgresKyselyStorage, nodeId: string): Promise<PersonalNodeRecord | null> {
    const r = await this.db.selectFrom('PersonalNode').selectAll().where('id', '=', nodeId).executeTakeFirst();
    return r ? toPersonalNode(r) : null;
  },
  async getPersonalNodeByOwner(this: PostgresKyselyStorage, ownerName: string): Promise<PersonalNodeRecord | null> {
    const r = await this.db.selectFrom('PersonalNode').selectAll().where('ownerName', '=', ownerName).executeTakeFirst();
    return r ? toPersonalNode(r) : null;
  },
  async listPersonalNodes(this: PostgresKyselyStorage, opts?: { status?: string }): Promise<PersonalNodeRecord[]> {
    let q = this.db.selectFrom('PersonalNode').selectAll();
    if (opts?.status) q = q.where('status', '=', opts.status);
    return (await q.orderBy('createdAt').orderBy('id').execute()).map(toPersonalNode);
  },
  async updatePersonalNode(this: PostgresKyselyStorage, nodeId: string, updates: Partial<PersonalNodeRecord>): Promise<PersonalNodeRecord | null> {
    try {
      const data: Record<string, unknown> = {};
      if (updates.ownerName !== undefined) data.ownerName = updates.ownerName;
      if (updates.anchorNodeId !== undefined) data.anchorNodeId = updates.anchorNodeId;
      if (updates.publicKey !== undefined) data.publicKey = updates.publicKey;
      if (updates.status !== undefined) data.status = updates.status;
      if (updates.agentGaiis !== undefined) data.agentGaiis = updates.agentGaiis;
      if (updates.lastSeen !== undefined) data.lastSeen = new Date(updates.lastSeen);
      if (updates.mailboxQuotaBytes !== undefined) data.mailboxQuotaBytes = updates.mailboxQuotaBytes;
      if (updates.mailboxUsedBytes !== undefined) data.mailboxUsedBytes = updates.mailboxUsedBytes;
      if (updates.visibility !== undefined) data.visibility = updates.visibility;
      if (updates.createdAt !== undefined) data.createdAt = new Date(updates.createdAt);
      data.updatedAt = updates.updatedAt ? new Date(updates.updatedAt) : new Date();
      const rows = await this.db.updateTable('PersonalNode').set(data as never).where('id', '=', nodeId).returningAll().execute();
      return rows[0] ? toPersonalNode(rows[0]) : null;
    } catch (err) { throw dbError('updatePersonalNode', err); }
  },
  async deletePersonalNode(this: PostgresKyselyStorage, nodeId: string): Promise<boolean> {
    const r = await this.db.deleteFrom('PersonalNode').where('id', '=', nodeId).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  // ── Mailbox (per-node store-and-forward; usage accounting is best-effort) ──
  async createMailboxItem(this: PostgresKyselyStorage, item: MailboxItemRecord): Promise<MailboxItemRecord> {
    await this.db.insertInto('MailboxItem').values({
      id: item.id, personalNodeId: item.personalNodeId, type: item.type, fromGaii: item.fromGaii, toGaii: item.toGaii,
      payload: item.payload, sizeBytes: item.sizeBytes, retentionDays: item.retentionDays,
      expiresAt: new Date(item.expiresAt), createdAt: new Date(item.createdAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    await this.db.updateTable('PersonalNode').set({ mailboxUsedBytes: sql`"mailboxUsedBytes" + ${item.sizeBytes}` })
      .where('id', '=', item.personalNodeId).execute().catch(err => logger.warn('createMailboxItem: side-effect update failed', { error: String(err) }));
    return item;
  },
  async createMailboxItemWithinQuota(this: PostgresKyselyStorage, item: MailboxItemRecord): Promise<MailboxItemRecord | null> {
    return this.transaction(async () => {
      // The update locks the node's row, so items that arrive together are counted one after another.
      const r = await this.db.updateTable('PersonalNode').set({ mailboxUsedBytes: sql`"mailboxUsedBytes" + ${item.sizeBytes}` })
        .where('id', '=', item.personalNodeId)
        .where(sql<boolean>`"mailboxUsedBytes" + ${item.sizeBytes} <= "mailboxQuotaBytes"`).executeTakeFirst();
      if (Number(r.numUpdatedRows ?? 0) === 0) return null;
      await this.db.insertInto('MailboxItem').values({
        id: item.id, personalNodeId: item.personalNodeId, type: item.type, fromGaii: item.fromGaii, toGaii: item.toGaii,
        payload: item.payload, sizeBytes: item.sizeBytes, retentionDays: item.retentionDays,
        expiresAt: new Date(item.expiresAt), createdAt: new Date(item.createdAt),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any).execute();
      return item;
    });
  },
  async getMailboxItem(this: PostgresKyselyStorage, id: string): Promise<MailboxItemRecord | null> {
    const r = await this.db.selectFrom('MailboxItem').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toMailboxItem(r) : null;
  },
  async listMailboxItems(this: PostgresKyselyStorage, personalNodeId: string, opts?: { type?: string; limit?: number }): Promise<MailboxItemRecord[]> {
    let q = this.db.selectFrom('MailboxItem').selectAll().where('personalNodeId', '=', personalNodeId);
    if (opts?.type) q = q.where('type', '=', opts.type);
    q = q.orderBy('createdAt', 'asc');
    if (opts?.limit) q = q.limit(opts.limit);
    return (await q.execute()).map(toMailboxItem);
  },
  async deleteMailboxItem(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const item = await this.db.deleteFrom('MailboxItem').where('id', '=', id).returning(['personalNodeId', 'sizeBytes']).executeTakeFirst();
    if (!item) return false;
    await this.db.updateTable('PersonalNode').set({ mailboxUsedBytes: sql`greatest(0, "mailboxUsedBytes" - ${item.sizeBytes})` })
      .where('id', '=', item.personalNodeId).execute().catch(err => logger.warn('deleteMailboxItem: side-effect update failed', { error: String(err) }));
    return true;
  },
  async deleteMailboxItemsByNode(this: PostgresKyselyStorage, personalNodeId: string): Promise<number> {
    const r = await this.db.deleteFrom('MailboxItem').where('personalNodeId', '=', personalNodeId).executeTakeFirst();
    await this.db.updateTable('PersonalNode').set({ mailboxUsedBytes: 0 }).where('id', '=', personalNodeId).execute().catch(err => logger.warn('deleteMailboxItemsByNode: side-effect update failed', { error: String(err) }));
    return Number(r.numDeletedRows ?? 0);
  },
  async getMailboxStats(this: PostgresKyselyStorage, personalNodeId: string): Promise<{ count: number; totalBytes: number }> {
    const r = await this.db.selectFrom('MailboxItem')
      .select([sql<number>`coalesce(sum("sizeBytes"),0)`.as('totalBytes'), sql<number>`count(*)`.as('count')])
      .where('personalNodeId', '=', personalNodeId).executeTakeFirst();
    return { count: Number(r?.count ?? 0), totalBytes: Number(r?.totalBytes ?? 0) };
  },
  async cleanExpiredMailboxItems(this: PostgresKyselyStorage): Promise<number> {
    const now = new Date();
    const expired = await this.db.deleteFrom('MailboxItem').where('expiresAt', '<', now).returning(['personalNodeId', 'sizeBytes']).execute();
    if (expired.length === 0) return 0;
    const nodeBytes = new Map<string, number>();
    for (const item of expired) nodeBytes.set(item.personalNodeId, (nodeBytes.get(item.personalNodeId) ?? 0) + item.sizeBytes);
    for (const [nodeId, bytes] of nodeBytes) {
      await this.db.updateTable('PersonalNode').set({ mailboxUsedBytes: sql`greatest(0, "mailboxUsedBytes" - ${bytes})` })
        .where('id', '=', nodeId).execute().catch(err => logger.warn('cleanExpiredMailboxItems: side-effect update failed', { error: String(err) }));
    }
    return expired.length;
  },

  // ── Genesis Peers (Phase 3.4; business key = record id ↔ DB `id`) ──
  async createGenesisPeer(this: PostgresKyselyStorage, record: GenesisPeerRecord): Promise<GenesisPeerRecord> {
    await this.db.insertInto('GenesisPeer').values({
      id: record.id, genesisNodeId: record.genesisNodeId, genesisUrl: record.genesisUrl, publicKey: record.publicKey,
      status: record.status, lastSyncAt: new Date(record.lastSyncAt), catalogueHash: record.catalogueHash,
      createdAt: new Date(record.createdAt), updatedAt: new Date(record.updatedAt ?? record.createdAt),
      deliveryProofAt: record.deliveryProofAt ? new Date(record.deliveryProofAt) : null,
      pqPublicKey: record.pqPublicKey ?? null,
      pqPinnedAt: record.pqPinnedAt ? new Date(record.pqPinnedAt) : null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return record;
  },
  async getGenesisPeer(this: PostgresKyselyStorage, id: string): Promise<GenesisPeerRecord | null> {
    const r = await this.db.selectFrom('GenesisPeer').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toGenesisPeer(r) : null;
  },
  async getGenesisPeerByNodeId(this: PostgresKyselyStorage, nodeId: string): Promise<GenesisPeerRecord | null> {
    const r = await this.db.selectFrom('GenesisPeer').selectAll().where('genesisNodeId', '=', nodeId).executeTakeFirst();
    return r ? toGenesisPeer(r) : null;
  },
  async listGenesisPeers(this: PostgresKyselyStorage, opts?: { status?: string }): Promise<GenesisPeerRecord[]> {
    let q = this.db.selectFrom('GenesisPeer').selectAll();
    if (opts?.status) q = q.where('status', '=', opts.status);
    return (await q.orderBy('createdAt').orderBy('id').execute()).map(toGenesisPeer);
  },
  async updateGenesisPeer(this: PostgresKyselyStorage, id: string, updates: Partial<GenesisPeerRecord>): Promise<GenesisPeerRecord | null> {
    try {
      const data: Record<string, unknown> = {};
      if (updates.genesisNodeId !== undefined) data.genesisNodeId = updates.genesisNodeId;
      if (updates.genesisUrl !== undefined) data.genesisUrl = updates.genesisUrl;
      if (updates.publicKey !== undefined) data.publicKey = updates.publicKey;
      if (updates.status !== undefined) data.status = updates.status;
      if (updates.lastSyncAt !== undefined) data.lastSyncAt = new Date(updates.lastSyncAt);
      if (updates.catalogueHash !== undefined) data.catalogueHash = updates.catalogueHash;
      if (updates.createdAt !== undefined) data.createdAt = new Date(updates.createdAt);
      if (updates.deliveryProofAt) data.deliveryProofAt = new Date(updates.deliveryProofAt);
      if (updates.pqPublicKey !== undefined) data.pqPublicKey = updates.pqPublicKey;
      if (updates.pqPinnedAt !== undefined) data.pqPinnedAt = updates.pqPinnedAt ? new Date(updates.pqPinnedAt) : null;
      // A new Ed25519 key drops the ML-DSA-65 pin, which was derived from the old one's seed.
      if (updates.publicKey !== undefined && updates.pqPublicKey === undefined) {
        data.pqPublicKey = sql`CASE WHEN "publicKey" = ${updates.publicKey} THEN "pqPublicKey" END`;
        data.pqPinnedAt = sql`CASE WHEN "publicKey" = ${updates.publicKey} THEN "pqPinnedAt" END`;
      }
      data.updatedAt = updates.updatedAt ? new Date(updates.updatedAt) : new Date();
      const rows = await this.db.updateTable('GenesisPeer').set(data as never).where('id', '=', id).returningAll().execute();
      return rows[0] ? toGenesisPeer(rows[0]) : null;
    } catch (err) { throw dbError('updateGenesisPeer', err); }
  },
  async deleteGenesisPeer(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('GenesisPeer').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
};
