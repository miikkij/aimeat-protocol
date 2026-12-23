/**
 * @file src/services/finance/fiscal-years.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fiscal year a booking date falls in, created as a calendar year when none exists.
 *   Both the invoice service and voucher booking resolve it.
 * @structure yearIn(years, books, isoDate) · fiscalYearId(ownerGhii, books, start, end) · fiscalYearForDate(storage, ownerGhii, isoDate, books)
 * @usage const year = await fiscalYearForDate(storage, ownerGhii, '2026-11-13', { companyId, organismId });
 * @version-history
 *   2026-12-23 — The year is found by the books (company, organism or the person's own), not by the organism
 *     alone (wish-kuitin-kirjaus-chatista-ja-maventan-oikea-tili). Its id is computed from the books and
 *     the dates, so first bookings made at the same moment share one year and one number series.
 *   v1.0.0 — 2026-11-13 — Moved unchanged from invoice-service.ts (its v1.1.0 of 2026-08-23 holds the
 *     history), so vouchers.ts no longer imports invoice-service.ts, which imports vouchers.ts
 *     (structure programme 2026-11, unit 4).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { Books, FiscalYearRecord } from '../../models/finance-schemas.js';
import { inBooks } from './company-scope.js';

/** The year of these books that holds the date. A company's own year wins over its organism's shared one. */
export function yearIn(years: FiscalYearRecord[], books: Books, isoDate: string): FiscalYearRecord | undefined {
  const hits = years.filter((y) => inBooks(y, books) && y.startDate <= isoDate && isoDate <= y.endDate);
  return hits.find((y) => y.companyId) ?? hits[0];
}

/**
 * The id of the year with these dates in these books. The same books and dates always give the same id, so
 * of two requests that create the year at once the primary key lets one in, and both use that year. With a
 * random id each made its own: receipts got the same voucher number, and closing one year left the others open.
 */
export function fiscalYearId(ownerGhii: string, books: Books, startDate: string, endDate: string): string {
  const whose = books.companyId ? `company:${books.companyId}` : books.organismId ? `organism:${books.organismId}` : 'own';
  const h = createHash('sha256').update(JSON.stringify(['fiscal-year', ownerGhii, whose, startDate, endDate])).digest('hex');
  // The shape of a version 8 UUID (RFC 9562: a value computed by the application).
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Finds the fiscal year containing the date, auto-creating a calendar year when none
 * exists (removing setup friction — the accountant can adjust boundaries later, before
 * anything is locked). A LOCKED year is returned as-is; the caller decides whether the
 * operation is one a locked year must reject.
 */
export async function fiscalYearForDate(storage: Storage, ownerGhii: string, isoDate: string, books: Books): Promise<FiscalYearRecord> {
  const years = await storage.listFiscalYears(ownerGhii);
  // A FISCAL YEAR BELONGS TO ONE SET OF BOOKS. This function has taken organismId since the day it
  // was written and used it only when CREATING a year; the lookup matched on dates alone. So a
  // second company's booking found the FIRST company's year for the same dates and inherited its
  // lock: close one company's books and the other company could no longer invoice, with an error
  // naming a year that is not theirs. Nobody met it because organismId was null on every company
  // until the company brain started writing it.
  //
  // An owner with no company has one set of books, and sees no change at all.
  const hit = yearIn(years, books, isoDate);
  if (hit) return hit;
  const now = new Date().toISOString();
  const year = isoDate.slice(0, 4);
  const startDate = `${year}-01-01`, endDate = `${year}-12-31`;
  const record: FiscalYearRecord = {
    id: fiscalYearId(ownerGhii, books, startDate, endDate),
    ownerGhii, organismId: books.organismId, companyId: books.companyId, label: year, startDate, endDate,
    locked: false, lockedAt: null, createdAt: now, updatedAt: now,
  };
  if (await storage.createFiscalYear(record)) return record;
  // Another booking created it between the read and the write.
  return (await storage.getFiscalYear(record.id)) ?? record;
}
