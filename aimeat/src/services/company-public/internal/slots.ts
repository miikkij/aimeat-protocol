/**
 * @file src/services/company-public/internal/slots.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The free times of a bookable service, computed from the company's opening hours and
 *   the times already booked, with the node's calendar library (services/calendar/calendar-lib.ts, the code the
 *   browser library aimeat-calendar runs). Nothing here reads storage: the caller hands in the facts,
 *   the booking limits and the busy intervals, so a unit test states every case.
 *
 *   HOW A TIME IS OFFERED. Each opening window of each day in the company's time zone is cut by the
 *   busy intervals (freeSlots), and inside each free stretch a start is offered every
 *   `slot_step_minutes` counted from the window's opening time, as long as the service's duration
 *   fits. A start must be at least `min_notice_minutes` after now and at most `max_days_ahead` days
 *   after now. A booking is taken only on a start this function offers, so a request and the list a
 *   caller was shown always agree.
 * @structure Slot · BusyInterval · SlotRules · MAX_SLOT_DAYS · MAX_SLOTS · addDays · localDateOf ·
 *   parseStart · freeStarts · slotRefusal
 * @usage const { slots } = await freeStarts({ facts, rules, durationMinutes, fromDate, toDate, busy, now });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { calendarLib, type CalendarLib } from '../../calendar/calendar-lib.js';
import { logger } from '../../../utils/logger.js';
import { WEEKDAYS, type CompanyFacts, type Weekday } from '../facts.js';

/** A time already taken, as two instants (ISO 8601 with Z). */
export interface BusyInterval { start: string; end: string }

export interface SlotRules { min_notice_minutes: number; max_days_ahead: number; slot_step_minutes: number }

/** One offered start: the instant, and the wall time in the company's time zone. */
export interface Slot { start: string; end: string; local_start: string; local_end: string }

/** The most days one slot question spans. */
export const MAX_SLOT_DAYS = 31;
/** The most slots one answer carries; `more_from` names the day to ask on from. */
export const MAX_SLOTS = 500;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MINUTE = 60_000;

export const isDate = (v: unknown): v is string => typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/** The calendar date `days` after `date` (YYYY-MM-DD), by the calendar and no clock. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const weekdayOf = (date: string): Weekday => WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7];

/** The calendar date of an instant in a time zone. */
export function localDateOf(calendar: CalendarLib, instant: string, timeZone: string): string {
  return calendar.fromInstant(instant, timeZone).slice(0, 10);
}

/** A wall time as an instant, or null where the zone has no such time (the hour a clock change skips). */
function instantOf(calendar: CalendarLib, local: string, timeZone: string): string | null {
  try {
    return calendar.toInstant(local, timeZone);
  } catch (err) {
    // The library's refusal is the answer "this wall time does not exist in the zone": the caller leaves that window out.
    logger.debug('company slots: a wall time the zone does not have', { local, timeZone, error: String(err) });
    return null;
  }
}

/**
 * A requested start as an instant. A value with a zone (`Z` or an offset) is read as it is; one
 * without is a wall time in the company's time zone. Null for anything else.
 */
export function parseStart(calendar: CalendarLib, raw: unknown, timeZone: string): string | null {
  if (typeof raw !== 'string' || raw.length > 40) return null;
  const v = raw.trim();
  if (/(Z|[+-]\d{2}:\d{2})$/.test(v)) {
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?$/.exec(v);
  if (!m) return null;
  const instant = instantOf(calendar, `${m[1]}T${m[2]}${m[3] ?? ':00'}`, timeZone);
  return instant ? new Date(Date.parse(instant)).toISOString() : null;
}

/** The opening windows of one date, as instants. A closed date and a day with no hours give none. */
function windowsOf(calendar: CalendarLib, facts: CompanyFacts, date: string): Array<{ start: string; end: string }> {
  if (facts.closed_dates?.includes(date)) return [];
  const out: Array<{ start: string; end: string }> = [];
  for (const w of facts.opening_hours[weekdayOf(date)] ?? []) {
    const start = instantOf(calendar, `${date}T${w.from}:00`, facts.time_zone);
    const end = w.to === '24:00'
      ? instantOf(calendar, `${addDays(date, 1)}T00:00:00`, facts.time_zone)
      : instantOf(calendar, `${date}T${w.to}:00`, facts.time_zone);
    if (start && end && Date.parse(end) > Date.parse(start)) out.push({ start, end });
  }
  return out;
}

export interface FreeStartsInput {
  facts: CompanyFacts;
  rules: SlotRules;
  durationMinutes: number;
  /** First and last calendar date asked, in the company's time zone, inclusive. */
  fromDate: string;
  toDate: string;
  busy: BusyInterval[];
  now: Date;
  /** Stop after this many slots (default MAX_SLOTS). */
  limit?: number;
}

export interface FreeStartsResult {
  slots: Slot[];
  /** Set when the answer stopped at the limit: the date to ask on from. */
  more_from?: string;
}

/** Every start that can be booked between two dates. */
export async function freeStarts(input: FreeStartsInput): Promise<FreeStartsResult> {
  const calendar = await calendarLib();
  const { facts, rules, durationMinutes, busy } = input;
  const limit = input.limit ?? MAX_SLOTS;
  const nowMs = input.now.getTime();
  const earliest = nowMs + rules.min_notice_minutes * MINUTE;
  const latest = nowMs + rules.max_days_ahead * 24 * 60 * MINUTE;
  const step = rules.slot_step_minutes * MINUTE;
  const need = durationMinutes * MINUTE;
  const slots: Slot[] = [];
  const iso = (ms: number): string => new Date(ms).toISOString();
  const wall = (ms: number): string => calendar.fromInstant(iso(ms), facts.time_zone).slice(0, 16);

  for (let date = input.fromDate; date <= input.toDate; date = addDays(date, 1)) {
    for (const w of windowsOf(calendar, facts, date)) {
      const opens = Date.parse(w.start);
      const from = Math.max(opens, earliest);
      const to = Math.min(Date.parse(w.end), latest + need);
      if (to - from < need) continue;
      const free = calendar.freeSlots(busy, { from: iso(from), to: iso(to), minMinutes: durationMinutes, windows: [w] }) as Array<{ start: string; end: string }>;
      for (const stretch of free) {
        const a = Date.parse(stretch.start), b = Date.parse(stretch.end);
        for (let s = opens + Math.ceil((a - opens) / step) * step; s + need <= b && s <= latest; s += step) {
          if (slots.length >= limit) return { slots, more_from: date };
          slots.push({ start: iso(s), end: iso(s + need), local_start: wall(s), local_end: wall(s + need) });
        }
      }
    }
  }
  return { slots };
}

export type SlotRefusalCode = 'TOO_SOON' | 'TOO_FAR_AHEAD' | 'OUTSIDE_OPENING_HOURS' | 'SLOT_TAKEN';

/**
 * Why `start` cannot be booked, or null when it can. Asked with the same facts, rules and busy
 * intervals as the slot list, so a start the list offered is the only kind that passes.
 */
export async function slotRefusal(input: Omit<FreeStartsInput, 'fromDate' | 'toDate' | 'limit'> & { start: string }): Promise<SlotRefusalCode | null> {
  const calendar = await calendarLib();
  const startMs = Date.parse(input.start);
  const nowMs = input.now.getTime();
  if (startMs < nowMs + input.rules.min_notice_minutes * MINUTE) return 'TOO_SOON';
  if (startMs > nowMs + input.rules.max_days_ahead * 24 * 60 * MINUTE) return 'TOO_FAR_AHEAD';
  // A window opens and closes on one calendar date, so the start's own date holds every window it can be in.
  const date = localDateOf(calendar, input.start, input.facts.time_zone);
  const range = { fromDate: date, toDate: date, limit: 10_000 };
  const offered = (busy: BusyInterval[]): Promise<boolean> =>
    freeStarts({ ...input, ...range, busy }).then(r => r.slots.some(s => Date.parse(s.start) === startMs));
  if (!(await offered([]))) return 'OUTSIDE_OPENING_HOURS';
  return (await offered(input.busy)) ? null : 'SLOT_TAKEN';
}
