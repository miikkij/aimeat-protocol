/**
 * @file atelier/model-figures.js
 * @description Figures and charts straight from the records of a data model: how many, how much, by
 *   what and over which time. The app names the field and the group; the sum, the label, the currency
 *   and the update after a change come from the model (tally() and amount() of the collection).
 *
 *   statRow      a figure per tile, against a limit ("3 / 12") or against the time before
 *   chart        groups of a field, stretches of time, one or several series
 *   statusBand   where things stand, in words and as a bar
 *   callout      a note that stands only while records meet a condition
 * @structure boundStatRow(spec, draw) · boundChart(spec, draw) · boundBand(spec, draw) · boundCallout(spec, draw) · tilesFrom(spec)
 * @usage
 *   AIMEAT.atelier.statRow({ from: model.loan, tiles: [{ where: 'late' }, { label: t('out'), where: { state: 'out' }, of: true }] });
 *   AIMEAT.atelier.chart({ from: model.sale, by: 'day', step: 'month', sum: 'price', last: 6, kind: 'line' });
 * @version-history
 *   v0.84.0 — 2026-12-26 — The full chart from records: `stack`, `dash`, `tone`, a series of another collection, `bands`, and `marks` out of records.
 *   v0.82.0 — 2026-12-25 — A chart writes its figures as the model does: money in its currency; `next` gives the steps to come.
 *   v0.81.0 — 2026-12-25 — The band says what cannot be read instead of counting nothing; the note takes the chosen record.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el } from './dom.js';
import { money, num } from '../_core/format.js';
import { drawn } from './model-host.js';
import { aimed, cover, isCollection, follow } from './model-bind.js';
import { actButton } from './fact-parts.js';
import { tb } from './model-i18n.js';
import { asksFull, needsAxes, colsOf, fullData, mainSeries } from './model-chart.js';

/** How many steps of time a tile's little line shows. */
const TREND = 6;
/** The width a character of a label takes in a chart that lies down, and the room its labels get. */
const LETTER = 6.6;
const ROOM = [86, 210];

/** @param {any} v @param {...any} args */
const own = (v, ...args) => (typeof v === 'function' ? v(...args) : v);
/** The part of a tile or a chart that amount() and tally() read. @param {any} o */
const measure = (o) => ({ sum: o.sum, avg: o.avg, least: o.least, most: o.most });

/** The words of a figure: the condition it counts, the field it adds up, or the kind. @param {any} col @param {any} o */
function nameOf(col, o) {
  if (o.label != null) return own(o.label);
  const c = typeof o.where === 'string' && col.conditions.find(function (/** @type {any} */ x) { return x.id === o.where; });
  if (c) return c.label;
  const f = [o.sum, o.avg, o.least, o.most].find(function (x) { return typeof x === 'string'; });
  return f && col.fields[f] ? col.fields[f].label : col.label;
}

/** How a chart writes its figures and the short ones of its axis: as the app says, else as the model writes the field. @param {any} col @param {any} conf */
function wordsOf(col, conf) {
  if (conf.kind === 'scatter' || conf.kind === 'calendar') return {};
  const asked = (conf.series || [conf]).map(function (/** @type {any} */ s) { return [s.sum, s.avg, s.least, s.most].find(function (x) { return x != null; }); });
  const def = typeof asked[0] === 'string' && asked.every(function (/** @type {any} */ x) { return x === asked[0]; }) ? col.fields[asked[0]] : null;
  const say = conf.format || (def && (def.type === 'money' || def.type === 'number') ? col.tally(Object.assign({ by: function () { return ''; }, rows: [] }, measure(conf.series ? conf.series[0] : conf))).text : undefined);
  const short = def && def.type === 'money' ? function (/** @type {number} */ n) { return money(n, def.currency || 'EUR', { notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 1 }); } : undefined;
  return { format: say, tick: conf.tick || short };
}

/** The tiles of a stat row that name a collection of their own. @param {any} spec @returns {any[]} */
export function tilesFrom(spec) {
  return ((spec && spec.tiles) || []).map(function (/** @type {any} */ x) { return x && x.from; }).filter(isCollection);
}

/** One tile as statRow() draws it. @param {any} col @param {any} tile @param {number} i */
function tileOf(col, tile, i) {
  const say = col.tally({ by: function () { return ''; }, rows: [], sum: tile.sum, avg: tile.avg, least: tile.least, most: tile.most }).text;
  /** @type {any} */
  const out = { id: tile.id || String(i), label: nameOf(col, tile), hint: own(tile.hint), unit: own(tile.unit), format: tile.format || say };
  if (tile.over) {
    // Over a time the figure is that of the stretch that runs now, against the one before it.
    const groups = col.tally(Object.assign({ by: tile.over, step: tile.step, last: tile.last || TREND, where: tile.where }, measure(tile))).groups;
    const now = groups[groups.length - 1].value;
    const before = groups.length > 1 ? groups[groups.length - 2].value : now;
    out.value = now;
    out.trend = groups.map(function (/** @type {any} */ g) { return g.value; });
    out.direction = now > before ? 'up' : now < before ? 'down' : 'flat';
    out.rise = tile.rise;
    out.delta = (now > before ? '+' : '') + out.format(Math.round((now - before) * 100) / 100);
    if (out.hint == null) out.hint = tb('since');
    return out;
  }
  out.value = col.amount(Object.assign({ where: tile.where }, measure(tile)));
  if (tile.of != null && out.unit == null) {
    const limit = typeof tile.of === 'number' ? tile.of : col.amount(Object.assign({ where: tile.of }, measure(tile)));
    out.unit = '/ ' + out.format(limit);
  }
  return out;
}

/**
 * @param {any} spec  statRow()'s own, with `from` and, in place of ready figures, tiles that say what to count:
 *   `{ id, label, where, sum | avg | least | most, of, over, step, last, rise, hint, unit, from }`. `of` is a limit, a
 *   number or the records it counts among (`true` for all); `over` names a date field and gives the figure
 *   of the running `step` (a month) with the change from the one before, and
 *   `rise: 'bad'` says that growth is bad news (costs), `'plain'` that it is neither. A tile with a `value` stays the app's
 * @param {(spec: any) => any} draw  the statRow that takes ready tiles
 */
export function boundStatRow(spec, draw) {
  const conf = Object.assign({}, spec);
  const cols = Array.from(new Set((isCollection(conf.from) ? [conf.from] : []).concat(tilesFrom(conf))));
  return drawn(conf, cols, {
    read: function () {
      return { tiles: conf.tiles.map(function (/** @type {any} */ x, /** @type {number} */ i) { return typeof x.value === 'number' ? x : tileOf(x.from || conf.from, x, i); }) };
    },
    make: function (given, host) { return draw(Object.assign({}, conf, given, { target: host })); },
  });
}

/** What each kind of chart takes. */
const AXES = ['bar', 'line', 'area'];
const SHAPES = ['donut', 'funnel', 'treemap', 'calendar', 'scatter'];

/** The data of a chart, or null when nothing is counted. @param {any} col @param {any} conf */
function chartData(col, conf) {
  const kind = conf.kind || 'bar';
  if (kind === 'scatter') {
    const points = col.items({ where: conf.where }).filter(function (/** @type {any} */ r) { return typeof r[conf.x] === 'number' && typeof r[conf.y] === 'number'; })
      .map(function (/** @type {any} */ r) { return { x: r[conf.x], y: r[conf.y], label: col.text(r, col.title) }; });
    return points.length ? { points: points } : null;
  }
  const ask = { by: conf.by, step: kind === 'calendar' ? 'day' : conf.step, last: conf.last, next: conf.next, top: conf.top, empty: conf.empty === false ? false : undefined };
  const asked = conf.series || [conf];
  const tallies = asked.map(function (/** @type {any} */ s) {
    return col.tally(Object.assign({}, ask, measure(s), { split: conf.split, where: s === conf || s.where == null ? conf.where : [s.where].concat(conf.where == null ? [] : conf.where) }));
  });
  if (tallies.every(function (/** @type {any} */ x) { return !x.count; })) return null;
  const one = tallies[0];
  if (kind === 'calendar') return { days: one.groups.map(function (/** @type {any} */ g) { return { date: g.key, value: g.value }; }) };
  const pairs = one.groups.map(function (/** @type {any} */ g) { return { label: g.label, value: g.value }; });
  if (kind === 'donut') return { slices: pairs };
  if (kind === 'funnel') return { steps: pairs };
  if (kind === 'treemap') return { items: pairs };

  // Several series may know different groups, so the axis holds all of them in one order.
  /** @type {Map<string, string>} */
  const axis = new Map();
  tallies.forEach(function (/** @type {any} */ x) { x.groups.forEach(function (/** @type {any} */ g) { if (!axis.has(g.key)) axis.set(g.key, g.label); }); });
  const def = typeof conf.by === 'string' ? col.fields[conf.by] : null;
  const keys = Array.from(axis.keys());
  if (def && (def.type === 'date' || def.type === 'datetime')) keys.sort();
  const labels = keys.map(function (k) { return /** @type {string} */ (axis.get(k)); });
  const series = tallies.flatMap(function (/** @type {any} */ x, /** @type {number} */ i) {
    const s = asked[i];
    const as = AXES.indexOf(s.kind || kind) >= 0 ? s.kind || kind : 'bar';
    const at = function (/** @type {(g: any) => number} */ of) { return keys.map(function (k) { const g = x.groups.find(function (/** @type {any} */ y) { return y.key === k; }); return g ? of(g) : 0; }); };
    if (conf.split) return x.splits.map(function (/** @type {any} */ p) { return { label: p.label, kind: as, values: at(function (g) { return g.parts[p.key]; }) }; });
    // A sum the app works out itself has no name of its own, so the chart's title says it.
    const named = s.label == null && s === conf && [s.sum, s.avg, s.least, s.most].some(function (x) { return typeof x === 'function'; }) && conf.title;
    return [{ label: named || nameOf(col, s), kind: as, values: at(function (g) { return g.value; }) }];
  });
  // A name needs room to be read, so groups that are not a time lie down when they are many or long.
  const longest = labels.reduce(function (n, l) { return Math.max(n, l.length); }, 0);
  const lying = conf.horizontal != null ? !!conf.horizontal : kind === 'bar' && !(def && (def.type === 'date' || def.type === 'datetime')) && (labels.length > 8 || longest * labels.length > 72);
  const time = !!def && (def.type === 'date' || def.type === 'datetime');
  const cut = Math.floor((ROOM[1] - 14) / LETTER);
  return {
    labels: lying ? labels.map(function (l) { return l.length > cut ? l.slice(0, cut - 1) + '…' : l; }) : labels,
    series: series, stacked: conf.stacked != null ? !!conf.stacked : !!conf.split && kind === 'bar', horizontal: lying, time: time,
    room: lying ? Math.min(ROOM[1], Math.max(ROOM[0], Math.ceil(longest * LETTER) + 14)) : undefined, note: conf.note,
  };
}

/**
 * @param {any} spec  chart()'s own, with `from`, `where` and what tally() takes: `by`, `step`, `sum` or `avg`,
 *   `split`, `top`, `last`, `next` (the steps to come, for a forecast). `kind` is bar, line, area, donut, funnel, treemap, calendar or scatter (`x` and
 *   `y` are number fields); `series: [{ label, where, sum, kind }]` draws several figures on one axis. With an option
 *   of the full chart (chart.js) an entry of `series` also takes `from`, `by`, `split`, `stack`, `dash`, `strong`, `tone`,
 *   `id` and `at(slot, i)`, and `marks` takes `{ from, where, at: 'day', title, text, tone, onPick(rec) }`
 * @param {(spec: any) => any} draw  the chart that takes `data`
 */
export function boundChart(spec, draw) {
  const conf = Object.assign({}, spec);
  if (conf.kind && AXES.concat(SHAPES).indexOf(conf.kind) < 0) console.warn('aimeat-atelier: a chart with `from` has no kind "' + conf.kind + '"; it has: ' + AXES.concat(SHAPES).join(', ') + '. Give the others `data`.');
  /** What the person hid in the legend, kept when the chart is made again. @type {string[]|null} */
  let hidden = null;
  /** The full chart says its own title and takes the width it is given. */
  const makeFull = function (/** @type {any} */ given, /** @type {HTMLElement} */ host) {
    host.classList.add('ak-figure-of', 'ak-figure-of--full');
    const main = mainSeries(conf);
    return draw(Object.assign({}, conf, wordsOf(main.col, Object.assign({}, conf, { series: [main.s] })), given, {
      target: host, kind: SHAPES.indexOf(conf.kind) >= 0 ? conf.kind : undefined, hidden: hidden || conf.hidden,
      onHide: function (/** @type {string[]} */ ids) { hidden = ids; if (conf.onHide) conf.onHide(ids); },
    }));
  };
  const handle = drawn(conf, asksFull(conf) ? colsOf(conf) : [conf.from], {
    read: function () {
      const axes = SHAPES.indexOf(conf.kind) < 0 && !conf.horizontal;
      const d = axes && needsAxes(conf) ? fullData(conf, { measure: measure, nameOf: nameOf }) : chartData(conf.from, conf);
      return d && { data: d };
    },
    patched: function (/** @type {any} */ patch) { if ('hidden' in patch) hidden = null; },
    make: function (given, host) {
      if (asksFull(conf)) return makeFull(given, host);
      host.classList.remove('ak-figure-of--full');
      host.classList.add('ak-figure-of');
      const name = conf.title ? el('p', { class: 'ak-figure-of__title' }, conf.title) : null;
      if (name) host.appendChild(name);
      const made = draw(Object.assign({}, conf, wordsOf(conf.from, conf), given, { target: host, kind: SHAPES.indexOf(conf.kind) >= 0 ? conf.kind : undefined }));
      return Object.assign({}, made, { destroy: function () { made.destroy(); if (name) name.remove(); } });
    },
  });
  return Object.assign(handle, {
    /** The chart as a PNG, as chart() gives it. @param {any} [opts] */
    picture: async function (opts) {
      const inner = handle.inner();
      if (!inner) throw new Error('chart.picture(): there is nothing to draw yet');
      return inner.picture(opts);
    },
  });
}

/**
 * @param {any} spec  statusBand()'s own, with `from` and `where`: `title`, `text` and `action` may be functions of
 *   (how many, the records), and `progress: { where, of, sum }` is a bar out of the records
 * @param {(spec: any) => any} draw
 */
export function boundBand(spec, draw) {
  const conf = Object.assign({}, spec);
  const col = conf.from;
  const words = function () {
    const rows = col.state === 'ready' ? col.items({ where: conf.where, sort: conf.sort }) : [];
    const p = conf.progress;
    const counted = p && typeof p === 'object' && p.value === undefined;
    return {
      title: own(conf.title, rows.length, rows) || col.label, text: own(conf.text, rows.length, rows), action: own(conf.action, rows.length, rows),
      progress: !counted ? own(p, rows.length, rows) : { value: col.amount(Object.assign({ where: p.where }, measure(p))), total: typeof p.of === 'number' ? p.of : col.amount(Object.assign({ where: p.of }, measure(p))), tone: p.tone },
    };
  };
  const handle = draw(Object.assign({}, conf, words()));
  const over = cover([col], handle.el);
  over.paint();
  const off = follow(col, function () { if (over.paint()) handle.set(words()); }, conf.with, { after: handle.el });
  return Object.assign({}, handle, {
    set: function (/** @type {any} */ patch) { Object.assign(conf, patch || {}); off.lift(); handle.set(words()); },
    destroy: function () { off(); over.destroy(); handle.destroy(); },
  });
}

/**
 * @param {any} spec  callout()'s own, with `from` and `where`, or `id` for one record: it stands only while a
 *   record meets the condition. `title` and `text` may be functions of (how many, the records); left out,
 *   the condition's own words and tone are used. `action` is `{ label, run(rec) }`
 * @param {(spec: any) => any} draw
 */
export function boundCallout(spec, draw) {
  const conf = Object.assign({}, spec);
  const col = conf.from;
  const fault = el('span', { role: 'alert' });
  const read = function () {
    const one = conf.id != null ? col.get(aimed(conf)) : null;
    const rows = conf.id != null ? (one && col.is(one, conf.where) ? [one] : []) : col.state === 'ready' ? col.items({ where: conf.where, sort: conf.sort }) : [];
    const c = col.conditions.find(function (/** @type {any} */ x) { return x.id === conf.where; });
    const n = rows.length;
    return { n: n, words: {
      tone: own(conf.tone, n, rows) || (c && ['ok', 'warn', 'err'].indexOf(c.tone) >= 0 ? c.tone : 'info'),
      title: conf.title === undefined && c ? c.label + (conf.id != null ? '' : ': ' + num(n)) : own(conf.title, n, rows), text: own(conf.text, n, rows),
      parts: conf.action ? Object.assign({}, conf.parts, { after: function () { return n ? [actButton(Object.assign({ id: 'act' }, conf.action), rows[0], { first: true, part: 'callout', fault: fault }), fault] : null; } }) : conf.parts,
    } };
  };
  const first = read();
  const handle = draw(Object.assign({}, conf, first.words));
  handle.el.hidden = !first.n;
  let said = JSON.stringify(first);
  const paint = function () {
    const now = read();
    const next = JSON.stringify(now);
    if (next === said) return;
    said = next;
    handle.set(now.words);
    handle.el.hidden = !now.n;
  };
  const off = follow(col, paint, conf.with, { after: handle.el, small: true });
  return Object.assign({}, handle, {
    set: function (/** @type {any} */ patch) { Object.assign(conf, patch || {}); off.lift(); said = ''; paint(); },
    destroy: function () { off(); handle.destroy(); },
  });
}
