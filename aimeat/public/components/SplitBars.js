/**
 * @file public/components/SplitBars.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What several things are made of, one bar per thing, every bar the full width: people,
 *   AIs and other bots of each app; phone, tablet and computer. The parts are the same for every bar
 *   and named once over them; a part's share stands in it when there is room, and the numbers stand
 *   beside the thing's name, so nothing is read from a colour alone. A thing whose parts are not
 *   counted says so in place of its bar.
 *
 *   A page passes data and words and never a class; the look is css/components/split-bars.css.
 *
 *   SplitBars({ parts, rows, missing })
 *   - parts: up to four [{ key, label, tone }], tone 'ink' | 'soft' | 'sun' | 'grey'.
 *   - rows: [{ key, slot, name, values: { <part key>: n } | null }]; missing: the words for a row with
 *     no numbers.
 * @structure SplitBars(props)
 * @usage html`<${SplitBars} parts=${[{ key: 'people', label: 'People', tone: 'ink' }]} rows=${rows} missing="Not measured." />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (the app catalogue's Statistics).
 */
import { h } from 'preact';
import htm from 'htm';
import { num, percent } from '/js/format.js';
import { SeriesName } from '/components/SeriesDot.js';

const html = htm.bind(h);
const TONES = new Set(['ink', 'soft', 'sun', 'grey']);
const toneOf = (p) => (TONES.has(p.tone) ? p.tone : 'ink');
/** A share smaller than this has no room for its figure. */
const LABEL_FROM = 0.13;

/**
 * @param {{ parts: Array<{ key: string, label: any, tone?: string }>,
 *   rows: Array<{ key?: any, slot?: number, name: any, values: Record<string, number>|null }>, missing: any }} props
 */
export function SplitBars({ parts, rows, missing }) {
  return html`<div class="split-bars">
    <div class="split-bars-key">${parts.map((p) => html`<span key=${p.key}><i class=${`split-bars-swatch split-bars--${toneOf(p)}`} aria-hidden="true"></i>${p.label}</span>`)}</div>
    ${rows.map((r, i) => {
      const total = r.values ? parts.reduce((s, p) => s + (r.values[p.key] || 0), 0) : 0;
      return html`<div class="split-bars-row" key=${r.key ?? i}>
        <div class="split-bars-line"><b><${SeriesName} slot=${r.slot}>${r.name}<//></b>${total
          ? html`<span class="split-bars-n">${parts.map((p) => num(r.values[p.key] || 0)).join(' / ')}</span>` : null}</div>
        ${total ? html`<div class="split-bars-bar">
          ${parts.filter((p) => r.values[p.key] > 0).map((p) => {
            const share = r.values[p.key] / total;
            const said = percent(share * 100, { maximumFractionDigits: 0 });
            return html`<span key=${p.key} class=${`split-bars-part split-bars--${toneOf(p)}`} style=${`--share: ${(share * 100).toFixed(2)}`}
              title=${`${p.label}: ${num(r.values[p.key])} (${said})`}>${share >= LABEL_FROM ? said : ''}</span>`;
          })}
        </div>` : html`<p class="split-bars-none">${missing}</p>`}
      </div>`;
    })}
  </div>`;
}

export default SplitBars;
