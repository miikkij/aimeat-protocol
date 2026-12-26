/**
 * @file calendar/near.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the walk of a recurrence may start. A rule without COUNT gives the same dates from any later
 *   period of its own cycle, so the engine starts a period or two before the asked range and not at the first day of
 *   the series. A rule with COUNT is walked from its first day, because its dates are counted, but a date before the
 *   range costs a comparison and no time zone work: the only thing the count needs is whether the local time exists,
 *   and the skipped hours of a zone are looked up once a year.
 * @structure nearStart(opts, startWall, targetWall) · untilTest(rrule, until, event) · gapTest(timeZone)
 * @version-history
 *   v1.0.0 - 2026-12-26 - Written for repeats that began long ago; the last day of a repeat whose UNTIL is written in
 *     another form than its start is kept.
 */
import * as rruleModule from 'rrule';
import { Temporal, fromInstant } from './time.js';
const RRule = rruleModule.RRule ?? /** @type {any} */ (rruleModule).default.RRule;

const DAY = 864e5;
const UNIT = { [RRule.WEEKLY]: 7 * DAY, [RRule.DAILY]: DAY, [RRule.HOURLY]: 36e5, [RRule.MINUTELY]: 6e4, [RRule.SECONDLY]: 1e3 };
/** The BY-time parts coarser than the one a sub-daily rule steps. The engine leaves the rule's own cycle to reach them. */
const COARSER = { [RRule.HOURLY]: [], [RRule.MINUTELY]: ['byhour'], [RRule.SECONDLY]: ['byhour', 'byminute'] };
const DAY_PARTS = ['byweekno', 'byyearday', 'bymonthday', 'byweekday', 'byeaster'];
const has = v => v != null && (!Array.isArray(v) || v.length > 0);

/**
 * The rule and the start to give the engine for a range that begins at `targetWall`: a later period of the same cycle,
 * at least one whole period before the range, or the rule as it is when nothing can be left out. What the engine would
 * have read from the first day (the day of the month, the month) is then written into the rule.
 * @param {any} opts rrule options without COUNT and UNTIL @param {number} startWall @param {number} targetWall
 * @returns {{ opts: any, startWall: number }}
 */
export function nearStart(opts, startWall, targetWall) {
  const same = { opts, startWall }, interval = opts.interval || 1;
  if (targetWall <= startWall) return same;
  if (opts.freq === RRule.YEARLY || opts.freq === RRule.MONTHLY) {
    const a = new Date(startWall), b = new Date(targetWall), yearly = opts.freq === RRule.YEARLY;
    const apart = yearly ? b.getUTCFullYear() - a.getUTCFullYear()
      : (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
    const skip = (Math.floor(apart / interval) - 1) * interval;
    if (skip <= 0) return same;
    const next = { ...opts };
    if (!DAY_PARTS.some(k => has(opts[k]))) {
      next.bymonthday = a.getUTCDate();
      if (yearly && !has(opts.bymonth)) next.bymonth = a.getUTCMonth() + 1;
    }
    // The first day of the period: a start on the 31st has no day of its own in the month it moves to.
    const at = new Date(startWall);
    at.setUTCDate(1);
    if (yearly) at.setUTCFullYear(a.getUTCFullYear() + skip, 0, 1); else at.setUTCMonth(a.getUTCMonth() + skip);
    return { opts: next, startWall: at.getTime() };
  }
  if ((COARSER[opts.freq] || []).some(k => has(opts[k]))) return same;
  const step = UNIT[opts.freq] * interval, skip = Math.floor((targetWall - startWall) / step) - 1;
  return skip > 0 ? { opts, startWall: startWall + skip * step } : same;
}

/**
 * Whether a date of the series is past its UNTIL. UNTIL is meant in the form of the start, and files and forms write it
 * in others: a day alone for a series with a time means that whole day, and a moment for a series of whole days means
 * the day it falls on in the event's zone (midnight UTC: the day written, which is how some programs write a day).
 * @param {string} rrule @param {Date|undefined} until @param {{allDay: boolean, timeZone: string}} event
 * @returns {{ past: (wall: number, ms: () => number) => boolean, clear: number }} clear: every date before it is within
 */
export function untilTest(rrule, until, event) {
  if (!until) return { past: () => false, clear: Infinity };
  const [, time, utc] = /UNTIL=\d{8}(T\d{6})?(Z)?/i.exec(rrule) || [];
  const at = until.getTime();
  if (time && utc && !event.allDay) return { past: (wall, ms) => ms() > at, clear: at - 2 * DAY };
  let last = at;
  if (!time && !event.allDay) last = at + DAY - 1;
  else if (event.allDay && utc && at % DAY) last = Date.parse(fromInstant(until.toISOString(), event.timeZone).slice(0, 10) + 'T00:00:00Z');
  return { past: wall => wall > last, clear: last };
}

const gapsOf = new Map();
/** The clock times the zone skips in one year, as wall-clock milliseconds: [first, end). */
function gapsIn(timeZone, year) {
  const key = timeZone + ' ' + year;
  let gaps = gapsOf.get(key);
  if (gaps) return gaps;
  gaps = [];
  // A day on both sides, so a change at the turn of the year is found from either.
  let at = Temporal.PlainDate.from({ year, month: 1, day: 1 }).subtract({ days: 2 }).toZonedDateTime(timeZone);
  const end = Date.UTC(year, 11, 31) + 2 * DAY;
  for (;;) {
    const next = at.getTimeZoneTransition('next');
    if (!next || next.epochMilliseconds > end) break;
    const before = next.subtract({ milliseconds: 1 }).offsetNanoseconds / 1e6, after = next.offsetNanoseconds / 1e6;
    if (after > before) gaps.push([next.epochMilliseconds + before, next.epochMilliseconds + after]);
    at = next;
  }
  if (gapsOf.size > 2000) gapsOf.clear();
  gapsOf.set(key, gaps);
  return gaps;
}

/** A test for one zone: is this clock time skipped by a clock change? @param {string} timeZone @returns {(wall: number) => boolean} */
export function gapTest(timeZone) {
  if (timeZone === 'UTC') return () => false;
  let year = NaN, gaps = [];
  return wall => {
    const y = new Date(wall).getUTCFullYear();
    if (y !== year) { year = y; gaps = gapsIn(timeZone, y); }
    return gaps.some(([a, b]) => wall >= a && wall < b);
  };
}
