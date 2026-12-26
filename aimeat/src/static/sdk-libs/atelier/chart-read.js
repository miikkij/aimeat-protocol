/**
 * @file atelier/chart-read.js
 * @description Reading the full chart: the pointer, a finger or the arrow keys go from step to step,
 *   and the panel says the step's days, the sum of each named stack and every value. A mark says its
 *   own title. A press or Enter tells the page which step and which series was chosen.
 *
 *   THE STEPS ARE ONE STOP ON THE TAB KEY. The layer over the plot is a slider whose value is the step
 *   and whose value in words is what the panel shows, so a screen reader reads the figures out as the
 *   arrow keys move, and nothing has to be announced beside it.
 * @structure readingLayer(host, conf) → { el, use(plot), destroy } · readOut(plot, i, say) → { title, rows, words }
 * @usage  const layer = readingLayer(plotBox, { say, name, onPick }); layer.use(plot);
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial: the chart a finance page needs.
 */
import { calendar } from '../_core/format.js';
import { el, clear, uid } from './dom.js';
import { svg } from './chart-core.js';
import { swatchOf, DISC } from './chart-draw.js';
import { spanText, dayNo } from './chart-plan.js';
import { tc } from './chart-i18n.js';

/** Under this width the panel stands under the plot, where it hides nothing. */
const NARROW = 480;

/** The day a mark stands on, in words, when it was given as a day. @param {any} at */
const dayText = (at) => (typeof at !== 'number' && dayNo(at) !== null ? calendar(at, { day: 'numeric', month: 'numeric', year: 'numeric' }) : '');

/**
 * Everything one step says: its days, a sum for each named stack, the values and the marks on it.
 * @param {any} plot  what drawPlot() answered @param {number} i @param {(v: number) => string} say
 * @returns {{ title: string, rows: Array<{ kind: 'sum'|'value'|'line'|'mark', label: string, text: string, s?: any }>, words: string }}
 */
export function readOut(plot, i, say) {
  /** @type {Array<{ kind: 'sum'|'value'|'line'|'mark', label: string, text: string, s?: any }>} */
  const rows = [];
  const value = function (/** @type {any} */ s) { if (s.values[i] != null) rows.push({ kind: s.kind === 'bar' ? 'value' : 'line', label: s.label, text: say(s.values[i]), s: s }); };
  plot.stacks.forEach(function (/** @type {any} */ st) {
    const known = st.series.filter(function (/** @type {any} */ s) { return s.values[i] != null; });
    if (st.name && known.length > 1) rows.push({ kind: 'sum', label: st.name, text: say(known.reduce(function (/** @type {number} */ a, /** @type {any} */ s) { return a + s.values[i]; }, 0)) });
    st.series.forEach(value);
  });
  plot.shown.filter(function (/** @type {any} */ s) { return s.kind !== 'bar'; }).forEach(value);
  plot.marks.forEach(function (/** @type {any} */ m) { if (Math.min(plot.slots.length - 1, Math.floor(m.place)) === i && m.mark.title) rows.push({ kind: 'mark', label: m.n, text: String(m.mark.title) }); });
  const title = spanText(plot.slots[i]);
  return { title: title, rows: rows, words: title + '. ' + rows.map(function (r) { return r.label + (r.kind === 'mark' ? '. ' : ' ') + r.text; }).join(', ') + '.' };
}

/**
 * @param {HTMLElement} host  the box that holds the drawing, as large as it is
 * @param {{ say: (v: number) => string, name: () => string, pick: () => ((slot: any, series: any) => void)|undefined }} conf
 */
export function readingLayer(host, conf) {
  /** @type {any} */
  let plot = null;
  let at = -1;
  let last = 0;
  const hintId = uid('ak-chart-hint');
  const hint = el('span', { class: 'ak-sr-only', id: hintId });
  const layer = el('div', { class: 'ak-chart__reach', role: 'slider', tabindex: '0', 'aria-valuemin': '1' });
  const buttons = el('div', { class: 'ak-chart__marks' });
  const tip = el('div', { class: 'ak-chart__tip', 'aria-hidden': 'true' });
  host.append(layer, buttons, tip, hint);
  /** @type {SVGElement[]} */
  let dots = [];

  /** Beside the place it is about, on the side with more room; under the plot where the chart is narrow. */
  function placeTip(/** @type {number} */ x, /** @type {number} */ y) {
    const wide = host.clientWidth;
    const own = tip.offsetWidth;
    const left = wide < NARROW ? x - own / 2 : x + 16 + own <= wide ? x + 16 : x - 16 - own;
    tip.style.left = Math.max(0, Math.min(wide - own, left)).toFixed(1) + 'px';
    tip.style.top = (wide < NARROW ? host.clientHeight + 4 : y).toFixed(1) + 'px';
    tip.classList.add('ak-chart__tip--on');
  }

  function show(/** @type {number} */ i) {
    if (!plot || i < 0) return hide();
    last = i;
    const read = readOut(plot, i, conf.say);
    layer.setAttribute('aria-valuenow', String(i + 1));
    layer.setAttribute('aria-valuetext', read.words);
    if (i === at) return;
    at = i;
    plot.here.setAttribute('x', (plot.left + plot.slotW * i).toFixed(2));
    plot.node.classList.add('ak-chart__svg--reading');
    dots.forEach(function (d) { d.remove(); });
    dots = plot.dots(i).map(function (/** @type {any} */ p) {
      const c = svg('circle', { cx: plot.x(i), cy: p.y, r: 4, class: 'ak-chart__hover' });
      c.style.stroke = p.colour;
      plot.node.appendChild(c);
      return c;
    });
    clear(tip);
    tip.append(el('div', { class: 'ak-chart__tip-title', text: read.title }));
    read.rows.forEach(function (r) {
      tip.append(el('div', { class: 'ak-chart__tip-row ak-chart__tip-row--' + r.kind }, r.kind === 'mark'
        ? [el('span', { class: 'ak-chart__tip-n', text: r.label }), el('span', { text: r.text })]
        : [r.s ? swatchOf(r.s, plot.colour(r.s)) : null, el('span', { text: r.label }), el('b', { text: r.text })]));
    });
    placeTip(plot.x(i), 2);
  }

  function hide() {
    at = -1;
    if (plot) plot.node.classList.remove('ak-chart__svg--reading');
    dots.forEach(function (d) { d.remove(); });
    dots = [];
    tip.classList.remove('ak-chart__tip--on');
  }

  const inside = function (/** @type {any} */ ev) { const b = layer.getBoundingClientRect(); return { x: ev.clientX - b.left, y: ev.clientY - b.top }; };
  const pick = function (/** @type {number} */ i, /** @type {any} */ series) {
    const run = conf.pick();
    if (run && plot && i >= 0) run(plot.slots[i], series);
  };
  layer.addEventListener('pointermove', function (ev) { if (plot) show(plot.at(inside(ev).x)); });
  layer.addEventListener('pointerdown', function (ev) { if (plot) show(plot.at(inside(ev).x)); });
  // A finger that is lifted has left the layer, and the figures it asked for must stay to be read.
  layer.addEventListener('pointerleave', function (ev) { if (ev.pointerType !== 'touch') hide(); });
  layer.addEventListener('click', function (ev) { if (!plot) return; const p = inside(ev); const i = plot.at(p.x); if (i >= 0) pick(i, plot.hit(i, p.x, p.y)); });
  layer.addEventListener('focus', function () { if (plot && at < 0 && layer.matches(':focus-visible')) show(last); });
  layer.addEventListener('blur', hide);
  layer.addEventListener('keydown', function (ev) {
    if (!plot) return;
    const end = plot.slots.length - 1;
    const now = at < 0 ? last : at;
    const to = { ArrowRight: now + 1, ArrowUp: now + 1, ArrowLeft: now - 1, ArrowDown: now - 1, PageUp: now + 6, PageDown: now - 6, Home: 0, End: end }[ev.key];
    if (to !== undefined) { ev.preventDefault(); show(Math.max(0, Math.min(end, to))); return; }
    if (ev.key === 'Escape' && at >= 0) { ev.stopPropagation(); hide(); return; }
    if ((ev.key === 'Enter' || ev.key === ' ') && conf.pick()) { ev.preventDefault(); show(now); pick(now, null); }
  });
  const outside = function (/** @type {any} */ ev) { if (at >= 0 && !host.contains(ev.target)) hide(); };
  document.addEventListener('pointerdown', outside);

  /** A mark says its number, its title, its day and its text. */
  function markButton(/** @type {any} */ m) {
    const words = [String(m.mark.title || ''), dayText(m.mark.at), String(m.mark.text || '')].filter(Boolean);
    const run = typeof m.mark.onPick === 'function';
    // Only a mark that does something is a stop on the Tab key; the step's own reading names the others.
    const node = el(run ? 'button' : 'span', Object.assign({ class: 'ak-chart__markhit', style: `left:${m.x}px;top:${m.y}px` }, run
      ? { type: 'button', 'data-ak-noguard': true, 'aria-label': m.n + '. ' + words.join('. '), on: { click: function () { m.mark.onPick(m.mark); } } }
      : { 'aria-hidden': 'true' }));
    const tell = function () {
      hide();
      clear(tip);
      tip.append(el('div', { class: 'ak-chart__tip-title', text: m.n + '. ' + (words[0] || '') }));
      words.slice(1).forEach(function (w) { tip.append(el('div', { text: w })); });
      placeTip(m.x, m.y + DISC + 6);
    };
    node.addEventListener('pointerenter', tell);
    node.addEventListener('focus', tell);
    node.addEventListener('pointerleave', hide);
    node.addEventListener('blur', hide);
    return node;
  }

  return {
    el: layer,
    /** Read this drawing from now on. @param {any} next */
    use: function (next) {
      const was = at;
      hide();
      plot = next;
      const n = next.slots.length;
      last = Math.min(last, n - 1);
      layer.setAttribute('aria-label', conf.name());
      layer.setAttribute('aria-valuemax', String(n));
      layer.setAttribute('aria-valuenow', String(last + 1));
      layer.setAttribute('aria-valuetext', readOut(next, last, conf.say).words);
      layer.classList.toggle('ak-chart__reach--pick', !!conf.pick());
      hint.textContent = conf.pick() ? tc('enter') : '';
      if (conf.pick()) layer.setAttribute('aria-describedby', hintId); else layer.removeAttribute('aria-describedby');
      clear(buttons);
      next.marks.forEach(function (/** @type {any} */ m) { buttons.append(markButton(m)); });
      if (was >= 0 && was < n) show(was);
    },
    destroy: function () { document.removeEventListener('pointerdown', outside); },
  };
}
