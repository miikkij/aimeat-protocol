/**
 * @file src/services/finance/vat-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description VAT period summary (ALV-kausikooste) computed from booked vouchers —
 *   the basis for the owner's OmaVero self-assessment. Nothing is filed anywhere from
 *   here in v1; this is only the truth of the bookings, grouped by VAT code.
 *   A credit note lowers the sales and a reversal lowers what it reverses (vouchers.ts reportSide).
 * @usage const report = await vatPeriodReport(storage, ownerGhii, '2026-01', '2026-03');
 * @version-history
 *   2026-12-23 — One company's report is found by its books, so a company with no organism has one too.
 *   2026-12-23 — A correction counts on the side it corrects. A reversed purchase was added to the sales VAT
 *     and a credit note to the purchase VAT: the VAT payable was right, and both sides were too large.
 *   v1.1.0 — 2026-12-23 — Every voucher of the period is read (it stopped at 10,000), and each currency
 *     has figures of its own (security review portion 44, F-398ba346f3).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import type { Storage } from '../../storage/interface.js';
import type { Books } from '../../models/finance-schemas.js';
import { sumsByCurrency, eachVoucher, periodDays } from './book-rows.js';
import { ensureVatCodesSeeded } from './vat-codes.js';
import { reportSide } from './vouchers.js';

export interface VatReportRow {
  vatCodeId: string;
  vatRateBp: number;
  label: { en: string; fi: string } | null;
  /** Sales side (income vouchers, less credit notes and reversed sales): net and VAT collected. */
  salesNetMinor: number;
  salesVatMinor: number;
  /** Purchase side (expense vouchers with a VAT breakdown, less reversed ones): net and deductible VAT. */
  purchasesNetMinor: number;
  purchasesVatMinor: number;
}

/** The VAT of the vouchers of one currency, by code. */
export interface VatSums {
  rows: VatReportRow[];
  totalSalesVatMinor: number;
  totalPurchasesVatMinor: number;
  /** VAT payable for the period: sales VAT − deductible purchase VAT. */
  vatPayableMinor: number;
}

/** The report's own figures are those of `currency`; `byCurrency` has one set for each currency there is. */
export interface VatPeriodReport extends VatSums {
  /** The only currency of the period, or EUR when there are several or none. */
  currency: string;
  from: string;
  to: string;
  voucherCount: number;
  /** Vouchers with no VAT breakdown — listed so the accountant sees what is unclassified. */
  unclassifiedVouchers: number;
  /** One set of figures for each currency, `currency` first. Two currencies are never added or converted. */
  byCurrency: Array<VatSums & { currency: string }>;
}

function sumsOf(rows: Map<string, VatReportRow>): VatSums {
  const sorted = [...rows.values()].sort((a, b) => b.vatRateBp - a.vatRateBp);
  const totalSalesVatMinor = sorted.reduce((s, r) => s + r.salesVatMinor, 0);
  const totalPurchasesVatMinor = sorted.reduce((s, r) => s + r.purchasesVatMinor, 0);
  return { rows: sorted, totalSalesVatMinor, totalPurchasesVatMinor, vatPayableMinor: totalSalesVatMinor - totalPurchasesVatMinor };
}

/** Period summary; from/to are months (yyyy-mm), inclusive. */
export async function vatPeriodReport(storage: Storage, ownerGhii: string, fromMonth: string, toMonth: string, books?: Books): Promise<VatPeriodReport> {
  const { from, to } = periodDays(fromMonth, toMonth);
  await ensureVatCodesSeeded(storage);
  const codes = new Map((await storage.listVatCodes()).map((c) => [c.id, c]));

  const sums = sumsByCurrency(() => new Map<string, VatReportRow>());
  let voucherCount = 0;
  let unclassified = 0;
  for await (const v of eachVoucher(storage, { ownerGhii, books, from, to })) {
    voucherCount++;
    const counts = await reportSide(storage, v);
    if (!counts) continue;   // internal money movement — no VAT effect
    const rows = sums.of(v.currency);
    if (v.vatBreakdown.length === 0) { unclassified++; continue; }
    for (const entry of v.vatBreakdown) {
      const key = `${entry.vatCodeId}:${entry.vatRateBp}`;
      const row = rows.get(key) ?? {
        vatCodeId: entry.vatCodeId, vatRateBp: entry.vatRateBp,
        label: codes.get(entry.vatCodeId)?.label ?? null,
        salesNetMinor: 0, salesVatMinor: 0, purchasesNetMinor: 0, purchasesVatMinor: 0,
      };
      if (counts.side === 'income') {
        row.salesNetMinor += counts.sign * entry.netMinor;
        row.salesVatMinor += counts.sign * entry.vatMinor;
      } else {
        row.purchasesNetMinor += counts.sign * entry.netMinor;
        row.purchasesVatMinor += counts.sign * entry.vatMinor;
      }
      rows.set(key, row);
    }
  }
  const byCurrency = sums.all().map(([currency, rows]) => ({ currency, ...sumsOf(rows) }));
  return { from, to, ...byCurrency[0], voucherCount, unclassifiedVouchers: unclassified, byCurrency };
}
