/**
 * @file src/services/federation/publications/internal/chain-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the publisher's node keeps of one credential it gave and of everything narrowed from
 *   it: the revocations its holders made (holder-ops.ts revokeNarrowedOp) and the holders that have shown
 *   they sign with their ML-DSA-65 key as well. One record per first link, for every publication it
 *   covers, under the node's own namespace (store.ts PUB_GAII).
 *
 *   APART FROM THE PUBLISHER'S. The publisher's own revocations are on the publication
 *   (PublicationRecord.revoked). A holder writes only here, so however many it makes, none of the
 *   publisher's leaves its list and no other partner's record grows.
 *
 *   HOW MANY. The publisher's direct partner may have LIVE_MAX revocations that have not ended, and the
 *   holders below it LIVE_MAX together, so a holder further down cannot use up the partner's. One more is
 *   refused, REVOKE_LIMIT. A revocation is dropped when the credential it names has ended, and when one
 *   above it is revoked, which ends it too.
 *
 *   HOW LONG. Nothing narrowed outlasts the first link, which the publisher gives for at most 730 days,
 *   so the record goes RECORD_HOURS after it was made.
 *
 *   BOUND TO THE CHAIN. Every entry holds the serials above its own, and is compared with them (isBelow).
 * @structure ChainRecord · readChainRecord() · isBelow() · chainRevoked() · pqPinOf() ·
 *   addHolderRevocation() · pinPostQuantum()
 * @usage
 *   const rec = await readChainRecord(storage, owner, rootSerial);
 *   if (chainRevoked(rec, serials)) return REVOKED;
 * @version-history
 *   v1.1.0 — 2026-12-23 — Every entry is compared by its whole chain, and kept until the latest end shown of its
 *     credential (change-prover runs on portion 47).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import type { Storage } from '../../../../storage/interface.js';
import { UNCHANGED } from '../../../record-cas.js';
import { changeRecordOf, keys, PUB_GAII, type PublicationRef } from '../store.js';

export interface HolderRevocation {
  serial: string;
  /** The serials above it, the publisher's link first: with `serial` they are the credential it ends. */
  above: string[];
  /** When the credential it names ends. */
  until: string;
  at: string;
}

export interface ChainRecord {
  spec: 'aimeat.publication-chain/1';
  revoked: HolderRevocation[];
  /** The credentials whose holder has sent a valid ML-DSA-65 signature, and since when. */
  pq: Array<{ serial: string; above: string[]; until: string; at: string }>;
}

/** Revocations that have not ended, of the direct partner, and again of the holders below it together. */
export const LIVE_MAX = 500;
/** Narrowed holders held to their ML-DSA-65 key per first link; the direct partner always is. */
const PQ_MAX = 500;
const RECORD_HOURS = 731 * 24;

const parse = (v: unknown): ChainRecord => {
  const r = v && typeof v === 'object' ? v as Partial<ChainRecord> : {};
  return { spec: 'aimeat.publication-chain/1', revoked: Array.isArray(r.revoked) ? r.revoked : [], pq: Array.isArray(r.pq) ? r.pq : [] };
};

export async function readChainRecord(storage: Storage, owner: string, root: string): Promise<ChainRecord> {
  return parse((await storage.getMemory(PUB_GAII, keys.chain(owner, root)))?.value);
}

/**
 * Whether the credential with `serials` is the one with `chain`, or was narrowed from it. Whoever narrows a
 * credential writes the new one's serial, so a serial alone names nothing: two holders may have written the
 * same one, and what one of them does must not reach the other's.
 */
export const isBelow = (serials: readonly string[], chain: readonly string[]): boolean =>
  chain.length <= serials.length && chain.every((s, i) => serials[i] === s);
const sameChain = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && isBelow(a, b);
const chainOf = (r: { above: string[]; serial: string }): string[] => [...r.above, r.serial];

/** Whether a holder revoked the credential with `serials`, or one it was narrowed from. */
export function chainRevoked(rec: ChainRecord, serials: readonly string[]): boolean {
  return rec.revoked.some(r => isBelow(serials, chainOf(r)));
}

/** Since when the holder of the credential with `serials` is held to its ML-DSA-65 key, and until when; null when it is not. */
export function pqPinOf(rec: ChainRecord, serials: readonly string[]): { at: string; until: string } | null {
  return rec.pq.find(p => sameChain(serials, chainOf(p))) ?? null;
}

const options = { ttlHours: RECORD_HOURS };
const endsLater = (a: string, b: string): boolean => Date.parse(a) > Date.parse(b);
const live = <T extends { until: string }>(rows: T[]): T[] => { const now = Date.now(); return rows.filter(r => Date.parse(r.until) > now); };

/**
 * Write a holder's revocation of `serial`, whose credential was narrowed below `above`. A holder may make a
 * credential again with the same serial and a later end, so one already there is kept until the later of
 * the two ends, and one below it goes only when it ends no later. `full` when the record holds as many as
 * it may, `gone` when the publication the holder asked about is not there any more.
 */
export async function addHolderRevocation(
  storage: Storage, pub: PublicationRef, above: string[], serial: string, until: string,
): Promise<'written' | 'full' | 'gone'> {
  let full = false;
  const chain = [...above, serial];
  const out = await changeRecordOf<ChainRecord>(storage, pub, keys.chain(pub.owner, above[0]!), parse, cur => {
    full = false;
    const known = cur.revoked.find(r => sameChain(chainOf(r), chain));
    if (known && !endsLater(until, known.until)) return UNCHANGED;
    const kept = live(cur.revoked).filter(r => r !== known && (!isBelow(r.above, chain) || endsLater(r.until, until)));
    const direct = above.length === 1;
    if (!known && kept.filter(r => (r.above.length === 1) === direct).length >= LIVE_MAX) { full = true; return UNCHANGED; }
    return { ...cur, revoked: [...kept, { serial, above, until, at: new Date().toISOString() }] };
  }, options);
  return !out ? 'gone' : full ? 'full' : 'written';
}

/** From now on, until the latest end shown, the holder of the credential with `serials` is asked for its ML-DSA-65 signature. */
export async function pinPostQuantum(storage: Storage, pub: PublicationRef, serials: string[], until: string): Promise<void> {
  const above = serials.slice(0, -1);
  const serial = serials[serials.length - 1]!;
  await changeRecordOf<ChainRecord>(storage, pub, keys.chain(pub.owner, serials[0]!), parse, cur => {
    const known = pqPinOf(cur, serials);
    if (known && !endsLater(until, known.until)) return UNCHANGED;
    const kept = live(cur.pq).filter(p => p !== known);
    if (!known && serials.length > 1 && kept.length >= PQ_MAX) return UNCHANGED;
    return { ...cur, pq: [...kept, { serial, above, until, at: known?.at ?? new Date().toISOString() }] };
  }, options);
}
