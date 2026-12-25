/**
 * @file src/services/genesis/catalogue-entries.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What this node keeps of a genesis peer's catalogue, and the identity it is kept under.
 *   Two code paths store such entries, the pull (services/genesis/sync.ts) and the peer's signed push
 *   (POST /v1/federation/genesis-catalogue-ingest), and both store them here.
 *
 *   ONE HOP. A peer lists its own entries and those of its own federation's members. What it holds from
 *   a third federation is that federation's to give, so a copy it lists is not stored: two peers used to
 *   copy each other's copies, under a longer key each time, and the public list grew with every sync.
 *
 *   A MAXIMUM PER PEER (federation.catalogue_max_per_peer). It is a cut, never a refusal: the entries
 *   that fit are stored, and the caller learns how many were left out. A peer of any version may answer
 *   or send as it did.
 * @structure ensureGenesisAgent · storePeerEntries · removeGenesisPeerRows · forgetEndedGenesisPeer · isGenesisCatalogueRow
 * @version-history
 *   v1.0.1 — 2026-12-25 — The system agent is stored with an empty permission list: nobody signs in as it
 *     (security review portion 58, C5).
 *   v1.0.0 — 2026-12-23 — The storing half of the pull and of the ingest, in one place, with the shape
 *     check, the one-hop rule and the maximum; the removal of a peer's rows (security review portion 48).
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { parseGaiiLoose } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { onePeerAtATime } from '../federation/peer-store-turn.js';
import { GENESIS_CACHE_OWNER, GENESIS_CACHE_TAG, genesisPeerKey, isGenesisSubscriptionRecord } from './memory-cache.js';

/** One entry with its value is at most this many bytes of JSON; an action with a long description is a few. */
const ENTRY_MAX_BYTES = 64 * 1024;
const ENTRY_ID_MAX = 512;

/** Create the reserved identity the genesis rows are kept under, when it is not there yet. */
export async function ensureGenesisAgent(storage: Storage): Promise<void> {
  if ((await storage.listAgents()).some(a => a.gaii === GENESIS_CACHE_OWNER)) return;
  const now = new Date().toISOString();
  try {
    await storage.createAgent({
      name: GENESIS_CACHE_OWNER,
      owner: '__system__',
      gaii: GENESIS_CACHE_OWNER,
      publicKey: '',
      displayName: 'Genesis Sync System',
      capabilities: ['genesis-sync'],
      defaultScopes: [],
      createdAt: now,
      lastSeen: now,
      trustScore: 100,
      morselBalance: 0,
    });
  } catch (err) {
    // Another sync or ingest created it at the same moment.
    logger.warn('ensureGenesisAgent: continuing after a suppressed failure', { error: String(err) });
  }
}

/** Whether a row under `genesis:<peer>:` is a catalogue entry: not the operator's subscription record and
 *  not a cached answer to a memory read, which share the prefix. */
export function isGenesisCatalogueRow(record: Pick<MemoryRecord, 'key' | 'tags'>): boolean {
  return !isGenesisSubscriptionRecord(record) && !(record.tags ?? []).includes(GENESIS_CACHE_TAG);
}

/** `pulled` is this node reading the peer's cross-catalogue; `pushed` is the peer sending its own. */
export type EntryOrigin = 'pulled' | 'pushed';

interface ReadEntry { id: string; entry: Record<string, unknown> }

/** One entry of `peerNodeId` with the id it is kept under, or null when it is malformed or not the peer's to give. */
function readEntry(thisNode: string, peerNodeId: string, raw: unknown, origin: EntryOrigin): ReadEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const chosen = entry.id ?? entry.name;
  const id = typeof chosen === 'number' ? String(chosen) : chosen;
  if (typeof id !== 'string' || id === '' || id.length > ENTRY_ID_MAX) return null;
  if (Buffer.byteLength(JSON.stringify(entry), 'utf8') > ENTRY_MAX_BYTES) return null;

  // A copy the peer holds of another federation, or of this node.
  const source = entry.source_node ?? entry.sourceNode;
  if (entry.source_type === 'genesis' || id.startsWith('genesis:')) return null;
  if (source === thisNode || id.startsWith(`${thisNode}:`)) return null;
  if (origin === 'pushed') {
    // A push is the peer's own catalogue; what its federation's members offer comes with the pull.
    if (typeof source === 'string' && source !== peerNodeId) return null;
    if (typeof entry.provider_gaii === 'string' && parseGaiiLoose(entry.provider_gaii).node !== peerNodeId) return null;
    if (Array.isArray(entry.tags) && entry.tags.some(t => typeof t === 'string' && (t.startsWith('federated:') || t.startsWith('expiring:')))) return null;
  }
  return { id, entry };
}

export interface StoredEntries {
  stored: number;
  /** Malformed entries, copies that are another node's to give, and what the maximum left out. */
  leftOut: number;
  /** The key of every entry the peer listed that this node takes, over the maximum included. */
  keys: Set<string>;
}

/**
 * Store what a genesis peer listed. An entry that is here is written again; a new one past the maximum
 * per peer is left out. One entry that cannot be stored costs itself only. Two lists of one peer are
 * stored one after the other, or each would count the room without the other's (PeerStoreBusy).
 */
export function storePeerEntries(
  deps: { config: AimeatConfig; storage: Storage }, peerNodeId: string, entries: readonly unknown[], origin: EntryOrigin,
): Promise<StoredEntries> {
  return onePeerAtATime(deps.config, 'genesis', peerNodeId, () => storeEntries(deps, peerNodeId, entries, origin));
}

async function storeEntries(
  { config, storage }: { config: AimeatConfig; storage: Storage }, peerNodeId: string, entries: readonly unknown[], origin: EntryOrigin,
): Promise<StoredEntries> {
  await ensureGenesisAgent(storage);
  const now = new Date().toISOString();
  const held = new Set((await storage.listMemory(GENESIS_CACHE_OWNER, { prefix: `genesis:${peerNodeId}:` }))
    .filter(isGenesisCatalogueRow).map(r => r.key));
  const max = config.federationCatalogueMaxPerPeer;
  const out: StoredEntries = { stored: 0, leftOut: 0, keys: new Set() };

  const read = new Map<string, Record<string, unknown>>();
  for (const raw of entries) {
    const one = readEntry(config.nodeId, peerNodeId, raw, origin);
    if (!one) { out.leftOut++; continue; }
    // The peer chose the id, so the key is built by genesisPeerKey: never the operator's subscription
    // record (secaudit2026oct31w2 round 10).
    read.set(genesisPeerKey(peerNodeId, one.id), one.entry);
  }
  out.keys = new Set(read.keys());

  // A pull is the whole catalogue: what it no longer names goes, and takes no room from what is new.
  let room = origin === 'pulled' ? [...held].filter(k => read.has(k)).length : held.size;
  for (const [key, entry] of read) {
    if (!held.has(key)) {
      if (max > 0 && room >= max) { out.leftOut++; continue; }
      room++;
    }
    try {
      await storage.setMemory({
        key,
        ownerGaii: GENESIS_CACHE_OWNER,
        value: { ...entry, source_genesis: peerNodeId, [origin === 'pulled' ? 'fetched_at' : 'ingested_at']: now },
        visibility: 'public',
        tags: ['genesis', `genesis:${peerNodeId}`],
        ttlHours: config.genesisMemoryCacheTtlHours || null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      });
      out.stored++;
    } catch (err) {
      out.leftOut++;
      logger.warn('genesis catalogue: one entry of a peer was not stored', { peer: peerNodeId, key, error: String(err) });
    }
  }
  if (out.leftOut > 0) {
    logger.info('genesis catalogue: entries of a peer were left out', { peer: peerNodeId, leftOut: out.leftOut, max });
  }
  return out;
}

/** Everything kept of a genesis peer: its entries, the cached answers of its people's memory and the
 *  operator's subscription record for it. The end of the peering asks this. Answers how many went. */
export async function removeGenesisPeerRows(storage: Storage, peerNodeId: string): Promise<number> {
  let removed = 0;
  for (const row of await storage.listMemory(GENESIS_CACHE_OWNER, { prefix: `genesis:${peerNodeId}:` })) {
    if (await storage.deleteMemory(GENESIS_CACHE_OWNER, row.key)) removed++;
  }
  return removed;
}

/**
 * A round or an ingest whose peering record went while it ran: what it stored goes with the peering. It
 * leaves the operator's subscription record, which the removal of the peering deletes itself, and leaves
 * everything when a peering with that node was made again meanwhile: the rows are the new peering's then.
 */
export async function forgetEndedGenesisPeer(storage: Storage, peerNodeId: string): Promise<void> {
  if (await storage.getGenesisPeerByNodeId(peerNodeId)) return;
  for (const row of await storage.listMemory(GENESIS_CACHE_OWNER, { prefix: `genesis:${peerNodeId}:` })) {
    if (!isGenesisSubscriptionRecord(row)) await storage.deleteMemory(GENESIS_CACHE_OWNER, row.key);
  }
}
