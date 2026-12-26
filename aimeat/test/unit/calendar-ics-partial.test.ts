/**
 * @file test/unit/calendar-ics-partial.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A calendar file with one event that cannot be read: the others come in and the file's reader learns what
 *   was left out and why. A file from Outlook names its zones in Windows' own words.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import { calendar } from '../../src/static/sdk-libs/calendar/core.js';

const event = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const file = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR', ''].join('\r\n');
const GOOD = event('UID:good', 'SUMMARY:Planning', 'DTSTART;TZID=Europe/Helsinki:20270322T090000', 'DTEND;TZID=Europe/Helsinki:20270322T100000');
const BAD: Array<[string, string[]]> = [
  ['zone', ['UID:x', 'SUMMARY:Bad', 'DTSTART;TZID=Customized Time Zone:20270322T090000']],
  ['time', ['UID:x', 'SUMMARY:Bad', 'DTSTART;TZID=Europe/Helsinki:20270328T033000']],
  ['time', ['UID:x', 'SUMMARY:Bad', 'DTSTART:next monday']],
  ['end', ['UID:x', 'SUMMARY:Bad', 'DTSTART:20270322T090000Z', 'DTEND:20270322T080000Z']],
  ['rule', ['UID:x', 'SUMMARY:Bad', 'DTSTART:20270322T090000Z', 'RRULE:FREQ=OFTEN']],
  ['uid', ['SUMMARY:Bad', 'DTSTART:20270322T090000Z']],
  ['override', ['UID:x', 'SUMMARY:Bad', 'RECURRENCE-ID:20270322T090000Z', 'DTSTART:20270323T090000Z']],
  ['unsupported', ['UID:x', 'SUMMARY:Bad', 'DTSTART:20270322T090000Z', 'EXRULE:FREQ=DAILY']],
  ['line', ['UID:x', 'SUMMARY:Bad', 'DTSTART:20270322T090000Z', 'a line with no colon']],
];

describe('fromICS with partial', () => {
  it.each(BAD)('leaves out an event for its %s and takes the others', (code, lines) => {
    const text = file(...event(...lines), ...GOOD);
    const { events, failed } = calendar.fromICS(text, { partial: true }) as any;
    expect(events.map((e: any) => e.id)).toEqual(['good']);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ code, title: 'Bad', uid: code === 'uid' ? '' : 'x' });
    expect(failed[0].why).toMatch(/^[A-Z].*\.$/);
    expect(() => calendar.fromICS(text)).toThrow();
  });
  it('gives the same events as the whole read when nothing is wrong, and an empty list', () => {
    const text = file(...GOOD);
    expect(calendar.fromICS(text, { partial: true })).toEqual({ events: calendar.fromICS(text), failed: [] });
  });
  it('still refuses text that is no calendar', () => {
    expect(() => calendar.fromICS('hello', { partial: true })).toThrow(/VCALENDAR/);
  });
});

describe('the zone names other programs write', () => {
  const zone = (tzid: string, ...before: string[]) => (calendar.fromICS(file(...before, ...event('UID:z', `DTSTART;TZID=${tzid}:20270322T090000`))) as any)[0];
  it.each([
    ['FLE Standard Time', 'Europe/Helsinki'], ['"W. Europe Standard Time"', 'Europe/Berlin'], ['Eastern Standard Time (Mexico)', 'America/Cancun'], ['GTB Daylight Time', 'Europe/Bucharest'],
    ['/mozilla.org/20050126_1/Europe/Helsinki', 'Europe/Helsinki'], ['/x/1/America/Argentina/Buenos_Aires', 'America/Argentina/Buenos_Aires'], ['Europe/Oslo', 'Europe/Oslo'],
  ])('%s is read as %s', (tzid, name) => { expect(zone(tzid).timeZone).toBe(name); });
  it('a name of the file with a location beside it is read by the location', () => {
    expect(zone('Office', 'BEGIN:VTIMEZONE', 'TZID:Office', 'X-LIC-LOCATION:Europe/Rome', 'END:VTIMEZONE').timeZone).toBe('Europe/Rome');
  });
  it('a time in one zone keeps its moment when another line of the event names the same zone in another way', () => {
    const [e] = calendar.fromICS(file(...event('UID:w', 'DTSTART;TZID=FLE Standard Time:20270322T090000', 'DTEND;TZID=Europe/Helsinki:20270322T100000', 'RRULE:FREQ=WEEKLY', 'EXDATE;TZID=FLE Standard Time:20270329T090000'))) as any;
    expect([e.end, e.exdates]).toEqual(['2027-03-22T10:00:00', ['2027-03-29T09:00:00']]);
  });
});
