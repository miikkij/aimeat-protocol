/**
 * @file public/components/CompareLines.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One curve or several over the same days, in the colours of the comparison
 *   (SeriesDot.js): three figures at the left, the days under it, a line at the day that is read, and
 *   short marks on the baseline for the days something happened (a version was published). Two of them
 *   one over the other share a day: the page holds it and gives it to both, and DayReadout says that
 *   day's numbers in words above them. One scale per chart; a page that has two sizes of numbers
 *   draws two charts, never two scales on one.
 *
 *   The day is chosen with the pointer, with a press, and with the arrow keys: the chart is a slider
 *   over its days, and `say(i)` is what a screen reader hears.
 *
 *   A page passes data and words and never a class; the look is css/components/compare-lines.css.
 *
 *   CompareLines({ lines, days, marks, top, unit, area, at, onAt, label, say })
 *   - lines: [{ slot, values }], one number per day; days: the words of each day.
 *   - marks: [{ at, slot, title, top }]: a mark on the day with that index; `top` draws it at the top
 *     of the plot, in ink for slot 0 (something that happened outside what the curve counts).
 *   - top: the scale's top (from the numbers when left out); unit: words after a scale figure (" %").
 *   - area: the ground under the first line is filled (one line only).
 *   - at, onAt(i | null): the day read; null when the pointer leaves.
 *   DayReadout({ day, items, notes }): items [{ key, slot, name, value, share }], notes: extra lines.
 * @structure niceTop(max) · labelStep(n) · CompareLines(props) · DayReadout(props)
 * @usage html`<${CompareLines} lines=${[{ slot: 0, values }]} days=${words} area at=${day} onAt=${setDay} label="…" say=${say} />`
 * @version-history
 *   v1.1.0 — 2026-12-25 — A mark's `top`, for the events of the app catalogue's Statistics.
 *   v1.0.0 — 2026-12-24 — Initial (the app catalogue's Statistics).
 */
import { h } from 'preact';
import htm from 'htm';
import { num } from '/js/format.js';
import { SeriesName, seriesSlot } from '/components/SeriesDot.js';

const html = htm.bind(h);
const WIDTH = 1000;
const HEIGHT = 200;
/** The top of the scale stands this far under the drawing's edge, so a peak's line is not cut. */
const AIR = 8;

/** The scale's top for a highest number: a round number whose half is a whole number too. */
export function niceTop(max) {
  if (!(max > 2)) return 2;
  const e = 10 ** Math.floor(Math.log10(max));
  for (const k of [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10, 12, 20]) {
    const top = Math.round(k * e);
    if (top >= max && top % 2 === 0) return top;
  }
  return Math.ceil(max / 2) * 2;
}

/** Every how many days a day is named under the chart. */
export function labelStep(n) {
  if (n > 45) return 10;
  if (n > 20) return 5;
  return n > 10 ? 2 : 1;
}

const xOf = (i, n) => ((i + 0.5) / n) * WIDTH;
const yOf = (v, top) => HEIGHT - (v / top) * (HEIGHT - AIR);
const pathOf = (values, top) => values
  .map((v, i) => `${i ? 'L' : 'M'}${xOf(i, values.length).toFixed(1)} ${yOf(v, top).toFixed(1)}`).join(' ');

/**
 * @param {{ lines: Array<{ slot: number, values: number[] }>, days: string[], top?: number, unit?: string,
 *   marks?: Array<{ at: number, slot: number, title: string, top?: boolean }>, area?: boolean, at: number,
 *   onAt: (i: number|null) => void, label: string, say?: (i: number) => string }} props
 */
export function CompareLines({ lines, days, marks = [], top, unit = '', area, at, onAt, label, say }) {
  const n = days.length;
  const max = top || niceTop(Math.max(0, ...lines.flatMap((l) => l.values)));
  const step = labelStep(n);
  const pick = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    onAt(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - box.left) / box.width) * n))));
  };
  const onKey = (e) => {
    const to = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    onAt(Math.max(0, Math.min(n - 1, to)));
  };
  // Marks of one day stand one over the other, from the baseline up or, with `top`, from the top down.
  const stacked = {};
  const placed = marks.map((m) => {
    const pile = `${m.top ? 'top' : 'base'} ${m.at}`;
    stacked[pile] = (stacked[pile] || 0) + 1;
    const off = 16 * (stacked[pile] - 1);
    return { ...m, y1: m.top ? off : HEIGHT - off, y2: m.top ? off + 14 : HEIGHT - off - 14 };
  });
  const first = lines[0];
  return html`<div class="compare-lines">
    <div class="compare-lines-scale" aria-hidden="true">
      <span>${num(max)}${unit}</span><span>${num(max / 2)}${unit}</span><span>0</span>
    </div>
    <div class="compare-lines-plot" role="slider" tabindex="0" aria-label=${label} aria-valuemin="1" aria-valuemax=${n}
      aria-valuenow=${at + 1} aria-valuetext=${say ? say(at) : days[at]}
      onPointerMove=${pick} onPointerDown=${pick} onPointerLeave=${(e) => { if (e.pointerType === 'mouse') onAt(null); }} onKeyDown=${onKey}>
      <svg viewBox=${`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
        ${[AIR, (HEIGHT + AIR) / 2].map((y) => html`<line key=${y} class="compare-lines-rule" x1="0" x2=${WIDTH} y1=${y} y2=${y} />`)}
        <line class="compare-lines-base" x1="0" x2=${WIDTH} y1=${HEIGHT} y2=${HEIGHT} />
        <line class="compare-lines-at" x1=${xOf(at, n)} x2=${xOf(at, n)} y1="0" y2=${HEIGHT} />
        ${area && first ? html`<path class=${`compare-lines-area compare-lines-area--${seriesSlot(first.slot)}`}
          d=${`${pathOf(first.values, max)} L${xOf(n - 1, n)} ${HEIGHT} L${xOf(0, n)} ${HEIGHT} Z`} />` : null}
        ${lines.map((l) => html`<path key=${l.slot} class=${`compare-lines-line compare-lines-line--${seriesSlot(l.slot)}`} d=${pathOf(l.values, max)} />`)}
        ${placed.map((m, i) => html`<line key=${'m' + i} class=${`compare-lines-mark ${m.top && !m.slot ? 'compare-lines-mark--event' : `compare-lines-line--${seriesSlot(m.slot)}`}`}
          x1=${xOf(m.at, n)} x2=${xOf(m.at, n)} y1=${m.y1} y2=${m.y2}><title>${m.title}</title></line>`)}
      </svg>
    </div>
    <div class="compare-lines-days" aria-hidden="true">
      ${days.map((d, i) => (i % step === 0 ? html`<span key=${i} style=${`--at: ${(xOf(i, n) / 10).toFixed(2)}%`}>${d}</span>` : null))}
    </div>
  </div>`;
}

/**
 * The numbers of the day that is read, in one line over the charts.
 * @param {{ day: string, items: Array<{ key?: any, slot: number, name: any, value: any, share?: any }>, notes?: any[] }} props
 */
export function DayReadout({ day, items, notes = [] }) {
  return html`<div class="day-readout">
    <b>${day}</b>
    ${items.map((it, i) => html`<span key=${it.key ?? i}><${SeriesName} slot=${it.slot}>${it.name}<//> <b>${it.value}</b>${it.share ? html` <small>${it.share}</small>` : null}</span>`)}
    ${notes.map((x, i) => html`<small class="day-readout-note" key=${'n' + i}>${x}</small>`)}
  </div>`;
}

export default CompareLines;
