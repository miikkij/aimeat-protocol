/**
 * @file public/components/Spark.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of a row's days, as small as a word: a line from the first day to the last,
 *   each row on its own scale, in the row's colour of the comparison. It has no figures, because the
 *   row's numbers stand beside it, so a screen reader is told nothing of it.
 * @structure Spark({ values, slot })
 * @usage html`<${Spark} values=${app.opens.series} slot=${0} />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (the app catalogue's Statistics).
 */
import { h } from 'preact';
import htm from 'htm';
import { seriesSlot } from '/components/SeriesDot.js';

const html = htm.bind(h);
const WIDTH = 120;
const HEIGHT = 30;

/** @param {{ values: number[], slot?: number }} props */
export function Spark({ values, slot = 0 }) {
  if (!values || values.length < 2) return null;
  const max = Math.max(1, ...values);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * WIDTH).toFixed(1)} ${(HEIGHT - 2 - (v / max) * (HEIGHT - 5)).toFixed(1)}`).join(' ');
  return html`<svg class="spark" viewBox=${`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true"><path class=${`spark-line spark-line--${seriesSlot(slot)}`} d=${d} /></svg>`;
}

export default Spark;
