/**
 * @file data/model-types.js
 * @description The field types of an app's data model whose value is more than one plain word: a text in
 *   several languages, several choices, a time of day, a month, a day of the month, a time zone and a local
 *   day and time with its zone. How each is read, written out and checked. No request is made here, and
 *   nothing here knows a kind: model-fields.js calls it for each field.
 *
 *   A TEXT IN SEVERAL LANGUAGES (`"languages": ["fi", "en"]`) is stored as `{ fi, en }`. An old record that
 *   holds a plain text is read in the first language of the list. The page shows its own language, else the
 *   next in the list that has words, and that stand-in is never written into the language it stands for.
 *
 *   A LOCAL TIME is what the clock on the wall says ("2027-01-03T10:00"), and another field holds the zone.
 *   A whole day is the day alone ("2027-01-03"). With `dayAfter` the end of a whole-day event is stored as the
 *   day after its last day, as calendars do, and people see the last day.
 * @structure langObject · langText · langOf · writeLang · backTo · manyOf · typeText · typeWrong · lastDay · dayOn · momentOf · zoneHere · emptyValue · isDay
 * @usage
 *   langText(fields.name, { fi: 'Koti' });              // "Koti" on an English page too
 *   momentOf('2027-01-03T10:00', 'Europe/Helsinki');    // "2027-01-03T08:00:00.000Z"
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { heldLang } from '../_core/lang.js';
import { calendar, dateTime, time } from '../_core/format.js';

/** @typedef {import('./model-fields.js').ModelField} ModelField */

const isObject = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
const none = (/** @type {any} */ v) => v === undefined || v === null || v === '';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Whether a day is one of the calendar: 2027-02-30 is not. @param {any} v */
export const isDay = (v) => { const d = DAY.test(String(v)) ? new Date(v + 'T12:00:00Z') : null; return !!d && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };

// ── Several languages ─────────────────────────────────────────────────────────────────────────

/** The languages of a text as an object; a plain text is in the first of the list. @param {ModelField} f @param {any} v @returns {Record<string, string>} */
export function langObject(f, v) {
  if (isObject(v)) return Object.assign({}, v);
  return none(v) ? {} : { [/** @type {string[]} */ (f.languages)[0]]: String(v) };
}

/** The language of the page when the field has it, else the first of the field. @param {ModelField} f @returns {string} */
export function langOf(f) {
  const all = /** @type {string[]} */ (f.languages);
  return all.indexOf(heldLang() || '') >= 0 ? heldLang() : all[0];
}

/** What the page shows, or with `lang` what that language shows: its own words, else the next in the list that has some. @param {ModelField} f @param {any} v @param {string} [lang] @returns {string} */
export function langText(f, v, lang) {
  const said = langObject(f, v);
  const order = [lang || langOf(f)].concat(/** @type {string[]} */ (f.languages));
  const has = order.find(function (l) { return typeof said[l] === 'string' && !!said[l].trim(); });
  return has ? said[has] : '';
}

/**
 * The text after a change. A plain text is the page's language; an object changes the languages it names and
 * an empty one empties its language. Null when no words are left.
 * @param {ModelField} f @param {any} was @param {any} given
 */
export function writeLang(f, was, given) {
  const out = langObject(f, was);
  const change = isObject(given) ? given : { [langOf(f)]: given };
  Object.keys(change).forEach(function (l) {
    const v = change[l];
    if (none(v) || !String(v).trim()) delete out[l]; else out[l] = String(v);
  });
  return Object.keys(out).length ? out : null;
}

/**
 * What a save gives a field to put it back as it was: a language or an inner value that was not there is
 * emptied, because a save of a part keeps the others.
 * @param {ModelField|undefined} f @param {any} was
 */
export function backTo(f, was) {
  const parts = f && (f.languages || (f.type === 'object' && f.fields ? Object.keys(f.fields) : null));
  if (!f || !parts) return was === undefined ? null : was;
  /** @type {any} */
  const out = {};
  parts.forEach(function (n) { out[n] = null; });
  return Object.assign(out, f.languages ? langObject(f, was) : isObject(was) ? was : {});
}

// ── Several choices ───────────────────────────────────────────────────────────────────────────

/** The chosen values, each once, in the order of the options; a value outside them stays, last. @param {ModelField} f @param {any} v @returns {any[]} */
export function manyOf(f, v) {
  const given = none(v) ? [] : Array.isArray(v) ? v : [v];
  const own = f.numbers ? given.map(function (x) { return x !== '' && Number.isFinite(Number(x)) ? Number(x) : x; }) : given;
  const all = (f.options || []).map(function (o) { return o.value; });
  const known = all.filter(function (x) { return own.indexOf(x) >= 0; });
  return known.concat(own.filter(function (x, i) { return all.indexOf(x) < 0 && own.indexOf(x) === i; }));
}

// ── Days, times and zones ─────────────────────────────────────────────────────────────────────

/** A day `n` days on. @param {string} day @param {number} n @returns {string} */
export function dayOn(day, n) {
  const d = new Date(day.slice(0, 10) + 'T12:00:00Z');
  if (Number.isNaN(d.getTime())) return day;
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The day a person means by a stored whole-day end: the last one. A moment is given back as it is. @param {ModelField} f @param {any} v */
export function lastDay(f, v) { return f.dayAfter && DAY.test(String(v)) ? dayOn(String(v), -1) : v; }

/** The zone of this device. @returns {string} */
export function zoneHere() {
  // eslint-disable-next-line aimeat/no-raw-locale-format -- reads the device's zone; no reader sees a text from it
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** @param {any} v @returns {boolean} */
export function isZone(v) {
  if (typeof v !== 'string' || !v) return false;
  // eslint-disable-next-line aimeat/no-raw-locale-format -- asks whether the zone exists; an unknown name throws RangeError
  try { return !!new Intl.DateTimeFormat('en', { timeZone: v }); } catch (e) {
    if (e instanceof RangeError) return false;
    throw e;
  }
}

/** How far a zone's clock is from UTC at a moment, in milliseconds. @param {number} at @param {string} zone */
function ahead(at, zone) {
  // eslint-disable-next-line aimeat/no-raw-locale-format -- reads the numbers of a zone's clock; no reader sees a text from it
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(at));
  const n = function (/** @type {string} */ type) { const p = parts.find(function (x) { return x.type === type; }); return Number(p && p.value); };
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(at / 1000) * 1000;
}

/**
 * The instant a local day and time is in its zone, as ISO; a day alone is its midnight. An hour that the
 * change to summer time skips is read as the hour after it. Null when either cannot be read.
 * @param {any} v @param {any} [zone]  empty means UTC @returns {string|null}
 */
export function momentOf(v, zone) {
  const s = String(v == null ? '' : v);
  if (!isDay(s) && !(LOCAL.test(s) && isDay(s.slice(0, 10)))) return null;
  const at = Date.parse((s.length === 10 ? s + 'T00:00' : s) + 'Z');
  const z = zone || 'UTC';
  if (!isZone(z)) return null;
  const first = at - ahead(at, z);
  const second = at - ahead(first, z);
  const right = [first, second].find(function (t) { return t + ahead(t, z) === at; });
  return new Date(right === undefined ? Math.max(first, second) : right).toISOString();
}

/** A local value as it is stored: a moment becomes a day while the whole-day field is on, and an end the day after. @param {ModelField} f @param {any} v @param {any} rec @returns {any} */
export function localAs(f, v, rec) {
  if (!f.allDay || !rec || !rec[f.allDay] || !LOCAL.test(String(v))) return v;
  return dayOn(String(v), f.dayAfter ? 1 : 0);
}

const HOURS = { hour: '2-digit', minute: '2-digit' };
const TO_THE_MINUTE = { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' };

/** A value of one of these types as a person reads it, or null for a type that is not here. @param {ModelField} f @param {any} v @returns {string|null} */
export function typeText(f, v) {
  switch (f.type) {
    // The clock on the wall is written as it is, so it is read as UTC and shown as UTC.
    case 'time': return HOUR.test(String(v)) ? time('2000-01-01T' + v + ':00Z', Object.assign({ timeZone: 'UTC' }, HOURS)) : String(v);
    case 'month': return MONTH.test(String(v)) ? calendar(v + '-01', { month: 'long', year: 'numeric' }) : String(v);
    case 'monthday': case 'zone': return String(v);
    case 'localtime': return DAY.test(String(v)) ? calendar(lastDay(f, v)) : LOCAL.test(String(v)) ? dateTime(v + 'Z', Object.assign({ timeZone: 'UTC' }, TO_THE_MINUTE)) : String(v);
    default: return null;
  }
}

/** Which sentence says what is wrong with a value of one of these types, or null. @param {ModelField} f @param {any} v @param {any} rec @returns {'time'|'month'|'monthday'|'zone'|'date'|null} */
export function typeWrong(f, v, rec) {
  switch (f.type) {
    case 'time': return HOUR.test(String(v)) ? null : 'time';
    case 'month': return MONTH.test(String(v)) ? null : 'month';
    case 'monthday': return Number.isInteger(v) && v >= 1 && v <= 31 ? null : 'monthday';
    case 'zone': return isZone(v) ? null : 'zone';
    case 'localtime': {
      const whole = !!(f.allDay && rec && rec[f.allDay]);
      return whole ? (isDay(v) ? null : 'date') : LOCAL.test(String(v)) && isDay(String(v).slice(0, 10)) ? null : 'time';
    }
    default: return null;
  }
}

/** Whether a field holds nothing: a text with words in no language and an object of empty values hold nothing either. @param {ModelField|undefined} f @param {any} v @returns {boolean} */
export function emptyValue(f, v) {
  if (none(v) || (Array.isArray(v) && !v.length)) return true;
  if (!f || !isObject(v)) return false;
  if (f.languages) return !langText(f, v);
  if (f.type !== 'object' || !f.fields) return false;
  const inner = f.fields;
  return Object.keys(v).every(function (k) { return emptyValue(inner[k], v[k]); });
}
