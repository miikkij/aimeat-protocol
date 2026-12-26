/**
 * @file atelier/chart-plan.js
 * @description What the full chart draws, worked out before anything is drawn: the steps of the time
 *   axis, the stacks that stand beside each other, the scale, which names fit under the axis, where a
 *   mark stands and in which colour a series is. No DOM, so all of it is tested as plain functions.
 *
 *   THE FULL CHART is the axes chart with what a page of figures needs: named stacks, line styles,
 *   bands, marks, a title, a legend that hides a series, the keyboard and the table. A call gets it by
 *   using one of those options, or with `full: true`. Every other call draws as it always has.
 * @structure wantsFull(spec, data) · slotsOf(data) · spanText(slot) · seriesOf(data) · keyOf(s) ·
 *   colourOf(series) · stacksOf(series, stacked) · scaleOf(series, stacks, count) ·
 *   placeAt(at, slots) · keepNames(slots, width, most) · markRows(xs, gap, most) · runsOf(values)
 * @usage  import { slotsOf, stacksOf, scaleOf } from './chart-plan.js';
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial: the chart a finance page needs.
 */
import { calendar } from '../_core/format.js';
import { LETTER, tickStep } from './chart-core.js';
import { i18n } from './i18n.js';

/**
 * @typedef {object} ChartSlot  one step of the axis
 * @property {number} index
 * @property {string} label  the short name under the axis
 * @property {boolean} [bold]  written in bold, and kept first when there is no room for all names
 * @property {string} [under]  a second line under the name, such as the year
 * @property {string} [from]  the first day, 'YYYY-MM-DD'
 * @property {string} [to]  the last day, that day included
 * @property {string} [title]  what the reading calls the step, in place of its days
 */

/**
 * @typedef {object} ChartSeries
 * @property {string} [id]  what the legend and `hidden` know it by; without it the label
 * @property {string} label
 * @property {'bar'|'line'|'area'} [kind]
 * @property {Array<number|null>} values  null is a gap: no bar, and the line breaks
 * @property {string} [stack]  bars with the same name stand on each other, the others beside them
 * @property {'long'|'short'} [dash]  a line in long or short dashes
 * @property {boolean} [strong]  a thicker line
 * @property {number|'accent'|'ink'|'quiet'|'ok'|'warn'|'err'} [tone]  a series colour 1 to 8, or a colour with a meaning
 */

const TONES = {
  accent: 'var(--ak-accent)', ink: 'var(--ak-ink)', quiet: 'var(--ak-ink-dim)',
  ok: 'var(--ak-ok)', warn: 'var(--ak-warn)', err: 'var(--ak-err)',
};

/** How many series colours there are (--ak-cs-1 to 8 in chart.css). */
export const COLOURS = 8;

/** The options of the call, and of a series, that only the full chart has. */
const SPEC_ASKS = ['caption', 'table', 'paper', 'onPick'];
const SERIES_ASKS = ['stack', 'dash', 'tone', 'strong'];

/** Does this call ask for the full chart? @param {any} spec @param {any} data @returns {boolean} */
export function wantsFull(spec, data) {
  if (spec.full || SPEC_ASKS.some(function (k) { return !!spec[k]; })) return true;
  if (!data) return false;
  if (Array.isArray(data.slots) || (data.bands && data.bands.length) || (data.marks && data.marks.length)) return true;
  return Array.isArray(data.series) && data.series.some(function (/** @type {any} */ s) {
    return !!s && SERIES_ASKS.some(function (k) { return s[k] != null && s[k] !== false; });
  });
}

/** A day as a whole number, so that no time zone moves it; null when it is no day. @param {any} v @returns {number|null} */
export function dayNo(v) {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()) / 864e5 : null;
  const p = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v == null ? '' : v));
  return p ? Date.UTC(Number(p[1]), Number(p[2]) - 1, Number(p[3])) / 864e5 : null;
}

/** The steps of the axis, from `slots` or from plain `labels`. @param {any} data @returns {ChartSlot[]} */
export function slotsOf(data) {
  const given = data && Array.isArray(data.slots) ? data.slots : data && Array.isArray(data.labels) ? data.labels : [];
  return given.map(function (/** @type {any} */ s, /** @type {number} */ i) {
    return s && typeof s === 'object' ? Object.assign({}, s, { index: i, label: String(s.label == null ? '' : s.label) }) : { index: i, label: String(s) };
  });
}

/** What a step covers in words: its own title, a whole month, its first and last day, or its name. @param {ChartSlot} slot @returns {string} */
export function spanText(slot) {
  if (slot.title) return String(slot.title);
  const a = dayNo(slot.from);
  if (a === null) return slot.under && slot.under !== slot.label ? slot.label + ' ' + slot.under : slot.label;
  const b = dayNo(slot.to);
  const day = { day: 'numeric', month: 'numeric', year: 'numeric' };
  if (b === null || b === a) return calendar(slot.from, day);
  const first = new Date(a * 864e5);
  const after = new Date((b + 1) * 864e5);
  if (first.getUTCDate() === 1 && after.getUTCDate() === 1 && b - a < 31) {
    // eslint-disable-next-line aimeat/no-raw-locale-format -- a month's name is a word, and a word follows the language of the page, not the region
    return new Intl.DateTimeFormat(i18n.lang(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first);
  }
  return calendar(slot.from, day) + ' – ' + calendar(slot.to, day);
}

/** What a series is known by. @param {any} s @returns {string} */
export const keyOf = (s) => String(s.id == null ? s.label : s.id);

/** The series that can be drawn, with a gap in place of what is no number. @param {any} data @returns {ChartSeries[]} */
export function seriesOf(data) {
  return (data && Array.isArray(data.series) ? data.series : [])
    .filter(function (/** @type {any} */ s) { return s && Array.isArray(s.values) && s.values.length > 0; })
    .map(function (/** @type {any} */ s) {
      return Object.assign({}, s, { kind: s.kind || 'bar', values: s.values.map(function (/** @type {any} */ v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }) });
    });
}

/**
 * The colour of each series: its tone, or the next of the series colours. The answer is by key, so a
 * series keeps its colour when another one is hidden.
 * @param {ChartSeries[]} series @returns {(s: any) => string}
 */
export function colourOf(series) {
  /** @type {Map<string, string>} */
  const by = new Map();
  let next = 0;
  series.forEach(function (s) {
    const own = typeof s.tone === 'number' ? 'var(--ak-cs-' + (((Math.round(s.tone) - 1) % COLOURS + COLOURS) % COLOURS + 1) + ')' : toneColour(s.tone);
    by.set(keyOf(s), own || 'var(--ak-cs-' + (next++ % COLOURS + 1) + ')');
  });
  return function (s) { return by.get(keyOf(s)) || 'var(--ak-cs-1)'; };
}

/** A tone that has a meaning, as a colour; null when it is none. @param {any} tone @returns {string|null} */
export const toneColour = (tone) => (typeof tone === 'string' && Object.prototype.hasOwnProperty.call(TONES, tone) ? TONES[/** @type {keyof typeof TONES} */ (tone)] : null);

/**
 * The columns that stand beside each other at one step, each with the bars on it from the bottom up.
 * @param {ChartSeries[]} series @param {boolean} [stacked]  all bars without a `stack` of their own in one column
 * @returns {Array<{ name: string|null, series: ChartSeries[] }>}
 */
export function stacksOf(series, stacked) {
  /** @type {Map<string, { name: string|null, series: ChartSeries[] }>} */
  const by = new Map();
  series.forEach(function (s) {
    if (s.kind !== 'bar') return;
    const key = s.stack != null ? 'stack ' + s.stack : stacked ? 'all' : 'own ' + keyOf(s);
    if (!by.has(key)) by.set(key, { name: s.stack != null ? String(s.stack) : null, series: [] });
    /** @type {any} */ (by.get(key)).series.push(s);
  });
  return Array.from(by.values());
}

/**
 * The value axis: it holds zero, every line and every column, and ends on whole steps.
 * @param {ChartSeries[]} series @param {Array<{ series: ChartSeries[] }>} stacks @param {number} count
 * @returns {{ min: number, max: number, step: number, ticks: number[] }}
 */
export function scaleOf(series, stacks, count) {
  let min = 0;
  let max = 0;
  stacks.forEach(function (st) {
    for (let i = 0; i < count; i++) {
      let up = 0;
      let down = 0;
      st.series.forEach(function (s) { const v = s.values[i] || 0; if (v > 0) up += v; else down += v; });
      if (up > max) max = up;
      if (down < min) min = down;
    }
  });
  series.forEach(function (s) {
    if (s.kind === 'bar') return;
    s.values.slice(0, count).forEach(function (v) { if (v === null) return; if (v < min) min = v; if (v > max) max = v; });
  });
  if (max === min) max = min + 1;
  const step = tickStep(max - min);
  const low = Math.floor(min / step + 1e-9);
  const high = Math.ceil(max / step - 1e-9);
  const ticks = [];
  // A product, not a running sum, so the axis says 0.3 and not 0.30000000000000004.
  for (let n = low; n <= high; n++) ticks.push(Number((n * step).toPrecision(12)));
  return { min: ticks[0], max: ticks[ticks.length - 1], step: step, ticks: ticks };
}

/**
 * Where a mark stands, counted in steps from the start of the axis: 2.5 is the middle of the third step.
 * A day needs steps with `from` and `to`, and stands at its own place inside the step.
 * @param {any} at  a number, 'YYYY-MM-DD' or a Date @param {ChartSlot[]} slots
 * @returns {number|null}  null outside the axis, NaN when a day was given and no step has days
 */
export function placeAt(at, slots) {
  if (typeof at === 'number') return at >= 0 && at <= slots.length ? at : null;
  const day = dayNo(at);
  if (day === null) return NaN;
  let dated = false;
  for (const s of slots) {
    const a = dayNo(s.from);
    if (a === null) continue;
    dated = true;
    const b = dayNo(s.to);
    const end = b === null ? a : b;
    if (day >= a && day <= end) return s.index + (day - a) / (end - a + 1);
  }
  return dated ? null : NaN;
}

/**
 * Which names are written under the axis: at most `most`, none over another, the bold ones first, though
 * not so close to each other that the rest of the axis is left without a name. Where all cannot be written, every second or third is, on the count that names most of the steps with `under`.
 * @param {ChartSlot[]} slots @param {number} width  of one step, in pixels @param {number} [most] @returns {number[]}
 */
export function keepNames(slots, width, most) {
  const limit = most && most > 0 ? most : Infinity;
  const half = slots.map(function (s) { return (s.label.length * LETTER + 8) / 2; });
  const clear = function (/** @type {number} */ a, /** @type {number} */ b) { return Math.abs(a - b) * width >= half[a] + half[b]; };
  const thin = function (/** @type {ChartSlot[]} */ of, /** @type {number[]} */ have, /** @type {number} */ apart) {
    const free = of.map(function (s) { return s.index; }).filter(function (i) { return have.every(function (h) { return clear(i, h); }); });
    for (let k = 1; k <= free.length; k++) {
      /** @type {{ taken: number[], score: number }|null} */
      let best = null;
      for (let off = 0; off < k; off++) {
        const taken = free.filter(function (_i, n) { return n % k === off; });
        if (!taken.length || taken.length > limit - have.length || taken.some(function (i, n) { return n > 0 && (i - taken[n - 1] < apart || !clear(taken[n - 1], i)); })) continue;
        const score = taken.filter(function (i) { return slots[i].under; }).length;
        if (!best || score > best.score) best = { taken: taken, score: score };
      }
      if (best) return best.taken;
    }
    return [];
  };
  const bold = thin(slots.filter(function (s) { return s.bold; }), [], Math.floor(slots.length / limit));
  return bold.concat(thin(slots.filter(function (s) { return !s.bold; }), bold, 1)).sort(function (a, b) { return a - b; });
}

/**
 * The row of each mark's number, so that numbers close to each other stand under each other.
 * @param {number[]} xs  where they stand, in pixels @param {number} gap  the least distance on one row @param {number} most  rows
 * @returns {number[]}
 */
export function markRows(xs, gap, most) {
  /** @type {number[]} */
  const last = [];
  /** @type {number[]} */
  const rows = xs.map(function () { return 0; });
  xs.map(function (x, i) { return { x: x, i: i }; }).sort(function (a, b) { return a.x - b.x; }).forEach(function (m) {
    let row = last.findIndex(function (x) { return m.x - x >= gap; });
    if (row < 0) row = last.length < most ? last.length : last.indexOf(Math.min.apply(null, last));
    last[row] = m.x;
    rows[m.i] = row;
  });
  return rows;
}

/** The stretches of a line with no gap in them, as the places of their values. @param {Array<number|null|undefined>} values @returns {number[][]} */
export function runsOf(values) {
  /** @type {number[][]} */
  const runs = [];
  values.forEach(function (v, i) {
    if (v === null || v === undefined) return;
    const run = runs[runs.length - 1];
    if (run && run[run.length - 1] === i - 1) run.push(i); else runs.push([i]);
  });
  return runs;
}
