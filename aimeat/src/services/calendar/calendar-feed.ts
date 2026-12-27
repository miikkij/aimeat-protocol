/**
 * @file src/services/calendar/calendar-feed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace's calendar as an ICS feed a calendar program subscribes to: the records
 *   of one shared records space written as RFC 5545, and the feed key that opens that rendering.
 *
 *   WHY IT IS A RENDERING OF THE SHARE AND NOT A FEATURE OF ITS OWN. A workspace already has one
 *   way to let somebody without a membership read it: the share (meta.share), which its creator or
 *   an organism admin sets, space by space, with an access mode. A calendar is a records space
 *   whose records are events, so "my calendar in Google Calendar" is that same read in another
 *   format: GET …/workspace/public/records?ws=&space=&format=ics. Nothing new decides what is
 *   shared, and a second list of what is public does not exist to drift from the first.
 *
 *   WHY A FEED KEY. A calendar program fetches a URL on its own clock. It cannot sign in, and it
 *   cannot trade a password for a share token, so a share that asks for an account or a password
 *   would refuse every calendar. The feed key is a credential made for that one reader: 32 random
 *   bytes the node makes, shown once, kept as a SHA-256, sent in the URL (the form every calendar
 *   provider's "secret address" has). It opens the ICS rendering of the spaces the share already
 *   opens, and nothing else: not the JSON read, not another space, not another workspace. Making it
 *   again ends the old one; clearing it ends the feed.
 *
 *   WHAT GOES INTO THE FEED. An event is a record in the shape the served library aimeat-calendar
 *   defines (id, title, start, end, timeZone, allDay, rrule, rdates, exdates, overrides,
 *   description, location, transparent, cancelled). Only those fields are read from a record: a
 *   customer's address or an internal note that sits in the same record never enters the feed,
 *   whatever the writer of the feed does with unknown fields. A record that is not an event (no
 *   start, an end before its start, a broken rule) is left out, and the feed is still served.
 *
 *   THE WRITER IS THE LIBRARY'S OWN. The ICS text is written by the same module the browser
 *   library is built from (src/static/sdk-libs/calendar/core.js, which says of itself that server
 *   code may import it), loaded once from the static tree. One writer, so a file an app exports
 *   and the feed the node serves are the same format.
 * @structure
 *   - newIcsKey() · icsKeyMatches(hash, key)
 *   - recordsToIcs(records, name)
 *   - MAX_FEED_EVENTS · MAX_EVENT_DATES · MAX_FEED_DATES · MAX_FEED_ZONES
 * @usage import { recordsToIcs, newIcsKey, icsKeyMatches } from '../../services/calendar/calendar-feed.js';
 * @version-history
 *   2026-12-26 — Each event is written once and alone, a zone's table is worked out once for the feed,
 *     and the process does other work between events; a feed has a limit on changed dates and zone
 *     names. 200 weekly events took six seconds in which the node served nobody (security review
 *     portion 64, F-1c3d832b1e).
 *   v1.1.0 — 2026-10-13 — The library loader moved to services/calendar/calendar-lib.ts unchanged, because an
 *     extension's calendar host calls (services/extension-calendar.ts) are its second caller.
 *   v1.0.0 — 2026-10-13 — Initial (the October agents plan, P3, way 1).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { calendarLib, type CalendarLib } from './calendar-lib.js';

/** How many events one feed carries. A calendar program reads the whole file on every fetch. */
export const MAX_FEED_EVENTS = 5000;

/**
 * What one feed may ask of the process, set well above what a calendar holds. Writing a changed
 * occurrence takes a fraction of a millisecond and a zone's table about ten, on the thread that
 * serves everybody. An event past a limit is left out and counted in `skipped`.
 */
/** Changed, added and left-out occurrences of one event: a daily series changed every day for over two years. */
export const MAX_EVENT_DATES = 1000;
/** The same, over the whole feed. */
export const MAX_FEED_DATES = 20_000;
/** Different zone names. The time-zone database has about 600, its old names included. */
export const MAX_FEED_ZONES = 700;
/** How long a feed is written before the process does other work, in milliseconds. */
const BUSY_MS = 20;

/** The fields of a record that are an event's. Nothing else is read from a record. */
const EVENT_FIELDS = [
  'id', 'title', 'start', 'end', 'timeZone', 'allDay', 'rrule', 'rdates', 'exdates', 'overrides',
  'description', 'location', 'transparent', 'cancelled',
] as const;
/** The fields of one changed occurrence (`overrides[date]`). */
const OVERRIDE_FIELDS = ['title', 'start', 'end', 'timeZone', 'description', 'location', 'transparent', 'cancelled'] as const;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A new feed key and the hash the share keeps. The key is shown to its maker once. */
export function newIcsKey(): { key: string; hash: string } {
  const key = randomBytes(32).toString('base64url');
  return { key, hash: sha256(key) };
}

/** Does this key open the share's feed? Compared in constant time; no key or no hash is a no. */
export function icsKeyMatches(hash: string | null, key: unknown): boolean {
  if (!hash || typeof key !== 'string' || key.length < 20 || key.length > 200) return false;
  const given = Buffer.from(sha256(key), 'hex');
  const kept = Buffer.from(hash, 'hex');
  return given.length === kept.length && timingSafeEqual(given, kept);
}

const pick = (source: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(fields.filter(f => source[f] !== undefined && source[f] !== null).map(f => [f, source[f]]));

/** A record as an event: its event fields and nothing else, or null when the value is no object. */
function eventOf(record: { id: string; value: unknown }): Record<string, unknown> | null {
  const v = record.value;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const event = pick(v as Record<string, unknown>, EVENT_FIELDS);
  if (typeof event.id !== 'string' || !event.id) event.id = record.id;
  if (event.overrides && typeof event.overrides === 'object' && !Array.isArray(event.overrides)) {
    event.overrides = Object.fromEntries(Object.entries(event.overrides as Record<string, unknown>)
      .filter(([, patch]) => !!patch && typeof patch === 'object' && !Array.isArray(patch))
      .map(([date, patch]) => [date, pick(patch as Record<string, unknown>, OVERRIDE_FIELDS)]));
  } else {
    delete event.overrides;
  }
  return event;
}

export interface IcsFeed {
  ics: string;
  /** Events written. */
  events: number;
  /** Records left out because they are not an event the library accepts, or past one of the feed's limits. */
  skipped: number;
}

/**
 * The records of one space as an ICS calendar. A record that is not an event is left out; a
 * second record with an id already written is left out too, because a calendar program keys an
 * event by its UID.
 */
export async function recordsToIcs(records: Array<{ id: string; value: unknown }>, name?: string): Promise<IcsFeed> {
  const calendar = await calendarLib();
  // The time-zone rules written into the file cover these years. The writer otherwise spans from
  // the earliest event to ten years past the latest and refuses a span over fifty years, so one
  // birthday series that began in 1970 would end the whole feed.
  const thisYear = new Date().getUTCFullYear();
  const options = { fromYear: thisYear - 2, toYear: thisYear + 10 };
  const breathe = pacer();
  const written: string[] = [];
  const ids = new Set<string>();
  /** Each zone's block of the file, worked out once; null when the library knows no such zone. */
  const zones = new Map<string, string | null>();
  /** The zones the written events use, in the order they are first used. */
  const used = new Set<string>();
  let dates = 0;
  let skipped = 0;

  /**
   * The event's text, or null when it is not an event the library accepts. Each event is written
   * alone: what the writer refuses is that record's fault and must not end the feed for the rest,
   * and the process answers others between two events.
   */
  const write = async (event: Record<string, unknown>): Promise<string | null> => {
    const own = datesOf(event);
    if (own > MAX_EVENT_DATES || dates + own > MAX_FEED_DATES) return null;
    dates += own;
    const named = zonesOf(event);
    // A zone's table is worked out for an event, not for a record that is none.
    if (named.some(zone => !zones.has(zone)) && attempt(() => calendar.normalize(event)) === null) return null;
    for (const zone of named) {
      if (zones.has(zone)) continue;
      if (zones.size >= MAX_FEED_ZONES) return null;
      zones.set(zone, attempt(() => zoneBlock(calendar, zone, options)));
      await breathe();
    }
    if (named.some(zone => zones.get(zone) === null)) return null;
    const text = attempt(() => eventBlock(calendar.toICS([event], options)));
    if (text !== null) for (const zone of named) used.add(zone);
    return text;
  };

  for (const record of records) {
    const event = eventOf(record);
    const text = !event || ids.has(event.id as string) || written.length >= MAX_FEED_EVENTS ? null : await write(event);
    if (event && text !== null) { ids.add(event.id as string); written.push(text); } else skipped++;
    await breathe();
  }
  const empty = calendar.toICS([], { ...options, ...(name ? { name } : {}) });
  const head = empty.slice(0, -CALENDAR_END.length);
  return { ics: [head, ...[...used].map(zone => zones.get(zone)), ...written, CALENDAR_END].join(''), events: written.length, skipped };
}

const CALENDAR_END = 'END:VCALENDAR\r\n';

/** The VEVENT lines of a calendar text the library wrote. No event text holds a line break, so the first such line begins the event. */
const eventBlock = (ics: string): string => ics.slice(ics.indexOf('BEGIN:VEVENT\r\n'), -CALENDAR_END.length);

/** The VTIMEZONE lines the library writes for a zone. */
function zoneBlock(calendar: CalendarLib, zone: string, options: { fromYear: number; toYear: number }): string {
  const noon = `${options.fromYear}-06-15T12:00:00`;
  const ics = calendar.toICS([{ id: 'zone', start: noon, end: noon, timeZone: zone }], options);
  return ics.slice(ics.indexOf('BEGIN:VTIMEZONE\r\n'), ics.indexOf('BEGIN:VEVENT\r\n'));
}

/** The zones an event and its changed occurrences name, UTC left out: the writer gives it no block. */
function zonesOf(event: Record<string, unknown>): string[] {
  const patches = Object.values((event.overrides ?? {}) as Record<string, Record<string, unknown>>);
  return [...new Set([event.timeZone, ...patches.map(p => p.timeZone)].filter(z => !!z && z !== 'UTC'))] as string[];
}

/** How many dates an event lists: its changed, added and left-out occurrences. */
function datesOf(event: Record<string, unknown>): number {
  const length = (list: unknown): number => (Array.isArray(list) || typeof list === 'string' ? list.length : 0);
  return length(event.rdates) + length(event.exdates) + Object.keys(event.overrides ?? {}).length;
}

/** What `work` gives, or null when the library refuses it. */
function attempt<T>(work: () => T): T | null {
  try {
    return work();
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- the library's refusal IS the answer "this record is not an event": the caller counts it in `skipped`, which the route sends as X-Calendar-Skipped, and a log line per such record on every fetch of every feed would bury the log
    return null;
  }
}

/** A function that lets the process do other work once it has been busy for BUSY_MS. */
function pacer(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < BUSY_MS) return;
    await setImmediate();
    since = performance.now();
  };
}
