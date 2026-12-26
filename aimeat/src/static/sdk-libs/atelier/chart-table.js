/**
 * @file atelier/chart-table.js
 * @description The figures of a chart as a table: what each kind of chart holds, in columns and rows,
 *   and the fold under the chart that shows it. The table is built when the fold is opened, so a page
 *   of closed ones costs nothing.
 * @structure figuresOf(kind, data) → { columns, rows } · tableFold(spec) → { el, draw, destroy }
 * @usage  const fold = tableFold({ say, name: 'Budget', paper: false }); root.appendChild(fold.el); fold.draw('axes', data);
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial: the chart a finance page needs.
 */
import { el, clear } from './dom.js';
import { table } from './table.js';
import { tc } from './chart-i18n.js';
import { slotsOf, seriesOf, spanText } from './chart-plan.js';

/**
 * The columns and rows of any kind of chart. Every series is in it, a hidden one too: the table is the
 * data, and the legend chooses only what is drawn.
 * @param {string} kind @param {any} data
 * @returns {{ columns: Array<{ key: string, label: string, figure?: boolean }>, rows: Array<Record<string, any>> }}
 */
export function figuresOf(kind, data) {
  const d = data || {};
  const pairs = kind === 'donut' ? d.slices : kind === 'funnel' ? d.steps : kind === 'treemap' ? d.items : null;
  if (pairs) return { columns: [{ key: 'name', label: tc('name') }, { key: 'v0', label: tc('value'), figure: true }], rows: pairs.map(function (/** @type {any} */ p, /** @type {number} */ i) { return { id: i, name: p.label, v0: p.value }; }) };
  if (kind === 'calendar') return { columns: [{ key: 'name', label: tc('day') }, { key: 'v0', label: tc('value'), figure: true }], rows: (d.days || []).map(function (/** @type {any} */ p, /** @type {number} */ i) { return { id: i, name: spanText({ index: i, label: String(p.date), from: String(p.date) }), v0: p.value }; }) };
  if (kind === 'scatter') return { columns: [{ key: 'name', label: tc('name') }, { key: 'v0', label: d.xLabel || 'x', figure: true }, { key: 'v1', label: d.yLabel || 'y', figure: true }], rows: (d.points || []).map(function (/** @type {any} */ p, /** @type {number} */ i) { return { id: i, name: p.label, v0: p.x, v1: p.y }; }) };
  if (kind === 'flow') {
    const nameOf = function (/** @type {any} */ id) { const n = (d.nodes || []).find(function (/** @type {any} */ x) { return x.id === id; }); return (n && n.label) || String(id); };
    return { columns: [{ key: 'name', label: tc('from') }, { key: 'to', label: tc('to') }, { key: 'v0', label: tc('value'), figure: true }], rows: (d.links || []).map(function (/** @type {any} */ p, /** @type {number} */ i) { return { id: i, name: nameOf(p.from), to: nameOf(p.to), v0: p.value }; }) };
  }
  const slots = slotsOf(kind === 'radar' ? { labels: d.axes } : d);
  const series = seriesOf(d);
  return {
    columns: [{ key: 'name', label: slots.some(function (s) { return s.from; }) ? tc('period') : tc('name') }].concat(/** @type {any[]} */ (series.map(function (s, n) { return { key: 'v' + n, label: s.stack ? s.stack + ': ' + s.label : s.label, figure: true }; }))),
    rows: slots.map(function (s) {
      /** @type {Record<string, any>} */
      const row = { id: s.index, name: spanText(s) };
      series.forEach(function (x, n) { row['v' + n] = x.values[s.index]; });
      return row;
    }),
  };
}

/**
 * The fold with the table in it; on paper the table stands open, with no fold to press.
 * @param {{ say: (v: number) => string, name: string, paper: boolean }} spec
 */
export function tableFold(spec) {
  const words = el('summary', { class: 'ak-chart__fold' });
  const box = el('div', { class: 'ak-chart__figures' });
  const root = /** @type {any} */ (spec.paper ? box : el('details', { class: 'ak-chart__table' }, [words, box]));
  /** @type {any} */
  let made = null;
  let kind = 'axes';
  /** @type {any} */
  let data = null;
  let drawn = false;
  let name = spec.name;

  function fill() {
    if (drawn || !(spec.paper || root.open)) return;
    drawn = true;
    if (made) made.destroy();
    clear(box);
    const f = figuresOf(kind, data);
    made = table({
      target: box, caption: name, rows: f.rows,
      columns: f.columns.map(function (c) { return c.figure ? { key: c.key, label: c.label, align: 'right', format: function (/** @type {any} */ v) { return typeof v === 'number' ? spec.say(v) : ''; } } : { key: c.key, label: c.label }; }),
    });
  }
  root.addEventListener('toggle', fill);

  return {
    el: root,
    /** @param {string} nextKind @param {any} nextData @param {string} [nextName]  the title when it changed */
    draw: function (nextKind, nextData, nextName) {
      if (nextName) name = nextName;
      kind = nextKind;
      data = nextData;
      drawn = false;
      words.textContent = tc('table');
      fill();
    },
    destroy: function () { if (made) made.destroy(); root.remove(); },
  };
}
