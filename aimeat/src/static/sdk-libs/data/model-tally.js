/**
 * @file data/model-tally.js
 * @description Figures out of an app's records: how many, how much, by what and over which time. A
 *   chart, a row of figures and the app's own code read the same answer, so a sum is worked out in one
 *   place and follows the records.
 *
 *   A group comes from a field: the values of a choice in the order the model lists them, the name of
 *   the record a ref points at, each value of a list, or a stretch of time (`step`) for a date. A date
 *   leaves no month out: one in which nothing happened is there with a zero.
 * @structure amountOf(col, rows, opts) · tallyOf(col, opts) · stepKey(day, step)
 * @usage
 *   model.loan.tally({ by: 'category' }).groups          // [{ key, label, value, count, tone }]
 *   model.sale.tally({ by: 'day', step: 'month', sum: 'price', last: 6 })
 * @version-history
 *   v1.0.1 — 2026-12-26 — Refs to one record of a public kind are one group, also when its maker's page wrote another id.
 *   v1.1.0 — 2026-12-26 — Groups by several choices, by a text in several languages, by a month and by a local day; a
 *     figure of a value inside an object (`sum: 'cash.amount'`).
 *   v1.0.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { calendar, num } from '../_core/format.js';
import { dayWord } from '../_core/condition.js';
import { fieldAt, plainText, say, valueAt } from './model-fields.js';
import { manyOf } from './model-types.js';

/** The most stretches of time one answer holds, so one wrong year does not make ten thousand months. */
const MOST_STEPS = 400;
const STEPS = ['day', 'week', 'month', 'quarter', 'year'];

const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
const dayText = (/** @type {Date} */ d) => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
/** A sum of decimals without the tail of a binary fraction (0.1 + 0.2). @param {number} n */
const tidy = (n) => Math.round(n * 1e6) / 1e6;
const blank = (/** @type {any} */ v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/** A stored date or moment as the day it is here, or null. @param {any} v */
function dayAt(v) {
  if (blank(v)) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return String(v);
  if (/^\d{4}-\d{2}$/.test(String(v))) return v + '-01';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : dayText(d);
}

/** The first day of the stretch a day belongs to: a week begins on Monday. @param {string} day @param {string} step */
export function stepKey(day, step) {
  if (step === 'day') return day;
  if (step === 'year') return day.slice(0, 4) + '-01-01';
  if (step === 'month') return day.slice(0, 7) + '-01';
  const d = new Date(day + 'T12:00:00');
  if (step === 'quarter') return d.getFullYear() + '-' + two(Math.floor(d.getMonth() / 3) * 3 + 1) + '-01';
  d.setDate(d.getDate() - (d.getDay() + 6) % 7);
  return dayText(d);
}

/** The first day of the stretch `n` steps away. @param {string} key @param {string} step @param {number} n */
export function stepOn(key, step, n) {
  const d = new Date(key + 'T12:00:00');
  if (step === 'day' || step === 'week') d.setDate(d.getDate() + n * (step === 'week' ? 7 : 1));
  else if (step === 'year') d.setFullYear(d.getFullYear() + n);
  else d.setMonth(d.getMonth() + n * (step === 'quarter' ? 3 : 1));
  return dayText(d);
}

/** What a stretch is called; the year is said where the answer spans more than one. @param {string} key @param {string} step @param {boolean} years */
function stepLabel(key, step, years) {
  if (step === 'year') return key.slice(0, 4);
  if (step === 'quarter') return 'Q' + (Math.floor((Number(key.slice(5, 7)) - 1) / 3) + 1) + (years ? ' ' + key.slice(0, 4) : '');
  if (step === 'month') return calendar(key, years ? { month: 'short', year: '2-digit' } : { month: 'short' });
  return calendar(key, { day: 'numeric', month: 'numeric' });
}

/** One record's own number: a field, or a function of it. @param {any} rec @param {any} of */
const numberOf = (rec, of) => { const v = typeof of === 'function' ? of(rec) : valueAt(rec, of); return typeof v === 'number' && Number.isFinite(v) ? v : null; };

/** @param {any} col @param {any} of */
function mustKnow(col, of) {
  if (typeof of === 'function' || of == null || fieldAt(col.fields, of)) return;
  throw new Error('"' + of + '" is not a field of ' + col.name + '. It has: ' + Object.keys(col.fields).join(', '));
}

/**
 * One figure of these records: how many, or the sum, the average, the least or the most of a field.
 * @param {any} col @param {any[]} rows @param {{ sum?: any, avg?: any, least?: any, most?: any }} [opts] @returns {number}
 */
export function amountOf(col, rows, opts) {
  const o = opts || {};
  const of = o.sum != null ? o.sum : o.avg != null ? o.avg : o.least != null ? o.least : o.most;
  if (of == null) return rows.length;
  mustKnow(col, of);
  const all = /** @type {number[]} */ (rows.map(function (r) { return numberOf(r, of); }).filter(function (n) { return n !== null; }));
  if (!all.length) return 0;
  if (o.sum != null) return tidy(all.reduce(function (a, b) { return a + b; }, 0));
  if (o.avg != null) return tidy(all.reduce(function (a, b) { return a + b; }, 0) / all.length);
  return all.reduce(function (a, b) { return o.least != null ? Math.min(a, b) : Math.max(a, b); });
}

/** How a figure of a field reads: money in its currency, a number with its unit, else a plain number. @param {any} col @param {any} opts @returns {(n: number) => string} */
export function figureText(col, opts) {
  const o = opts || {};
  const of = [o.sum, o.avg, o.least, o.most].find(function (x) { return typeof x === 'string'; });
  const def = of ? fieldAt(col.fields, of) : null;
  return function (n) { return def && (def.type === 'money' || def.type === 'number') ? plainText(def, n) : num(n, { maximumFractionDigits: 2 }); };
}

/** The groups one record belongs to, each `{ key, label, tone }`. @param {any} col @param {any} by @param {any} rec */
function groupsOf(col, by, rec) {
  if (typeof by === 'function') { const v = by(rec); return blank(v) ? [] : [{ key: String(v), label: String(v), tone: null }]; }
  const def = /** @type {any} */ (fieldAt(col.fields, by));
  const v = valueAt(rec, by);
  if (blank(v)) return [{ key: '', label: say('unset'), tone: null }];
  if (def.type === 'list') return (Array.isArray(v) ? v : [v]).map(function (x) { return { key: String(x), label: String(x), tone: null }; });
  const known = function (/** @type {any} */ one) { return (def.options || []).find(function (/** @type {any} */ x) { return x.value === one; }); };
  if (def.many) return manyOf(def, v).map(function (one) { const x = known(one); return { key: String(one), label: x ? x.label : String(one), tone: (x && x.tone) || null }; });
  // What the page shows is what makes the group: two records that read the same are one.
  if (def.languages || def.fields) { const text = plainText(def, v); return [{ key: text, label: text || say('unset'), tone: null }]; }
  const o = known(v);
  // One record of a public kind has another id for its maker than for the others, so a ref to it is held under both.
  const to = def.type === 'ref' && col.model[def.to];
  return [{ key: to ? to.idOf(v) : String(v), label: col.text(rec, by) || String(v), tone: (o && o.tone) || null }];
}

/**
 * @typedef {object} TallyOptions
 * @property {string|((rec: any) => any)} by  the field that makes the groups, or a function that answers a record's group
 * @property {'day'|'week'|'month'|'quarter'|'year'} [step]  for a date: how long one group is (a month)
 * @property {string|((rec: any) => number)} [sum]  add up this field; without it the records are counted
 * @property {string|((rec: any) => number)} [avg]
 * @property {string} [split]  a further field that divides each group
 * @property {any} [where]  which records, as items() takes it
 * @property {any[]} [rows]  these records instead of those `where` keeps
 * @property {number} [top]  the largest groups; the rest become one, "Other"
 * @property {number} [last]  for a date: this many steps up to now, also the empty ones
 * @property {number} [next]  for a date: this many steps from now on, for what is to come; with `last` both ways
 * @property {boolean} [empty]  keep the values of a choice that no record has (true)
 */

/**
 * @param {any} col @param {TallyOptions} opts
 * @returns {{ groups: { key: string, label: string, tone: string|null, value: number, count: number, parts: Record<string, number>, rows: any[] }[],
 *   splits: { key: string, label: string, tone: string|null }[], total: number, count: number, text: (n: number) => string }}
 */
export function tallyOf(col, opts) {
  const o = opts;
  mustKnow(col, o.by);
  if (o.split) mustKnow(col, o.split);
  const def = typeof o.by === 'string' ? fieldAt(col.fields, o.by) : null;
  const dated = !!def && ['date', 'datetime', 'month', 'localtime'].indexOf(def.type) >= 0;
  const step = STEPS.indexOf(o.step || '') >= 0 ? /** @type {string} */ (o.step) : 'month';
  const rows = o.rows || col.items({ where: o.where });
  /** @type {Map<string, any>} */
  const made = new Map();
  const put = function (/** @type {any} */ g, /** @type {any} */ rec) {
    if (!made.has(g.key)) made.set(g.key, { key: g.key, label: g.label, tone: g.tone, rows: [] });
    if (rec) made.get(g.key).rows.push(rec);
  };

  if (dated) {
    const now = stepKey(dayWord('today'), step);
    const bound = !!(o.last || o.next);
    const first = bound ? stepOn(now, step, o.last ? 1 - o.last : 0) : null;
    const end = o.next ? stepOn(now, step, o.next - 1) : now;
    const known = rows.map(function (/** @type {any} */ rec) { const d = dayAt(valueAt(rec, /** @type {string} */ (o.by))); return d ? { key: stepKey(d, step), rec: rec } : null; })
      .filter(function (/** @type {any} */ x) { return x && (!first || (x.key >= first && x.key <= end)); });
    const keys = known.map(function (/** @type {any} */ x) { return x.key; }).sort();
    const from = first || keys[0];
    const to = first ? end : keys[keys.length - 1];
    const years = !!from && from.slice(0, 4) !== to.slice(0, 4);
    for (let k = from, i = 0; k && k <= to && i < MOST_STEPS; k = stepOn(k, step, 1), i++) put({ key: k, label: stepLabel(k, step, years), tone: null }, null);
    known.forEach(function (/** @type {any} */ x) { put(made.get(x.key) || { key: x.key, label: stepLabel(x.key, step, years), tone: null }, x.rec); });
  } else {
    if (def && def.type === 'choice') (def.options || []).forEach(function (/** @type {any} */ x) { put({ key: String(x.value), label: x.label, tone: x.tone || null }, null); });
    rows.forEach(function (/** @type {any} */ rec) { groupsOf(col, o.by, rec).forEach(function (g) { put(g, rec); }); });
  }

  /** @type {Map<string, any>} */
  const splits = new Map();
  if (o.split) {
    const by = /** @type {any} */ (fieldAt(col.fields, o.split));
    if (by.type === 'choice') (by.options || []).forEach(function (/** @type {any} */ x) { splits.set(String(x.value), { key: String(x.value), label: x.label, tone: x.tone || null, used: false }); });
    rows.forEach(function (/** @type {any} */ rec) {
      groupsOf(col, o.split, rec).forEach(function (g) { if (!splits.has(g.key)) splits.set(g.key, g); splits.get(g.key).used = true; });
    });
  }
  const parts = Array.from(splits.values()).filter(function (s) { return s.used; }).map(function (s) { return { key: s.key, label: s.label, tone: s.tone }; });

  const close = function (/** @type {any} */ g) {
    /** @type {Record<string, number>} */
    const shares = {};
    parts.forEach(function (p) {
      shares[p.key] = amountOf(col, g.rows.filter(function (/** @type {any} */ rec) { return groupsOf(col, o.split, rec).some(function (x) { return x.key === p.key; }); }), o);
    });
    return { key: g.key, label: g.label, tone: g.tone, rows: g.rows, count: g.rows.length, value: amountOf(col, g.rows, o), parts: shares };
  };
  let groups = Array.from(made.values()).map(close);
  if (def && def.type === 'choice' && o.empty === false) groups = groups.filter(function (g) { return g.count; });
  if (!dated && !(def && def.type === 'choice')) groups.sort(function (a, b) { return b.value - a.value || a.label.localeCompare(b.label); });
  if (o.top && groups.length > o.top) {
    const big = groups.slice().sort(function (a, b) { return b.value - a.value; }).slice(0, o.top);
    const rest = groups.filter(function (g) { return big.indexOf(g) < 0; });
    groups = groups.filter(function (g) { return big.indexOf(g) >= 0; });
    const other = rest.flatMap(function (g) { return g.rows; });
    if (other.length) groups.push(close({ key: 'other', label: say('other'), tone: null, rows: other }));
  }
  return { groups: groups, splits: parts, total: amountOf(col, rows, o), count: rows.length, text: figureText(col, o) };
}
