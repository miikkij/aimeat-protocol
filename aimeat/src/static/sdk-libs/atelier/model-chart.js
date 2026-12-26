/**
 * @file atelier/model-chart.js
 * @description The full chart's data straight from the records of a data model: the steps of the axis
 *   with their days, series of one or several collections in stacks beside each other, and the marks
 *   that are records themselves (a payment, a decision). model-figures.js calls it when the chart asks
 *   for one of the full chart's options; every other bound chart is worked out there as before.
 * @structure asksFull(conf) · needsAxes(conf) · colsOf(conf) · fullData(conf, own) · mainSeries(conf)
 * @usage  if (needsAxes(conf)) data = fullData(conf, { measure, nameOf });
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial: the chart a finance page needs.
 */
import { calendar } from '../_core/format.js';
import { stepOn } from '../data/model-tally.js';
import { isCollection } from './model-bind.js';
import { wantsFull } from './chart-plan.js';

/** The most steps an axis is filled to, so one wrong year does not make ten thousand. */
const MOST = 400;

/** @param {any} v @param {any} rec */
const own = (v, rec) => (typeof v === 'function' ? v(rec) : v);
/** @param {any} conf @returns {any[]} */
const seriesIn = (conf) => conf.series || [conf];
/** The entries of `marks`: a list, one entry, or a function that answers either. @param {any} conf @returns {any[]} */
const marksIn = (conf) => { const m = typeof conf.marks === 'function' ? conf.marks() : conf.marks; return m ? [].concat(m) : []; };

/** Does this need the drawing of the axes itself, and not only a title, a caption or the table around it? @param {any} conf */
export function needsAxes(conf) {
  return wantsFull({ full: conf.full, onPick: conf.onPick }, { series: seriesIn(conf), bands: conf.bands }) || !!conf.marks
    || seriesIn(conf).some(function (s) { return typeof s.at === 'function' || (s !== conf && !!s.from) || (s !== conf && !!s.split); });
}

/** Does this bound chart ask for the full chart at all? @param {any} conf */
export const asksFull = (conf) => needsAxes(conf) || wantsFull(conf, null);

/** Every collection the chart draws. @param {any} conf @returns {any[]} */
export function colsOf(conf) {
  return Array.from(new Set([conf.from].concat(seriesIn(conf).map(function (s) { return s.from; }), marksIn(conf).map(function (m) { return m.from; })).filter(isCollection)));
}

/** The series whose field says how the figures are written. @param {any} conf */
export function mainSeries(conf) {
  const s = seriesIn(conf).find(function (x) { return typeof x.at !== 'function' && [x.sum, x.avg, x.least, x.most].some(function (f) { return typeof f === 'string'; }); }) || seriesIn(conf)[0];
  return { col: s.from || conf.from, s: s };
}

/** One step of time: its name, its days, and the year where it begins. @param {string} key @param {string} step @param {string|undefined} before */
function dateSlot(key, step, before) {
  const next = stepOn(key, step, 1);
  const label = step === 'year' ? key.slice(0, 4) : step === 'quarter' ? 'Q' + (Math.floor((Number(key.slice(5, 7)) - 1) / 3) + 1)
    : calendar(key, step === 'month' ? { month: 'short' } : { day: 'numeric', month: 'numeric' });
  /** @type {any} */
  const slot = { key: key, label: label, from: key, to: stepOn(next, 'day', -1) };
  if (step !== 'year' && (!before || before.slice(0, 4) !== key.slice(0, 4))) slot.under = key.slice(0, 4);
  return slot;
}

/** The records of an entry as marks; an entry that names its own place is a mark already. @param {any} m */
function marksOf(m) {
  if (!isCollection(m.from)) return [m];
  const col = m.from;
  const words = function (/** @type {any} */ v, /** @type {any} */ rec) { return typeof v === 'string' && col.fields[v] ? col.text(rec, v) : own(v, rec); };
  return col.items({ where: m.where, sort: m.sort || m.at }).filter(function (/** @type {any} */ r) { return own(typeof m.at === 'function' ? m.at : r[m.at], r); }).map(function (/** @type {any} */ r) {
    return {
      id: r.id, at: typeof m.at === 'function' ? m.at(r) : r[m.at], title: m.title == null ? col.text(r, col.title) : words(m.title, r), text: m.text == null ? undefined : words(m.text, r),
      tone: own(m.tone, r), n: own(m.n, r), onPick: m.onPick ? function () { m.onPick(r); } : undefined, rec: r,
    };
  });
}

/**
 * @param {any} conf  the bound chart's own: `by`, `step`, `last`, `next`, `where`, `split`, `bands`, `marks` and
 *   `series`, where an entry may name its own `from`, `by`, `split`, `stack`, `dash`, `strong`, `tone` and `id`, or give
 *   its values itself with `at(slot, i)` (a balance the app works out)
 * @param {{ measure: (o: any) => any, nameOf: (col: any, o: any) => string }} words
 * @returns {any}  the data of chart(), or null when there is nothing to count
 */
export function fullData(conf, words) {
  const asked = seriesIn(conf);
  const tallies = asked.map(function (s) {
    if (typeof s.at === 'function') return null;
    const col = s.from || conf.from;
    const shared = col === conf.from && conf.where != null ? [].concat(conf.where) : [];
    const where = s === conf || s.where == null ? (shared.length ? conf.where : undefined) : [s.where].concat(/** @type {any[]} */ (shared));
    return col.tally(Object.assign({ by: s.by || conf.by, step: conf.step, last: conf.last, next: conf.next, top: conf.top, empty: conf.empty === false ? false : undefined }, words.measure(s), { split: s.split || conf.split, where: where }));
  });
  if (tallies.every(function (x) { return !x || !x.count; }) && !asked.some(function (s) { return typeof s.at === 'function'; })) return null;

  const def = typeof conf.by === 'string' ? conf.from.fields[conf.by] : null;
  const dated = !!def && (def.type === 'date' || def.type === 'datetime');
  const step = conf.step || 'month';
  /** @type {Map<string, any>} */
  const axis = new Map();
  tallies.forEach(function (x) { if (x) x.groups.forEach(function (/** @type {any} */ g) { if (!axis.has(g.key)) axis.set(g.key, { key: g.key, label: g.label }); }); });
  let keys = Array.from(axis.keys());
  if (dated && keys.length) {
    keys.sort();
    // Two collections may begin and end in different months, and the months between belong to the axis too.
    const end = keys[keys.length - 1];
    const all = [];
    for (let k = keys[0]; k <= end && all.length < MOST; k = stepOn(k, step, 1)) all.push(k);
    keys = all;
  }
  const slots = keys.map(function (k, i) { return dated ? dateSlot(k, step, keys[i - 1]) : axis.get(k); });

  const series = asked.flatMap(function (s, n) {
    const kind = ['bar', 'line', 'area'].indexOf(s.kind || conf.kind) >= 0 ? s.kind || conf.kind : 'bar';
    /** @type {any} */
    const looks = { kind: kind, stack: s.stack, dash: s.dash, strong: s.strong, tone: s.tone };
    const x = tallies[n];
    if (!x) return [Object.assign({ id: s.id, label: words.nameOf(conf.from, s), values: slots.map(function (slot, i) { return s.at(slot, i); }) }, looks)];
    const by = new Map(x.groups.map(function (/** @type {any} */ g) { return [g.key, g]; }));
    // No bar is a zero; a line over months that its own records do not reach would be a claim.
    const at = function (/** @type {(g: any) => number} */ of) { return keys.map(function (k) { const g = by.get(k); return g ? of(g) : kind === 'bar' ? 0 : null; }); };
    if (s.split || conf.split) return x.splits.map(function (/** @type {any} */ p) { return Object.assign({ id: (s.id ? s.id + ':' : '') + p.key, label: p.label, values: at(function (g) { return g.parts[p.key]; }) }, looks); });
    return [Object.assign({ id: s.id, label: words.nameOf(s.from || conf.from, s), values: at(function (g) { return g.value; }) }, looks)];
  });
  return {
    slots: slots, series: series, stacked: conf.stacked != null ? !!conf.stacked : !!conf.split,
    bands: conf.bands, marks: marksIn(conf).flatMap(marksOf), note: conf.note,
  };
}
