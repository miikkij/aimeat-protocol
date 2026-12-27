/**
 * @file src/services/federation/anchor/internal/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The anchors this node trusts and what they vouch for (federation phase 5.5, decisions V12
 *   to V14, plan doc-mxnpsvws3tao section 6), and the one rule every relation through a network meets.
 *
 *   THE ANCHORS. The operator names the anchors this node trusts (the setting, kept in `trusted`); a node
 *   with a genesis address starts with that node, which AIMEAT runs, and the operator may remove it.
 *   Another node joins the set when two anchors of the set vouch for it (V13): the set is grown from the
 *   named anchors, a round at a time, until nothing more joins. An anchor's vouches are read from what it
 *   published (anchor/operations.ts syncAnchors), checked against its keys when fetched, and kept per
 *   anchor in `cache.<node id>`.
 *
 *   THE TIER. A relation a network gives this node is held to a ceiling: the highest tier a live vouch of
 *   a trusted anchor gives that network (its id, hub and hub key all named), or, when none does, the
 *   setting `federation.unvouched_network_tier` (member by default, which leaves every network's rules
 *   as they are). The tier does not grow along a chain: a member of a network gets at most what the
 *   vouch gives the network's hub (capRelation). Across an agreement the partner network is held to its
 *   own ceiling too. A network this node runs as the hub is not held: its rules are this node's own, and
 *   anchors are how a node weighs other nodes' hubs.
 *
 *   Records: system namespace `federation-anchor`, which no principal can reach: `trusted`, `issued`
 *   (the vouches this node signed as an anchor, with their revocations) and `cache.<node id>`. They
 *   hold node ids, addresses and keys, no person.
 * @structure ANCHOR_NS · STALE_MS · TrustedAnchor · IssuedVouch · AnchorCache · readTrusted() · writeTrusted() ·
 *   readIssued() · readCache() · effectiveAnchors() · networkVouchTier() · networkCeiling() ·
 *   capRelation() · ceilingForMembership()
 * @version-history
 *   v1.1.0 — 2026-12-23 — An anchor's vouch for its own network counts for nothing; no ceiling across an agreement that
 *     cannot be read; a cache holds when the revocation list was signed (security review portion 46).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.5).
 */
import type { Storage } from '../../../../storage/interface.js';
import { updateRecord } from '../../../record-cas.js';
import { clampFlagsToTier, tierRank, type PeerTier, type TierFlags } from '../../../federation-record/tiers.js';
import type { SignedDocument } from '../../network/documents.js';
import type { Membership } from '../../network/store.js';
import { readAgreement } from '../../network/agreement.js';
import { liveAt, type AnchorVouch, type NetworkVouch, type VouchTier } from './documents.js';

export const ANCHOR_NS = 'federation-anchor';
const TAG = 'federation-anchor';
/**
 * A publication not read for this long counts for nothing: an anchor that cannot be reached cannot
 * publish a revocation either, so its vouches do not outlast a week of silence.
 */
export const STALE_MS = 7 * 86_400_000;
const fresh = (c: AnchorCache, now: number) => !!c.good_at && now - Date.parse(c.good_at) < STALE_MS;

/** The most anchors a set may grow to; an anchor beyond it is not taken in. */
export const MAX_ANCHORS = 50;

/** An anchor this node trusts by its operator's choice, or by default. */
export interface TrustedAnchor {
  node_id: string;
  url: string;
  public_key: string;
  pq_public_key?: string | null;
  added_at: string;
  /** `operator`: named on this node; `default`: the genesis node this node started with. */
  source: 'operator' | 'default';
}

/** A vouch this node signed as an anchor. */
export interface IssuedVouch {
  serial: string;
  kind: 'network' | 'anchor';
  /** The network (`network@hub`) or the anchor node it is about. */
  about: string;
  tier?: VouchTier;
  issued_at: string;
  valid_until: string;
  signed: SignedDocument;
  revoked_at?: string;
}

/** What one anchor published, checked against its keys when it was fetched. */
export interface AnchorCache {
  node_id: string;
  fetched_at: string;
  /** When a publication was last read and checked; a cache older than STALE_MS vouches for nothing. */
  good_at?: string;
  /** The last fetch that failed, kept beside the last good one. */
  error?: string;
  network_vouches: NetworkVouch[];
  anchor_vouches: AnchorVouch[];
  revoked: string[];
  /** When the anchor signed the list `revoked` came from; absent when it never published one, or before 2026-12-23. */
  revoked_at?: string;
}

interface TrustedRecord { anchors: TrustedAnchor[]; seeded?: boolean }
interface IssuedRecord { vouches: IssuedVouch[]; revocations?: SignedDocument | null }

const asTrusted = (v: unknown): TrustedRecord => {
  const r = v as Partial<TrustedRecord> | null;
  return { anchors: Array.isArray(r?.anchors) ? r.anchors : [], ...(r?.seeded ? { seeded: true } : {}) };
};
const asIssued = (v: unknown): IssuedRecord => {
  const r = v as Partial<IssuedRecord> | null;
  return { vouches: Array.isArray(r?.vouches) ? r.vouches : [], revocations: r?.revocations ?? null };
};

export async function readTrusted(storage: Storage): Promise<TrustedRecord & { exists: boolean }> {
  const rec = await storage.getMemory(ANCHOR_NS, 'trusted');
  return { ...asTrusted(rec?.value), exists: !!rec };
}

/** Change the trusted list on its version. */
export async function writeTrusted(storage: Storage, change: (cur: TrustedRecord) => TrustedRecord): Promise<TrustedRecord> {
  return updateRecord(storage, ANCHOR_NS, 'trusted', asTrusted, change, { tag: TAG });
}

export async function readIssued(storage: Storage): Promise<IssuedRecord> {
  return asIssued((await storage.getMemory(ANCHOR_NS, 'issued'))?.value);
}

export async function writeIssued(storage: Storage, change: (cur: IssuedRecord) => IssuedRecord | Promise<IssuedRecord>): Promise<IssuedRecord> {
  return updateRecord(storage, ANCHOR_NS, 'issued', asIssued, change, { tag: TAG });
}

export async function readCache(storage: Storage, nodeId: string): Promise<AnchorCache | null> {
  const v = (await storage.getMemory(ANCHOR_NS, `cache.${nodeId}`))?.value as AnchorCache | null;
  return v && typeof v === 'object' && Array.isArray(v.network_vouches) ? v : null;
}

/** An anchor of the set: one named on this node, or one that two anchors of the set vouch for. */
export interface EffectiveAnchor {
  node_id: string;
  url: string;
  public_key: string;
  pq_public_key?: string | null;
  source: 'operator' | 'default' | 'vouched';
  /** For a vouched anchor: the anchors whose vouches took it in. */
  by?: string[];
}

/**
 * The anchors this node trusts now: the named ones, and every node two anchors of the set vouch for
 * with the same key, grown a round at a time until nothing more joins (V13). `caches` gives what each
 * anchor published; an anchor whose publication is not known vouches for nobody.
 */
export function growAnchorSet(named: TrustedAnchor[], caches: Map<string, AnchorCache>, now = Date.now()): EffectiveAnchor[] {
  const set = new Map<string, EffectiveAnchor>(named.map(a => [a.node_id, { node_id: a.node_id, url: a.url, public_key: a.public_key, pq_public_key: a.pq_public_key ?? null, source: a.source }]));
  for (let round = 0; round < MAX_ANCHORS && set.size < MAX_ANCHORS; round++) {
    const candidates = new Map<string, { subject: AnchorVouch['subject']; by: Set<string> }>();
    for (const a of set.values()) {
      const c = caches.get(a.node_id);
      if (!c) continue;
      for (const v of c.anchor_vouches) {
        if (v.anchor !== a.node_id || !liveAt(v, now) || c.revoked.includes(v.serial) || set.has(v.subject.node_id)) continue;
        // One key per candidate: two anchors vouching for one node id under two keys vouch for two nodes.
        const key = `${v.subject.node_id}|${v.subject.public_key}`;
        const entry = candidates.get(key) ?? { subject: v.subject, by: new Set<string>() };
        entry.by.add(a.node_id);
        candidates.set(key, entry);
      }
    }
    let grew = false;
    for (const { subject, by } of candidates.values()) {
      if (by.size < 2 || set.has(subject.node_id) || set.size >= MAX_ANCHORS) continue;
      set.set(subject.node_id, { node_id: subject.node_id, url: subject.url, public_key: subject.public_key, pq_public_key: subject.pq_public_key ?? null, source: 'vouched', by: [...by].sort() });
      grew = true;
    }
    if (!grew) break;
  }
  return [...set.values()];
}

/** The caches of the anchors `ids` that this node holds. */
async function cachesOf(storage: Storage, ids: Iterable<string>, now = Date.now()): Promise<Map<string, AnchorCache>> {
  const out = new Map<string, AnchorCache>();
  for (const id of ids) {
    const c = await readCache(storage, id);
    if (c && fresh(c, now)) out.set(id, c);
  }
  return out;
}

/** Every cache this node holds, by anchor. */
export async function allCaches(storage: Storage, now = Date.now()): Promise<Map<string, AnchorCache>> {
  const rows = await storage.listMemory(ANCHOR_NS, { prefix: 'cache.', limit: MAX_ANCHORS * 2 });
  const out = new Map<string, AnchorCache>();
  for (const r of rows) {
    const c = r.value as AnchorCache | null;
    if (c && typeof c.node_id === 'string' && Array.isArray(c.network_vouches) && fresh(c, now)) out.set(c.node_id, c);
  }
  return out;
}

/** The anchors this node trusts now (growAnchorSet over the stored list and caches). */
export async function effectiveAnchors(storage: Storage, now = Date.now()): Promise<EffectiveAnchor[]> {
  const named = (await readTrusted(storage)).anchors;
  if (named.length === 0) return [];
  return growAnchorSet(named, await allCaches(storage, now), now);
}

/**
 * The highest tier the anchors of the set give network `network` of hub `hub` under the key `hubKey`,
 * and which anchors give it; null when no live vouch of the set names the network with that hub and key.
 */
export async function networkVouchTier(
  storage: Storage, ref: { network: string; hub: string; hubKey: string }, now = Date.now(),
): Promise<{ tier: VouchTier; by: string[] } | null> {
  const anchors = await effectiveAnchors(storage, now);
  if (anchors.length === 0) return null;
  const caches = await cachesOf(storage, anchors.map(a => a.node_id), now);
  let best: VouchTier | null = null;
  const by: string[] = [];
  for (const a of anchors) {
    const c = caches.get(a.node_id);
    for (const v of c?.network_vouches ?? []) {
      // A vouch for a network the anchor itself is the hub of counts for nothing: another anchor gives it.
      if (v.anchor !== a.node_id || v.hub === a.node_id || !liveAt(v, now) || c!.revoked.includes(v.serial)) continue;
      if (v.network !== ref.network || v.hub !== ref.hub || v.hub_key !== ref.hubKey) continue;
      if (!best || tierRank(v.tier) > tierRank(best)) { best = v.tier; by.length = 0; }
      if (v.tier === best && !by.includes(a.node_id)) by.push(a.node_id);
    }
  }
  return best ? { tier: best, by: by.sort() } : null;
}

/** The node's setting a ceiling reads: the tier of a network no trusted anchor vouches for. */
export type UnvouchedSetting = { federationUnvouchedNetworkTier?: 'member' | 'visiting' | 'contact' };

/** The ceiling of a network's relations here: what the anchors give it, or the node's setting. */
export async function networkCeiling(
  storage: Storage, config: UnvouchedSetting, ref: { network: string; hub: string; hubKey: string },
): Promise<{ tier: PeerTier; vouched: { tier: VouchTier; by: string[] } | null }> {
  const unvouched: PeerTier = config.federationUnvouchedNetworkTier ?? 'member';
  const vouched = await networkVouchTier(storage, ref);
  const tier = vouched && tierRank(vouched.tier) > tierRank(unvouched) ? vouched.tier : unvouched;
  return { tier, vouched };
}

/** `relation` held to `ceiling`: a lower tier, and only the flags that tier allows. */
export function capRelation<R extends { tier: PeerTier; flags: TierFlags }>(relation: R, ceiling: PeerTier): R {
  if (tierRank(relation.tier) <= tierRank(ceiling)) return relation;
  return { ...relation, tier: ceiling, flags: clampFlagsToTier(ceiling, relation.flags) };
}

/**
 * The ceiling for a relation through membership `m`: its own network's, and when the relation comes
 * across agreement `agreementId`, the lower of that and the partner network's. Null when that agreement
 * is not held here or cannot be read: the partner's ceiling is then not known, and the agreement round
 * (network/agreement-member.ts) drops such a relation as well.
 */
export async function ceilingForMembership(
  storage: Storage, config: UnvouchedSetting, m: Membership, agreementId?: string,
): Promise<PeerTier | null> {
  const own = (await networkCeiling(storage, config, { network: m.network, hub: m.hub, hubKey: m.hubPublicKey })).tier;
  if (!agreementId) return own;
  // The partner network as the agreement this node's hub signed names it (network/agreement.ts).
  const held = (m.agreements ?? []).find(x => x.id === agreementId);
  const read = held ? await readAgreement(held.signed, { network: m.network, hub: m.hub, hubKey: m.hubPublicKey }) : null;
  if (!read?.ok) return null;
  const theirs = (await networkCeiling(storage, config, { network: read.theirs.network, hub: read.theirs.hub, hubKey: read.theirs.hub_key })).tier;
  return tierRank(theirs) < tierRank(own) ? theirs : own;
}

/** `relation` through membership `m` (and agreement `agreementId`), held to its ceiling; null stays null, and so does a relation with no known ceiling. */
export async function cappedForMembership<R extends { tier: PeerTier; flags: TierFlags }>(
  storage: Storage, config: UnvouchedSetting, m: Membership, relation: R | null, agreementId?: string,
): Promise<R | null> {
  if (!relation) return null;
  const ceiling = await ceilingForMembership(storage, config, m, agreementId);
  return ceiling ? capRelation(relation, ceiling) : null;
}
