/**
 * @file atelier/records-data.js
 * @description What the records component reads from an app's own records, with no element in it:
 *   the field binding (a field name, a dotted path, several names, or a function), calendar days,
 *   the leading mark a record's dates give it, the time axis of the timeline layout, and the list of
 *   fields each place reads (`fieldUse`), which answers "what does this component show when the data
 *   model changes" without running the page.
 * @structure bind(field) · valueOf(rec, field) · textOf(rec, field) · dayOf(v) · dayNo(day) ·
 *   dayText(day, year) · whenOf(rec, fields) · markOf(rec, spec, today) · axisOf(recs, fields, today) ·
 *   fieldUse(recs, spec)
 * @usage
 *   textOf(loan, { from: ['whoName', 'home'] });          // "Matti Virtanen, B 14"
 *   markOf(loan, { mark: 'due', fields }, '2026-12-24');  // { text: '3', unit: 'days late', tone: 'err' }
 * @version-history
 *   v0.80.0 — 2026-12-25 — A data model's end day is counted only while the record can still be late.
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-rivikomponentti).
 */
import { calendar, num } from '../_core/format.js';
import { tr } from './records-i18n.js';

/**
 * Where one place of the component gets its content. A string is a field name or a dotted path.
 * @typedef {string | ((rec: any) => any) | {
 *   from?: string | string[],
 *   show?: (rec: any) => any,
 *   label?: string | (() => string),
 * }} Field
 */

/**
 * @typedef {object} Mark
 * @property {string} text  the figure or the word
 * @property {string} [unit]  the small line under it
 * @property {'ok'|'warn'|'err'|'quiet'} [tone]
 * @property {boolean} [word]  a word, drawn smaller than a figure
 */

const DAY_MS = 86400000;

/** One field's declaration in one shape. @param {Field|null|undefined} field */
export function bind(field) {
  if (field == null) return null;
  if (typeof field === 'string') return { from: [field], show: null, label: null };
  if (typeof field === 'function') return { from: [], show: field, label: null };
  const from = field.from == null ? [] : (Array.isArray(field.from) ? field.from : [field.from]);
  return { from: from, show: field.show || null, label: field.label || null };
}

/** A dotted path read off a record; undefined when any step is missing. */
function read(rec, path) {
  if (rec == null) return undefined;
  if (Object.prototype.hasOwnProperty.call(rec, path)) return rec[path];
  return path.split('.').reduce(function (at, step) { return at == null ? undefined : at[step]; }, rec);
}

/**
 * The value one place shows for a record: the app's `show` when it has one, else the field, else
 * the fields that hold something, joined with a comma.
 * @param {any} rec @param {Field|null|undefined} field @returns {any}
 */
export function valueOf(rec, field) {
  const b = bind(field);
  if (!b) return null;
  if (b.show) return b.show(rec);
  if (b.from.length === 1) return read(rec, b.from[0]);
  return b.from.map(function (p) { return read(rec, p); })
    .filter(function (v) { return v != null && v !== ''; }).join(', ');
}

/** The same value as text; a node or an object has none. @returns {string} */
export function textOf(rec, field) {
  const v = valueOf(rec, field);
  if (typeof v === 'string') return v;
  return typeof v === 'number' ? num(v) : '';
}

/** The declared label of a place, or null. @param {Field|null|undefined} field @returns {string|null} */
export function labelOf(field) {
  const b = bind(field);
  if (!b || !b.label) return null;
  return typeof b.label === 'function' ? b.label() : b.label;
}

/**
 * A calendar day as YYYY-MM-DD: a day string as it is, a moment as the day it is on the reader's
 * clock, anything else null.
 * @param {any} v @returns {string|null}
 */
export function dayOf(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  if (typeof v !== 'number' && !(v instanceof Date) && !/^\d{4}-\d{2}-\d{2}T/.test(String(v))) return null;
  const d = new Date(v);
  if (!Number.isFinite(d.getTime())) return null;
  const two = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}

/** The day's number, so two days subtract to whole days whatever the clocks did between them. */
export function dayNo(day) {
  const p = day.split('-').map(Number);
  return Math.round(Date.UTC(p[0], p[1] - 1, p[2]) / DAY_MS);
}

/** A day `n` days after the day numbered 0. @returns {string} */
function dayAt(no) { return new Date(no * DAY_MS).toISOString().slice(0, 10); }

/** A day in the reader's own format, with or without its year. */
export function dayText(day, year) {
  return calendar(day, year === false
    ? { day: 'numeric', month: 'numeric' }
    : { day: 'numeric', month: 'numeric', year: 'numeric' });
}

/** The record's own first and last day. */
function spanOf(rec, fields) {
  return { start: dayOf(valueOf(rec, fields.start)), end: dayOf(valueOf(rec, fields.end)) };
}

/**
 * The date line: `fields.when` when the app gives one; else the labelled day (the end's label
 * wins, "Return 24/12/2026"); else the span.
 * @param {any} rec @param {any} fields @returns {{ label: string|null, value: any }}
 */
export function whenOf(rec, fields) {
  if (fields.when) return { label: labelOf(fields.when), value: valueOf(rec, fields.when) };
  const s = spanOf(rec, fields);
  const endLabel = labelOf(fields.end);
  if (s.end && endLabel) return { label: endLabel, value: dayText(s.end) };
  const startLabel = labelOf(fields.start);
  // With no last day, the first one is never shown as if it were the labelled last one.
  if (s.start && !s.end) return endLabel && !startLabel ? { label: null, value: null } : { label: startLabel, value: dayText(s.start) };
  if (!s.end) return { label: null, value: null };
  if (!s.start || s.start === s.end) return { label: null, value: dayText(s.end) };
  const sameYear = s.start.slice(0, 4) === s.end.slice(0, 4);
  return { label: null, value: dayText(s.start, !sameYear) + ' – ' + dayText(s.end) };
}

/** Whether the end day still means something: a data model's conditions say when a thing is late (model-bind.js). */
function runs(rec, fields) { return !fields.end || typeof fields.end.runs !== 'function' || fields.end.runs(rec); }

/** What the dates say about a record today: late, today, tomorrow, days left, or not begun. */
function dueMark(rec, fields, today) {
  const s = spanOf(rec, fields);
  if (s.start && dayNo(s.start) > dayNo(today)) {
    return { text: dayText(s.start, false), unit: tr('starts') };
  }
  // What is over is neither late nor due: its day is on the date line, and nothing is counted.
  if (!runs(rec, fields)) return null;
  if (!s.end) return s.start ? { text: tr('noEnd'), word: true, tone: 'quiet' } : null;
  const n = dayNo(s.end) - dayNo(today);
  if (n === 0) return { text: tr('today'), word: true, tone: 'warn' };
  if (n === 1) return { text: tr('tomorrow'), word: true };
  if (n > 0) return { text: num(n), unit: tr('left') };
  return { text: num(-n), unit: tr(n === -1 ? 'late.one' : 'late'), tone: 'err' };
}

/**
 * The leading mark. `spec.mark` is a rule's name ('due', 'date', 'state'), a field, a function, or
 * false for none. A function that answers undefined leaves the record to the 'due' rule, so an app
 * names only its own cases.
 * @param {any} rec @param {{ mark?: any, fields: any }} spec @param {string} today
 * @returns {Mark|null}
 */
export function markOf(rec, spec, today) {
  const rule = spec.mark === undefined ? 'due' : spec.mark;
  if (rule === false || rule === null || rule === 'none') return null;
  if (rule === 'due') return /** @type {Mark|null} */ (dueMark(rec, spec.fields, today));
  if (rule === 'date') {
    const s = spanOf(rec, spec.fields);
    const day = s.start || s.end;
    return day ? { text: dayText(day, false) } : null;
  }
  const v = rule === 'state' ? valueOf(rec, spec.fields.state)
    : typeof rule === 'function' ? rule(rec) : valueOf(rec, rule);
  if (v === undefined && typeof rule === 'function') {
    return /** @type {Mark|null} */ (dueMark(rec, spec.fields, today));
  }
  if (v == null || v === '') return null;
  if (typeof v === 'object') return v.text == null ? null : v;
  return typeof v === 'number' ? { text: num(v) } : { text: String(v), word: true };
}

/**
 * The time axis over every record with a day, today included, with at most eight labelled days.
 * @param {any[]} recs @param {any} fields @param {string} today
 * @returns {{ at: (day: string) => number, span: (rec: any) => { from: number, to: number, late: number, open: boolean }|null,
 *   ticks: { day: string, at: number, today?: boolean, minor?: boolean }[], today: number }}  every number is a share of the width, 0 to 100
 */
export function axisOf(recs, fields, today) {
  const now = dayNo(today);
  let lo = now;
  let hi = now;
  recs.forEach(function (rec) {
    const s = spanOf(rec, fields);
    [s.start, s.end].forEach(function (day) {
      if (!day) return;
      lo = Math.min(lo, dayNo(day));
      hi = Math.max(hi, dayNo(day));
    });
  });
  const days = hi - lo + 1;
  const step = Math.max(1, Math.ceil(days / 7));
  const place = function (no) { return (no - lo) / days * 100; };
  // Today is always named, so a day beside it gives way: always when they would touch, and on a
  // narrow axis (minor) sooner, together with every second day.
  const mid = place(now) + 50 / days;
  /** @type {{ day: string, at: number, today?: boolean, minor?: boolean }[]} */
  const ticks = [];
  for (let no = lo, i = 0; no <= hi; no += step, i++) {
    const far = Math.abs(place(no) - mid);
    if (far > 9) ticks.push({ day: dayAt(no), at: place(no), minor: i % 2 === 1 || far < 26 });
  }
  ticks.push({ day: today, at: mid, today: true });
  return {
    at: function (day) { return place(dayNo(day)); },
    span: function (rec) {
      const s = spanOf(rec, fields);
      const first = s.start || s.end;
      if (!first) return null;
      const from = dayNo(first);
      // A span with no last day runs to the end of the axis; one that is late runs on to today.
      const to = s.end ? Math.max(from, dayNo(s.end)) + 1 : hi + 1;
      const late = s.end && now >= to && runs(rec, fields) ? now + 1 : to;
      return { from: place(from), to: place(to), late: place(late), open: !s.end };
    },
    ticks: ticks,
    today: mid,
  };
}

/**
 * Which of the record's fields each place reads. A named field is known from the declaration; a
 * function is called on the records at hand through a recorder that notes the fields it asks for, so
 * the answer covers the branches those records reach. Nothing on the page changes.
 * @param {any[]} recs @param {any} spec  the component's spec
 * @returns {Record<string, string[]>}
 */
export function fieldUse(recs, spec) {
  /** @type {Record<string, string[]>} */
  const out = {};
  const note = function (place, name) {
    const list = out[place] || (out[place] = []);
    if (list.indexOf(name) < 0) list.push(name);
  };
  const trace = function (place, fn) {
    if (typeof fn !== 'function') return;
    recs.slice(0, 50).forEach(function (rec) {
      if (rec == null || typeof rec !== 'object') return;
      const seen = new Proxy(rec, { get: function (target, name) {
        if (typeof name === 'string' && name in target) note(place, name);
        return target[name];
      } });
      try { fn(seen); } catch (e) {
        console.warn('[atelier] records: the fields of "' + place + '" could not be read for one record', e);
      }
    });
  };
  const place = function (name, field) {
    const b = bind(field);
    if (!b) return;
    b.from.forEach(function (p) { note(name, p); });
    if (b.show) trace(name, b.show);
  };
  const fields = spec.fields || {};
  const rule = spec.mark === undefined ? 'due' : spec.mark;
  // The days are read by three places: the date line, the bar of the timeline, and the mark that
  // counts from them (a function counts too, for the records it leaves to 'due').
  const dayPlaces = [fields.when ? null : 'when', 'track',
    rule === 'due' || rule === 'date' || typeof rule === 'function' ? 'mark' : null].filter(Boolean);
  Object.keys(fields).forEach(function (name) {
    const field = fields[name];
    if (Array.isArray(field)) field.forEach(function (f) { place(name, f); });
    else if (name === 'start' || name === 'end') dayPlaces.forEach(function (p) { place(/** @type {string} */ (p), field); });
    else place(name, field);
  });
  if (typeof rule === 'function') trace('mark', rule);
  else if (rule === 'state') place('mark', fields.state);
  else if (rule && ['due', 'date', 'none'].indexOf(rule) < 0) place('mark', rule);
  if (typeof spec.actions === 'function') trace('actions', spec.actions);
  else (spec.actions || []).forEach(function (a) {
    trace('actions', a.when);
    trace('actions', a.label);
    trace('actions', a.ask);
    trace('actions', a.done);
  });
  return out;
}
