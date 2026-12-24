/**
 * @file src/commerce/money-totals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's sums of real money: what was sold through a checkout, what of it went back
 *   to the buyers, and the operator's fees. Per currency, in 6-decimal micros.
 *
 *   A TEST PAYMENT IS IN NONE OF THEM. The front page of the operator added a sale paid with test money to
 *   the euros, and a refund took nothing off (security review portion 43, F-52cac75f0b; Jouni, 2026-12-23:
 *   the sales sum leaves test payments out, and refunds are a number of their own). A sale completed from
 *   2026-12-23 says on its receipt that it was a test. An earlier one says it only when the test money
 *   rail took it (`test.money`): an earlier card payment in Stripe's test mode reads as any other.
 *
 *   A record of any other shape counts as it always did: a checkout that says nothing about its payment is
 *   a sale.
 * @structure MoneySales · sumCheckoutSales · sumOperatorFees
 * @usage const { volume, refunds, test } = sumCheckoutSales(sessionRecords);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, extracted from routes/admin.ts (GET /v1/admin/dashboard).
 */
import { sumPlatformFees } from './platform-fee.js';
import { TEST_MONEY_HANDLER_ID } from './test-money-handler.js';

export interface MoneySales {
  /** What completed checkouts sold, by currency, before refunds. */
  volume: Record<string, number>;
  /** What of that went back to the buyers afterwards. */
  refunds: Record<string, number>;
  /** What was sold with test payments. No money moved, so it is in neither of the two above. */
  test: Record<string, number>;
}

const add = (to: Record<string, number>, currency: string, amount: number): void => { to[currency] = (to[currency] ?? 0) + amount; };

/** The money sums of the checkout records (`commerce.session.*`). */
export function sumCheckoutSales(records: ReadonlyArray<{ value: unknown }>): MoneySales {
  const out: MoneySales = { volume: {}, refunds: {}, test: {} };
  for (const r of records) {
    const v = r.value as { status?: string; currency?: string; total?: number; receipt?: { handler?: string; test?: boolean }; returned?: { amount?: number } } | null | undefined;
    // A 3.26.x session could be in 'morsel'; morsels are pacing and never money volume.
    if (v?.status !== 'completed' || !v.currency || v.currency === 'morsel') continue;
    if (v.receipt?.test === true || v.receipt?.handler === TEST_MONEY_HANDLER_ID) { add(out.test, v.currency, v.total ?? 0); continue; }
    add(out.volume, v.currency, v.total ?? 0);
    if (typeof v.returned?.amount === 'number' && v.returned.amount > 0) add(out.refunds, v.currency, v.returned.amount);
  }
  return out;
}

/** The operator's fees (platform-fee.ts sumPlatformFees), without the ones the test money rail booked before fees were marked. */
export function sumOperatorFees(records: ReadonlyArray<{ ownerGaii: string; value: unknown }>): Record<string, number> {
  return sumPlatformFees(records.filter(r => (r.value as { handler?: unknown } | null | undefined)?.handler !== TEST_MONEY_HANDLER_ID));
}
