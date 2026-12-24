/**
 * @file src/services/finance/book-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a report or an export of the books reads: every voucher or invoice of a period, a page
 *   at a time, and sums kept apart by currency.
 *
 *   EVERY ROW. A period is read to its end. A page starts after the last row of the page before, so a row
 *   booked while the read runs moves nothing, and only one page is in memory.
 *
 *   ONE SUM HOLDS ONE CURRENCY (Jouni, 2026-12-23). A report with several currencies has one set of figures
 *   for each and never adds two together. Nothing is converted: the rate would be a number the books do
 *   not hold.
 * @structure periodDays · eachVoucher · eachInvoice · sumsByCurrency
 * @usage for await (const v of eachVoucher(storage, { ownerGhii, from, to })) add(sums.of(v.currency), v);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44: F-cbf6ddec86, F-398ba346f3, and C6 of
 *     portion 43's coherence review).
 */
import type { Storage } from '../../storage/interface.js';
import type { InvoiceQuery, InvoiceRecord, VoucherQuery, VoucherRecord } from '../../models/finance-schemas.js';
import { FinanceError } from './errors.js';

/** The currency of a report's own figures when it has several. */
const BOOKS_CURRENCY = 'EUR';

/** Rows in one read. */
const PAGE = 500;

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The first and the last day of a period of whole months (yyyy-mm, both ends included). */
export function periodDays(fromMonth: string, toMonth: string): { from: string; to: string } {
  if (!MONTH_RE.test(fromMonth) || !MONTH_RE.test(toMonth)) {
    throw new FinanceError('INVALID_PERIOD', 400, 'from and to must be months (yyyy-mm)');
  }
  if (fromMonth > toMonth) throw new FinanceError('INVALID_PERIOD', 400, 'from must not be after to');
  const [y, m] = toMonth.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${fromMonth}-01`, to: `${toMonth}-${String(last).padStart(2, '0')}` };
}

/** Every voucher of the query, the lowest number first. */
export async function* eachVoucher(storage: Storage, query: Omit<VoucherQuery, 'limit' | 'offset' | 'after' | 'ascending'>): AsyncGenerator<VoucherRecord> {
  let after: VoucherQuery['after'];
  for (;;) {
    const rows = await storage.listVouchers({ ...query, ascending: true, after, limit: PAGE });
    yield* rows;
    const last = rows.at(-1);
    if (!last || rows.length < PAGE) return;
    after = { voucherNumber: last.voucherNumber, id: last.id };
  }
}

/** Every invoice of the query, newest first. */
export async function* eachInvoice(storage: Storage, query: Omit<InvoiceQuery, 'limit' | 'offset' | 'after'>): AsyncGenerator<InvoiceRecord> {
  let after: InvoiceQuery['after'];
  for (;;) {
    const rows = await storage.listInvoices({ ...query, after, limit: PAGE });
    yield* rows;
    const last = rows.at(-1);
    if (!last || rows.length < PAGE) return;
    after = { createdAt: last.createdAt, id: last.id };
  }
}

/** The sums of a report, one set for each currency that occurs. */
export interface CurrencySums<T> {
  /** The set of one currency, made when it occurs for the first time. */
  of(currency: string): T;
  /** The currency of the report's own figures. */
  main(): string;
  /** Every currency that occurs, the main one first and the others in alphabetical order. */
  all(): Array<[string, T]>;
}

/**
 * Keep sums apart by currency. The report's own figures are the only currency there is, so a report with
 * one currency reads as it always did; with several, or with none, they are euros.
 */
export function sumsByCurrency<T>(empty: () => T): CurrencySums<T> {
  const sums = new Map<string, T>();
  const of = (currency: string): T => {
    const key = (currency || BOOKS_CURRENCY).toUpperCase();
    let s = sums.get(key);
    if (!s) { s = empty(); sums.set(key, s); }
    return s;
  };
  const main = (): string => (sums.size === 1 ? [...sums.keys()][0] : BOOKS_CURRENCY);
  return {
    of, main,
    all() {
      const first = main();
      const others = [...sums.keys()].filter((c) => c !== first).sort();
      return [first, ...others].map((c) => [c, of(c)]);
    },
  };
}
