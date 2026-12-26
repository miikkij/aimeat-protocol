/**
 * @file test/unit/calendar-near.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A repeat that began long ago is expanded from near the asked range, with the dates a walk from its first
 *   day gives: every generated series is asked once for the range, and once from its first day on, where nothing can be
 *   left out. Also the last day of a repeat whose UNTIL is written in another form than its start, and one authored time
 *   that a clock change skips, which refused every event of the same call: an extension's tool then asked for each
 *   event alone and ran out of its time.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import { calendar } from '../../src/static/sdk-libs/calendar/core.js';

const DAY = 864e5;
const iso = (ms: number) => new Date(ms).toISOString();
const pad = (n: number) => String(n).padStart(2, '0');

/** A generator with a fixed seed, so a failure names a series that can be run again. */
function generator(seed: number) {
  let n = seed;
  const upTo = (k: number) => { n = (n * 48271) % 2147483647; return n % k; };
  return { upTo, pick: <T,>(list: T[]) => list[upTo(list.length)] };
}
const RULES = [
  'FREQ=DAILY', 'FREQ=DAILY;INTERVAL=3', 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', 'FREQ=DAILY;BYHOUR=2,3,4;BYSETPOS=-1', 'FREQ=DAILY;BYMONTHDAY=1,15,-1',
  'FREQ=WEEKLY', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=SU', 'FREQ=WEEKLY;BYDAY=MO,WE,SA;BYSETPOS=1,-1',
  'FREQ=MONTHLY', 'FREQ=MONTHLY;INTERVAL=5', 'FREQ=MONTHLY;BYDAY=-1FR', 'FREQ=MONTHLY;BYMONTHDAY=31', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
  'FREQ=YEARLY', 'FREQ=YEARLY;INTERVAL=2', 'FREQ=YEARLY;BYMONTH=2,3', 'FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3', 'FREQ=YEARLY;BYWEEKNO=1,53', 'FREQ=YEARLY;BYDAY=20MO',
  'FREQ=HOURLY;INTERVAL=7', 'FREQ=HOURLY;INTERVAL=5;BYHOUR=3,9', 'FREQ=MINUTELY;INTERVAL=425', 'FREQ=MINUTELY;INTERVAL=425;BYHOUR=3,9',
];

describe('a repeat that began long ago', () => {
  it('gives the same dates as a walk from its first day, for every kind of rule', () => {
    const g = generator(20261226);
    let dates = 0;
    for (const base of RULES) for (let i = 0; i < 6; i++) {
      const allDay = i === 5 && !/HOURLY|MINUTELY|BYHOUR/.test(base);
      const timeZone = g.pick(['Europe/Helsinki', 'America/New_York', 'Australia/Lord_Howe', 'UTC']);
      const day = `${2024 + g.upTo(2)}-${pad(1 + g.upTo(12))}-${pad(1 + g.upTo(31))}`.replace(/-(02|04|06|09|11)-(29|30|31)/, '-$1-28');
      const start = allDay ? day : `${day}T${pad(g.pick([0, 2, 3, 9, 23]))}:30:00`;
      const long = allDay ? DAY * (1 + g.upTo(9)) : 6e4 * g.pick([0, 45, 300, 3000]);
      const end = iso(Date.parse(allDay ? start : start + 'Z') + long).slice(0, allDay ? 10 : 19);
      const close = i < 2 ? '' : i === 2 ? `;UNTIL=2026${pad(1 + g.upTo(12))}15T090000Z` : `;COUNT=${1 + g.upTo(/DAILY|LY;INTERVAL=425|HOURLY/.test(base) ? 900 : 60)}`;
      const from = Date.UTC(2026, g.upTo(12), 1 + g.upTo(28), g.upTo(24)), to = from + DAY * g.pick([2, 7, 45]);
      const event: any = { id: 'x', start, end, allDay, timeZone, rrule: base + close };
      const walk = (e: any) => calendar.occurrences([e], { from: iso(Date.parse(day) - 3 * DAY), to: iso(to), limit: 100000 });
      const all: any[] = walk(event);
      if (all.length > 3 && i % 2) {
        event.exdates = [g.pick(all).recurrenceId];
        event.overrides = { [g.pick(all).recurrenceId]: { cancelled: true }, [g.pick(all).recurrenceId]: { title: 'moved', start: g.pick(all).localStart, end: undefined } };
        event.rdates = [g.pick(all).localStart];
      }
      const got = calendar.occurrences([event], { from: iso(from), to: iso(to) });
      const want = walk(event).filter((o: any) => (o.endMs === o.startMs ? o.startMs >= from : o.endMs > from));
      expect(got, JSON.stringify({ event, from: iso(from), to: iso(to) })).toEqual(want);
      dates += got.length;
    }
    expect(dates).toBeGreaterThan(300);
  }, 60_000);

  it('does not walk the days before the range: a repeat of a hundred thousand hours is not refused', () => {
    const hourly = { id: 'h', start: '1990-01-01T00:00:00', end: '1990-01-01T00:10:00', timeZone: 'Europe/Helsinki', rrule: 'FREQ=HOURLY;INTERVAL=2' };
    expect(calendar.occurrences([hourly], { from: '2026-12-21T00:00:00Z', to: '2026-12-22T00:00:00Z' })).toHaveLength(12);
  });

  it('counts the dates before the range, the skipped hour left out of the count', () => {
    // 28 March 2027 has no 03:30 in Helsinki, so the fifth date is the 31st.
    const night = { id: 'n', start: '2027-03-26T03:30:00', end: '2027-03-26T04:00:00', timeZone: 'Europe/Helsinki', rrule: 'FREQ=DAILY;COUNT=5' };
    expect(calendar.occurrences([night], { from: '2027-03-30T12:00:00Z', to: '2027-05-01T00:00:00Z' }).map((o: any) => o.localStart)).toEqual(['2027-03-31T03:30:00']);
  });
});

describe('the last day of a repeat', () => {
  const days = (event: any) => calendar.occurrences([{ id: 'u', timeZone: 'Europe/Helsinki', ...event }], { from: '2027-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z' }).map((o: any) => o.localStart.slice(8, 10));
  const timed = { start: '2027-01-04T09:00:00', end: '2027-01-04T10:00:00' }, whole = { start: '2027-01-04', end: '2027-01-05', allDay: true };
  it('is in when a series with a time ends on a day alone', () => {
    expect(days({ ...timed, rrule: 'FREQ=DAILY;UNTIL=20270106' })).toEqual(['04', '05', '06']);
  });
  it('is in when a series of whole days ends at midnight UTC and its zone is west of it', () => {
    expect(days({ ...whole, timeZone: 'America/New_York', rrule: 'FREQ=DAILY;UNTIL=20270106T000000Z' })).toEqual(['04', '05', '06']);
  });
  it('stays as it was for an end in the form of the start', () => {
    expect(days({ ...timed, rrule: 'FREQ=DAILY;UNTIL=20270106T070000Z' })).toEqual(['04', '05', '06']);
    expect(days({ ...timed, rrule: 'FREQ=DAILY;UNTIL=20270106T065959Z' })).toEqual(['04', '05']);
    expect(days({ ...whole, rrule: 'FREQ=DAILY;UNTIL=20270106' })).toEqual(['04', '05', '06']);
    expect(days({ ...whole, rrule: 'FREQ=DAILY;UNTIL=20270105T220000Z' })).toEqual(['04', '05', '06']);
  });
});

describe('a time that the clock change skips', () => {
  const range = { from: '2027-03-27T00:00:00Z', to: '2027-03-30T00:00:00Z' };
  const gap = { id: 'gap', start: '2027-03-28T03:30', end: '2027-03-28T04:00', timeZone: 'Europe/Helsinki' };
  it('does not refuse the other events of the call, and is drawn after the gap with its own length', () => {
    const rows = calendar.occurrences([gap, { id: 'other', start: '2027-03-28T10:00', end: '2027-03-28T11:00', timeZone: 'Europe/Helsinki' }], range);
    expect(rows.map((o: any) => [o.eventId, o.localStart, o.localEnd, o.start])).toEqual([
      ['gap', '2027-03-28T04:30:00', '2027-03-28T05:00:00', '2027-03-28T01:30:00Z'],
      ['other', '2027-03-28T10:00:00', '2027-03-28T11:00:00', '2027-03-28T07:00:00Z'],
    ]);
  });
  it('is still refused where an event is checked before it is saved', () => {
    expect(() => calendar.normalize(gap)).toThrow(/does not exist/);
  });
  it('does not end a repeat whose own end falls into the gap one night', () => {
    const shift = { id: 's', start: '2027-03-26T22:00', end: '2027-03-27T03:30', timeZone: 'Europe/Helsinki', rrule: 'FREQ=DAILY' };
    expect(calendar.occurrences([shift], range).map((o: any) => o.localEnd)).toEqual(['2027-03-27T03:30:00', '2027-03-28T04:30:00', '2027-03-29T03:30:00', '2027-03-30T03:30:00']);
  });
  it('is no reason to lose a whole day whose midnight is skipped', () => {
    const birthday = { id: 'b', start: '2020-09-06', end: '2020-09-07', allDay: true, timeZone: 'America/Santiago', rrule: 'FREQ=YEARLY' };
    // Santiago moved its clocks at midnight of 6 September 2026.
    expect(calendar.occurrences([birthday], { from: '2026-09-01T00:00:00Z', to: '2026-09-10T00:00:00Z' }).map((o: any) => [o.localStart, o.start])).toEqual([['2026-09-06', '2026-09-06T04:00:00Z']]);
  });
});
