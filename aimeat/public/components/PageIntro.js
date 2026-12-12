/**
 * @file public/components/PageIntro.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A page's own headline and one line under it. Its look is
 *   css/components/page-intro.css; the catalogue entry is `page-intro`.
 *   - compact: the headline and its line on one low row, for a working page whose area below needs
 *     the height (the Agents page).
 *   - help: the page's question mark beside the headline (`explain.<term>.*`, components/HelpTip.js),
 *     for the thing the page is about; it stands outside the <h1>, so its dialog does not take the
 *     headline's letters.
 * @structure PageIntro({ title, sub, compact, help })
 * @usage html`<${PageIntro} title=${t('…')} sub=${t('…')} help="concept.agent" />`
 * @version-history
 *   v1.2.0 — 2026-12-12 — `help`: the page's question mark beside the headline; additive.
 *   v1.1.0 — 2026-12-12 — `compact`: the headline and its line on one low row; additive.
 *   v1.0.0 — 2026-09-23 — Moved out of views/home (index.js, history.js) with its markup unchanged
 *     (UI consolidation phase 1, a move).
 */
import { h } from 'preact';
import htm from 'htm';
import { HelpTip } from '/components/HelpTip.js';

const html = htm.bind(h);

/** @param {{ title: any, sub?: any, compact?: boolean, help?: string }} props */
export function PageIntro({ title, sub, compact, help }) {
  const head = html`<h1 class="poster-intro-title">${title}</h1>`;
  return html`
    <header class=${compact ? 'poster-intro poster-intro--compact' : 'poster-intro'}>
      ${help ? html`<div class="poster-intro-head">${head}<${HelpTip} term=${help} label=${typeof title === 'string' ? title : undefined} /></div>` : head}
      <p class="poster-intro-sub">${sub}</p>
    </header>`;
}

export default PageIntro;
