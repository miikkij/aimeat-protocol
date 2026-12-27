/**
 * @file src/commerce/platform-fee.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's platform fee on a MONEY sale, recorded as a receivable memory record, and
 *   the commerce memory-record upsert it shares with the checkout. Extracted from session-service.ts so
 *   the money accrual rail (services/metered/entitlement-money.ts) can record the fee without importing the
 *   checkout, which itself charges pacing through services/metered/settlement.ts: the three formed an
 *   import cycle once the checkout charged pacing.
 * @structure putRecord · sumPlatformFees · recordMoneyPlatformFee · reverseMoneyPlatformFee · saleTotalOfFee
 * @usage
 *   await recordMoneyPlatformFee(storage, config, { fee, currency, sellerGhii, buyerGhii, trackingCode, handler });
 * @version-history
 *   2026-12-23 — A fee record says what the sale was in all and whether a test payment paid it, and the sum
 *     leaves a test one out; a partial refund takes its part of the fee (security review portion 43,
 *     F-52cac75f0b, refund-ends C1). A fee record is found by its key, so a changed fee account does not
 *     hide the fee of an earlier sale from its refund.
 *   2026-12-22 — reverseMoneyPlatformFee: a paid call that failed gives the operator's fee back too, and
 *     sumPlatformFees leaves a reversed one out (security review portion 34, F-6569f17282).
 *   v1.1.0 — 2026-11-28 — putRecord takes the record's ttlHours (default null, as before), so a checkout
 *     session's writers keep its lifetime instead of resetting it (secaudit2026nov26).
 *   2026-10-29 — sumPlatformFees leaves out a record marked `notCounted` (commerce/platform-fee-writers.ts;
 *     secaudit2026oct26 round 8c).
 *   2026-10-27 — sumPlatformFees: the dashboard's total counts only records this module writes, in a
 *     person's namespace with a positive numeric fee (secaudit2026oct26).
 *   v1.0.0 — 2026-10-11 — Moved from commerce/session-service.ts, unchanged.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { resolveOperatorFeeGhii } from '../services/morsel/marketplace-fee.js';
import { isValidGHII } from '../utils/gaii.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { partReturned, type SaleReturn } from './beneficiary-book.js';

/**
 * Upsert one memory record (the same shape every service-side writer in the codebase uses). `ttlHours`
 * is the record's lifetime, counted by storage from its createdAt; null keeps it. A checkout session's
 * writers pass sessionRecordTtlHours (commerce/session-record.ts).
 */
export async function putRecord(storage: Storage, ownerGaii: string, key: string, value: unknown, ttlHours: number | null = null): Promise<void> {
  const existing = await storage.getMemory(ownerGaii, key);
  const now = new Date().toISOString();
  await storage.setMemory({
    key, ownerGaii, value: value as Record<string, unknown>, visibility: 'owner', tags: ['commerce'], ttlHours,
    version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
  });
}

/**
 * Record the operator's platform fee on a MONEY sale (never touches the morsel ledger). Stored as
 * a memory record under the operator's GHII (or the seller's, if no operator resolves) so the admin
 * dashboard can total the operator's real-money cut per currency.
 *
 * `mode` says whether the fee has been COLLECTED or is still OWED, and on this node every money fee
 * is owed. It read `connect` for the Stripe handler, which described the removed EE Connect platform
 * that routed an application fee out of the card charge. That platform went with the 2026-07-28
 * refactor: there is no node-level Stripe key and the seller is merchant of record, so the fee is
 * never deducted from the charge (see `commerce/stripe-handler.ts`). The label survived and told the
 * dashboard the money had been taken when nobody had invoiced it. A fee that has to be collected out
 * of band is a `receivable` whichever rail carried the sale.
 */
/**
 * The operator's money platform fees per currency, from `commerce.platform-fee.*` records read across
 * every namespace (GET /v1/admin/dashboard). Counts what recordMoneyPlatformFee writes and nothing
 * else: a record in a person's namespace (the operator's fee account, or the seller's when no operator
 * resolves), never an agent's or an ecosystem app's, with a currency and a positive finite fee. A record
 * an agent wrote into its own namespace, a negative fee or a fee given as text moved the figure, and a
 * text fee turned it into a concatenated string (secaudit2026oct26,
 * routes/admin.ts:dashboard:any-namespace-platform-fee-records). The prefix is service-owned from the
 * same change (utils/reserved-keys.ts), so no memory route writes a new one.
 */
export function sumPlatformFees(records: ReadonlyArray<{ ownerGaii: string; value: unknown }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of records) {
    if (!isValidGHII(r.ownerGaii)) continue;
    const v = r.value as { fee?: unknown; currency?: unknown; notCounted?: unknown; reversedAt?: unknown; test?: unknown } | null | undefined;
    // The sale did not happen after all (reverseMoneyPlatformFee).
    if (v?.reversedAt) continue;
    // A test payment moved no money, so nobody owes the operator a fee on it.
    if (v?.test === true) continue;
    // Marked by the start step or the operator: another writer than the node wrote it (platform-fee-writers.ts).
    if (v?.notCounted) continue;
    if (typeof v?.currency !== 'string' || !v.currency) continue;
    if (typeof v.fee !== 'number' || !Number.isFinite(v.fee) || v.fee <= 0) continue;
    out[v.currency] = (out[v.currency] ?? 0) + v.fee;
  }
  return out;
}

/**
 * Give back the operator's fee of a sale whose money went back: the record is marked reversed and stays.
 * With `back`, the part of the sale that went back so far takes its part of the fee, and the whole sale
 * takes all of it; `fee` is then what is left and `bookedFee` what it was. A second call for the same
 * refund changes nothing. Answers what this call took off the fee.
 */
export async function reverseMoneyPlatformFee(
  storage: Storage, args: { sellerGhii: string; trackingCode: string; back?: SaleReturn },
): Promise<number> {
  let taken = 0;
  for (const ghii of await feeHolders(storage, args.trackingCode)) {
    let here = 0;
    await updateRecord<FeeRecord | null>(storage, ghii, `commerce.platform-fee.${args.trackingCode}`, parseFee, cur => {
      here = 0;
      if (!cur || cur.reversedAt || cur.sellerGhii !== args.sellerGhii) return UNCHANGED;
      const { back } = args;
      if (!back || back.returned >= back.sale) {
        here = Number(cur.fee) || 0;
        return { ...cur, ...(cur.bookedFee === undefined ? {} : { fee: cur.bookedFee }), ...(back ? { saleReturned: back.returned } : {}), reversedAt: new Date().toISOString() };
      }
      if (back.returned <= (cur.saleReturned ?? 0) || typeof cur.fee !== 'number') return UNCHANGED;
      const booked = cur.bookedFee ?? cur.fee;
      const left = booked - partReturned(booked, back);
      here = cur.fee - left;
      return { ...cur, fee: left, bookedFee: booked, saleReturned: back.returned };
    }, { tag: 'commerce', visibility: 'owner' });
    taken += here;
  }
  return taken;
}

/** One stored fee record, as recordMoneyPlatformFee writes it and a refund changes it. */
interface FeeRecord extends Record<string, unknown> { fee?: number; sellerGhii?: string; bookedFee?: number; saleReturned?: number; saleTotal?: number; reversedAt?: string }
const parseFee = (v: unknown): FeeRecord | null => (v && typeof v === 'object' ? v as FeeRecord : null);

/**
 * The accounts that hold a fee record of this payment. It is under the operator's fee account of the day of
 * the sale, or under the seller when no operator resolved, and the operator can have changed the fee account
 * since. So the record is found by its key, and the caller compares the seller it names.
 */
async function feeHolders(storage: Storage, trackingCode: string): Promise<Set<string>> {
  const key = `commerce.platform-fee.${trackingCode}`;
  return new Set((await storage.listAllMemoryByKeyShape(key, '')).filter(r => r.key === key && isValidGHII(r.ownerGaii)).map(r => r.ownerGaii));
}

/** What the sale of a payment was in all, as its fee record keeps it; null for one booked before 2026-12-23 or without a fee. */
export async function saleTotalOfFee(storage: Storage, sellerGhii: string, trackingCode: string): Promise<number | null> {
  for (const ghii of await feeHolders(storage, trackingCode)) {
    const rec = parseFee((await storage.getMemory(ghii, `commerce.platform-fee.${trackingCode}`))?.value);
    if (rec?.sellerGhii === sellerGhii && typeof rec.saleTotal === 'number' && rec.saleTotal > 0) return rec.saleTotal;
  }
  return null;
}

export async function recordMoneyPlatformFee(
  storage: Storage,
  config: AimeatConfig,
  args: { fee: number; currency: string; sellerGhii: string; buyerGhii: string; trackingCode: string; handler: string; saleTotal?: number; test?: boolean },
): Promise<void> {
  const operatorGhii = await resolveOperatorFeeGhii(storage, config);
  const ownerGhii = operatorGhii ?? args.sellerGhii;
  const mode = 'receivable';
  await putRecord(storage, ownerGhii, `commerce.platform-fee.${args.trackingCode}`, {
    fee: args.fee, currency: args.currency, mode, handler: args.handler,
    sellerGhii: args.sellerGhii, buyerGhii: args.buyerGhii, trackingCode: args.trackingCode,
    ...(args.saleTotal ? { saleTotal: args.saleTotal } : {}), ...(args.test ? { test: true } : {}),
    at: new Date().toISOString(),
  });
}
