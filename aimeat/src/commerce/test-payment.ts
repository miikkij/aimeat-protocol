/**
 * @file src/commerce/test-payment.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A purchase paid with a test payment gives no right while its seller takes real money
 *   (Jouni, 2026-12-22). One rule for every purchase that keeps a right after the sale: an app's
 *   product, a membership (on the checkout and without an account), an extension's plan and a package
 *   an account bought.
 *
 *   THE MARK. A right that is one purchase (a product, a package) carries `test: true`. A right with
 *   periods (a membership, a plan) carries `testFrom`: what runs after that moment was paid with a test
 *   payment, so a real period that a test payment continued keeps its own end. A purchase made before
 *   2026-12-22 carries no mark and keeps its right.
 *
 *   THE READING. The mark is stored, and the seller's mode is asked when the right is used: a test
 *   purchase opens again when the seller goes back to a test key. sellerMoneyNow answers it from the
 *   storage and the seller alone, because a member row is read where no configuration is at hand; the
 *   reader is registered at boot (server-bootstrap/commerce-rails.ts). With none registered (a unit test
 *   that builds no payment rails) a test purchase counts.
 *
 *   THE NEXT PERIOD. nextPaidPeriod says from which day a newly paid period runs, for every way to buy
 *   or renew one: from the end of what is paid already, and never from an earlier day.
 * @structure SellerMoneyMode · setSellerMoneyReader · sellerMoneyNow · testPaymentsCount · PaidRun ·
 *   countedEnd · nextPaidPeriod · TEST_PURCHASE
 * @usage
 *   const until = countedEnd({ until: rec.active_until, testFrom: rec.test_from }, await testPaymentsCount(storage, rec.seller_ghii));
 *   const next = nextPaidPeriod({ now, days: 30, runs: [{ until }], test: false });
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, C4, C8).
 */
import type { Storage } from '../storage/interface.js';

/** The reason a purchase opens nothing: it was paid with a test payment and the seller takes real money. */
export const TEST_PURCHASE = 'TEST_PURCHASE';

export type SellerMoneyMode = 'live' | 'test' | 'none';
type SellerMoneyReader = (storage: Storage, seller: string) => Promise<SellerMoneyMode>;

// process-local: nothing breaks with a second process; every process registers the same reader at boot (server-bootstrap/commerce-rails.ts).
let reader: SellerMoneyReader | null = null;
export function setSellerMoneyReader(fn: SellerMoneyReader | null): void { reader = fn; }

/** Whether money paid to `seller` (a GHII, or the account's bare name) is real now; `test` with no reader registered. */
export async function sellerMoneyNow(storage: Storage, seller: string): Promise<SellerMoneyMode> {
  return reader ? reader(storage, seller) : 'test';
}

/** Whether a test payment to `seller` counts now: only while the seller takes test money (seller-money-mode.ts). */
export async function testPaymentsCount(storage: Storage, seller: string): Promise<boolean> {
  return (await sellerMoneyNow(storage, seller)) === 'test';
}

/** A paid term: how far it runs, and from when on it was paid with a test payment. */
export interface PaidRun { until: string; testFrom?: string }

const DAY_MS = 86_400_000;
const at = (iso: string | undefined): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};
/** The end of the part of a term that real money paid. */
const realEnd = (r: PaidRun): number => (r.testFrom ? Math.min(at(r.until), at(r.testFrom)) : at(r.until));

/** How far a paid term reaches now: its test part only while test payments count (testPaymentsCount). */
export function countedEnd(run: PaidRun, testCounts: boolean): string {
  return run.testFrom && !testCounts && at(run.testFrom) < at(run.until) ? run.testFrom : run.until;
}

/**
 * The term after one more paid period. It continues the latest end of `runs` (the terms the buyer holds
 * already, whichever record keeps them), or starts at `now` when none runs. A real payment continues the
 * part real money paid, so test time is never behind it; a test payment marks what it adds. `until` is
 * given when the payment fixed its own end (a Stripe subscription's period): the later of the two holds.
 */
export function nextPaidPeriod(a: { now: number; days: number; runs: PaidRun[]; test: boolean; until?: string }): PaidRun {
  const real = Math.max(a.now, ...a.runs.map(realEnd));
  const from = a.test ? Math.max(a.now, ...a.runs.map(r => at(r.until))) : real;
  const until = a.until !== undefined ? Math.max(at(a.until), a.runs.length ? from : 0) : from + a.days * DAY_MS;
  return { until: new Date(until).toISOString(), ...(a.test ? { testFrom: new Date(real).toISOString() } : {}) };
}
