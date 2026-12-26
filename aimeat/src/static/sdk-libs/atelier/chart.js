/**
 * @file atelier/chart.js
 * @description The chart — the whole basic family, drawn properly (the Näyteikkuna canvas
 *   board is the acceptance bar): rounded bars with a sheen, GROUPED, STACKED and HORIZONTAL;
 *   smooth lines and soft-filled areas; a touch tooltip on every axes chart; an optional
 *   story bubble on the one point that matters; the legend in words. The donut, the calendar
 *   heat wall and the scatter live in chart-shapes.js on the same core.
 *
 *   DATA-DRIVEN AND LIBRARY-FREE: one SVG from the bound record, colours from the look's own
 *   accent spectrum, entrance finite and collapsed under reduced motion.
 *
 *   Shapes by `kind`:
 *     axes (default) { labels, series: [{ id, label, kind: 'bar'|'line'|'area', values }],
 *                      stacked?, horizontal?, note?: { label, text } }
 *     donut          { slices: [{ label, value }], delta?: { text, tone } }
 *     calendar       { days: [{ date: 'YYYY-MM-DD', value }] }
 *     scatter        { points: [{ x, y, label? }], xLabel?, yLabel? }
 *     funnel         { steps: [{ label, value }] }
 *     treemap        { items: [{ label, value }] }
 *     flow           { nodes: [{ id, label }], links: [{ from, to, value }] }
 *     radar          { axes: string[], series: [{ label, values }], max? }
 *
 *   THE FULL CHART is the axes chart for a page of figures: stacks beside each other, line styles,
 *   gaps, bands, marks, steps of unequal length, a visible title, a legend that hides a series, the
 *   keyboard and the table. A call gets it by using one of its options, or with `full: true`
 *   (chart-plan.js, wantsFull); every other call is drawn by the code in this file as before.
 *     { slots: [{ label, bold?, under?, from?, to?, title? }], stacked?, note?,
 *       series: [{ id, label, kind, values, stack?, dash?: 'long'|'short', strong?, tone? }],
 *       bands?: [{ id?, from, to, label?, tone? }],
 *       marks?: [{ at, n?, title, text?, tone?, onPick? }] }
 * @structure chart(spec) → { el, set, picture, destroy }
 * @usage  AIMEAT.atelier.chart({ target: host, data: { labels: ['Jan','Feb'], series: [
 *           { id: 'in', label: 'Income', kind: 'bar', values: [1200, 1400] },
 *           { id: 'cash', label: 'Cash', kind: 'line', values: [300, 900] } ] } });
 * @version-history
 *   v0.84.0 — 2026-12-26 — The full chart (chart-full.js), `picture()`, and `set()` takes the other options too.
 *   v0.83.0 — 2026-12-25 — Names wider than their column go on two or three lines, or are cut with an ellipsis.
 *   v0.82.0 — 2026-12-25 — `format(value)` writes the figures and `tick(value)` those of the axis, which makes room for them.
 *   v0.80.0 — 2026-12-25 — `data.room`: the room a horizontal chart keeps at the left for its names.
 *   v0.70.0 — 2026-11-21 — A horizontal chart is as wide as a vertical one and takes 36 units of
 *     height per category (at least 120); it drew into a fixed 300 × 560 box, very tall in a wide column.
 *   v0.55.0 — 2026-09-28 — The lines draw themselves when the chart comes into view, with the area
 *     and the end dot behind them, and the reading under the pointer (a guide, a marker per line
 *     and the tooltip) travels between labels on the look's spring (chart-motion.js).
 *   v0.37.0 — 2026-08-30 — kind radar (chart-shapes.js): profiles on spokes.
 *   v0.36.0 — 2026-08-30 — Basket one of the approved expansion: kinds funnel, treemap and
 *     flow join the dispatch (chart-shapes.js).
 *   v0.35.0 — 2026-08-29 — THE PROPER FAMILY (the developer's words: "kaikkea siistiä ja
 *     perusjutut ainakin ja kunnolla"): stacked + horizontal bars, smooth curves, area fills,
 *     tooltips, the note bubble, scatter — and the target-board visual level throughout.
 *   v0.33.0 — 2026-08-29 — kinds donut and calendar; area series.
 *   v0.19.0 — 2026-08-28 — Initial (the harvest: budjetti's chart shape becomes a component).
 */
import { el, clear, resolve, reducedMotion } from './dom.js';
import { t } from './i18n.js';
import { emptyState } from './state.js';
import { svg, SERIES_VARS, tickStep, fmtTick, inLines, LETTER, smoothPath, defsFor } from './chart-core.js';
import { renderDonut, renderCalendar, renderScatter, renderFunnel, renderTreemap, renderFlow, renderRadar } from './chart-shapes.js';
import { drawWhenSeen, hoverRig } from './chart-motion.js';
import { num } from '../_core/format.js';
import { wantsFull, slotsOf, seriesOf } from './chart-plan.js';
import { fullChart } from './chart-full.js';
import { chartPicture } from './chart-picture.js';

const W = 560;
const H = 300;
const PAD = { top: 16, right: 14, bottom: 34, left: 46 };
/** A horizontal chart's height per category, and the least height it takes. */
const H_ROW = 36;
const H_ROWS_MIN = 120;

/**
 * The chart.
 * @param {{
 *   target?: string|Element, data?: object|null, title?: string,
 *   empty?: { title?: string, hint?: string },
 *   presentation?: 'tile'|'mural',
 *   format?: (value: number) => string, tick?: (value: number) => string,
 *   kind?: 'axes'|'donut'|'calendar'|'scatter'|'funnel'|'treemap'|'flow'|'radar',
 *   full?: boolean, caption?: string, table?: boolean, paper?: boolean, legend?: boolean,
 *   height?: number, names?: number, hidden?: string[], onHide?: (ids: string[]) => void,
 *   onPick?: (slot: import('./chart-plan.js').ChartSlot, series: import('./chart-plan.js').ChartSeries|null) => void,
 * }} given  `caption`, `table`, `paper` and `onPick` give the full chart; `legend: false`, `height`,
 *   `names` (the most names under the axis), `hidden` and `onHide` belong to it
 * @returns {{
 *   el: HTMLElement, set: (patch: Record<string, any>) => void, destroy: () => void,
 *   picture: (opts?: { width?: number, height?: number, scale?: number, paper?: boolean, legend?: boolean }) => Promise<{ src: string, width: number, height: number, alt: string }>,
 * }}
 */
export function chart(given) {
  const spec = Object.assign({}, given);
  const kind = ['donut', 'calendar', 'scatter', 'funnel', 'treemap', 'flow', 'radar'].indexOf(spec.kind) >= 0 ? spec.kind : 'axes';
  const root = el('figure', {
    class: 'ak-root ak-chart' + (spec.presentation === 'mural' ? ' ak-chart--mural' : ''),
    role: 'img',
  });
  if (spec.target) resolve(spec.target).appendChild(root);
  let emptyCard = null;

  const ctx = {
    root: root,
    still: () => reducedMotion(),
    empty: () => {
      const e = spec.empty || {};
      emptyCard = emptyState({ target: root, tone: 'quiet', title: e.title || t('empty'), hint: e.hint || t('emptyHint') });
    },
    get title() { return spec.title; },
    /** A figure in words, and one on the axis, where it is short. */
    say: (v) => (typeof spec.format === 'function' ? String(spec.format(v)) : fmtTick(v)),
    tick: (v) => (typeof spec.tick === 'function' ? String(spec.tick(v)) : ctx.say(v)),
  };

  /** @type {any} */
  let full = null;
  let data = spec.data;

  /** The data on screen, in the full chart from the first call that asks for it. */
  function show(next) {
    data = next;
    if (!full && wantsFull(spec, data)) {
      // A page of figures reads cents, so the full chart does not shorten a figure unless the call does.
      const say = (v) => (typeof spec.format === 'function' ? String(spec.format(v)) : num(v, { maximumFractionDigits: 2 }));
      full = fullChart(root, spec, { say: say, tick: ctx.tick });
    }
    if (!full) return render(data);
    if (kind !== 'axes' || (data && data.horizontal)) return full.around(kind, data, () => render(data));
    if (emptyCard) { emptyCard.destroy(); emptyCard = null; }
    if (slotsOf(data).length && seriesOf(data).length) return full.draw(data);
    full.blank();
    ctx.empty();
  }

  function render(data) {
    if (emptyCard) { emptyCard.destroy(); emptyCard = null; }
    clear(root);
    if (kind === 'donut') return renderDonut(ctx, data);
    if (kind === 'calendar') return renderCalendar(ctx, data);
    if (kind === 'scatter') return renderScatter(ctx, data);
    if (kind === 'funnel') return renderFunnel(ctx, data);
    if (kind === 'treemap') return renderTreemap(ctx, data);
    if (kind === 'flow') return renderFlow(ctx, data);
    if (kind === 'radar') return renderRadar(ctx, data);
    renderAxes(data);
  }

  /** The axes chart: bars (grouped / stacked / horizontal), smooth lines, soft areas. */
  function renderAxes(data) {
    const labels = data && Array.isArray(data.labels) ? data.labels : [];
    const series = (data && Array.isArray(data.series) ? data.series : [])
      .filter((s) => s && Array.isArray(s.values) && s.values.length > 0);
    if (!labels.length || !series.length) return ctx.empty();
    const stacked = !!data.stacked;
    const horizontal = !!data.horizontal;
    root.setAttribute('aria-label', (spec.title ? spec.title + ' — ' : '') + series.map((s) => s.label).join(', '));

    const bars = series.filter((s) => (s.kind || 'bar') === 'bar');
    const lines = series.filter((s) => s.kind === 'line' || s.kind === 'area');

    // The scale covers every value (stacked: every stack total) and always includes zero.
    let min = 0;
    let max = 0;
    if (stacked && bars.length) {
      for (let i = 0; i < labels.length; i++) {
        let up = 0;
        let down = 0;
        for (const s of bars) { const v = s.values[i] || 0; if (v >= 0) up += v; else down += v; }
        if (up > max) max = up;
        if (down < min) min = down;
      }
      for (const s of lines) for (const v of s.values) { if (v < min) min = v; if (v > max) max = v; }
    } else {
      for (const s of series) for (const v of s.values) { if (v < min) min = v; if (v > max) max = v; }
    }
    if (max === min) max = min + 1;
    const step = tickStep(max - min);
    min = Math.floor(min / step) * step;
    max = Math.ceil(max / step) * step;

    // One geometry, two orientations: `along` runs the label axis, `cross` the value axis.
    // A horizontal chart keeps the vertical one's width and takes the height its rows need: it
    // swapped the two into a 300 × 560 box, which a wide column scaled up to a very tall chart.
    const pad = horizontal
      ? { top: 14, right: 20, bottom: 16, left: data.room || 86 }
      : Object.assign({}, PAD, { left: Math.max(PAD.left, Math.ceil(Math.max(ctx.tick(max).length, ctx.tick(min).length) * 6.4) + 12) });
    const width = W;
    // A name keeps to its own column: beside its neighbours it would be written over them.
    const names = labels.map((l) => (horizontal || data.time ? [String(l)] : inLines(String(l), Math.max(3, Math.floor((width - pad.left - pad.right) / labels.length / LETTER)))));
    pad.bottom += (Math.max(...names.map((n) => n.length)) - 1) * 12;
    const height = horizontal ? Math.max(H_ROWS_MIN, pad.top + pad.bottom + labels.length * H_ROW) : H;
    const innerAlong = (horizontal ? height - pad.top - pad.bottom : width - pad.left - pad.right);
    const innerCross = (horizontal ? width - pad.left - pad.right : height - pad.top - pad.bottom);
    const along = (i) => (horizontal ? pad.top : pad.left) + (innerAlong * i) / labels.length;
    const slot = innerAlong / labels.length;
    const cross = (v) => horizontal
      ? pad.left + innerCross * ((v - min) / (max - min))
      : pad.top + innerCross * (1 - (v - min) / (max - min));

    const node = svg('svg', { viewBox: `0 0 ${horizontal ? width : W} ${horizontal ? height : H}`, class: 'ak-chart__svg', 'aria-hidden': 'true' });
    const defs = defsFor(node, series.length);

    // Grid on the VALUE axis only — the soft ruling the board shows.
    for (let v = min; v <= max + step / 2; v += step) {
      const g = cross(v);
      node.appendChild(horizontal
        ? svg('line', { x1: g, x2: g, y1: pad.top, y2: height - pad.bottom, class: v === 0 ? 'ak-chart__zero' : 'ak-chart__grid' })
        : svg('line', { x1: pad.left, x2: width - pad.right, y1: g, y2: g, class: v === 0 ? 'ak-chart__zero' : 'ak-chart__grid' }));
      const tick = horizontal
        ? svg('text', { x: g, y: height - pad.bottom + 14, class: 'ak-chart__tick', 'text-anchor': 'middle' })
        : svg('text', { x: pad.left - 8, y: g + 4, class: 'ak-chart__tick', 'text-anchor': 'end' });
      tick.textContent = ctx.tick(v);
      node.appendChild(tick);
    }
    // Months and days that do not fit beside each other are named every second or third; the pointer names each.
    const each = data.time && !horizontal ? Math.max(1, Math.ceil((Math.max(...labels.map((l) => String(l).length)) * 5.8 + 6) / slot)) : 1;
    labels.forEach((label, i) => {
      if ((labels.length - 1 - i) % each) return;
      const tx = horizontal
        ? svg('text', { x: pad.left - 10, y: along(i) + slot / 2 + 4, class: 'ak-chart__tick', 'text-anchor': 'end' })
        : svg('text', { x: along(i) + slot / 2, y: height - pad.bottom + 18, class: 'ak-chart__tick', 'text-anchor': 'middle' });
      if (names[i].length === 1) tx.textContent = names[i][0];
      else names[i].forEach((line, n) => { const part = svg('tspan', { x: along(i) + slot / 2, dy: n ? 12 : 0 }); part.textContent = line; tx.appendChild(part); });
      node.appendChild(tx);
    });

    const still = ctx.still();

    // AREAS first (the soft ground), then bars, then lines on top.
    for (const s of series) {
      if (s.kind !== 'area' || horizontal) continue;
      const si = series.indexOf(s);
      const pts = s.values.slice(0, labels.length).map((v, i) => ({ x: along(i) + slot / 2, y: cross(v) }));
      const path = smoothPath(pts) + ` L ${pts[pts.length - 1].x} ${cross(0)} L ${pts[0].x} ${cross(0)} Z`;
      node.appendChild(svg('path', { d: path, class: 'ak-chart__area', fill: defs.fade(si) }));
    }

    // BARS: grouped side by side, or stacked into one column per label.
    const groupPad = slot * 0.16;
    const radius = Math.min(7, Math.max(3, (slot - groupPad * 2) / (stacked ? 1 : Math.max(bars.length, 1)) * 0.28));
    if (stacked) {
      const stackW = Math.max(slot - groupPad * 2, 2);
      for (let i = 0; i < labels.length; i++) {
        let acc = 0;
        bars.forEach((s, bi) => {
          const v = s.values[i] || 0;
          if (!v) return;
          const from = cross(acc);
          const to = cross(acc + v);
          acc += v;
          const topMost = bi === bars.length - 1;
          const rect = barRect(along(i) + groupPad, from, to, stackW, topMost ? radius : 0);
          rect.setAttribute('style', `fill:${SERIES_VARS[series.indexOf(s) % SERIES_VARS.length]}`);
          decorateBar(rect, i);
          node.appendChild(rect);
          if (topMost) node.appendChild(sheenOver(rect));
        });
      }
    } else {
      const barW = bars.length ? (slot - groupPad * 2) / bars.length : 0;
      bars.forEach((s, bi) => {
        const colour = SERIES_VARS[series.indexOf(s) % SERIES_VARS.length];
        s.values.slice(0, labels.length).forEach((v, i) => {
          const rect = barRect(along(i) + groupPad + bi * barW + 1, cross(0), cross(v), Math.max(barW - 2, 1), radius);
          rect.setAttribute('style', `fill:${colour}`);
          decorateBar(rect, i);
          node.appendChild(rect);
          node.appendChild(sheenOver(rect));
        });
      });
    }

    function barRect(alongPos, fromCross, toCross, thickness, r) {
      const lo = Math.min(fromCross, toCross);
      const span = Math.max(Math.abs(toCross - fromCross), 0.5);
      return horizontal
        ? svg('rect', { x: lo, y: alongPos, width: span, height: thickness, rx: r, class: 'ak-chart__bar' })
        : svg('rect', { x: alongPos, y: lo, width: thickness, height: span, rx: r, class: 'ak-chart__bar' });
    }
    function sheenOver(rect) {
      const s = /** @type {SVGRectElement} */ (rect.cloneNode(false));
      s.setAttribute('style', `fill:${defs.sheen}`);
      s.setAttribute('class', 'ak-chart__sheen');
      return s;
    }
    function decorateBar(rect, i) {
      if (!still) {
        rect.classList.add('ak-chart__bar--enter');
        rect.style.transformOrigin = horizontal ? `${cross(0)}px center` : `center ${cross(0)}px`;
        rect.style.animationDelay = `${i * 36}ms`;
      }
    }

    // LINES (and area edges) as smooth curves, the last point marked.
    for (const s of lines) {
      if (horizontal) continue; // lines belong to the vertical orientation
      const colour = SERIES_VARS[series.indexOf(s) % SERIES_VARS.length];
      const pts = s.values.slice(0, labels.length).map((v, i) => ({ x: along(i) + slot / 2, y: cross(v) }));
      const line = svg('path', { d: smoothPath(pts), class: 'ak-chart__line', style: `stroke:${colour}` });
      node.appendChild(line);
      const last = pts[pts.length - 1];
      node.appendChild(svg('circle', { cx: last.x, cy: last.y, r: 5, class: 'ak-chart__dot', style: `stroke:${colour}` }));
    }

    root.appendChild(node);
    legendFor(series);
    if (!horizontal) {
      const rig = hoverRig(root, node, {
        top: pad.top, bottom: H - pad.bottom, x: (i) => along(i) + slot / 2,
        points: lines.map((s) => ({ colour: SERIES_VARS[series.indexOf(s) % SERIES_VARS.length], y: (i) => cross(s.values[i] ?? 0) })),
      });
      wireTooltip(node, labels, series, along, slot, rig);
    }
    if (data.note && !horizontal) noteBubble(node, data.note, labels, along, slot);

    if (!still) drawWhenSeen(root, node);
  }

  /** The legend, in words: one chip per series in its colour. */
  function legendFor(series) {
    const legend = el('figcaption', { class: 'ak-chart__legend' },
      series.map((s) => el('span', { class: 'ak-chart__key' }, [
        el('span', { class: 'ak-chart__swatch' + (s.kind === 'line' || s.kind === 'area' ? ' ak-chart__swatch--line' : '') }),
        el('span', { text: s.label }),
      ])));
    series.forEach((s, i) => {
      const sw = legend.children[i] && legend.children[i].firstChild;
      if (sw) /** @type {HTMLElement} */ (sw).style.background = SERIES_VARS[i % SERIES_VARS.length];
    });
    root.appendChild(legend);
  }

  /** The touch tooltip: nearest label under the pointer, every series' value in its colour. The
   *  guide, the markers and the tooltip travel between labels on the look's spring (hoverRig). */
  function wireTooltip(node, labels, series, along, slot, rig) {
    const tip = el('div', { class: 'ak-chart__tip' });
    root.appendChild(tip);
    let shownAt = -1;
    node.addEventListener('pointermove', (ev) => {
      const box = node.getBoundingClientRect();
      const sx = (ev.clientX - box.left) * (W / box.width);
      const i = Math.max(0, Math.min(labels.length - 1, Math.floor((sx - along(0)) / slot)));
      if (i !== shownAt) {
        shownAt = i;
        clear(tip);
        tip.appendChild(el('div', { class: 'ak-chart__tip-label', text: String(labels[i]) }));
        series.forEach((s, si) => {
          const row = el('div', { class: 'ak-chart__tip-row' }, [
            el('span', { class: 'ak-chart__tip-swatch' }),
            el('span', { text: s.label }),
            el('b', { text: ctx.say(s.values[i] ?? 0) }),
          ]);
          /** @type {HTMLElement} */ (row.firstChild).style.background = SERIES_VARS[si % SERIES_VARS.length];
          tip.appendChild(row);
        });
      }
      const rootBox = root.getBoundingClientRect();
      const px = ((along(i) + slot / 2) / W) * box.width + (box.left - rootBox.left);
      tip.style.top = `${box.top - rootBox.top + 6}px`;
      rig.at(i, tip, Math.max(8, Math.min(rootBox.width - tip.offsetWidth - 8, px - tip.offsetWidth / 2)));
    });
    node.addEventListener('pointerleave', () => { shownAt = -1; rig.hide(tip); });
  }

  /** The story bubble: the one point the reader should not miss, said in words on the chart. */
  function noteBubble(node, note, labels, along, slot) {
    const i = labels.indexOf(note.label);
    if (i < 0 || !note.text) return;
    const bubble = el('div', { class: 'ak-chart__note' }, [
      el('span', { class: 'ak-chart__note-label', text: String(note.label) }),
      el('span', { text: String(note.text) }),
    ]);
    root.appendChild(bubble);
    requestAnimationFrame(() => {
      const box = node.getBoundingClientRect();
      const rootBox = root.getBoundingClientRect();
      const px = ((along(i) + slot / 2) / W) * box.width + (box.left - rootBox.left);
      bubble.style.left = `${Math.max(8, Math.min(rootBox.width - bubble.offsetWidth - 8, px - bubble.offsetWidth / 2))}px`;
      bubble.style.top = `${box.top - rootBox.top + 4}px`;
    });
  }

  show(spec.data);

  return {
    el: root,
    /** New `data`, or any other part of the call; the data stays when only the others are given. @param {Record<string, any>} patch */
    set(patch) {
      if (!patch) return;
      const others = Object.keys(patch).filter((k) => k !== 'data');
      others.forEach((k) => { spec[k] = patch[k]; });
      if (full && patch.hidden) full.hide(patch.hidden);
      show(others.length && !('data' in patch) ? data : patch.data);
    },
    /** The vertical axes chart as a PNG, for a page that takes pictures (AIMEAT.print, a document). */
    async picture(opts) {
      if (kind !== 'axes' || !slotsOf(data).length || !seriesOf(data).length || data.horizontal) throw new Error('chart.picture(): only a vertical axes chart with data has a picture');
      return chartPicture(root, spec, data, { tick: ctx.tick }, full ? full.hidden() : [], opts);
    },
    destroy() {
      if (full) full.destroy();
      if (emptyCard) emptyCard.destroy();
      if (root.parentNode) root.parentNode.removeChild(root);
    },
  };
}
