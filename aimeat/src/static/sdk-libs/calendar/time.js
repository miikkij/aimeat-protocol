/**
 * @file calendar/time.js
 * @description Civil dates and IANA zones. Authored gaps are refused; repeated hours use the first instant.
 * @version-history v1.0.0 - 2026-09-18 - Shared browser and server calendar arithmetic.
 *   v1.1.0 - 2026-12-26 - settle(): the instant of an authored time that a clock change skips, moved past the gap. The
 *     offset of a zone is looked up once a day and kept, so drawing hundreds of occurrences costs arithmetic.
 */
import { Temporal } from '@js-temporal/polyfill';
export { Temporal };

export function local(value, allDay = false) {
  if (typeof value !== 'string') throw new TypeError('A date must be an ISO string');
  if (allDay) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new RangeError('All-day dates use YYYY-MM-DD');
    return Temporal.PlainDate.from(value).toString();
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) throw new RangeError('Local times use YYYY-MM-DDTHH:mm:ss without an offset');
  return Temporal.PlainDateTime.from(value).toString({smallestUnit:'second'});
}

export function zoned(value, timeZone = 'UTC') {
  const plain = Temporal.PlainDateTime.from(value.length === 10 ? value + 'T00:00:00' : local(value));
  const date = plain.toZonedDateTime(timeZone, {disambiguation:'earlier'});
  if (!date.toPlainDateTime().equals(plain)) throw new RangeError('Local time does not exist in ' + timeZone + ': ' + value);
  return date;
}
/**
 * The instant of an authored clock time. A time the zone skips is read with the offset before the gap (RFC 5545 3.3.5):
 * 03:30 on the spring night is 04:30. `moved` says that this happened.
 * @param {string} value @param {string} timeZone @returns {{ ms: number, moved: boolean }}
 */
export function settle(value, timeZone = 'UTC') {
  const wall = wallMs(value), offset = steadyOffset(timeZone, wall);
  if (offset !== null) return {ms:wall - offset,moved:false};
  const plain = Temporal.PlainDateTime.from(value.length === 10 ? value + 'T00:00:00' : value);
  const date = plain.toZonedDateTime(timeZone, {disambiguation:'compatible'});
  return {ms:date.epochMilliseconds,moved:!date.toPlainDateTime().equals(plain)};
}
/** The clock time of a moment in a zone, 'YYYY-MM-DDTHH:mm:ss'. @param {number} ms @param {string} timeZone */
export function wallAt(ms, timeZone = 'UTC') {
  const offset = steadyOffset(timeZone, ms);
  if (offset !== null && ms >= FIRST_MS && ms < LAST_MS) return wallString(Math.floor((ms + offset) / 1000) * 1000);
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone).toPlainDateTime().toString({smallestUnit:'second'});
}
/** From the second day of the year 0 to the last but one of 9999: a Date writes these as Temporal does, in any zone. */
const FIRST_MS = -621671328e5, LAST_MS = 2534022144e5;
const DAY = 864e5, offsets = new Map();
/** The zone's offset at the start of a UTC day, in milliseconds. */
function offsetOn(timeZone, day) {
  const key = timeZone + ' ' + day;
  let offset = offsets.get(key);
  if (offset === undefined) {
    offset = Temporal.Instant.fromEpochMilliseconds(day * DAY).toZonedDateTimeISO(timeZone).offsetNanoseconds / 1e6;
    if (offsets.size > 20000) offsets.clear();
    offsets.set(key, offset);
  }
  return offset;
}
/** The offset from the day before to the day after `ms` (a moment or a clock time), or null when it changes there. */
function steadyOffset(timeZone, ms) {
  if (timeZone === 'UTC') return 0;
  const day = Math.floor(ms / DAY), before = offsetOn(timeZone, day - 1);
  return before === offsetOn(timeZone, day + 2) ? before : null;
}
export function toInstant(value, timeZone = 'UTC') {
  const at = settle(local(value.length === 10 ? value + 'T00:00:00' : value),timeZone);
  if (at.moved) throw new RangeError('Local time does not exist in ' + timeZone + ': ' + value);
  return iso(at.ms);
}
export function fromInstant(value, timeZone = 'UTC') {
  return wallAt(instantMs(value),timeZone);
}
export function instantMs(value) { return Temporal.Instant.from(value).epochMilliseconds; }
export function iso(ms) {
  // A whole second of the years 0 to 9999 reads the same from Date, which costs far less.
  if (ms % 1000 === 0 && ms >= FIRST_MS && ms < LAST_MS) return new Date(ms).toISOString().slice(0,19) + 'Z';
  return Temporal.Instant.fromEpochMilliseconds(ms).toString();
}
export function wallMs(value) { return Date.parse(value.length === 10 ? value + 'T00:00:00Z' : value + 'Z'); }
export function wallString(ms, allDay = false) { return new Date(ms).toISOString().slice(0,allDay ? 10 : 19); }
export function week(value) {
  const d = Temporal.PlainDate.from(value);
  return {year:d.yearOfWeek,week:d.weekOfYear};
}
export function rangeMs(options) {
  const from = instantMs(options.from), to = instantMs(options.to);
  if (to <= from) throw new RangeError('Range end must be after its start');
  return {from,to};
}
