/**
 * @file test/unit/calendar-feed-cost.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workspace's ICS feed (services/calendar/calendar-feed.ts) costs the node: a zone's table is
 *   worked out once and not once for each event, the process serves others while a long feed is made,
 *   and one feed has a limit on changed dates and zones. The calendar an ordinary space gives is, line
 *   for line, what the library writes for all its events in one call.
 * @usage cd aimeat && pnpm exec vitest run test/unit/calendar-feed-cost.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 64, F-1c3d832b1e).
 */
import { describe, expect, it } from 'vitest';
import { recordsToIcs, MAX_EVENT_DATES, MAX_FEED_ZONES } from '../../src/services/calendar/calendar-feed.js';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import { calendar } from '../../src/static/sdk-libs/calendar/core.js';
import { cpuMsAsync } from '../helpers/thread-cpu.js';

type Event = Record<string, unknown> & { id: string };
const record = (e: Event) => ({ id: e.id, value: e });
const weekly = (id: string, extra: Record<string, unknown> = {}): Event =>
  ({ id, title: `Meeting ${id}`, start: '2026-01-05T09:00:00', end: '2026-01-05T10:00:00', timeZone: 'Europe/Helsinki', rrule: 'FREQ=WEEKLY', ...extra });
const day = (i: number): string => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10);
const count = (ics: string): number => (ics.match(/BEGIN:VEVENT/g) ?? []).length;
/** What the library writes for all the events in one call, with the years the feed names. */
const inOneCall = (events: Event[], name?: string): string => {
  const year = new Date().getUTCFullYear();
  return calendar.toICS(events as never, { fromYear: year - 2, toYear: year + 10, ...(name ? { name } : {}) });
};
/** The stamp is the moment of writing. */
const unstamped = (ics: string): string => ics.replace(/DTSTAMP:\d{8}T\d{6}Z/g, 'DTSTAMP:-');

describe('the cost of a feed', () => {
  it('sixty weekly meetings in one zone take a fraction of a second', async () => {
    const records = Array.from({ length: 60 }, (_, i) => record(weekly(`w${i}`)));
    await recordsToIcs(records.slice(0, 1)); // the library is loaded once
    // Working out the zone's table for each of them took over a second.
    expect(await cpuMsAsync(async () => expect((await recordsToIcs(records)).events).toBe(60))).toBeLessThan(500);
  });

  it('a long text is written in a fraction of a second', async () => {
    const long = record({ ...weekly('long'), description: 'Pitkä kuvaus. '.repeat(40_000) });
    expect(await cpuMsAsync(async () => expect((await recordsToIcs([long])).events).toBe(1))).toBeLessThan(500);
  });

  it('the process does other work while a long feed is made', async () => {
    let turns = 0;
    let running = true;
    const turn = (): void => { turns++; if (running) setImmediate(turn); };
    setImmediate(turn);
    const feed = await recordsToIcs(Array.from({ length: 2000 }, (_, i) => record(weekly(`e${i}`, { rrule: undefined }))));
    running = false;
    expect(feed.events).toBe(2000);
    expect(turns).toBeGreaterThan(3);
  });
});

describe('the limits of a feed', () => {
  const changes = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${day(i)}T09:00:00`, { title: 'Moved' }]));

  it('leaves out an event with more changed dates than one event may have, and serves the rest', async () => {
    const feed = await recordsToIcs([record(weekly('huge', { overrides: changes(MAX_EVENT_DATES + 1) })), record(weekly('usual'))]);
    expect(feed).toMatchObject({ events: 1, skipped: 1 });
    expect(feed.ics).toContain('UID:usual');
    const dates = Array.from({ length: MAX_EVENT_DATES + 1 }, () => '2026-01-05T09:00:00');
    expect(await recordsToIcs([record(weekly('r', { rdates: dates })), record(weekly('x', { exdates: dates }))])).toMatchObject({ events: 0, skipped: 2 });
  });

  it('writes a daily meeting changed on every working day of two years', async () => {
    const feed = await recordsToIcs([record(weekly('daily', { rrule: 'FREQ=DAILY', overrides: changes(520) }))]);
    expect(feed).toMatchObject({ events: 1, skipped: 0 });
    expect(count(feed.ics)).toBe(521);
  });

  it('writes an event in every zone there is', async () => {
    const zones = Intl.supportedValuesOf('timeZone').slice(0, 40);
    const feed = await recordsToIcs(zones.map((timeZone, i) => record(weekly(`z${i}`, { timeZone }))));
    expect(feed).toMatchObject({ events: 40, skipped: 0 });
    expect(MAX_FEED_ZONES).toBeGreaterThan(Intl.supportedValuesOf('timeZone').length);
  });

  it('writes a zone\'s table for no more names than a feed may have', async () => {
    // One zone in many spellings: a name is compared as it is written.
    const spelled = (i: number): string => 'europe/' + [...'helsinkixx'.slice(0, 8)].map((c, bit) => ((i >> bit) & 1 ? c.toUpperCase() : c)).join('');
    const names = Array.from({ length: MAX_FEED_ZONES + 5 }, (_, i) => (i % 3 === 0 ? 'E' : i % 3 === 1 ? 'e' : 'eU').concat(spelled(Math.floor(i / 3)).slice(i % 3 === 2 ? 2 : 1)));
    expect(new Set(names).size).toBe(names.length);
    const feed = await recordsToIcs(names.map((timeZone, i) => record(weekly(`s${i}`, { timeZone }))));
    expect(feed).toMatchObject({ events: MAX_FEED_ZONES, skipped: 5 });
    expect((feed.ics.match(/BEGIN:VTIMEZONE/g) ?? []).length).toBe(MAX_FEED_ZONES);
  });
});

describe('the calendar a feed gives', () => {
  const ordinary: Event[] = [
    weekly('team', { exdates: ['2026-01-12T09:00:00'], rdates: ['2026-01-13T09:00:00'], location: 'Room 1; floor 2, Helsinki' }),
    weekly('moved', { rrule: 'FREQ=WEEKLY;COUNT=5', overrides: {
      '2026-01-12T09:00:00': { start: '2026-01-13T10:00:00', end: '2026-01-13T11:00:00', title: 'Moved', timeZone: 'America/New_York' },
      '2026-01-19T09:00:00': { cancelled: true },
      '2026-01-26T09:00:00': { description: 'Ääkköset, 日本語 and 🚀 in a line long enough to be folded over more than one line of the file.' },
    } }),
    { id: 'birthday', title: 'Birthday', start: '1970-05-01', end: '1970-05-02', allDay: true, rrule: 'FREQ=YEARLY' },
    { id: 'plain', title: 'Once\nin two lines', start: '2026-11-03T09:00', end: '2026-11-03T10:00' },
    { id: 'tokyo', title: 'Call', start: '2026-11-03T09:00', end: '2026-11-03T10:00', timeZone: 'Asia/Tokyo', transparent: true },
    { id: 'offset', title: 'At an offset', start: '2026-11-03T09:00', end: '2026-11-03T10:00', timeZone: '+02:00', cancelled: true },
    weekly('again in the first zone', { rrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1' }),
    { id: 'last working day', title: 'x'.repeat(300), start: '2026-11-03T09:00', end: '2026-11-03T10:00', timeZone: 'Europe/London', description: 'y\r\nz' },
  ];

  it('is what the library writes for all the events in one call', async () => {
    const feed = await recordsToIcs(ordinary.map(record), 'Team, calendar');
    expect(feed).toMatchObject({ events: ordinary.length, skipped: 0 });
    expect(unstamped(feed.ics)).toBe(unstamped(inOneCall(ordinary, 'Team, calendar')));
  });

  it('is the same when it has no name and when it is empty', async () => {
    expect(unstamped((await recordsToIcs(ordinary.map(record))).ics)).toBe(unstamped(inOneCall(ordinary)));
    expect((await recordsToIcs([], 'Empty')).ics).toBe(inOneCall([], 'Empty'));
  });

  it('reads back as the same events', async () => {
    const events = ordinary.filter(e => e.id !== 'offset'); // the library's reader takes no offset as a zone
    const feed = await recordsToIcs(events.map(record));
    const back = calendar.fromICS(feed.ics) as Array<{ id: string; overrides?: Record<string, unknown> }>;
    expect(back.map(e => e.id)).toEqual(events.map(e => e.id));
    expect(Object.keys(back.find(e => e.id === 'moved')!.overrides!)).toHaveLength(3);
  });

  it('leaves out a record the writer cannot write, and the rest is served', async () => {
    const feed = await recordsToIcs([
      record({ ...weekly('bad title'), rrule: undefined, title: { toString: 1, valueOf: 1 } }),
      record(weekly('gap', { overrides: { '2026-01-12T09:00:00': { start: '2026-03-29T03:30:00', end: '2026-03-29T04:30:00' } } })),
      record(weekly('zone', { overrides: { '2026-01-12T09:00:00': { timeZone: 'Mars/Olympus' } } })),
      record(weekly('good')),
    ]);
    expect(feed).toMatchObject({ events: 1, skipped: 3 });
    expect(feed.ics).toContain('UID:good');
  });
});
