/**
 * @file src/services/finance/business-day.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calendar day of an invoice, a voucher or a quote: the day it is where the business is.
 *   An invoice sent at 01:00 on 1 January in Finland is an invoice of 1 January, in the new fiscal year
 *   and VAT period; the UTC day would put it in the year before.
 *
 *   THE CLOCK, in this order: the time zone the owner has set in their profile, whatever it is, UTC
 *   included; Finnish time when none is set and the seller's country is Finland; UTC. A company has no
 *   time zone of its own on this node. An entry that names no seller (a sale through the checkout, a
 *   payout) is dated on Finnish time when the owner has companies and every one of them is in Finland.
 *   A seller with no country is dated in UTC.
 *
 *   Every date of a document, a voucher or a fiscal year is asked here. A date that is stored stays.
 * @structure isRealDay · addDays · utcToday · DayOf · businessDay · dayReader
 * @usage const day = await businessDay(storage, ownerGhii, { seller: inv.seller, instant: inv.paidAt });
 * @version-history
 *   v1.1.0 — 2026-12-24 — A seller in Finland whose owner has set no time zone is dated on Finnish time
 *     (Jouni, 2026-12-24); dayReader for an export of many rows.
 *   v1.0.0 — 2026-12-23 — Initial; addDays moved here from invoice-service.ts (security review portion 44,
 *     F-0d5144f239, F-b460e58002).
 */
import type { Storage } from '../../storage/interface.js';
import { dayInZone, displayPrefsFor } from '../display-prefs.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Whether the text is a day that exists: yyyy-mm-dd, and not 2026-02-30 or 2026-12-99. */
export function isRealDay(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY_RE.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Today in UTC. */
export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** The country of the document's seller block, or of the company whose entry it is. */
interface InCountry { country?: string | null }

/** What is dated: an instant (default now), and the seller when the entry has one. */
export interface DayOf { instant?: string; seller?: InCountry | null }

const inFinland = (s: InCountry): boolean => s.country?.trim().toUpperCase() === 'FI';
const dayAt = (instant: string | undefined, zone: string | null): string => {
  const at = instant ? new Date(instant) : new Date();
  return zone ? dayInZone(at, zone) : at.toISOString().slice(0, 10);
};
const zoneIn = (finland: boolean): string | null => (finland ? 'Europe/Helsinki' : null);

/** The day an instant falls on where the business is: the owner's own time zone, else the seller's country. */
export async function businessDay(storage: Storage, ownerGhii: string, of: DayOf = {}): Promise<string> {
  const own = (await displayPrefsFor(storage, ownerGhii)).timezone;
  if (own) return dayAt(of.instant, own);
  if (of.seller) return dayAt(of.instant, zoneIn(inFinland(of.seller)));
  const companies = await storage.listCompanies({ ownerGhii, limit: 200 });
  return dayAt(of.instant, zoneIn(companies.length > 0 && companies.every(inFinland)));
}

/** businessDay() for many documents of one owner: the owner's time zone is read once. */
export async function dayReader(storage: Storage, ownerGhii: string): Promise<(seller: InCountry, instant: string) => string> {
  const own = (await displayPrefsFor(storage, ownerGhii)).timezone;
  return (seller, instant) => dayAt(instant, own ?? zoneIn(inFinland(seller)));
}
