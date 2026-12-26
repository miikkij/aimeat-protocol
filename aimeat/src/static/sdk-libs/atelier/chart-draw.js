/**
 * @file atelier/chart-draw.js
 * @description The drawing of the full chart: one SVG in real pixels, from the plan of chart-plan.js.
 *   The columns of named stacks beside each other, the zero line, the lines in their styles with a
 *   break where there is no value, the shaded band between two lines and the numbered marks. The same
 *   drawing serves the page and the picture for print (chart-picture.js).
 *
 *   A SERIES OF BARS IS ONE PATH, not an element for each bar: 60 steps of 8 series are 8 elements, so
 *   a chart that is drawn again after every key press keeps up. What a press hit is worked out from the
 *   boxes kept beside the drawing.
 * @structure drawPlot(plan) → { node, x, slotW, top, bottom, left, right, marks, dots, hit(x, y) } ·
 *   swatchOf(s, colour) · lineStyle(s)
 * @usage  const plot = drawPlot({ data, width: 800, height: 320, tick, hidden: new Set() }); host.appendChild(plot.node);
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial: the chart a finance page needs.
 */
import { svg, LETTER } from './chart-core.js';
import { slotsOf, seriesOf, keyOf, colourOf, toneColour, stacksOf, scaleOf, placeAt, keepNames, markRows, runsOf } from './chart-plan.js';

/** The widest a column gets, and the space between two that stand beside each other. */
const COLUMN = 28;
const GAP = 2;
/** The number of a mark: its radius, the height of a row of them, and how many rows there may be. */
export const DISC = 9;
const DISC_ROW = 22;
const DISC_ROWS = 4;
/** How near a line a press counts as a press on it. */
const NEAR = 10;

/** How a line is stroked: its thickness, and the dashes of its style. @param {any} s */
export function lineStyle(s) {
  return { width: s.strong ? 3 : 2, dash: s.dash === 'long' ? '9 5' : s.dash === 'short' ? '2.5 3.5' : '' };
}

/**
 * The little sign of a series in the legend and in the reading, in the style it is drawn with.
 * @param {{ kind?: string, dash?: string, strong?: boolean }} s @param {string} colour @returns {SVGElement}
 */
export function swatchOf(s, colour) {
  const lined = s.kind === 'line' || s.kind === 'area';
  const wide = lined ? 22 : 12;
  const node = svg('svg', { viewBox: `0 0 ${wide} 12`, width: wide, height: 12, class: 'ak-chart__sign', 'aria-hidden': 'true' });
  if (lined) {
    const st = lineStyle(s);
    const line = svg('line', { x1: 1, x2: 21, y1: 6, y2: 6, 'stroke-width': st.width, 'stroke-dasharray': st.dash || 'none' });
    line.style.stroke = colour;
    node.appendChild(line);
  } else {
    const box = svg('rect', { x: 0, y: 0, width: 12, height: 12, rx: 3 });
    box.style.fill = colour;
    if (s.kind === 'band') box.setAttribute('class', 'ak-chart__band');
    node.appendChild(box);
  }
  return node;
}

/** A bar as a path: round at the end the value reaches, square where it stands. */
function barPath(x, w, base, tip, round) {
  const up = tip < base;
  const r = round ? Math.min(4, w / 2, Math.abs(base - tip)) : 0;
  const s = up ? r : -r;
  const f = (/** @type {number} */ n) => n.toFixed(2);
  return `M${f(x)} ${f(base)}V${f(tip + s)}`
    + (r ? `Q${f(x)} ${f(tip)} ${f(x + r)} ${f(tip)}H${f(x + w - r)}Q${f(x + w)} ${f(tip)} ${f(x + w)} ${f(tip + s)}` : `H${f(x + w)}`)
    + `V${f(base)}Z`;
}

/**
 * @param {{
 *   data: any, width: number, height: number, tick: (v: number) => string, hidden: Set<string>,
 *   names?: number, enter?: boolean,
 * }} plan  `names` is the most names under the axis; `enter` lets the bars grow in once
 */
export function drawPlot(plan) {
  const data = plan.data;
  const slots = slotsOf(data);
  const all = seriesOf(data);
  const colour = colourOf(all);
  const shown = all.filter(function (s) { return !plan.hidden.has(keyOf(s)); });
  const stacks = stacksOf(shown, data.stacked);
  // With everything hidden the axis stays where it was: an empty scale says nothing.
  const scale = shown.length ? scaleOf(shown, stacks, slots.length) : scaleOf(all, stacksOf(all, data.stacked), slots.length);
  const W = plan.width;
  const H = plan.height;

  const says = scale.ticks.map(plan.tick);
  const left = Math.max(30, Math.ceil(Math.max.apply(null, says.map(function (s) { return s.length; })) * LETTER) + 12);
  const right = 10;
  const slotW = (W - left - right) / slots.length;
  const middle = function (/** @type {number} */ i) { return left + slotW * (i + 0.5); };

  const marks = (data.marks || []).map(function (/** @type {any} */ m, /** @type {number} */ i) {
    const place = m && m.at != null ? placeAt(m.at, slots) : null;
    if (place !== null && Number.isNaN(place)) console.warn('aimeat-atelier: the chart cannot place the mark "' + (m.title || i + 1) + '": a day needs steps with `from` and `to`, else `at` is a number of steps');
    return { mark: m, n: m && m.n != null ? String(m.n) : String(i + 1), place: place };
  }).filter(function (/** @type {any} */ m) { return m.place !== null && !Number.isNaN(m.place); })
    .map(function (/** @type {any} */ m) { return Object.assign(m, { x: left + slotW * m.place, y: 0 }); });
  const rows = markRows(marks.map(function (/** @type {any} */ m) { return m.x; }), DISC * 2 + 4, DISC_ROWS);
  const rowCount = marks.length ? Math.max.apply(null, rows) + 1 : 0;
  marks.forEach(function (/** @type {any} */ m, /** @type {number} */ i) { m.y = DISC + 2 + rows[i] * DISC_ROW; });

  const names = keepNames(slots, slotW, plan.names);
  // The second line stands where its step is, also when the step's own name had no room.
  /** @type {number[]} */
  const unders = [];
  slots.forEach(function (s) {
    if (s.under && (!unders.length || (s.index - unders[unders.length - 1]) * slotW >= String(s.under).length * LETTER + 8)) unders.push(s.index);
  });
  const top = rowCount ? rowCount * DISC_ROW + 8 : 10;
  const bottom = H - (unders.length ? 40 : 26);
  const y = function (/** @type {number} */ v) { return top + (bottom - top) * (1 - (v - scale.min) / (scale.max - scale.min)); };
  const zero = y(0);

  const node = /** @type {SVGSVGElement} */ (svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ak-chart__svg' + (plan.enter ? ' ak-chart__svg--enter' : ''), 'aria-hidden': 'true' }));
  node.style.setProperty('--ak-chart-zero', zero.toFixed(1) + 'px');
  const text = function (/** @type {string} */ words, /** @type {any} */ attrs) { const n = svg('text', attrs); n.textContent = words; node.appendChild(n); };

  scale.ticks.forEach(function (v, i) {
    if (v !== 0) node.appendChild(svg('line', { x1: left, x2: W - right, y1: y(v), y2: y(v), class: 'ak-chart__grid' }));
    text(says[i], { x: left - 8, y: y(v) + 4, class: 'ak-chart__tick', 'text-anchor': 'end' });
  });
  // The last name may be wider than its step, and nothing is drawn outside the box.
  const inBox = function (/** @type {number} */ i, /** @type {string} */ words) { return Math.min(middle(i), W - (words.length * LETTER) / 2); };
  names.forEach(function (i) { text(slots[i].label, { x: inBox(i, slots[i].label), y: bottom + 17, class: 'ak-chart__tick' + (slots[i].bold ? ' ak-chart__tick--bold' : ''), 'text-anchor': 'middle' }); });
  unders.forEach(function (i) { text(String(slots[i].under), { x: inBox(i, String(slots[i].under)), y: bottom + 32, class: 'ak-chart__tick ak-chart__tick--bold', 'text-anchor': 'middle' }); });
  // The step under the pointer; the page moves it (chart-read.js).
  const here = svg('rect', { x: 0, y: top, width: slotW, height: bottom - top, class: 'ak-chart__here' });
  node.appendChild(here);

  /* ── The columns ──────────────────────────────────────────────────────────────────────────── */
  /** @type {Array<Array<{ x0: number, x1: number, y0: number, y1: number, s: any }>>} */
  const boxes = slots.map(function () { return []; });
  const gap = slotW > 16 ? GAP : slotW > 8 ? 1 : 0.5;
  const colW = stacks.length ? Math.max(0.8, Math.min(COLUMN, (slotW * 0.78 - gap * (stacks.length - 1)) / stacks.length)) : 0;
  const groupW = colW * stacks.length + gap * (stacks.length - 1);
  /** @type {Map<any, string[]>} */
  const paths = new Map();
  stacks.forEach(function (st, c) {
    slots.forEach(function (_slot, i) {
      const x = middle(i) - groupW / 2 + c * (colW + gap);
      const valued = st.series.filter(function (s) { return s.values[i]; });
      const ends = { up: valued.filter(function (s) { return Number(s.values[i]) > 0; }).pop(), down: valued.filter(function (s) { return Number(s.values[i]) < 0; }).pop() };
      const acc = { up: 0, down: 0 };
      valued.forEach(function (s) {
        const v = Number(s.values[i]);
        const way = v > 0 ? 'up' : 'down';
        const from = y(acc[way]);
        const tip = y(acc[way] + v);
        // A stretch of the ground separates two that stand on each other, unless one is too thin for it.
        const base = acc[way] !== 0 && Math.abs(from - tip) > 3 ? from + (way === 'up' ? -1.5 : 1.5) : from;
        acc[way] += v;
        if (!paths.has(s)) paths.set(s, []);
        /** @type {any} */ (paths.get(s)).push(barPath(x, colW, base, tip, ends[way] === s));
        boxes[i].push({ x0: x, x1: x + colW, y0: Math.min(from, tip), y1: Math.max(from, tip), s: s });
      });
    });
  });
  // The bands and the areas are painted before the columns, and every line after them.
  const under = svg('g', { class: 'ak-chart__over' });
  node.appendChild(under);
  paths.forEach(function (d, s) {
    const p = svg('path', { d: d.join(''), class: 'ak-chart__col', 'data-ak-series': keyOf(s) });
    p.style.fill = colour(s);
    node.appendChild(p);
  });
  node.appendChild(svg('line', { x1: left, x2: W - right, y1: zero, y2: zero, class: scale.min < 0 ? 'ak-chart__zeroline' : 'ak-chart__zero' }));

  /* ── The bands, the areas and the lines ───────────────────────────────────────────────────── */
  const byKey = new Map(shown.map(function (s) { return [keyOf(s), s]; }));
  const over = svg('g', { class: 'ak-chart__over' });
  /** @type {Element[]} */
  const strokes = [];
  const pointsOf = function (/** @type {any} */ s, /** @type {number[]} */ run) { return run.map(function (i) { return `${middle(i).toFixed(2)} ${y(Number(s.values[i])).toFixed(2)}`; }); };
  bandsOf(data).forEach(function (b) {
    const a = byKey.get(b.from);
    const c = byKey.get(b.to);
    if (!a || !c || plan.hidden.has(b.key)) return;
    const both = slots.map(function (_s, i) { return a.values[i] != null && c.values[i] != null ? 1 : null; });
    const d = runsOf(both).filter(function (run) { return run.length > 1; })
      .map(function (run) { return 'M' + pointsOf(a, run).join('L') + 'L' + pointsOf(c, run.slice().reverse()).join('L') + 'Z'; }).join('');
    if (!d) return;
    const p = svg('path', { d: d, class: 'ak-chart__band' });
    p.style.fill = toneColour(b.tone) || colour(c);
    under.appendChild(p);
  });
  const lines = shown.filter(function (s) { return s.kind === 'line' || s.kind === 'area'; });
  lines.forEach(function (s) {
    const runs = runsOf(s.values.slice(0, slots.length));
    if (s.kind === 'area') {
      const d = runs.filter(function (r) { return r.length > 1; }).map(function (r) { return `M${middle(r[0]).toFixed(2)} ${zero.toFixed(2)}L${pointsOf(s, r).join('L')}L${middle(r[r.length - 1]).toFixed(2)} ${zero.toFixed(2)}Z`; }).join('');
      if (d) { const p = svg('path', { d: d, class: 'ak-chart__band' }); p.style.fill = colour(s); under.appendChild(p); }
    }
    const d = runs.filter(function (r) { return r.length > 1; }).map(function (r) { return 'M' + pointsOf(s, r).join('L'); }).join('');
    const st = lineStyle(s);
    if (d) {
      // The ground runs beside the line, so that it stays readable where it crosses the columns. All of
      // it is painted before the first line, so that no line is cut where another crosses it.
      if (stacks.length) over.appendChild(svg('path', { d: d, class: 'ak-chart__halo', 'stroke-width': st.width + 3 }));
      const p = svg('path', { d: d, class: 'ak-chart__stroke', 'stroke-width': st.width, 'data-ak-series': keyOf(s) });
      if (st.dash) p.setAttribute('stroke-dasharray', st.dash);
      p.style.stroke = colour(s);
      strokes.push(p);
    }
    // A value with a gap on both sides has no line to be on.
    runs.filter(function (r) { return r.length === 1; }).forEach(function (r) {
      const c = svg('circle', { cx: middle(r[0]), cy: y(Number(s.values[r[0]])), r: 3.5, class: 'ak-chart__lone' });
      c.style.fill = colour(s);
      strokes.push(c);
    });
  });
  strokes.forEach(function (p) { over.appendChild(p); });
  node.appendChild(over);

  /* ── The marks ────────────────────────────────────────────────────────────────────────────── */
  marks.forEach(function (/** @type {any} */ m) {
    const tone = toneColour(m.mark.tone) || 'var(--ak-accent)';
    const g = svg('g', { class: 'ak-chart__mark' });
    const stem = svg('line', { x1: m.x, x2: m.x, y1: m.y + DISC, y2: bottom });
    const disc = svg('circle', { cx: m.x, cy: m.y, r: DISC });
    stem.style.stroke = tone;
    disc.style.stroke = tone;
    const n = svg('text', { x: m.x, y: m.y + 3.8, 'text-anchor': 'middle' });
    n.textContent = m.n;
    g.appendChild(stem);
    g.appendChild(disc);
    g.appendChild(n);
    node.appendChild(g);
  });

  return {
    node: node, here: here, slots: slots, all: all, shown: shown, stacks: stacks, colour: colour, marks: marks,
    left: left, right: W - right, top: top, bottom: bottom, slotW: slotW, x: middle,
    /** Where each line stands at a step; a line with no value there is left out. @param {number} i */
    dots: function (i) { return lines.filter(function (s) { return s.values[i] != null; }).map(function (s) { return { y: y(Number(s.values[i])), colour: colour(s) }; }); },
    /** The step under a place, or -1 beside the axis. @param {number} px */
    at: function (px) { const i = Math.floor((px - left) / slotW); return px >= left && i < slots.length ? i : -1; },
    /** The series a press hit at a step: a line it was near, else the bar under it, else none. @param {number} i @param {number} px @param {number} py */
    hit: function (i, px, py) {
      let near = null;
      let least = NEAR;
      lines.forEach(function (s) { const v = s.values[i]; if (v == null) return; const d = Math.abs(y(v) - py); if (d <= least) { least = d; near = s; } });
      if (near) return near;
      const box = boxes[i].find(function (b) { return px >= b.x0 - 1 && px <= b.x1 + 1 && py >= b.y0 - 1 && py <= b.y1 + 1; });
      return box ? box.s : null;
    },
  };
}

/** The bands of the data, each with the key the legend knows it by. @param {any} data @returns {Array<{ key: string, from: string, to: string, label?: string, tone?: string }>} */
export function bandsOf(data) {
  return ((data && data.bands) || []).filter(function (/** @type {any} */ b) { return b && b.from != null && b.to != null; })
    .map(function (/** @type {any} */ b) { return Object.assign({}, b, { from: String(b.from), to: String(b.to), key: String(b.id == null ? b.from + ' – ' + b.to : b.id) }); });
}
