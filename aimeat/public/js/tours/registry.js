/**
 * @file public/js/tours/registry.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The guided tours of the node's own pages: which page has one, its steps, and where
 *   each step's words are in the locales. The tour itself is the Atelier kit's (AIMEAT.atelier.tour,
 *   src/static/sdk-libs/atelier/tour.js), the same one an app on the node uses; components/PageTour.js
 *   loads it and draws the header's button and the one-time invitation.
 *
 *   A STEP names its place with `place`: a function that answers the element on the screen now, or
 *   null. A step without `place` is a card in the middle of the screen (the first step says what the
 *   page is for, the last one what to ask one's own AI). At start a step whose place is not on the
 *   screen is left out, so one tour serves the desktop and the phone: the desktop's link row and the
 *   phone's menu button are two steps, and only the one shown is walked, and the counter counts what
 *   is walked.
 *
 *   EVERY WORD IS A LOCALE KEY. `words` names the step's `.title` and `.text` under `tour.*`; a step
 *   may name an existing key for its title (`titleKey`) or its text (`textKey`), so a word the page
 *   already says is not written a second time.
 *
 *   PLACES ARE FOUND BY THE PAGE'S OWN STRUCTURE AND WORDS: a section is found by the heading the
 *   page draws from the same locale key, so the tour follows a rewording without a change here.
 *   A step whose place is gone is left out, never broken; `version` goes up when the steps change,
 *   so a person who saw the old tour is invited again.
 * @structure TOURS · tourFor(path, search) → def|null · stepsNow(def, t) → kit steps
 * @usage const def = tourFor(location.pathname, location.search); const steps = stepsNow(def, t);
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: Home, Agents and the Settings & Controls frame
 *     (wish-opastettu-kierros-aimeatin-omille-sivuille-asetukset-koti-ch).
 */

/**
 * Shown on the screen now: connected, laid out, and not slid out sideways (a phone's side menu is
 * laid out beside the screen until it opens). Below or above the screen counts: the tour scrolls to it.
 */
function shown(node) {
  if (!node || !node.isConnected) return false;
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
 * @typedef {{ words: string, titleKey?: string, textKey?: string,
 *   place?: (t: (k: string) => string) => Element|null, do?: 'click' }} PageStep
 * @typedef {{ id: string, version: number, titleKey: string, match: (path: string, q: URLSearchParams) => boolean,
 *   steps: PageStep[] }} PageTourDef
 */

/** @type {PageTourDef[]} */
export const TOURS = [
  {
    id: 'home',
    version: 1,
    titleKey: 'nav.home',
    match: (path, q) => path === '/v1/home' && [...q.keys()].length === 0,
    steps: [
      { words: 'tour.home.intro' },
      { words: 'tour.home.links', place: () => first('.topnav .topnav-menu--member') },
      { words: 'tour.home.burger', place: () => first('.topnav .topnav-burger') },
      { words: 'tour.home.content', place: () => first('.page-content .poster-page section.poster-band') },
      { words: 'tour.home.path', place: () => first('.page-content .poster-page section.poster-chooser') },
      { words: 'tour.home.bell', place: () => first('.topnav .notif-bell:not(.page-tour)') },
      { words: 'tour.home.account', place: () => first('#headerAuth') },
      { words: 'tour.home.button', place: () => first('.topnav .page-tour') },
      { words: 'tour.home.ai' },
    ],
  },
  {
    id: 'agents',
    version: 1,
    titleKey: 'nav.agents',
    match: (path, q) => path === '/v1/home' && q.get('agents') === '1' && !q.get('view') && !q.get('a') && !q.get('agent'),
    steps: [
      { words: 'tour.agents.intro' },
      // The agents' own section, not the whole column: on a phone the column is the whole screen.
      { words: 'tour.agents.list', place: () => first('.conversation-panes-side .conversation-section--agents') },
      { words: 'tour.agents.new', place: () => first('.conversation-tools .poster-slab--control') },
      // On a phone the overview is a row of the list that opens it; on a wide screen it stands open beside.
      { words: 'tour.agents.overview', titleKey: 'agentsHub.overview.title',
        place: (t) => (sectionTitled(t('agentsHub.waits.title')) ? null : first('.conversation-panes-side .conversation-row')) },
      { words: 'tour.agents.waits', titleKey: 'agentsHub.waits.title', place: (t) => sectionTitled(t('agentsHub.waits.title')) },
      { words: 'tour.agents.feed', titleKey: 'agentsHub.feed.title', place: (t) => sectionTitled(t('agentsHub.feed.title')) },
      { words: 'tour.agents.stop', titleKey: 'agentStop.own.title', textKey: 'agentStop.own.lead',
        place: (t) => sectionTitled(t('agentStop.own.title')) },
      { words: 'tour.agents.ai' },
    ],
  },
  {
    id: 'settings',
    version: 1,
    titleKey: 'nav.profile',
    match: (path) => path === '/v1/profile',
    steps: [
      { words: 'tour.settings.intro', titleKey: 'nav.profile' },
      { words: 'tour.settings.menu', place: () => first('aside.settings-frame-menu') },
      { words: 'tour.settings.menuPhone', place: (t) => buttonReading(t('profile.landing.menu'), document.querySelector('.settings-frame') || document) },
      { words: 'tour.settings.find', titleKey: 'menuFind.labelSettings', place: () => first('.settings-frame-menu .menu-find-box') },
      { words: 'tour.settings.head', place: () => first('.settings-frame-content .og-mast .og-title-row') },
      { words: 'tour.settings.start', titleKey: 'pageStart.label', place: () => first('.settings-frame-content .page-start') },
      { words: 'tour.settings.ai' },
    ],
  },
];

/**
 * The tour of the page at this address, or null.
 * @param {string} path @param {string} search
 * @returns {PageTourDef|null}
 */
export function tourFor(path, search) {
  const q = new URLSearchParams(search || '');
  return TOURS.find((d) => d.match(path, q)) || null;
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
      node = s.place(t);
      if (!node) continue;
    }
    const step = {
      title: t(s.titleKey || `${s.words}.title`),
      text: t(s.textKey || `${s.words}.text`),
    };
    if (node) {
      // The kit asks again when the step draws, so a place re-rendered in between is still found.
      const find = s.place;
      step.target = () => find(t) || node;
    }
    if (s.do) step.do = s.do;
    out.push(step);
  }
  return out;
}
