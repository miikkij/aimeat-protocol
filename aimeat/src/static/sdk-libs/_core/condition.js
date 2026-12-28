/**
 * @file _core/condition.js
 * @description When a field of a form or of the data model applies: only while other fields hold
 *   certain values. The form (atelier/form.js) and the data model (data/model-fields.js) read the same
 *   condition, so a field a form leaves out is not asked for when the record is saved.
 *
 *   { state: 'back' }            the value is this one
 *   { state: ['out', 'late'] }   one of these
 *   { insured: true }            on, or filled in; false is off, or empty
 *   { due: { before: 'today' } } a day before or `after` another: a date, 'today', 'today+7' or 'now'
 *   { heard: { before: 'now-4h' } } a moment against one said from now: 'now-30m', 'now-4h', 'now+1d'
 *   { stock: { under: 5 } }      a number `under`, `over`, at least (`min`) or at most (`max`) this
 *   { state: { not: 'back' } }   anything else, an empty field too
 *   { stock: { under: { field: 'limit' } } }   compared with another field of the same record
 *   { a: …, b: … }               all of them
 *   (values) => boolean          the app's own answer; a data model takes the object form only
 * @structure isFilled(v) · dayWord(word) · momentWord(word) · holds(when, values) · hiddenAmong(fields, valuesWithout)
 * @usage if (!holds(field.when, values)) skip(field);
 * @version-history
 *   v1.3.0 — 2026-12-28 — A moment said from now in minutes, hours or days ('now-4h').
 *   v1.2.0 — 2026-12-26 — A time of day and a month are compared as such, and a value with parts (a text in several
 *     languages) is held against each of them.
 *   v1.1.0 — 2026-12-25 — Days and numbers compared (before, after, under, over, min, max) and `not`, for
 *     the conditions a data model names.
 *   v1.0.0 — 2026-12-25 — Initial (wish-atelier-taso-2-puuttuvat-lomakkeen-ja-valikon-asiat).
 */

const isParts = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Whether a value says something: 0 does; an off switch, an empty text, an empty list and an object of nothing but these do not. @param {any} v @returns {boolean} */
export function isFilled(v) {
  if (isParts(v)) return Object.keys(v).some(function (k) { return isFilled(v[k]); });
  return !(v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length));
}

/** A moment said from now: 'now', 'now+2h', 'now-30m', 'now+1d'. */
export const FROM_NOW = /^now(?:([+-]\d{1,5})([mhd]))?$/;
const LASTS = /** @type {Record<string, number>} */ ({ m: 60000, h: 3600000, d: 86400000 });

/** 'now', 'now+2h', 'now-30m' or 'now+1d' as a stored moment; anything else as it is. @param {any} word */
export function momentWord(word) {
  const m = FROM_NOW.exec(String(word));
  return m ? new Date(Date.now() + Number(m[1] || 0) * (LASTS[m[2]] || 0)).toISOString() : word;
}

const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
const dayText = (/** @type {Date} */ d) => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());

/** 'today', 'today+7' or 'today-1' as YYYY-MM-DD on this device; anything else as it is. @param {any} word */
export function dayWord(word) {
  const m = /^today([+-]\d{1,5})?$/.exec(String(word));
  if (!m) return word;
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + Number(m[1] || 0));
  return dayText(d);
}

/** Whether day or moment `a` comes before `b`: two moments to the second, anything else by the day. @param {any} a @param {any} b */
function earlier(a, b) {
  const at = String(momentWord(dayWord(b)));
  const day = function (/** @type {string} */ v) { return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : dayText(new Date(v)); };
  const own = String(a);
  if (/^\d{2}:\d{2}$/.test(own)) return own < at;
  if (/^\d{4}-\d{2}$/.test(own)) return own < at.slice(0, 7);
  if (own.length > 10 && at.length > 10) return new Date(own).getTime() < new Date(at).getTime();
  return day(own) < day(at);
}

/** One field against `{ before, after, under, over, min, max, not }`. @param {any} r @param {any} v @param {Record<string, any>} values */
function within(r, v, values) {
  return Object.keys(r).every(function (how) {
    const to = r[how] && typeof r[how] === 'object' && !Array.isArray(r[how]) ? values[r[how].field] : r[how];
    if (how === 'not') return ![].concat(to).some(function (w) { return String(w) === String(v == null ? '' : v); });
    if (v === undefined || v === null || v === '' || to === undefined || to === null || to === '') return false;
    if (how === 'before') return earlier(v, to);
    if (how === 'after') return FROM_NOW.test(String(to)) ? !earlier(v, to) : /^\d{4}-\d{2}$/.test(String(v)) ? String(dayWord(to)).slice(0, 7) < String(v) : earlier(dayWord(to), v);
    const n = Number(v);
    const m = Number(to);
    if (how === 'under') return n < m;
    if (how === 'over') return n > m;
    if (how === 'min') return n >= m;
    if (how === 'max') return n <= m;
    return false;
  });
}

/** @param {any} when @param {Record<string, any>} values @returns {boolean} */
export function holds(when, values) {
  if (!when) return true;
  if (typeof when === 'function') return !!when(values);
  return Object.keys(when).every(function (name) {
    const wanted = when[name];
    const v = values[name];
    if (typeof wanted === 'boolean') return isFilled(v) === wanted;
    if (wanted && typeof wanted === 'object' && !Array.isArray(wanted)) return within(wanted, v, values);
    if (!isFilled(v)) return false;
    // A control holds a number or a choice as text, so the two are compared as text.
    const held = (Array.isArray(v) ? v : isParts(v) ? Object.values(v) : [v]).map(String);
    return [].concat(wanted).some(function (w) { return held.indexOf(String(w)) >= 0; });
  });
}

/**
 * The names of the fields whose condition does not hold. A field that is left out has no value, so one
 * that depends on it is left out too.
 * @param {Array<{ name: string, when?: any }>} fields
 * @param {(hidden: Set<string>) => Record<string, any>} valuesWithout  the values of the fields that are not left out
 * @returns {Set<string>}
 */
export function hiddenAmong(fields, valuesWithout) {
  /** @type {Set<string>} */
  const hidden = new Set();
  const asked = fields.filter(function (f) { return f && f.when; });
  for (let more = asked.length > 0; more;) {
    more = false;
    const values = valuesWithout(hidden);
    asked.forEach(function (f) {
      if (hidden.has(f.name) || holds(f.when, values)) return;
      hidden.add(f.name);
      more = true;
    });
  }
  return hidden;
}
