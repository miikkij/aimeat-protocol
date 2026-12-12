/**
 * @file public/components/PageIntro.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A page's own headline and one line under it. Its look is
 *   css/components/page-intro.css; the catalogue entry is `page-intro`.
 *   - compact: the headline and its line on one low row, for a working page whose area below needs
 *     the height (the Agents page).
 * @structure PageIntro({ title, sub, compact })
 * @usage html`<${PageIntro} title=${t('…')} sub=${t('…')} />`
 * @version-history
 *   v1.1.0 — 2026-12-12 — `compact`: the headline and its line on one low row; additive.
 *   v1.0.0 — 2026-09-23 — Moved out of views/home (index.js, history.js) with its markup unchanged
 *     (UI consolidation phase 1, a move).
 */
import { h } from 'preact';
import htm from 'htm';

const html = htm.bind(h);

/** @param {{ title: any, sub?: any, compact?: boolean }} props */
export function PageIntro({ title, sub, compact }) {
  return html`
    <header class=${compact ? 'poster-intro poster-intro--compact' : 'poster-intro'}>
      <h1 class="poster-intro-title">${title}</h1>
      <p class="poster-intro-sub">${sub}</p>
    </header>`;
}

export default PageIntro;
