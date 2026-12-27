/**
 * @file test/unit/company-public-slots.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The free times of a bookable service (services/company-public/internal/slots.ts) and the
 *   public facts schema (facts.ts), with no storage: the opening hours in the company's time zone,
 *   the busy intervals, the notice time, the furthest day, a closed date, the day a clock change
 *   shortens, and the four reasons a start is refused. Usage cases and refusals side by side.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-public-slots.test.ts
 * @version-history
 *   2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import { describe, it, expect } from 'vitest';
import { freeStarts, slotRefusal, parseStart, addDays } from '../../src/services/company-public/internal/slots.js';
import { parseFactsInput, buildFactsValue, factsOfValue, factsAsText, CompanyPublicError, type CompanyFacts } from '../../src/services/company-public/facts.js';
import { mergeSettings, DEFAULT_SETTINGS, bookingInfoOf } from '../../src/services/company-public/settings.js';
import { calendarLib } from '../../src/services/calendar/calendar-lib.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';

const company = { id: 'c1', slug: 'alice-salon', name: 'Alice Salon', ownerGhii: 'alice@test-node' } as CompanyRecord;
const RULES = { min_notice_minutes: 120, max_days_ahead: 30, slot_step_minutes: 30 };
const input = {
  time_zone: 'Europe/Helsinki',
  opening_hours: { mon: [{ from: '09:00', to: '12:00' }, { from: '13:00', to: '17:00' }], tue: [{ from: '09:00', to: '17:00' }], sat: [{ from: '22:00', to: '24:00' }] },
  closed_dates: ['2026-06-09'],
  services: [{ id: 'haircut', name: 'Haircut', duration_minutes: 60, bookable: true }],
};
const facts: CompanyFacts = buildFactsValue(company, parseFactsInput(input), bookingInfoOf(DEFAULT_SETTINGS), '2026-06-01T00:00:00.000Z');
// Monday 2026-06-08, 06:00 in Helsinki (UTC+3 in June).
const NOW = new Date('2026-06-08T03:00:00.000Z');

describe('the free times', () => {
  it('offers every half hour a one hour service fits into, in the company\'s time zone', async () => {
    const { slots } = await freeStarts({ facts, rules: RULES, durationMinutes: 60, fromDate: '2026-06-08', toDate: '2026-06-08', busy: [], now: NOW });
    expect(slots.map(s => s.local_start.slice(11))).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00']);
    expect(slots[0]!.start).toBe('2026-06-08T06:00:00.000Z');
    expect(slots[0]!.end).toBe('2026-06-08T07:00:00.000Z');
  });

  it('leaves out what a busy interval covers, and a start whose hour would run into it', async () => {
    const busy = [{ start: '2026-06-08T07:00:00.000Z', end: '2026-06-08T08:00:00.000Z' }]; // 10:00 to 11:00 local
    const { slots } = await freeStarts({ facts, rules: RULES, durationMinutes: 60, fromDate: '2026-06-08', toDate: '2026-06-08', busy, now: NOW });
    expect(slots.map(s => s.local_start.slice(11)).slice(0, 3)).toEqual(['09:00', '11:00', '13:00']);
  });

  it('holds the notice time, the furthest day, a closed date and a day with no hours', async () => {
    const late = new Date('2026-06-08T08:10:00.000Z'); // 11:10 local: nothing before 13:10
    const mon = await freeStarts({ facts, rules: RULES, durationMinutes: 60, fromDate: '2026-06-08', toDate: '2026-06-08', busy: [], now: late });
    expect(mon.slots[0]!.local_start.slice(11)).toBe('13:30');
    const closed = await freeStarts({ facts, rules: RULES, durationMinutes: 60, fromDate: '2026-06-09', toDate: '2026-06-10', busy: [], now: NOW });
    expect(closed.slots).toEqual([]); // Tuesday is a closed date, Wednesday has no hours
    const far = await freeStarts({ facts, rules: { ...RULES, max_days_ahead: 1 }, durationMinutes: 60, fromDate: '2026-06-15', toDate: '2026-06-16', busy: [], now: NOW });
    expect(far.slots).toEqual([]);
  });

  it('reads a window that closes at 24:00, and stops at the limit naming the day to go on from', async () => {
    const sat = await freeStarts({ facts, rules: RULES, durationMinutes: 60, fromDate: '2026-06-13', toDate: '2026-06-13', busy: [], now: NOW });
    expect(sat.slots.map(s => s.local_start.slice(11))).toEqual(['22:00', '22:30', '23:00']);
    const cut = await freeStarts({ facts, rules: RULES, durationMinutes: 60, fromDate: '2026-06-08', toDate: '2026-06-22', busy: [], now: NOW, limit: 15 });
    expect(cut.slots).toHaveLength(15);
    expect(cut.more_from).toBe('2026-06-15');
  });

  it('follows the clock change: the same wall time is another instant after it', async () => {
    const winter = new Date('2026-10-19T03:00:00.000Z');
    const before = await freeStarts({ facts, rules: RULES, durationMinutes: 60, fromDate: '2026-10-19', toDate: '2026-10-19', busy: [], now: winter });
    const after = await freeStarts({ facts, rules: RULES, durationMinutes: 60, fromDate: '2026-10-26', toDate: '2026-10-26', busy: [], now: winter });
    expect(before.slots[0]!.start).toBe('2026-10-19T06:00:00.000Z'); // 09:00 at UTC+3
    expect(after.slots[0]!.start).toBe('2026-10-26T07:00:00.000Z');  // 09:00 at UTC+2
  });
});

describe('a requested start', () => {
  const ask = (start: string, busy: Array<{ start: string; end: string }> = []) => slotRefusal({ facts, rules: RULES, durationMinutes: 60, busy, now: NOW, start });

  it('passes on a start the list offers, and only there', async () => {
    expect(await ask('2026-06-08T06:00:00.000Z')).toBeNull();
    expect(await ask('2026-06-08T06:10:00.000Z')).toBe('OUTSIDE_OPENING_HOURS'); // off the step
    expect(await ask('2026-06-08T09:00:00.000Z')).toBe('OUTSIDE_OPENING_HOURS'); // 12:00 local, the lunch break
    expect(await ask('2026-06-08T08:30:00.000Z')).toBe('OUTSIDE_OPENING_HOURS'); // 11:30: the hour runs past 12:00
    expect(await ask('2026-06-09T06:00:00.000Z')).toBe('OUTSIDE_OPENING_HOURS'); // the closed date
  });

  it('names too soon, too far ahead and already booked', async () => {
    expect(await ask('2026-06-08T04:00:00.000Z')).toBe('TOO_SOON');
    expect(await ask('2026-08-10T06:00:00.000Z')).toBe('TOO_FAR_AHEAD');
    expect(await ask('2026-06-08T06:00:00.000Z', [{ start: '2026-06-08T06:30:00.000Z', end: '2026-06-08T07:30:00.000Z' }])).toBe('SLOT_TAKEN');
  });

  it('reads a wall time in the company\'s zone and an instant as it is', async () => {
    const calendar = await calendarLib();
    expect(parseStart(calendar, '2026-06-08T09:00', 'Europe/Helsinki')).toBe('2026-06-08T06:00:00.000Z');
    expect(parseStart(calendar, '2026-06-08T09:00:00+03:00', 'UTC')).toBe('2026-06-08T06:00:00.000Z');
    expect(parseStart(calendar, '2026-06-08T06:00:00Z', 'Europe/Helsinki')).toBe('2026-06-08T06:00:00.000Z');
    expect(parseStart(calendar, 'tomorrow at nine', 'Europe/Helsinki')).toBeNull();
    expect(parseStart(calendar, '2026-03-29T03:30', 'Europe/Helsinki')).toBeNull(); // the hour the clock skips
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('the public facts', () => {
  const refusal = (raw: unknown): CompanyPublicError => {
    try { parseFactsInput(raw); } catch (e) { return e as CompanyPublicError; }
    throw new Error('the facts were taken');
  };

  it('refuses a field it does not know, two services with one id and a bookable service without a duration, naming each', () => {
    expect(refusal({ ...input, secret: 1 }).code).toBe('INVALID_PUBLIC_FACTS');
    expect(JSON.stringify(refusal({ ...input, services: [input.services[0], input.services[0]] }).details)).toContain('two services share the id');
    expect(JSON.stringify(refusal({ ...input, services: [{ id: 'x', name: 'X', bookable: true }] }).details)).toContain('duration_minutes');
    expect(refusal({ ...input, time_zone: 'Nowhere/Land' }).status).toBe(400);
    expect(refusal({ ...input, opening_hours: { mon: [{ from: '17:00', to: '09:00' }] } }).status).toBe(400);
  });

  it('reads a stored value through the schema: unknown fields are dropped, and a value that is not facts is nothing', () => {
    const stored = factsOfValue({ ...facts, internal_note: 'do not serve' });
    expect(stored && 'internal_note' in stored).toBe(false);
    expect(factsOfValue({ hello: 'world' })).toBeNull();
    expect(factsOfValue(null)).toBeNull();
  });

  it('writes the facts as text with every weekday, and the booking lines only when booking is offered', () => {
    const links = { facts: 'https://node.example/v1/public/companies/alice-salon', slots: 'https://node.example/s', book: 'https://node.example/b' };
    const text = factsAsText(facts, links);
    expect(text).toContain('Monday: 09:00 to 12:00, 13:00 to 17:00');
    expect(text).toContain('Sunday: closed');
    expect(text).not.toContain('Book a time');
    expect(factsAsText({ ...facts, booking: { offered: true, approval: 'owner', min_notice_minutes: 0, max_days_ahead: 5 } }, links)).toContain('waits for the company to accept it');
  });

  it('keeps a booking setting that is not sent, and refuses one it does not know', () => {
    const one = mergeSettings(DEFAULT_SETTINGS, { approval: 'owner' }, 'now');
    expect(one.booking).toMatchObject({ approval: 'owner', enabled: false, slot_step_minutes: 30 });
    expect(() => mergeSettings(DEFAULT_SETTINGS, { ai_answers: true }, 'now')).toThrow(CompanyPublicError);
    expect(bookingInfoOf({ ...one, booking: { ...one.booking, enabled: true } }).offered).toBe(false); // no workspace yet
  });
});
