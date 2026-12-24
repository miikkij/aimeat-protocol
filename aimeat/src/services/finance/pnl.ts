/**
 * @file src/services/finance/pnl.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The P&L period summary (tuloslaskelma-kooste): income and expenses from
 *   booked vouchers grouped by source and counted WITHOUT VAT (the voucher's gross amount less the
 *   VAT of its breakdown), the result before taxes, the period's VAT payable,
 *   and the owner's AI spend from the LEDGER. No forecasts — only the truth of the
 *   bookings. AI cost stays in USD as its own line (LEDGER meters in USD; mixing
 *   currencies into one total would fabricate a number).
 * @usage const report = await pnlReport(storage, ownerGhii, '2026-01', '2026-08');
 * @version-history
 *   2026-12-23 — One company's report is found by its books, so a company with no organism has one too.
 *   2026-12-23 — A correction counts on the side it corrects (vouchers.ts reportSide): a reversed purchase
 *     lowers the expenses and was income before. The VAT payable of one company is that company's; it was
 *     the whole account's.
 *   v1.2.0 — 2026-12-23 — One company's result has that company's VAT; every voucher of the period is read
 *     (it stopped at 10,000); each currency has figures of its own (Jouni, 2026-12-23); the AI cost
 *     says it is the whole account's (security review portion 44: F-7a5cf4f070, F-398ba346f3).
 *   v1.1.0 — 2026-12-06 — Income and expenses are counted without VAT. They were the vouchers' gross
 *     amounts, so a paid invoice showed its VAT as income. The stored vouchers do not change: each
 *     already holds its VAT apart in its breakdown, which the VAT report reads.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 7.
 */
import type { Storage } from '../../storage/interface.js';
import type { Books, VoucherRecord, VoucherSource } from '../../models/finance-schemas.js';
import { sumsByCurrency, eachVoucher, periodDays } from './book-rows.js';
import { vatPeriodReport } from './vat-report.js';
import { reportSide } from './vouchers.js';

export interface PnlLine {
  source: VoucherSource;
  amountMinor: number;
  count: number;
}

/** The result of the vouchers of one currency. */
export interface PnlSums {
  income: PnlLine[];
  expenses: PnlLine[];
  totalIncomeMinor: number;
  totalExpenseMinor: number;
  /** Income − expenses, before taxes. */
  resultMinor: number;
  vatPayableMinor: number;
  /** Internal money movements (Stripe payout → bank etc): shown, never summed into the result. */
  transferCount: number;
  transferMinor: number;
}

/** The report's own figures are those of `currency`; `byCurrency` has one set for each currency there is. */
export interface PnlReport extends PnlSums {
  /** The only currency of the period, or EUR when there are several or none. */
  currency: string;
  from: string;
  to: string;
  /**
   * LEDGER: priced AI calls in the period. USD — its own line, never mixed into EUR. The usage records
   * name no company, so this is the whole account's cost, also when the report is about one company.
   */
  aiCostUsd: number;
  /** What `aiCostUsd` is the cost of: always the whole account. */
  aiCostScope: 'account';
  voucherCount: number;
  /** One set of figures for each currency, `currency` first. Two currencies are never added or converted. */
  byCurrency: Array<PnlSums & { currency: string }>;
}

/**
 * A voucher's amount without VAT. The voucher keeps the money that moved (gross), which a bank or a
 * Stripe payment matches; its VAT breakdown holds the VAT apart, and that VAT belongs to the VAT
 * report, not to income or expenses. A voucher with no breakdown has no VAT to take out.
 */
function netOf(v: Pick<VoucherRecord, 'amountMinor' | 'vatBreakdown'>): number {
  if (v.vatBreakdown.length === 0) return v.amountMinor;
  return v.amountMinor - v.vatBreakdown.reduce((s, e) => s + e.vatMinor, 0);
}

/** The vouchers of one currency, added up by source. */
interface Tally {
  income: Map<VoucherSource, PnlLine>;
  expenses: Map<VoucherSource, PnlLine>;
  transferCount: number;
  transferMinor: number;
}

function sumsOf(b: Tally, vatPayableMinor: number): PnlSums {
  const largestFirst = (m: Map<VoucherSource, PnlLine>): PnlLine[] => [...m.values()].sort((x, y) => y.amountMinor - x.amountMinor);
  const income = largestFirst(b.income);
  const expenses = largestFirst(b.expenses);
  const totalIncomeMinor = income.reduce((s, l) => s + l.amountMinor, 0);
  const totalExpenseMinor = expenses.reduce((s, l) => s + l.amountMinor, 0);
  return {
    income, expenses, totalIncomeMinor, totalExpenseMinor,
    resultMinor: totalIncomeMinor - totalExpenseMinor, vatPayableMinor,
    transferCount: b.transferCount, transferMinor: b.transferMinor,
  };
}

export async function pnlReport(storage: Storage, ownerGhii: string, fromMonth: string, toMonth: string, books?: Books): Promise<PnlReport> {
  const { from, to } = periodDays(fromMonth, toMonth);

  // books narrows this to ONE company's books. Absent means every book this owner has, which
  // is what a whole-account P&L was and still is.
  const tallies = sumsByCurrency<Tally>(() => ({ income: new Map(), expenses: new Map(), transferCount: 0, transferMinor: 0 }));
  let voucherCount = 0;
  for await (const v of eachVoucher(storage, { ownerGhii, books, from, to })) {
    voucherCount++;
    const b = tallies.of(v.currency);
    const counts = await reportSide(storage, v);
    if (!counts) { b.transferCount++; b.transferMinor += v.amountMinor; continue; }
    const bucket = counts.side === 'income' ? b.income : b.expenses;
    const line = bucket.get(v.source) ?? { source: v.source, amountMinor: 0, count: 0 };
    line.amountMinor += counts.sign * netOf(v);
    line.count += 1;
    bucket.set(v.source, line);
  }

  // The VAT of the same books: one company's result is not shown beside every company's VAT.
  const vat = await vatPeriodReport(storage, ownerGhii, fromMonth, toMonth, books);
  const vatOf = (currency: string): number => vat.byCurrency.find((c) => c.currency === currency)?.vatPayableMinor ?? 0;

  const usage = await storage.queryUsageDaily({ ownerGhii, from, to });
  const aiCostUsd = usage.reduce((s, u) => s + (u.costUsd || 0), 0);

  const byCurrency = tallies.all().map(([currency, b]) => ({ currency, ...sumsOf(b, vatOf(currency)) }));
  return {
    from, to, ...byCurrency[0],
    aiCostUsd: Math.round(aiCostUsd * 10000) / 10000,
    aiCostScope: 'account',
    voucherCount, byCurrency,
  };
}
