/**
 * @file src/services/connections/internal/calendar-event.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One calendar event as a caller describes it, checked and brought to one form that both
 *   calendar write providers build their request from (providers-calendar.ts): a title, a start, an
 *   end, a place, a note, and the calendar it goes into.
 *
 *   WHAT A CALLER MAY SAY. `title` (required), `start` and `end`, `place`, `note`, `calendar` and
 *   `time_zone`. Nothing else reaches the provider: no attendee (an attendee makes the provider send
 *   an invitation in the person's name), no recurrence, no visibility, no sharing.
 *
 *   TIMES. A time with its offset (2026-12-10T10:00:00+02:00, or Z) is an instant. A time without an
 *   offset needs `time_zone` (an IANA name such as Europe/Helsinki) and is that zone's wall clock. A
 *   bare date (2026-12-24) is an all-day event, and `end` is then its last day. Every timed event
 *   leaves here as a UTC instant, so no provider has to know a zone name the other does not.
 *
 *   THE HISTORY LABEL. `eventLabel` writes the event as one line the connection's history keeps
 *   (PublishAttempt.storageKey), and `parseEventLabel` reads it back for the history answer. The two
 *   are here together so the format has one home.
 * @structure CalendarEvent · readEvent · eventLabel · parseEventLabel · zonedToInstant · nextDay
 * @usage const event = readEvent(params, GOOGLE_CALENDAR_ID);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, connections to the entrepreneur's own programs).
 */
import { isValidTimeZone } from '../../display-prefs.js';

/** One event, checked. A timed event's start and end are UTC instants; an all-day event's are dates. */
export interface CalendarEvent {
  title: string;
  allDay: boolean;
  /** Timed: `2026-12-10T08:00:00Z`. All day: `2026-12-24`. */
  start: string;
  /** Timed: the instant it ends. All day: its LAST day, the start for a one-day event. */
  end: string;
  /** The zone the times were said in, when the caller named one; null otherwise. */
  timeZone: string | null;
  place: string;
  note: string;
  /** The calendar's id at the provider, or null for the account's main calendar. */
  calendar: string | null;
}

const MAX_TITLE = 200;
const MAX_PLACE = 300;
const MAX_NOTE = 4000;
/** An event may not be longer than this, so a wrong year in `end` is a refusal and not a decade-long block. */
const MAX_DAYS = 366;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/;

function text(params: Record<string, unknown>, name: string, max: number, required: boolean, what: string): string {
  const raw = params[name];
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw new Error(`Give the event ${what} (${name}).`);
    return '';
  }
  if (typeof raw !== 'string') throw new Error(`"${name}" has to be text.`);
  const value = raw.trim();
  if (!value && required) throw new Error(`Give the event ${what} (${name}).`);
  if (value.length > max) throw new Error(`"${name}" is longer than ${max} characters.`);
  // A control character other than a line break or a tab has no place in a calendar entry.
  if ([...value].some((ch) => { const c = ch.charCodeAt(0); return c < 32 && c !== 10 && c !== 13 && c !== 9; })) {
    throw new Error(`"${name}" contains a character a calendar cannot show.`);
  }
  return value;
}

/** A real calendar date, or a sentence naming the field. */
function dateOf(value: string, field: string): string {
  const m = DATE.exec(value);
  const when = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!m || !when || when.getUTCMonth() !== Number(m[2]) - 1 || when.getUTCDate() !== Number(m[3])) {
    throw new Error(`"${field}" is not a date. Write it like 2026-12-24.`);
  }
  return value;
}

/** The day after a date, as a date. Both calendars end an all-day event on the day after its last day. */
export function nextDay(date: string): string {
  const m = DATE.exec(date)!;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1)).toISOString().slice(0, 10);
}

/** How far a zone's wall clock is ahead of UTC at an instant, in milliseconds. */
function offsetAt(instant: number, zone: string): number {
  // Intl as a CLOCK, not a formatter: it reads the wall clock of a zone so the offset can be
  // computed, and the fixed tag is what gives digits to parse. Nobody reads this text.
  // eslint-disable-next-line aimeat/no-raw-locale-format -- reading the wall clock in a zone
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(instant));
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - instant;
}

/**
 * A zone's wall-clock time as an instant. Two passes, so a time on the day the clocks change lands on
 * the offset in force at that time rather than the one in force at the same UTC reading.
 */
export function zonedToInstant(y: number, mo: number, d: number, h: number, mi: number, s: number, zone: string): Date {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const first = wall - offsetAt(wall, zone);
  return new Date(wall - offsetAt(first, zone));
}

/** A timed value as an instant, or a sentence naming the field and what to write. */
function instantOf(value: string, field: string, zone: string | null): Date {
  const m = TIME.exec(value);
  if (!m) throw new Error(`"${field}" is not a time. Write it like 2026-12-10T10:00:00+02:00.`);
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => Number(m[i] ?? 0)) as [number, number, number, number, number, number];
  dateOf(`${m[1]}-${m[2]}-${m[3]}`, field);
  if (h > 23 || mi > 59 || s > 59) throw new Error(`"${field}" is not a time of day.`);
  if (m[7]) {
    const when = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}${m[7] === 'Z' ? 'Z' : m[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2')}`);
    if (Number.isNaN(when.getTime())) throw new Error(`"${field}" is not a time. Write it like 2026-12-10T10:00:00+02:00.`);
    return when;
  }
  if (!zone) {
    throw new Error(`"${field}" has no offset. Write it with one, like 2026-12-10T10:00:00+02:00, or name the zone (time_zone: Europe/Helsinki).`);
  }
  return zonedToInstant(y, mo, d, h, mi, s, zone);
}

const noMillis = (when: Date): string => when.toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Read a caller's parameters as one event. `calendarId` is the provider's own pattern for a calendar
 * id, so an id that would not be one never reaches a URL. Throws a sentence the person can act on.
 */
export function readEvent(params: Record<string, unknown>, calendarId: RegExp): CalendarEvent {
  const title = text(params, 'title', MAX_TITLE, true, 'a title');
  const place = text(params, 'place', MAX_PLACE, false, 'a place');
  const note = text(params, 'note', MAX_NOTE, false, 'a note');
  const zoneRaw = text(params, 'time_zone', 64, false, 'a time zone');
  if (zoneRaw && !isValidTimeZone(zoneRaw)) throw new Error(`"${zoneRaw}" is not a time zone this node knows. Write one like Europe/Helsinki.`);
  const timeZone = zoneRaw || null;

  const calendarRaw = text(params, 'calendar', 300, false, 'a calendar');
  const calendar = !calendarRaw || calendarRaw === 'primary' || calendarRaw === 'default' ? null : calendarRaw;
  if (calendar && !calendarId.test(calendar)) throw new Error('That is not a calendar id. Leave "calendar" out to use the main calendar.');

  const startRaw = text(params, 'start', 40, true, 'a start');
  const endRaw = text(params, 'end', 40, false, 'an end');

  if (DATE.test(startRaw)) {
    const start = dateOf(startRaw, 'start');
    if (endRaw && !DATE.test(endRaw)) throw new Error('"start" is a whole day, so "end" has to be a day too, like 2026-12-24.');
    const end = endRaw ? dateOf(endRaw, 'end') : start;
    if (end < start) throw new Error('The event ends before it starts. Name a later end.');
    if ((Date.parse(end) - Date.parse(start)) / 86_400_000 > MAX_DAYS) throw new Error('The event is longer than a year. Check the end.');
    return { title, allDay: true, start, end, timeZone, place, note, calendar };
  }

  if (!endRaw) throw new Error('Give the event an end (end), like 2026-12-10T10:45:00+02:00.');
  if (DATE.test(endRaw)) throw new Error('"start" has a time of day, so "end" needs one too.');
  const start = instantOf(startRaw, 'start', timeZone);
  const end = instantOf(endRaw, 'end', timeZone);
  if (end.getTime() <= start.getTime()) throw new Error('The event ends before it starts. Name a later end.');
  if ((end.getTime() - start.getTime()) / 86_400_000 > MAX_DAYS) throw new Error('The event is longer than a year. Check the end.');
  return { title, allDay: false, start: noMillis(start), end: noMillis(end), timeZone, place, note, calendar };
}

/** What a calendar write's history label starts with. */
export const EVENT_LABEL_PREFIX = 'calendar-event/';

/**
 * The event as the one line the history keeps: which calendar, when, and its title. The same line is
 * the same event, which is how a write asked twice is done once.
 */
export function eventLabel(event: CalendarEvent): string {
  return `${EVENT_LABEL_PREFIX}${encodeURIComponent(event.calendar ?? 'primary')}/${event.start}/${event.end}/${event.title}`;
}

/** The event a history label names, or null when the label is not a calendar event's. */
export function parseEventLabel(label: string): { calendar: string; start: string; end: string; title: string; allDay: boolean } | null {
  if (!label.startsWith(EVENT_LABEL_PREFIX)) return null;
  const rest = label.slice(EVENT_LABEL_PREFIX.length);
  const cut: number[] = [];
  for (let i = 0; i < rest.length && cut.length < 3; i++) if (rest[i] === '/') cut.push(i);
  if (cut.length < 3) return null;
  const [a, b, c] = cut as [number, number, number];
  const start = rest.slice(a + 1, b);
  // A label this module wrote holds the calendar id percent-encoded; one with a stray % is shown as it is.
  const raw = rest.slice(0, a);
  const calendar = /%(?![0-9A-Fa-f]{2})/.test(raw) ? raw : decodeURIComponent(raw);
  return { calendar, start, end: rest.slice(b + 1, c), title: rest.slice(c + 1), allDay: DATE.test(start) };
}
