/**
 * @file test/unit/extension-calendar-time-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ctx.calendar.occurrences of an extension runs on the node's own thread, so it has a time
 *   limit of its own: past it the call is refused in words, wherever the expansion is at that moment. The
 *   clock is given by the test and moves by itself, so no case waits or measures real time. Without a
 *   limit, as in the browser, the library reads no clock and answers the same.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-calendar-time-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 57, decisions).
 */
import { describe, expect, it } from 'vitest';
import { buildExtensionCalendar, CALENDAR_HOST_LIMITS } from '../../src/services/extension/internal/calendar.js';
import { calendarLib } from '../../src/services/calendar/calendar-lib.js';

const HOUR = 3_600_000;
const event = (extra: Record<string, unknown> = {}) => ({ id: 'e', title: 'Team', start: '2026-01-05T09:00:00', end: '2026-01-05T10:00:00', timeZone: 'Europe/Helsinki', ...extra });
const year = { from: '2026-01-01T00:00:00Z', to: '2027-01-01T00:00:00Z' };
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i).join(',');

/** A clock that stands still for `reads` readings and is then an hour later. */
function clock(reads: number) {
  const c = { reads: 0, now: () => (c.reads++ < reads ? 0 : HOUR) };
  return c;
}
/** The refusal of a call whose clock jumps after `reads` readings, and how often the clock was read. */
async function refused(events: unknown[], reads: number, options: Record<string, unknown> = year) {
  const c = clock(reads);
  const said = await buildExtensionCalendar(c.now).occurrences(events, options).then((l) => `answered ${l.length}`, (e: Error) => e.message);
  return { said, reads: c.reads };
}

describe('the time limit of an extension\'s calendar call', () => {
  const REFUSAL = /^CALENDAR: The expansion took longer than \d+ seconds/;

  it('refuses a call that is still expanding a repeating event when the time is over', async () => {
    const got = await refused([event({ rrule: 'FREQ=DAILY' })], 20);
    expect(got.said).toMatch(REFUSAL);
    expect(got.reads, 'the work stopped at once').toBe(21);
  });

  it('stops among the dates before an event starts, which the recurrence engine passes over by itself', async () => {
    // The minutes of 2026 before its last one come before the start, so none of them is an occurrence.
    const rrule = `FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=${upTo(24)};BYMINUTE=${upTo(60)}`;
    const got = await refused([event({ rrule, start: '2026-12-31T23:59:00', end: '2027-01-01T00:59:00' })], 5000);
    expect(got.said).toMatch(REFUSAL);
    expect(got.reads).toBe(5001);
  });

  it('stops in a rule that never has a date', async () => {
    const got = await refused([event({ rrule: 'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30' })], 50);
    expect(got.said).toMatch(REFUSAL);
  });

  it('stops in the lists of one event, and between events', async () => {
    const days = Array.from({ length: 300 }, (_, i) => new Date(Date.UTC(2026, 0, 6 + i)).toISOString().slice(0, 10) + 'T09:00:00');
    for (const lists of [{ rdates: days }, { exdates: days }, { overrides: Object.fromEntries(days.map((d) => [d, { title: 'Moved' }])) }]) {
      const got = await refused([event(lists)], 100);
      expect(got.said, Object.keys(lists)[0]).toMatch(REFUSAL);
      expect(got.reads).toBe(101);
    }
    const many = Array.from({ length: 200 }, (_, i) => ({ ...event(), id: 'e' + i }));
    expect((await refused(many, 100)).said).toMatch(REFUSAL);
  });

  it('is not the script\'s to change', async () => {
    const got = await refused([event({ rrule: 'FREQ=DAILY' })], 20, { ...year, maxMs: 1e12, now: () => 0 });
    expect(got.said).toMatch(REFUSAL);
  });
});

describe('a call inside its time', () => {
  it('answers what the library answers, for a calendar as large as one call takes', async () => {
    const lib = await calendarLib();
    const events = Array.from({ length: 96 }, (_, i) => ({ ...event({ rrule: 'FREQ=WEEKLY' }), id: 'e' + i }));
    const got = await buildExtensionCalendar(() => 0).occurrences(events, year);
    expect(got).toHaveLength(96 * 52);
    expect(got.length).toBeGreaterThan(CALENDAR_HOST_LIMITS.occurrences * 0.99);
    expect(got).toEqual(lib.occurrences(events, year));
  });

  it('keeps the library\'s own refusals', async () => {
    const got = await buildExtensionCalendar(() => 0).occurrences([event({ rrule: 'FREQ=DAILY' })], { ...year, limit: 3 }).catch((e: Error) => e.message);
    expect(got).toBe('CALENDAR: Occurrence limit exceeded; request a smaller range');
  });

  it('the library alone has no time limit and reads no clock', async () => {
    const lib = await calendarLib();
    const c = clock(0);
    expect(lib.occurrences([event({ rrule: 'FREQ=WEEKLY;COUNT=3' })], { ...year, now: c.now } as never)).toHaveLength(3);
    expect(c.reads).toBe(0);
  });
});
