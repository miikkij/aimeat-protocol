/**
 * @file public/components/SeriesDot.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The dot that says which thing of a comparison a name, a number or a curve is: slot 0
 *   is the whole, 1 to 4 the compared things, in the colours --series-0 to --series-4 of the theme.
 *   It always stands beside the thing's name or number, never alone, so nothing is told by colour
 *   only. SeriesName is the dot and the name on one line, SeriesLine a compared thing's number on a
 *   line of its own under the whole's figure. The look is css/components/series-dot.css.
 * @structure SeriesDot({ slot, small, ring, hollow }) · SeriesName({ slot, small, ring, children }) ·
 *   SeriesLine({ slot, ring, children })
 * @usage html`<${SeriesName} slot=${1}>Planner<//>`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (the app catalogue's Statistics).
 */
import { h } from 'preact';
import htm from 'htm';

const html = htm.bind(h);

/** The most things one chart compares: past four the colours stop being told apart. */
export const SERIES_MAX = 4;
/** A slot that has a colour; anything else is the whole's. */
export const seriesSlot = (slot) => (Number.isInteger(slot) && slot >= 0 && slot <= SERIES_MAX ? slot : 0);

/**
 * `ring`: a light ring round it, for a dark ground. `hollow`: the thing is not among the compared.
 * @param {{ slot?: number, small?: boolean, ring?: boolean, hollow?: boolean }} props
 */
export function SeriesDot({ slot = 0, small, ring, hollow }) {
  const cls = ['series-dot', `series-dot--${seriesSlot(slot)}`, small && 'series-dot--small', ring && 'series-dot--ring', hollow && 'series-dot--hollow'];
  return html`<i class=${cls.filter(Boolean).join(' ')} aria-hidden="true"></i>`;
}

/** @param {{ slot?: number, small?: boolean, ring?: boolean, children?: any }} props */
export function SeriesName({ slot, small, ring, children }) {
  return html`<span class="series-name"><${SeriesDot} slot=${slot} small=${small} ring=${ring} />${children}</span>`;
}

/**
 * A compared thing's own number on a line of its own under the whole's figure (FigureStrip `sub`).
 * @param {{ slot?: number, ring?: boolean, children?: any }} props
 */
export function SeriesLine({ slot, ring, children }) {
  return html`<em class="series-line"><${SeriesDot} slot=${slot} small ring=${ring} />${children}</em>`;
}

export default SeriesDot;
