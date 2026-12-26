/**
 * @file atelier/chart-full.js
 * @description The full chart around its drawing: the title and the one-line caption, the legend whose
 *   entries hide and show a series, the plot in the pixels it has, and the table under it. It lives in
 *   the figure that chart.js made, and redraws the plot when the width changes.
 *
 *   WHAT THE PERSON HID STAYS HIDDEN. The choice is kept by the series' id (its label without one), so
 *   new data with the same series comes in with the same ones hidden, and `onHide` tells the page.
 *
 *   A kind with a drawing of its own (a donut, a horizontal chart) gets the title, the caption and the
 *   table around it; the legend, the marks and the keyboard belong to the axes chart.
 * @structure fullChart(root, spec, words) → { draw(data), around(kind, data, plain), blank, hide(ids), hidden, destroy }
 * @usage  const full = fullChart(root, spec, { say, tick }); full.draw({ slots, series, marks });
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial: the chart a finance page needs.
 */
import { el, clear, uid, motionOff, keepFocus } from './dom.js';
import { i18n } from './i18n.js';
import { drawPlot, bandsOf, swatchOf } from './chart-draw.js';
import { keyOf, seriesOf, slotsOf, stacksOf, colourOf, toneColour } from './chart-plan.js';
import { readingLayer } from './chart-read.js';
import { tableFold } from './chart-table.js';
import { tc } from './chart-i18n.js';

/** The width a chart is drawn at while its box has none yet. */
const FIRST_WIDTH = 640;

/** The height of the plot for its width, when the call names none. @param {number} w */
const heightFor = (w) => (w < 520 ? 270 : w < 900 ? 320 : w < 1500 ? 380 : 440);

/** What the chart is called: its title, or what it draws. @param {any} spec @param {any} data */
export const nameOf = (spec, data) => String(spec.title || seriesOf(data).map(function (s) { return s.label; }).join(', '));

/**
 * The entries of the legend in their groups: a named stack is a group, the rest follow without a name.
 * @param {any} data @returns {Array<{ name: string|null, items: Array<{ key: string, label: string, colour: string, s: any }> }>}
 */
export function legendOf(data) {
  const all = seriesOf(data);
  const colour = colourOf(all);
  const entry = function (/** @type {any} */ s) { return { key: keyOf(s), label: String(s.label), colour: colour(s), s: s }; };
  const stacks = stacksOf(all, data && data.stacked);
  // One stack alone needs no name over it, unless its bars stand beside other ones.
  const named = stacks.length > 1 ? stacks.filter(function (st) { return st.name; }) : [];
  const groups = named.map(function (st) { return { name: st.name, items: st.series.map(entry) }; });
  const inGroup = new Set(named.flatMap(function (st) { return st.series; }));
  const rest = all.filter(function (s) { return !inGroup.has(s); }).map(entry);
  bandsOf(data).filter(function (b) { return b.label; }).forEach(function (b) {
    const to = all.find(function (s) { return keyOf(s) === b.to; });
    rest.push({ key: b.key, label: String(b.label), colour: toneColour(b.tone) || (to ? colour(to) : 'var(--ak-ink-dim)'), s: { kind: 'band' } });
  });
  return rest.length ? groups.concat({ name: null, items: rest }) : groups;
}

/**
 * @param {HTMLElement} root  the figure chart.js made
 * @param {any} spec  the call's own object: an option changed in it holds from the next draw
 * @param {{ say: (v: number) => string, tick: (v: number) => string }} words
 */
export function fullChart(root, spec, words) {
  const titleId = uid('ak-chart-title');
  const paper = !!spec.paper;
  const title = el('span', { class: 'ak-chart__title', id: titleId });
  const caption = el('span', { class: 'ak-chart__caption' });
  const head = el('figcaption', { class: 'ak-chart__head' }, [title, caption]);
  const plotBox = el('div', { class: 'ak-chart__plot' });
  const legend = el('div', { class: 'ak-chart__keys', role: 'group' });
  /** @type {Set<string>} */
  const hidden = new Set((spec.hidden || []).map(String));
  /** @type {any} */
  let data = null;
  /** @type {any} */
  let plain = null;
  let kind = 'axes';
  let width = 0;
  let entered = false;
  let frame = 0;
  /** @type {any} */
  let layer = null;
  /** @type {any} */
  let fold = null;

  root.removeAttribute('role');
  root.removeAttribute('aria-label');
  root.classList.add('ak-chart--full');
  if (paper) root.classList.add('ak-chart--paper');

  /** The title and the caption, and the name a reader hears. */
  function drawHead() {
    title.textContent = spec.title ? String(spec.title) : '';
    caption.textContent = spec.caption ? String(spec.caption) : '';
    title.hidden = !spec.title;
    caption.hidden = !spec.caption;
    head.hidden = !spec.title && !spec.caption;
    if (spec.title) { root.setAttribute('aria-labelledby', titleId); root.removeAttribute('aria-label'); } else { root.removeAttribute('aria-labelledby'); if (data) root.setAttribute('aria-label', nameOf(spec, data)); }
  }

  function toggle(/** @type {string} */ key) {
    if (hidden.has(key)) hidden.delete(key); else hidden.add(key);
    drawLegend();
    drawPlotNow();
    if (typeof spec.onHide === 'function') spec.onHide(Array.from(hidden));
  }

  function drawLegend() {
    const groups = legendOf(data);
    const count = groups.reduce(function (n, g) { return n + g.items.length; }, 0);
    // A chart of one series is named by its title; without a title the legend is what names it.
    legend.hidden = spec.legend === false || (count < 2 && !!spec.title);
    legend.setAttribute('aria-label', tc('legend'));
    keepFocus(legend, function () {
      clear(legend);
      if (legend.hidden) return;
      groups.forEach(function (g) {
        legend.append(el('div', { class: 'ak-chart__keygroup' + (g.name ? '' : ' ak-chart__keygroup--plain') }, [
          g.name ? el('span', { class: 'ak-chart__keyname', text: g.name }) : null,
        ].concat(/** @type {any[]} */ (g.items.map(function (it) {
          const inner = [swatchOf(it.s, it.colour), el('span', { class: 'ak-chart__keylabel', text: it.label })];
          if (paper) return hidden.has(it.key) ? null : el('span', { class: 'ak-chart__toggle' }, inner);
          return el('button', {
            type: 'button', class: 'ak-chart__toggle', 'data-ak-key': it.key, 'data-ak-noguard': true,
            'aria-pressed': hidden.has(it.key) ? 'false' : 'true', on: { click: function () { toggle(it.key); } },
          }, inner);
        })))));
      });
    });
  }

  function drawPlotNow() {
    width = Math.round(plotBox.clientWidth) || width || FIRST_WIDTH;
    const enter = !entered && !paper && !motionOff(root);
    entered = true;
    const plot = drawPlot({
      data: data, width: width, height: spec.height > 0 ? spec.height : heightFor(width), tick: words.tick, hidden: hidden,
      names: spec.names || 16, enter: enter,
    });
    const old = plotBox.querySelector('.ak-chart__svg');
    if (old) old.remove();
    plotBox.insertBefore(plot.node, plotBox.firstChild);
    if (paper) return;
    if (!layer) layer = readingLayer(plotBox, { say: words.say, name: function () { return nameOf(spec, data); }, pick: function () { return typeof spec.onPick === 'function' ? spec.onPick : undefined; } });
    layer.use(plot);
  }

  function drawTable() {
    if (!spec.table) { if (fold) { fold.destroy(); fold = null; } return; }
    if (!fold) fold = tableFold({ say: words.say, name: nameOf(spec, data), paper: paper });
    root.appendChild(fold.el);
    fold.draw(kind, data, nameOf(spec, data));
  }

  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(function () {
    if (plain || !data || !plotBox.isConnected || Math.abs(plotBox.clientWidth - width) < 1 || !plotBox.clientWidth) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(drawPlotNow);
  }) : null;
  if (watch) watch.observe(plotBox);
  const offWords = i18n.onChange(function () {
    if (!data || !root.isConnected) return;
    if (plain) { around(kind, data, plain); return; }
    drawLegend();
    drawPlotNow();
    drawTable();
  });

  /** The title and the table around a drawing that is not the axes chart's. @param {string} of @param {any} next @param {() => void} drawPlain  draws into the emptied figure */
  function around(of, next, drawPlain) {
    kind = of;
    data = next;
    plain = drawPlain;
    drawPlain();
    // The drawing names the figure as one picture, which would hide the table from a reader.
    root.removeAttribute('role');
    drawHead();
    root.insertBefore(head, root.firstChild);
    drawTable();
  }

  return {
    /** @param {any} next  data with steps and series */
    draw: function (next) {
      kind = 'axes';
      data = next;
      plain = null;
      drawHead();
      if (plotBox.parentNode !== root) { clear(root); root.append(head, plotBox, legend); }
      drawLegend();
      drawPlotNow();
      drawTable();
      noteOver(next.note);
    },
    around: around,
    /** No figures to draw: the title stands, and the page's own words come after it. */
    blank: function () {
      data = null;
      plain = null;
      clear(root);
      drawHead();
      root.append(head);
    },
    /** Hide these and show the rest, from the next draw. @param {string[]} ids */
    hide: function (ids) { hidden.clear(); ids.forEach(function (k) { hidden.add(String(k)); }); },
    /** The ids of what is hidden now. */
    hidden: function () { return Array.from(hidden); },
    destroy: function () {
      cancelAnimationFrame(frame);
      if (watch) watch.disconnect();
      offWords();
      if (layer) layer.destroy();
      if (fold) fold.destroy();
    },
  };

  /** The story bubble at the step it names, as the plain chart has it. */
  function noteOver(/** @type {any} */ note) {
    const old = plotBox.querySelector('.ak-chart__note');
    if (old) old.remove();
    if (!note) return;
    const slots = slotsOf(data);
    const i = slots.findIndex(function (s) { return s.label === String(note.label); });
    if (i < 0 || !note.text) return;
    const bubble = el('div', { class: 'ak-chart__note' }, [el('span', { class: 'ak-chart__note-label', text: String(note.label) }), el('span', { text: String(note.text) })]);
    plotBox.append(bubble);
    bubble.style.left = Math.max(0, Math.min(width - bubble.offsetWidth, (width * (i + 0.5)) / slots.length - bubble.offsetWidth / 2)) + 'px';
  }
}
