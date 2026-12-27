/**
 * @file landing-all.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page "All" (/v1/all): what the classic front page has and the new one
 *   (landing-focus.js) leaves out, with a short heading. First the three steps, which AIs connect
 *   and what a person can then ask for; then the front page's layout without its hero, so blocks an
 *   operator put on their own front page stay reachable after they choose the new one.
 *
 *   The parts are the classic page's own, unchanged. When the layout cannot be read, the page draws
 *   the same sections from landing-sections.js. It is served under both settings.
 *
 *   A page of its own beside /v1/everything: that one is the feature list, generated from the
 *   repository in English, and this one shows the pages, the apps and the prompts. It links to it.
 * @structure default export All({ navigate })
 * @usage routed at /v1/all by spa.html; listed in src/data/spa-page-paths.ts and public-pages.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { h } from 'preact';
import { useMemo } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { SurfaceRenderer, useSurfaceLayout } from '/views/surface/renderer.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Space } from '/components/Layout.js';
import { Steps2 } from './landing-v2.js';
import { LandingSections } from './landing-sections.js';

/** The hero is what the new front page replaces; its steps stand on this page by themselves. */
const HERO = 'portal.frame-hero';

export default function All({ navigate }) {
  const surface = useSurfaceLayout('portal');
  const layout = useMemo(() => (surface.layout
    ? { ...surface.layout, blocks: (surface.layout.blocks ?? []).filter((b) => b.id !== HERO) }
    : null), [surface.layout]);
  return html`
    <${PageFrame}>
      <${PageIntro} title=${t('frontPage.allTitle')} sub=${t('frontPage.allLead')} />
      <${Actions}>
        <${Loud} href="/v1/connect-your-ai">${t('common.connectAiCta')}<//>
        <${Action} control href="/v1/everything">${t('frontPage.featureList')}<//>
      <//>
      <${Space} above="section" below="section"><${Steps2} /><//>
      ${!surface.failed && layout ? html`
        <${SurfaceRenderer} layout=${layout} freeform=${surface.freeform}
          freeformProvenance=${surface.freeformProvenance} ctx=${{ navigate }} locale=${getLocale()} />` : ''}
      ${surface.failed ? html`<${LandingSections} navigate=${navigate} />` : ''}
    <//>`;
}
