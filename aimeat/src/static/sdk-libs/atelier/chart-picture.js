/**
 * @file atelier/chart-picture.js
 * @description The axes chart as a picture (PNG), for a page that takes pictures and no drawings:
 *   AIMEAT.print leaves an SVG out, and a document or a message takes an image. The chart is drawn
 *   again at the size asked for, in the fixed colours of paper unless the call says otherwise, with
 *   its legend under it.
 *
 *   A drawing that leaves the page loses the stylesheet, so every colour and font is written into the
 *   copy first, as the browser worked them out.
 * @structure chartPicture(root, spec, data, words, hidden, opts) → Promise<{ src, width, height, alt }>
 * @usage  const pic = await handle.picture({ width: 1400 }); img.src = pic.src;
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial: the chart a finance page needs.
 */
import { el } from './dom.js';
import { svg } from './chart-core.js';
import { drawPlot, swatchOf } from './chart-draw.js';
import { legendOf, nameOf } from './chart-full.js';

/** What of the stylesheet the drawing uses. */
const STYLES = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'font-family', 'font-size', 'font-weight', 'paint-order'];
const LINE = 22;

/** The legend as rows of the drawing; answers its height. @param {SVGElement} into @param {any} data @param {Set<string>} hidden @param {number} width */
function drawKeys(into, data, hidden, width) {
  let x = 0;
  let y = LINE;
  const put = function (/** @type {string} */ words, /** @type {SVGElement|null} */ sign, /** @type {string} */ kind) {
    const g = svg('g', {});
    into.appendChild(g);
    const room = sign ? Number(sign.getAttribute('width')) + 6 : 0;
    const t = svg('text', { x: room, y: 0, class: 'ak-chart__key-' + kind });
    t.textContent = words;
    if (sign) { sign.setAttribute('y', '-10'); g.appendChild(sign); }
    g.appendChild(t);
    const long = room + /** @type {SVGTextElement} */ (t).getComputedTextLength();
    if (x > 0 && x + long > width) { x = 0; y += LINE; }
    g.setAttribute('transform', `translate(${x.toFixed(1)} ${y})`);
    x += long + 18;
  };
  legendOf(data).forEach(function (g) {
    const items = g.items.filter(function (it) { return !hidden.has(it.key); });
    if (!items.length) return;
    if (g.name) put(g.name, null, 'group');
    items.forEach(function (it) { put(it.label, swatchOf(it.s, it.colour), 'word'); });
    x += 10;
  });
  return y + 6;
}

/**
 * @param {HTMLElement} root  the chart's figure; the copy is drawn beside it, so it wears the same look
 * @param {any} spec @param {any} data @param {{ tick: (v: number) => string }} words @param {string[]} hidden
 * @param {{ width?: number, height?: number, scale?: number, paper?: boolean, legend?: boolean }} [opts]
 * @returns {Promise<{ src: string, width: number, height: number, alt: string }>}
 */
export async function chartPicture(root, spec, data, words, hidden, opts) {
  const o = Object.assign({ width: 1200, height: 420, scale: 2, paper: true, legend: true }, opts || {});
  const off = new Set(hidden);
  const host = el('div', { class: 'ak-root ak-chart ak-chart--full ak-chart--shot' + (o.paper ? ' ak-chart--paper' : ''), 'aria-hidden': 'true' });
  (root.parentNode || document.body).appendChild(host);
  let text;
  try {
    const all = /** @type {SVGSVGElement} */ (svg('svg', { xmlns: 'http://www.w3.org/2000/svg', width: o.width, height: o.height, viewBox: `0 0 ${o.width} ${o.height}` }));
    host.appendChild(all);
    const keys = svg('g', {});
    all.appendChild(keys);
    const under = o.legend ? drawKeys(keys, data, off, o.width - 24) : 0;
    const high = o.height - under - 16;
    keys.setAttribute('transform', `translate(12 ${8 + high})`);
    const plot = drawPlot({ data: data, width: o.width - 16, height: high, tick: words.tick, hidden: off, names: spec.names || 24 });
    plot.here.remove();
    ['x', 'y'].forEach(function (k) { plot.node.setAttribute(k, '8'); });
    plot.node.setAttribute('width', String(o.width - 16));
    plot.node.setAttribute('height', String(high));
    all.appendChild(plot.node);
    const ground = svg('rect', { x: 0, y: 0, width: o.width, height: o.height, class: 'ak-chart__ground' });
    all.insertBefore(ground, all.firstChild);
    all.querySelectorAll('rect, path, line, circle, text').forEach(function (n) {
      const cs = getComputedStyle(n);
      n.setAttribute('style', STYLES.map(function (k) { return k + ':' + cs.getPropertyValue(k); }).join(';'));
    });
    text = new XMLSerializer().serializeToString(all);
  } finally {
    host.remove();
  }
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(o.width * o.scale);
  canvas.height = Math.round(o.height * o.scale);
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('chart.picture(): this browser gives no canvas to draw on');
  pen.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { src: canvas.toDataURL('image/png'), width: o.width, height: o.height, alt: nameOf(spec, data) };
}
