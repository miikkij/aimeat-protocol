/**
 * @file src/commerce/charge-index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which subscription a seller's payment paid for. A refund names a payment and nothing
 *   else, and the subscription it paid for is stored under its buyer, so the refund used to read every
 *   subscription of the node to find one (security review portion 34, F-a095120cdf). Each payment of a
 *   subscription or a renewal is noted here under its SELLER, and a refund reads that one note.
 *
 *   THE RECORDS. At most sixteen per seller, `commerce.charge-index.<0-f>` under the seller's GHII, by
 *   the first digit of the reference's SHA-256: `{ charges: { <reference>: { buyer, ext, plan } } }`. The
 *   note only says where to look: the subscription itself must name the same seller and the same payment
 *   (commerce/membership-end.ts), so a note is never proof of anything. It goes with the seller's
 *   account, and with the buyer's (forgetChargesOf in services/owner/erasure.ts): the subscription it
 *   points to is deleted then, so there is nothing left to find.
 *
 *   OLDER SUBSCRIPTIONS. The first time an index is needed, every subscription of the node is read once
 *   and its payments are noted; a mark in the namespace `commerce-charge-index` says that it is done. The
 *   daily renewal job makes it, so a refund seldom has to. A refund that finds nothing reads them once
 *   more (rereadChargeIndex), because a process of the version before writes subscriptions with no note.
 *
 *   PAYMENTS THAT WENT BACK. The payments of this seller that were refunded in full, the newest 1000 ids, in
 *   one record `commerce.returned-payments` under the seller. Stripe can report a sale after its refund (the
 *   sale's event failed once and is sent again), and a sale whose payment is noted here gives nothing
 *   (commerce/membership-stripe.ts). It holds payment ids only, and goes with the seller's account.
 * @structure CHARGE_INDEX_PREFIX · NotedCharge · noteSubscriptionCharge · notedCharges · noteReturnedPayments ·
 *   wasReturned · buildChargeIndexOnce · rereadChargeIndex · forgetChargesOf
 * @usage
 *   await noteSubscriptionCharge(storage, sellerGhii, 'pi_…', { buyer, ext, plan });
 *   for (const hit of await notedCharges(storage, sellerGhii, ['pi_…', 'ch_…'])) …
 * @version-history
 *   v1.1.1 — 2026-12-30 — An entry that is no note is left out, so one seller's record cannot stop the
 *     erasure of another account (security review portion 98).
 *   v1.1.0 — 2026-12-23 — noteReturnedPayments, wasReturned (security review portion 43).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-a095120cdf).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../storage/interface.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { listAllMemoryPages } from '../storage/memory-pages.js';
import { windowCounter } from '../services/ephemeral-claims.js';
import { objectValue } from '../utils/stored-value.js';

export const CHARGE_INDEX_PREFIX = 'commerce.charge-index.';
/** Where the mark lies that says the subscriptions from before the index were read. */
const NS_BUILT = 'commerce-charge-index';
const BUILT_KEY = 'built';

/** The subscription a payment paid for: the buyer's record `commerce.subscription.{ext}.{plan}`. */
export interface NotedCharge { buyer: string; ext: string; plan: string }
type Bucket = { charges: Record<string, NotedCharge> };

/** A stored bucket. The seller's account can write it too, so an entry that is no note is left out. */
const parse = (v: unknown): Bucket => ({
  charges: Object.fromEntries(Object.entries(objectValue(objectValue(v)?.charges) ?? {}).flatMap(([reference, raw]) => {
    const c = objectValue(raw);
    return c && typeof c.buyer === 'string' && typeof c.ext === 'string' && typeof c.plan === 'string'
      ? [[reference, c as unknown as NotedCharge]] : [];
  })),
});
const keyOf = (reference: string): string => `${CHARGE_INDEX_PREFIX}${createHash('sha256').update(reference).digest('hex')[0]}`;

/** Note that the payment `reference` to `sellerGhii` paid for this subscription. Storage calls only. */
export async function noteSubscriptionCharge(storage: Storage, sellerGhii: string, reference: string, sub: NotedCharge): Promise<void> {
  if (!reference || !sellerGhii) return;
  await updateRecord(storage, sellerGhii, keyOf(reference), parse, cur => {
    const had = Object.hasOwn(cur.charges, reference) ? cur.charges[reference]! : null;
    if (had && had.buyer === sub.buyer && had.ext === sub.ext && had.plan === sub.plan) return UNCHANGED;
    return { charges: { ...cur.charges, [reference]: { buyer: sub.buyer, ext: sub.ext, plan: sub.plan } } };
  }, { tag: 'commerce' });
}

/** The subscriptions the payments `references` to `sellerGhii` are noted for. */
export async function notedCharges(storage: Storage, sellerGhii: string, references: string[]): Promise<Array<NotedCharge & { reference: string }>> {
  const out: Array<NotedCharge & { reference: string }> = [];
  for (const reference of new Set(references.filter(Boolean))) {
    const { charges } = parse((await storage.getMemory(sellerGhii, keyOf(reference)))?.value);
    if (Object.hasOwn(charges, reference)) out.push({ ...charges[reference]!, reference });
  }
  return out;
}

const RETURNED_KEY = 'commerce.returned-payments';
const KEEP_RETURNED = 1000;
const returnedIds = (v: unknown): { ids: string[] } => {
  const ids = (v as { ids?: unknown } | null | undefined)?.ids;
  return { ids: Array.isArray(ids) ? ids.filter((i): i is string => typeof i === 'string') : [] };
};

/** Note that the payment these references name went back to the buyer in full. */
export async function noteReturnedPayments(storage: Storage, sellerGhii: string, references: Iterable<string>): Promise<void> {
  const refs = [...new Set(references)].filter(Boolean);
  await updateRecord(storage, sellerGhii, RETURNED_KEY, returnedIds, cur => {
    const fresh = refs.filter(r => !cur.ids.includes(r));
    return fresh.length ? { ids: [...cur.ids, ...fresh].slice(-KEEP_RETURNED) } : UNCHANGED;
  }, { tag: 'commerce' });
}

/** Whether one of these references names a payment that went back to the buyer in full. */
export async function wasReturned(storage: Storage, sellerGhii: string, references: readonly string[]): Promise<boolean> {
  const { ids } = returnedIds((await storage.getMemory(sellerGhii, RETURNED_KEY))?.value);
  return references.some(r => ids.includes(r));
}

/** Note the payments of the subscriptions that are older than the index, once per node. `prefix` is their key prefix. */
export async function buildChargeIndexOnce(storage: Storage, prefix: string): Promise<void> {
  if (!(await storage.getMemory(NS_BUILT, BUILT_KEY))) await noteAll(storage, prefix);
}

const REREAD_MS = 10 * 60_000;
const reread = windowCounter('charge-index-reread');
/**
 * Read the subscriptions again for a refund that found nothing: a process of the version before this
 * index, still serving while a new one starts, writes a subscription with no note. At most once in ten
 * minutes on the node, whoever asks, so refunds of other sales do not read every subscription each.
 */
export async function rereadChargeIndex(storage: Storage, prefix: string): Promise<boolean> {
  if ((await reread.bump('node', { windowMs: REREAD_MS })).count !== 1) return false;
  await noteAll(storage, prefix);
  return true;
}

/** Remove every note that names this buyer, when their account is erased. Answers how many went. */
export async function forgetChargesOf(storage: Storage, buyerGhii: string): Promise<number> {
  const { items } = await listAllMemoryPages(storage, { prefix: CHARGE_INDEX_PREFIX });
  let gone = 0;
  for (const row of items.filter(r => Object.values(parse(r.value).charges).some(c => c.buyer === buyerGhii))) {
    let here = 0;
    await updateRecord(storage, row.ownerGaii, row.key, parse, cur => {
      const kept = Object.entries(cur.charges).filter(([, c]) => c.buyer !== buyerGhii);
      here = Object.keys(cur.charges).length - kept.length;
      return here ? { charges: Object.fromEntries(kept) } : UNCHANGED;
    }, { tag: 'commerce' });
    gone += here;
  }
  return gone;
}

async function noteAll(storage: Storage, prefix: string): Promise<void> {
  const { items } = await listAllMemoryPages(storage, { prefix });
  // Collected per record first, so a seller with many buyers is written sixteen times and not once per payment.
  const buckets = new Map<string, { seller: string; key: string; charges: Bucket['charges'] }>();
  for (const row of items) {
    const sub = row.value as { seller_ghii?: unknown; buyer_ghii?: unknown; ext?: unknown; plan?: unknown; charges?: unknown } | null;
    if (!sub || typeof sub.seller_ghii !== 'string' || typeof sub.ext !== 'string' || typeof sub.plan !== 'string') continue;
    if (row.ownerGaii !== sub.buyer_ghii || !Array.isArray(sub.charges)) continue;
    for (const reference of sub.charges) {
      if (typeof reference !== 'string' || !reference) continue;
      const key = keyOf(reference);
      const id = `${sub.seller_ghii}\n${key}`;
      const bucket = buckets.get(id) ?? { seller: sub.seller_ghii, key, charges: {} };
      bucket.charges[reference] = { buyer: row.ownerGaii, ext: sub.ext, plan: sub.plan };
      buckets.set(id, bucket);
    }
  }
  for (const b of buckets.values()) {
    // What a purchase noted meanwhile is newer than what this read, so it stays.
    await updateRecord(storage, b.seller, b.key, parse, cur => ({ charges: { ...b.charges, ...cur.charges } }), { tag: 'commerce' });
  }
  const now = new Date().toISOString();
  await storage.createMemoryIfAbsent({
    key: BUILT_KEY, ownerGaii: NS_BUILT, value: { at: now }, visibility: 'private', tags: ['commerce'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
}
