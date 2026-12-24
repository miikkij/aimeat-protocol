/**
 * @file src/services/finance/business-day.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calendar day of an invoice, a voucher or a quote: the day it is where the owner is,
 *   by the time zone of their profile, and the UTC day when the profile names none. An invoice sent at
 *   01:00 on 1 January in Finland is an invoice of 1 January, in the new fiscal year and VAT period; the
 *   UTC day would put it in the year before.
 *
 *   A company has no time zone of its own on this node, so the person's is the one there is.
 * @structure isRealDay · addDays · utcToday · businessDay
 * @usage const day = await businessDay(storage, ownerGhii); // or businessDay(storage, ownerGhii, inv.paidAt)
 * @version-history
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

/** The day an instant (default now) falls on where the owner is. */
export async function businessDay(storage: Storage, ownerGhii: string, instant?: string): Promise<string> {
  const at = instant ? new Date(instant) : new Date();
  const zone = (await displayPrefsFor(storage, ownerGhii)).timezone;
  return zone ? dayInZone(at, zone) : at.toISOString().slice(0, 10);
}
