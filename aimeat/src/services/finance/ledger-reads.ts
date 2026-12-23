/**
 * @file src/services/finance/ledger-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The reads of the voucher journal as a request asks for them: one page of vouchers,
 *   one voucher, and the VAT codes valid on a date (the whole registry stays a read of the route's own). GET /v1/finance/vouchers, /vouchers/:id and
 *   /vat-codes (routes/finance-ledger.ts) and the MCP tool aimeat_finance_report (mcp/finance.ts)
 *   call these, so the paging, the filters and the absent-equals-not-yours answer exist once. The
 *   VAT report and the profit and loss summary are already service functions of their own
 *   (vat-report.ts, pnl.ts).
 * @structure listVoucherPage · readVoucher · vatCodesFor
 * @usage const { vouchers, total } = await listVoucherPage(storage, ownerGhii, req.query);
 * @version-history
 *   2026-12-23 — The voucher list of one company is found by its books, and one voucher says what reversed it.
 *   v1.0.0 — 2026-12-05 — Moved unchanged in behaviour from routes/finance-ledger.ts (NextGen 2026-12 #5).
 */
import type { Storage } from '../../storage/interface.js';
import type { VatCodeRecord, VoucherRecord, VoucherSource } from '../../models/finance-schemas.js';
import { FinanceError } from './errors.js';
import { resolveBooks } from './company-scope.js';
import { vatCodesValidOn } from './vat-codes.js';
import { reversalOf } from './vouchers.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Money sources only: a morsel is pacing, never a booking, so 'morsel' is not a source. */
const SOURCES = ['stripe', 'checkout', 'invoice', 'receipt', 'manual'];

const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const whole = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : parseInt(typeof v === 'string' ? v : '', 10);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};

/**
 * One page of the vouchers of `ownerGhii` (the books being read). `query` is the route's query
 * string or the tool's input: page, per_page, company, fiscal_year_id, source, direction, from, to.
 */
export async function listVoucherPage(storage: Storage, ownerGhii: string, query: Record<string, unknown>): Promise<{
  vouchers: VoucherRecord[]; total: number; page: number; per_page: number;
}> {
  const page = Math.max(1, whole(query.page, 1));
  const perPage = Math.min(200, Math.max(1, whole(query.per_page, 50)));
  const q = {
    ownerGhii,
    books: await resolveBooks(storage, ownerGhii, query.company),
    fiscalYearId: text(query.fiscal_year_id),
    source: SOURCES.includes(query.source as string) ? query.source as VoucherSource : undefined,
    direction: (['income', 'expense', 'transfer'] as const).find((d) => d === query.direction),
    from: text(query.from),
    to: text(query.to),
  };
  const [vouchers, total] = await Promise.all([
    storage.listVouchers({ ...q, limit: perPage, offset: (page - 1) * perPage }),
    storage.countVouchers(q),
  ]);
  return { vouchers, total, page, per_page: perPage };
}

/** One voucher of `ownerGhii` and what reversed it, when something did; absent and not-yours answer the same (404). */
export async function readVoucher(storage: Storage, ownerGhii: string, id: string): Promise<{ voucher: VoucherRecord; reversed_by?: Pick<VoucherRecord, 'id' | 'voucherNumber' | 'date'> }> {
  const voucher = await storage.getVoucher(id);
  if (!voucher || voucher.ownerGhii !== ownerGhii) throw new FinanceError('NOT_FOUND', 404, 'Voucher not found');
  const by = await reversalOf(storage, ownerGhii, voucher);
  return { voucher, ...(by ? { reversed_by: { id: by.id, voucherNumber: by.voucherNumber, date: by.date } } : {}) };
}

/** The VAT codes valid on `date` (today when absent or malformed). The whole registry (`?all=true`) is read by the route alone. */
export async function vatCodesFor(storage: Storage, onDate: unknown): Promise<{ vat_codes: VatCodeRecord[]; date: string }> {
  const date = typeof onDate === 'string' && DATE_RE.test(onDate) ? onDate : new Date().toISOString().slice(0, 10);
  return { vat_codes: await vatCodesValidOn(storage, date), date };
}
