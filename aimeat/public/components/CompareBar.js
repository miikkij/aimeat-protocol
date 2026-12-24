/**
 * @file public/components/CompareBar.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bar over a page that compares things: the choices that change every chart under it
 *   (a period, what is counted), the whole, and the things chosen beside it, each a button in its
 *   colour that takes it out of the comparison. What adds one (a Select) and what empties the choice
 *   are the page's, given as `children`.
 *
 *   A page passes data and words and never a class; the look is css/components/compare-bar.css.
 *
 *   CompareBar({ label, choices, whole, chosen, onRemove, removeLabel, children })
 *   - choices: the Tabs that change everything under the bar.
 *   - whole: the whole's name. chosen: [{ key, slot, name }]; onRemove(key);
 *     removeLabel(name): what a chosen thing's button does, in words.
 * @structure CompareBar(props)
 * @usage html`<${CompareBar} label="Selections" choices=${tabs} whole="All apps" chosen=${picked} onRemove=${drop} removeLabel=${say} />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (the app catalogue's Statistics).
 */
import { h } from 'preact';
import htm from 'htm';
import { SeriesDot } from '/components/SeriesDot.js';

const html = htm.bind(h);

/**
 * @param {{ label: string, choices?: any, whole: any, chosen: Array<{ key: any, slot: number, name: string }>,
 *   onRemove: (key: any) => void, removeLabel: (name: string) => string, children?: any }} props
 */
export function CompareBar({ label, choices, whole, chosen, onRemove, removeLabel, children }) {
  return html`<section class="compare-bar" aria-label=${label}>
    ${choices}
    <div class="compare-bar-chosen">
      <span class="compare-bar-whole"><${SeriesDot} slot=${0} />${whole}</span>
      ${chosen.map((c) => html`<button type="button" key=${c.key} class="compare-bar-item" aria-label=${removeLabel(c.name)} title=${removeLabel(c.name)}
        onClick=${() => onRemove(c.key)}><${SeriesDot} slot=${c.slot} /><span>${c.name}</span><span aria-hidden="true">×</span></button>`)}
      ${children}
    </div>
  </section>`;
}

export default CompareBar;
