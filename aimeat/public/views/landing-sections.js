/**
 * @file landing-sections.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The classic front page's sections under its hero, in the order
 *   DEFAULT_LAYOUTS.portal declares on the server: the counters, ten seconds under the hood, the
 *   slide projector, the signage screen, the prompts, the published apps, the store, ownership, the
 *   safety list and the closing links. Two callers draw them when the layout could not be read:
 *   landing.js (after the hero) and landing-all.js (the page /v1/all).
 * @structure LandingSections({ navigate })
 * @usage html`<${LandingSections} navigate=${navigate} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved out of landing.js unchanged, for /v1/all.
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import NodeTotals from './landing-node-totals.js';
import { StoreSection, TrustList } from './landing-showroom-rooms.js';
import { TenSeconds, LinuxLine, Close2 } from './landing-v2.js';
import { Projector } from './landing-v2-projector.js';
import { PromptCards, Wall2 } from './landing-v2-cards.js';
import { SignageShowcase } from './landing-v2-signage.js';
import { storeHref } from '/js/site.js';

export function LandingSections({ navigate }) {
  return html`
    <!-- 1. Live counters, directly under the claim, as its first evidence. -->
    <${NodeTotals} />

    <!-- 2. Ten seconds under the hood, and the hinge: your AI gets these powers, you get them
            through it. -->
    <${TenSeconds} navigate=${navigate} />

    <!-- 3. The slide projector: optional, for whoever wants to see everything. -->
    <${Projector} />

    <!-- 4. One whole system built by asking, live in the page: the signage screen. Then the
            prompts and what they produced. -->
    <${SignageShowcase} />
    <${PromptCards} />

    <!-- 5. Built by people and their AI: the community first, then the house. -->
    <${Wall2} />

    <!-- 6. Liked the demo? Get your own. Only when this node has a store to send people to. -->
    ${storeHref() ? html`<${StoreSection} fromPrice="19 €/mo"
      tiers="Solo: 19 · Team: 59 · Office: 99 · Own machine: 179 · Compliance: 369 · Managed: from 2 000" />` : ''}

    <!-- 7. Safe? See for yourself. The Linux line is the reason the list can be checked. -->
    <${LinuxLine} />
    <${TrustList} navigate=${navigate} />

    <!-- 8. The last word, and the page's one next step: connect the AI the visitor already uses. -->
    <${Close2} navigate=${navigate} />`;
}
