/**
 * @file src/services/finance/fiscal-years.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fiscal years of a set of books: the year a booking date falls in, made when none holds
 *   the date, a year the person makes, and the lock. The invoice service, voucher booking and the
 *   fiscal-year route all go through this file.
 *
 *   ONE DAY BELONGS TO ONE YEAR. A year is made inside a transaction that first takes the row of the
 *   books' own counter, so two first bookings at the same moment make one year and the second reads it.
 *   A year made by itself is twelve months (Finnish Accounting Act, kirjanpitolaki 1336/1997, 1:4 §),
 *   continues from the day after the books' year before it, and is cut to the days no year holds yet.
 *   Books with no year get the calendar year.
 *
 *   A company's own year comes before the one its organism had when the organism's books were shared
 *   (company-scope.ts, inBooks). A LOCKED YEAR WINS where old data holds two years of the same kind for
 *   one day: a booking into it is refused.
 * @structure yearIn(years, books, isoDate) · fiscalYearId(ownerGhii, books, start, end) · fiscalYearForDate ·
 *   createFiscalYear · setFiscalYearLock
 * @usage const year = await fiscalYearForDate(storage, ownerGhii, '2026-11-13', { companyId, organismId });
 * @version-history
 *   v1.1.0 — 2026-12-23 — Real days only, one year for one day, one year from two first bookings; the
 *     route's own create and lock moved here (security review portion 44: F-b460e58002, F-12ea7b0667).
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
import { addDays, isRealDay } from './business-day.js';
import { inBooks } from './company-scope.js';
import { FinanceError } from './errors.js';

type Span = Pick<FiscalYearRecord, 'startDate' | 'endDate'>;

/**
 * The years of ONE set of books, oldest first. A second company's booking must never find the first
 * company's year for the same dates and inherit its lock. Rows from before companies had books of their
 * own name the organism alone, and inBooks finds them.
 */
function yearsOf(years: FiscalYearRecord[], books: Books): FiscalYearRecord[] {
  return years.filter((y) => inBooks(y, books))
    .sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0));
}

/**
 * The year of these books that holds the day: a company's own year before its organism's shared one,
 * then a locked one before an open one, then the one that started last.
 */
export function yearIn(years: FiscalYearRecord[], books: Books, isoDate: string): FiscalYearRecord | undefined {
  const hits = yearsOf(years, books).filter((y) => y.startDate <= isoDate && isoDate <= y.endDate);
  const own = hits.filter((y) => y.companyId);
  const from = own.length > 0 ? own : hits;
  return from.find((y) => y.locked) ?? from[from.length - 1];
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

/** The same day `years` later (29 February becomes 1 March). */
function addYears(isoDate: string, years: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
}

/**
 * The last day a stored year holds and the first one. A year from before 2026-12-23 can carry a day that
 * is not in the calendar (2026-06-31, 2026-12-99): its last day is then the last real one not after it,
 * and its first day the first real one not before it, which is how yearIn compares them.
 */
function lastDay(stored: string): string {
  // The annotation keeps the check from narrowing `stored` away: it is a string either way.
  const real: boolean = isRealDay(stored);
  if (real) return stored;
  const [year, month, day] = stored.split('-').map(Number);
  if (month > 12) return `${stored.slice(0, 4)}-12-31`;
  // Day 0 of a month is the last day of the month before it.
  return new Date(Date.UTC(year, day === 0 || month === 0 ? Math.max(0, month - 1) : month, 0)).toISOString().slice(0, 10);
}
const firstDay = (stored: string): string => (isRealDay(stored) ? stored : addDays(lastDay(stored), 1));

/** The twelve months that hold the day in the rhythm of these books, cut to the days no year holds. */
function freeSpan(years: Span[], isoDate: string): Span {
  const before = years.filter((y) => y.endDate < isoDate).map((y) => lastDay(y.endDate)).sort().at(-1);
  const after = years.filter((y) => y.startDate > isoDate).map((y) => firstDay(y.startDate)).sort()[0];
  let startDate = `${isoDate.slice(0, 4)}-01-01`;
  if (before) {
    startDate = addDays(before, 1);
    while (addYears(startDate, 1) <= isoDate) startDate = addYears(startDate, 1);
  } else if (after) {
    startDate = addYears(after, -1);
    while (startDate > isoDate) startDate = addYears(startDate, -1);
  }
  const endDate = addDays(addYears(startDate, 1), -1);
  return { startDate, endDate: after && after <= endDate ? addDays(after, -1) : endDate };
}

/** "2026" for a calendar year, "2026/27" for one across two years, else its days. */
function labelOf({ startDate, endDate }: Span): string {
  const [from, to] = [startDate.slice(0, 4), endDate.slice(0, 4)];
  if (startDate === `${from}-01-01` && endDate === `${from}-12-31`) return from;
  return from === to ? `${startDate} – ${endDate}` : `${from}/${to.slice(2)}`;
}

/** Run `fn` with these books' years held: another booking or a new year of the same books waits for it. */
async function withYearsHeld<T>(storage: Storage, ownerGhii: string, books: Books, fn: () => Promise<T>): Promise<T> {
  return storage.transaction(async () => {
    await storage.nextFinanceCounter(ownerGhii, `fiscal-years:${books.companyId ?? books.organismId ?? 'own'}`);
    return fn();
  });
}

async function storeYear(storage: Storage, ownerGhii: string, books: Books, label: string, span: Span): Promise<FiscalYearRecord> {
  const now = new Date().toISOString();
  const record: FiscalYearRecord = {
    id: fiscalYearId(ownerGhii, books, span.startDate, span.endDate),
    ownerGhii, organismId: books.organismId, companyId: books.companyId, label, startDate: span.startDate, endDate: span.endDate,
    locked: false, lockedAt: null, createdAt: now, updatedAt: now,
  };
  if (await storage.createFiscalYear(record)) return record;
  // Another booking created it between the read and the write.
  return (await storage.getFiscalYear(record.id)) ?? record;
}

/**
 * The fiscal year that holds the date, made when none does (removing setup friction: the first booking
 * needs no year). A LOCKED year is returned as it is; the caller decides whether the operation is one a
 * locked year must reject. Refuses a date that is no real day.
 */
export async function fiscalYearForDate(storage: Storage, ownerGhii: string, isoDate: string, books: Books): Promise<FiscalYearRecord> {
  if (!isRealDay(isoDate)) throw new FinanceError('INVALID_DATE', 400, `${isoDate} is not a day in the calendar (yyyy-mm-dd).`);
  const hit = yearIn(await storage.listFiscalYears(ownerGhii), books, isoDate);
  if (hit) return hit;
  return withYearsHeld(storage, ownerGhii, books, async () => {
    // Read again: another booking may have made the year while this one waited.
    const years = await storage.listFiscalYears(ownerGhii);
    const made = yearIn(years, books, isoDate);
    if (made) return made;
    const span = freeSpan(yearsOf(years, books), isoDate);
    return storeYear(storage, ownerGhii, books, labelOf(span), span);
  });
}

/**
 * A year the person makes. Its days are real, and no other year of the same books holds one of them; a
 * second company of the owner has its own years for the same days.
 */
export async function createFiscalYear(
  storage: Storage, ownerGhii: string, books: Books, y: { label: string; startDate: string; endDate: string },
): Promise<FiscalYearRecord> {
  for (const [name, day] of [['start_date', y.startDate], ['end_date', y.endDate]] as const) {
    if (!isRealDay(day)) throw new FinanceError('INVALID_FISCAL_YEAR', 400, `${name} ${day} is not a day in the calendar (yyyy-mm-dd).`);
  }
  if (y.startDate >= y.endDate) throw new FinanceError('INVALID_FISCAL_YEAR', 400, 'start_date must be before end_date');
  return withYearsHeld(storage, ownerGhii, books, async () => {
    const overlap = yearsOf(await storage.listFiscalYears(ownerGhii), books).find((e) => e.startDate <= y.endDate && y.startDate <= e.endDate);
    if (overlap) {
      throw new FinanceError('FISCAL_YEAR_OVERLAP', 409,
        `These dates overlap ${overlap.label}, which already runs from ${overlap.startDate} to ${overlap.endDate}. Choose dates outside it.`);
    }
    return storeYear(storage, ownerGhii, books, y.label, y);
  });
}

/** Lock a year or open it again. Both are the owner's in person: the route asks the owner role. */
export async function setFiscalYearLock(storage: Storage, ownerGhii: string, id: string, locked: boolean): Promise<FiscalYearRecord> {
  const year = await storage.getFiscalYear(id);
  if (!year || year.ownerGhii !== ownerGhii) throw new FinanceError('NOT_FOUND', 404, 'Fiscal year not found');
  const lockedAt = locked ? new Date().toISOString() : null;
  await storage.setFiscalYearLocked(year.id, locked, lockedAt);
  return { ...year, locked, lockedAt };
}
