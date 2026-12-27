/**
 * @file public/views/appcat/rail.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalogue's index at the page's left (features.md F16–F21): the way home, the
 *   page's name with its 📚, the three views with their counts, the state rows and the "Something
 *   missing" rows (the own list only), and the tags of the list on screen with their counts, folded
 *   after eight. Drawn with the SideMenu in its index tone; this file gives data and never a class.
 * @structure BUILDER_PAGES · CatRail(props)
 * @usage html`<${CatRail} view=${view} onView=${setView} … />`
 * @version-history
 *   v1.13.0 — 2026-12-26 — The new view (`focus`): Find an app stands first, and For builders is one
 *     row that opens to libraries, extensions, own parts, capabilities and app building (BUILDER_PAGES).
 *   v1.12.0 — 2026-12-24 — Statistics as the second view, under Your apps, for a signed-in person
 *     (wish-tilastosivu-sovelluskatalogiin).
 *   v1.11.0 — 2026-12-08 — Organisation apps among the views, when the person's organisations have
 *     apps or requests to answer (app space phase 4).
 *   v1.10.0 — 2026-12-04 — Get apps among the views, after My templates, for everyone: the package
 *     repository's apps and packages to install (appcat/get-list.js).
 *   v1.9.0 — 2026-11-28 — Usability review: a signed-out visitor sees no Your apps and no Favourites
 *     (both are a person's own; the visitor lands on the community); a state row with no app is left
 *     out unless it filters the list; the "Something missing" rows stand first on the page itself
 *     (gaps.js GapBox) and stay here only in the fold of a node the store sold.
 *   v1.8.0 — 2026-11-27 — My templates as the second view, under Your apps, for a signed-in person,
 *     with the count of their app templates (wish-omistaja-tekee-omia-sovelluspohjia-ja-aloittaa-seuraavan-app).
 *   v1.7.0 — 2026-11-23 — "Something missing" carries a question mark that opens its explanation
 *     (explain.concept.appGaps): what the rows count, that they are the person's own apps, and how a
 *     row is fixed.
 *   v1.6.0 — 2026-11-20 — The organisation's app wall among the views, for a signed-in person (appcat/org-wall.js).
 *   v1.5.0 — 2026-10-31 — Jouni's review of v31 (K39): the fold reads "Ylläpito (kehittäjille)" with no
 *     number, and holds the state filters too.
 *   v1.4.0 — 2026-10-31 — On a node the store sold, the "Something missing" rows wait behind one
 *     "Advanced settings" row until opened, and stay open while one of them filters the list (v31 K39).
 *   v1.3.0 — 2026-10-12 — The state rows are model.js STATES: Listed, Community, Unlisted, Draft.
 *   v1.2.0 — 2026-10-04 — Building for others among the views, only when the person builds somebody
 *     else's app (wish-appcatin-sovellussivulle-design-spec-roadmap-rakentajat-ja-l).
 *   v1.1.0 — 2026-09-27 — "Something missing" is a second word inside the state group
 *     (SideMenuLabel), as the old #state-bar held both: no air between, one strip on a phone.
 *   v1.0.0 — 2026-09-27 — Initial (appcat, the shell).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { customerNode } from '/js/site.js';
import { t } from '/js/i18n.js';
import { SideMenu, SideMenuTitle, SideMenuHome, SideMenuItem, SideMenuGroup, SideMenuLabel, SideMenuMore } from '/components/SideMenu.js';
import { HelpTip } from '/components/HelpTip.js';
import { x } from '/views/appcat/i18n.js';
import { KUNTO_KEYS, STATES, tagCounts } from '/views/appcat/model.js';
import { GAP_CONCEPT } from '/views/appcat/gaps.js';

const html = htm.bind(h);
const TAGS_FOLDED = 8;

/**
 * What a person who builds apps uses, on its pages in Settings & Controls: one row in the new view
 * that opens to these. The names are the ones that menu uses (profile/landing-page.cards.js).
 */
export const BUILDER_PAGES = [
  { id: 'libraries', labelKey: 'librariesTab.tabLabel' },
  { id: 'extensions', labelKey: 'profile.tabs.extensions' },
  { id: 'cultivar', labelKey: 'myParts.title' },
  { id: 'capabilities', labelKey: 'capabilities.tabLabel' },
  { id: 'appdev', labelKey: 'profile.tabs.appDev' },
];

/**
 * `focus`: the new view (js/home-view.js): its first page stands first among the views, and the
 * builder's pages stand in one row that opens.
 * @param {{ view: string, onView: (v: string) => void, loaded: boolean, signedIn?: boolean, focus?: boolean,
 *   counts: { library: number, templates?: number|string, get?: number|string, community: number, favorites: number, building: number, orgapps?: number },
 *   states: { listed: number, community: number, unlisted: number, draft: number, kunto: Record<string, number> } | null,
 *   stateFilter: string|null, onState: (s: string) => void,
 *   tagRows: any[]|null, tag: string|null, onTag: (t: string|null) => void, tagsOpen: boolean, onTagsOpen: () => void }} p
 */
export function CatRail(p) {
  const [kuntoOpen, setKuntoOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  // Your apps and Favourites are a signed-in person's own: once the listing says nobody is signed in,
  // the rows go, so a visitor is not offered an empty list of their own with a 0 beside it.
  const visitor = p.loaded && !p.signedIn;
  const views = [
    // The new view's first page, where a person says what they need (appcat/start.js).
    ...(p.focus ? [{ value: 'start', label: x('focus.view'), n: '' }] : []),
    ...(visitor ? [] : [{ value: 'library', label: x('view.library'), n: p.loaded ? p.counts.library : '' }]),
    // The use of the person's own apps (appcat/stats/view.js).
    ...(p.signedIn ? [{ value: 'stats', label: x('stats.view'), n: '' }] : []),
    // The person's own app templates (appcat/templates.js): a signed-out person never sees the row.
    ...(p.signedIn ? [{ value: 'templates', label: x('templates.view'), n: p.counts.templates ?? '' }] : []),
    // Get apps: what the package repository offers to install (appcat/get-list.js). A visitor sees it
    // too, and is asked to sign in there.
    { value: 'get', label: t('pkpage.cat.view'), n: p.counts.get ?? '' },
    { value: 'community', label: x('view.community'), n: p.loaded && p.counts.community > 0 ? p.counts.community : '' },
    ...(visitor ? [] : [{ value: 'favorites', label: x('view.favorites'), n: p.loaded ? p.counts.favorites : '' }]),
    // Only for a person who builds somebody else's app: the others never see an empty view.
    ...(p.counts.building > 0 ? [{ value: 'building', label: x('view.building'), n: p.counts.building }] : []),
    // The apps of the person's organisations (appcat/org-apps.js): only when there are any.
    ...(p.counts.orgapps > 0 ? [{ value: 'orgapps', label: x('orgApps.view'), n: p.counts.orgapps }] : []),
    // The apps colleagues opened to an organism the person belongs to (appcat/org-wall.js).
    ...(p.signedIn ? [{ value: 'org', label: x('orgWall.view'), n: '' }] : []),
  ];
  // `tagRows` null: the view has no tag filter (the organisation's apps), so the group is left out.
  const tags = p.tagRows ? tagCounts(p.tagRows) : [];
  const activeLc = p.tag ? p.tag.toLowerCase() : null;
  let shown = p.tagsOpen ? tags : tags.slice(0, TAGS_FOLDED);
  // An active tag past the fold stays on screen, or the reader cannot see why the list is short (F20).
  if (activeLc && !shown.some((tg) => tg.key === activeLc)) shown = shown.concat(tags.filter((tg) => tg.key === activeLc));
  // Elsewhere "Something missing" stands first on the page, in the waiting colour (gaps.js GapBox);
  // only a node the store sold keeps it here, in the fold below.
  const kuntoRows = p.states && p.loaded && customerNode() ? KUNTO_KEYS.filter((k) => p.states.kunto[k] > 0) : [];
  // A state no app is in says nothing; the one that filters the list stays, so it can be pressed off.
  const stateRows = p.states ? STATES.filter((s) => p.states[s] > 0 || p.stateFilter === s) : [];
  // On a node the store sold, "what your apps lack" (a data map, the build guide, search engines, a
  // skill) is a builder's list, so it waits behind one row until opened (v31 K39). Open while one of
  // its filters is the one in use, or the reader cannot see why the list is short.
  // The state filters (listed, community, unlisted, draft) wait in the same fold for a buyer, which
  // reads "Ylläpito (kehittäjille)" with no number: a count there looked like an alarm (v31 K39).
  const folded = customerNode() && !KUNTO_KEYS.includes(p.stateFilter || '') && !STATES.includes(p.stateFilter || '') && !kuntoOpen;
  return html`
    <${SideMenu} index label=${x('header.title')}>
      <${SideMenuHome} href="/v1/home">← ${x('rail.home')}<//>
      <${SideMenuTitle} mark="📚">${x('header.title')}<//>
      <${SideMenuGroup} role="tablist" label=${x('header.title')}>
        ${views.map((v) => html`<${SideMenuItem} key=${v.value} tab tally active=${p.view === v.value} count=${v.n}
          onClick=${() => p.onView(v.value)}>${v.label}<//>`)}
      <//>
      ${p.focus ? html`<${SideMenuGroup} framed title=${t('profile.landing.focusBuilder')} tally=${BUILDER_PAGES.length}
        collapsed=${!builderOpen} onToggle=${() => setBuilderOpen(!builderOpen)}>
        ${BUILDER_PAGES.map((page) => html`<${SideMenuItem} key=${page.id} tally
          onClick=${() => location.assign('/v1/profile?tab=' + page.id)}>${t(page.labelKey)}<//>`)}
      <//>` : null}
      ${p.states ? html`
        <${SideMenuGroup} title=${folded ? null : x('rail.state')}>
          ${folded ? html`<${SideMenuMore} onClick=${() => setKuntoOpen(true)}>${x('rail.kuntoShow')}<//>` : html`
            ${stateRows.map((s) => html`<${SideMenuItem} key=${s} tally active=${p.stateFilter === s}
              count=${p.states[s]} onClick=${() => p.onState(s)}>${x('state.' + s)}<//>`)}
            ${kuntoRows.length ? html`<${SideMenuLabel}>${x('rail.kunto')} <${HelpTip} term=${GAP_CONCEPT} label=${x('rail.kunto')} /><//>` : null}
            ${kuntoRows.map((k) => html`<${SideMenuItem} key=${k} tally active=${p.stateFilter === k}
              count=${p.states.kunto[k]} onClick=${() => p.onState(k)}>${x('kunto.' + k)}<//>`)}
            ${kuntoOpen ? html`<${SideMenuMore} onClick=${() => setKuntoOpen(false)}>${x('rail.kuntoHide')}<//>` : null}`}
        <//>` : null}
      ${p.tagRows ? html`<${SideMenuGroup} title=${x('rail.tags')}>
        <${SideMenuItem} tally small active=${p.tag === null} count=${p.tagRows.length} onClick=${() => p.onTag(null)}>${x('tag.all')}<//>
        ${shown.map((tg) => html`<${SideMenuItem} key=${tg.key} tally small active=${activeLc === tg.key} count=${tg.n}
          onClick=${() => p.onTag(tg.label)}>${tg.label}<//>`)}
        ${tags.length > TAGS_FOLDED ? html`<${SideMenuMore} onClick=${p.onTagsOpen}>${p.tagsOpen ? x('rail.fewerTags') : x('rail.allTags', { n: tags.length })}<//>` : null}
      <//>` : null}
    <//>`;
}

export default CatRail;
