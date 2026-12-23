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
 *   v1.1.0 — 2026-12-06 — Income and expenses are counted without VAT. They were the vouchers' gross
 *     amounts, so a paid invoice showed its VAT as income. The stored vouchers do not change: each
 *     already holds its VAT apart in its breakdown, which the VAT report reads.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 7.
 */
import type { Storage } from '../../storage/interface.js';
import type { Books, VoucherRecord, VoucherSource } from '../../models/finance-schemas.js';
import { FinanceError } from './errors.js';
import { vatPeriodReport } from './vat-report.js';
import { reportSide } from './vouchers.js';

export interface PnlLine {
  source: VoucherSource;
  amountMinor: number;
  count: number;
}

export interface PnlReport {
  from: string;
  to: string;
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
  /** LEDGER: priced AI calls in the period. USD — its own line, never mixed into EUR. */
  aiCostUsd: number;
  voucherCount: number;
}

const MONTH_RE = /^\d{4}-\d{2}$/;

/**
 * A voucher's amount without VAT. The voucher keeps the money that moved (gross), which a bank or a
 * Stripe payment matches; its VAT breakdown holds the VAT apart, and that VAT belongs to the VAT
 * report, not to income or expenses. A voucher with no breakdown has no VAT to take out.
 */
function netOf(v: Pick<VoucherRecord, 'amountMinor' | 'vatBreakdown'>): number {
  if (v.vatBreakdown.length === 0) return v.amountMinor;
  return v.amountMinor - v.vatBreakdown.reduce((s, e) => s + e.vatMinor, 0);
}

function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

export async function pnlReport(storage: Storage, ownerGhii: string, fromMonth: string, toMonth: string, books?: Books): Promise<PnlReport> {
  if (!MONTH_RE.test(fromMonth) || !MONTH_RE.test(toMonth)) {
    throw new FinanceError('INVALID_PERIOD', 400, 'from and to must be months (yyyy-mm)');
  }
  if (fromMonth > toMonth) throw new FinanceError('INVALID_PERIOD', 400, 'from must not be after to');
  const from = `${fromMonth}-01`;
  const to = monthEnd(toMonth);

  // books narrows this to ONE company's books. Absent means every book this owner has, which
  // is what a whole-account P&L was and still is.
  const vouchers = await storage.listVouchers({ ownerGhii, books, from, to, limit: 10000 });
  const income = new Map<VoucherSource, PnlLine>();
  const expenses = new Map<VoucherSource, PnlLine>();
  let transferCount = 0;
  let transferMinor = 0;
  for (const v of vouchers) {
    const counts = await reportSide(storage, v);
    if (!counts) { transferCount++; transferMinor += v.amountMinor; continue; }
    const bucket = counts.side === 'income' ? income : expenses;
    const line = bucket.get(v.source) ?? { source: v.source, amountMinor: 0, count: 0 };
    line.amountMinor += counts.sign * netOf(v);
    line.count += 1;
    bucket.set(v.source, line);
  }
  const incomeLines = [...income.values()].sort((a, b) => b.amountMinor - a.amountMinor);
  const expenseLines = [...expenses.values()].sort((a, b) => b.amountMinor - a.amountMinor);
  const totalIncomeMinor = incomeLines.reduce((s, l) => s + l.amountMinor, 0);
  const totalExpenseMinor = expenseLines.reduce((s, l) => s + l.amountMinor, 0);

  const vat = await vatPeriodReport(storage, ownerGhii, fromMonth, toMonth, books);

  const usage = await storage.queryUsageDaily({ ownerGhii, from, to });
  const aiCostUsd = usage.reduce((s, u) => s + (u.costUsd || 0), 0);

  return {
    from, to,
    income: incomeLines, expenses: expenseLines,
    totalIncomeMinor, totalExpenseMinor,
    resultMinor: totalIncomeMinor - totalExpenseMinor,
    vatPayableMinor: vat.vatPayableMinor,
    transferCount, transferMinor,
    aiCostUsd: Math.round(aiCostUsd * 10000) / 10000,
    voucherCount: vouchers.length,
  };
}
