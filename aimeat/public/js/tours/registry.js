/**
 * @file public/js/tours/registry.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The guided tours of the node's own pages, as the page walks them. Which page has a
 *   tour, its steps and where each step's words are in the locales is public/data/tours.json, the
 *   one index an AI also reads (aimeat_handbook_get { tier: "tours" }, src/services/handbooks/page-tours.ts),
 *   so the screen and the AI walk the same steps in the same words. This file holds the other half:
 *   how each named place is found on the screen (PLACES). The tour itself is the Atelier kit's
 *   (AIMEAT.atelier.tour), the same one an app on the node uses; components/PageTour.js loads it and
 *   draws the header's button and the one-time invitation.
 *
 *   A STEP WITHOUT A PLACE is a card in the middle of the screen (the first step says what the page is
 *   for, the last one what to ask one's own AI). At start a step whose place is not on the screen is
 *   left out, so one tour serves the desktop and the phone: the desktop's link row and the phone's
 *   menu button are two steps, only the one shown is walked, and the counter counts what is walked.
 *
 *   PLACES ARE FOUND BY THE PAGE'S OWN STRUCTURE AND WORDS: a section is found by the heading the page
 *   draws from the same locale key, so the tour follows a rewording without a change here. A step
 *   whose place is gone is left out, never broken; test/unit/page-tours.test.ts holds every class
 *   named here to the page code, so a renamed class fails a test instead of a tour.
 * @structure PLACES · loadTours() · tourFor(tours, path, search) → def|null · stepsNow(def, t) → kit steps
 * @usage const tours = await loadTours(); const def = tourFor(tours, location.pathname, location.search);
 * @version-history
 *   v2.2.0 — 2026-12-26 — The Agents overview is known by its activity section, which both views draw. The new first page of the
 *     app catalogue has its own places: apps.need, apps.groups, apps.own and apps.pages.
 *   v2.1.0 — 2026-12-16 — An app's details page (/v1/appcat?app=<owner>/<file>) has a tour of its
 *     own: the places `app.*`, and a query value `*` in a match, which takes any value that is not
 *     empty (wish-sovelluksen-tietojen-opastus-oma-kierros-ei-sovellukset-sivu).
 *   v2.0.0 — 2026-12-13 — The tours are data in public/data/tours.json, shared with the AI's handbook;
 *     this file keeps the places. Chat, Apps and the admin overview join.
 *   v1.0.0 — 2026-12-13 — Initial: Home, Agents and the Settings & Controls frame
 *     (wish-opastettu-kierros-aimeatin-omille-sivuille-asetukset-koti-ch).
 */
import { swallowed } from '/js/swallowed.js';

/**
 * Shown on the screen now: connected, laid out, and not slid out sideways (a phone's side menu is
 * laid out beside the screen until it opens). Below or above the screen counts: the tour scrolls to it.
 */
function shown(node) {
  if (!node || !node.isConnected) return false;
  // Inside a closed fold (a phone's "On this page"), only the fold's own heading is on the screen.
  const fold = node.closest('details');
  if (fold && !fold.open && !node.closest('summary')) return false;
  const r = node.getBoundingClientRect();
  const vw = document.documentElement.clientWidth || window.innerWidth;
  return r.width > 0 && r.height > 0 && r.right > 0 && r.left < vw;
}

/** The first element a selector names that is on the screen now. */
function first(selector, root) {
  const all = (root || document).querySelectorAll(selector);
  for (const n of all) if (shown(n)) return n;
  return null;
}

/** The section (`.og-sec`) whose heading reads `words`, as the page draws it. */
function sectionTitled(words) {
  if (!words) return null;
  for (const h of document.querySelectorAll('.og-sec .poster-section-title, .og-sec .help-word-text')) {
    if ((h.textContent || '').trim() === words) {
      const sec = h.closest('.og-sec');
      if (shown(sec)) return sec;
    }
  }
  return null;
}

/** A button whose own words are `words`. */
function buttonReading(words, root) {
  for (const b of (root || document).querySelectorAll('button')) {
    if ((b.textContent || '').trim() === words && shown(b)) return b;
  }
  return null;
}

/**
 * How each place a tour names is found on the screen. A function takes the page's t() and answers
 * the element, or null when the place is not on the screen now.
 * @type {Record<string, (t: (key: string) => string) => Element|null>}
 */
export const PLACES = {
  'topnav.links': () => first('.topnav .topnav-menu--member'),
  'topnav.burger': () => first('.topnav .topnav-burger'),
  'topnav.bell': () => first('.topnav .notif-bell:not(.page-tour)'),
  'topnav.account': () => first('#headerAuth'),
  'topnav.tour': () => first('.topnav .page-tour'),
  'home.band': () => first('.page-content .poster-page section.poster-band'),
  'home.path': () => first('.page-content .poster-page section.poster-chooser'),
  // The agents' own section (the list's first; the computers follow it), not the whole column: on a
  // phone the column is the whole screen.
  'agents.list': () => first('.conversation-panes-side .conversation-section'),
  'agents.new': () => first('.conversation-tools .poster-slab--control'),
  // On a phone the overview is a row of the list that opens it; on a wide screen it stands open beside.
  // The activity section is drawn on every overview; "Waits for you" only when something waits (the new view).
  'agents.overviewRow': (t) => (sectionTitled(t('agentsHub.feed.title')) ? null : first('.conversation-panes-side .conversation-row')),
  'agents.waits': (t) => sectionTitled(t('agentsHub.waits.title')),
  'agents.feed': (t) => sectionTitled(t('agentsHub.feed.title')),
  'agents.stop': (t) => sectionTitled(t('agentStop.own.title')),
  'settings.menu': () => first('aside.settings-frame-menu'),
  'settings.menuButton': (t) => buttonReading(t('profile.landing.menu'), document.querySelector('.settings-frame') || document),
  'settings.find': () => first('.settings-frame-menu .menu-find-box'),
  'settings.head': () => first('.settings-frame-content .og-mast .og-title-row'),
  'settings.start': () => first('.settings-frame-content .page-start'),
  'chat.rail': () => first('.poster-conversation .poster-conversation-rail'),
  'chat.composer': () => first('.poster-conversation-main .poster-composer-row'),
  'chat.off': () => first('.poster-conversation-main .poster-conversation-cap'),
  // The new view's first page of the catalogue (views/appcat/start.js) is known by its list of results.
  // It has the same menu, search field and own apps as the list page, with other words about them.
  'apps.menu': () => (first('#appcat-start-results') ? null : first('.index-frame-index')),
  'apps.create': () => first('.index-frame-main .og-mast-actions .poster-slab'),
  'apps.attention': () => first('.index-frame-main > .poster-box'),
  'apps.search': () => (first('#appcat-start-results') ? null : first('.index-frame-main .search-line')),
  'apps.list': () => (first('#appcat-start-results') ? null : first('.index-frame-main section.og-sec--list')),
  'apps.need': () => (first('#appcat-start-results') ? first('.index-frame-main .search-line') : null),
  'apps.groups': () => (first('#appcat-start-results') ? first('.index-frame-main .tab-row--filter') : null),
  'apps.own': () => (first('#appcat-start-results') ? first('.index-frame-main section.og-sec--list') : null),
  'apps.pages': () => (first('#appcat-start-results') ? first('.index-frame-index') : null),
  'admin.menu': () => first('.operator-frame nav.operator-menu'),
  'admin.find': () => first('.operator-menu .menu-find-box'),
  'admin.health': () => first('.operator-frame-page .og-main > section.og-sec'),
  'admin.counts': () => first('.operator-frame-page .og-main > .og-strip'),
  'admin.today': () => first('.operator-frame-page .og-main > .layout-columns'),
  'admin.rail': () => first('.operator-frame-page nav.og-rail'),
  // On a phone the same list is a fold at the top of the page.
  'admin.railFold': () => (first('.operator-frame-page nav.og-rail') ? null : first('.operator-frame-page details.og-rail-fold > summary')),
  'admin.start': () => first('.operator-frame-page .page-start'),
  // An app's details stand in an overlay over the list of apps: every place is looked for inside it.
  'app.bar': () => first('.overlay .overlay-bar'),
  'app.head': () => first('.overlay .og-mast--thing .og-mast-main'),
  'app.open': () => first('.overlay .og-mast--thing .og-mast-actions'),
  'app.band': () => first('.overlay .number-band'),
  'app.rail': () => first('.overlay .overlay-side'),
  // On a phone the same list is a fold above the sections.
  'app.railFold': () => (first('.overlay .overlay-side') ? null : first('.overlay details.og-rail-fold > summary')),
  'app.sections': () => first('.overlay .overlay-body section.og-sec'),
};

/**
 * @typedef {{ words: string, titleKey?: string, textKey?: string, place?: string, do?: 'click' }} PageStep
 * @typedef {{ path: string, query?: Record<string, string[]>, allow?: string[]|'*' }} PageMatch
 * @typedef {{ id: string, version: number, titleKey: string, address: string, operator?: boolean,
 *   match: PageMatch, steps: PageStep[] }} PageTourDef
 */

/** @type {Promise<PageTourDef[]>|null} */
let loading = null;

/** The tours, read once per page load from the shared index. An empty list when it cannot be read. */
export function loadTours() {
  loading ??= fetch('/data/tours.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : { tours: [] }))
    .then((d) => (Array.isArray(d?.tours) ? d.tours : []))
    .catch((err) => {
      // No index means no tour on any page this time; the page itself works as before.
      swallowed('tours: read /data/tours.json', err);
      loading = null;
      return [];
    });
  return loading;
}

/**
 * A query value `*` takes any value that is not empty: the app details page names one app of many
 * (`?app=<owner>/<file>`).
 * @param {PageMatch} m @param {string} path @param {URLSearchParams} q
 */
function matches(m, path, q) {
  if (!m || m.path !== path) return false;
  for (const [key, values] of Object.entries(m.query || {})) {
    const value = q.get(key) ?? '';
    if (!values.includes(value) && !(values.includes('*') && value !== '')) return false;
  }
  if (m.allow !== '*') {
    const allowed = new Set([...(m.allow || []), ...Object.keys(m.query || {})]);
    for (const key of q.keys()) if (!allowed.has(key)) return false;
  }
  return true;
}

/**
 * The tour of the page at this address, or null.
 * @param {PageTourDef[]} tours @param {string} path @param {string} search
 * @returns {PageTourDef|null}
 */
export function tourFor(tours, path, search) {
  const q = new URLSearchParams(search || '');
  return (tours || []).find((d) => matches(d.match, path, q)) || null;
}

/** The element a step's place names on the screen now; null when it has none or the place is not shown. */
export function placeOf(step, t) {
  const find = step.place ? PLACES[step.place] : null;
  return find ? find(t) : null;
}

/**
 * The tour's steps as the kit takes them, in the person's language, without the steps whose place
 * is not on the screen now.
 * @param {PageTourDef} def @param {(key: string, vars?: object) => string} t
 */
export function stepsNow(def, t) {
  const out = [];
  for (const s of def.steps) {
    let node = null;
    if (s.place) {
      node = placeOf(s, t);
      if (!node) continue;
    }
    const step = {
      title: t(s.titleKey || `${s.words}.title`),
      text: t(s.textKey || `${s.words}.text`),
    };
    if (node) {
      // The kit asks again when the step draws, so a place re-rendered in between is still found.
      step.target = () => placeOf(s, t) || node;
    }
    if (s.do) step.do = s.do;
    out.push(step);
  }
  return out;
}
