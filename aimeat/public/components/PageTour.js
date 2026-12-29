/**
 * @file public/components/PageTour.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The guided tour of the page a person is on, from the header: a compass button beside
 *   the bell on every page that has a tour (public/data/tours.json, places in js/tours/registry.js),
 *   and, once per page and tour
 *   version, an invitation in the corner. The walk itself is the Atelier kit's tour, the same part
 *   an app on the node uses: the spotlight, the card beside its place, the bottom sheet on a phone,
 *   Back and "Step n of m", Escape, and the screen reader's dialog. It is loaded only when a tour
 *   starts, from /v1/libs/aimeat-tour.js, which is that tour served alone (17 kB as a browser
 *   receives it; the whole kit is 511 kB and kept a slow phone waiting over four seconds); a page
 *   that already loaded the kit uses AIMEAT.atelier.tour. The compass shows at once that the tour is
 *   on its way.
 *
 *   A NEW LANGUAGE KEEPS THE TOUR. When the person changes the language during a tour, the same tour
 *   is drawn again in the new words, at the step they were on.
 *
 *   ONCE, ON THE ACCOUNT. Whether the person has walked or declined a page's tour is their memory
 *   record `profile.tours` (js/tours/seen.js), so a phone does not invite again to a tour taken on
 *   the computer. Starting the tour or "Not now" both count; the button always starts it again.
 *
 *   THE INVITATION WAITS FOR THE PAGE: it shows when the page has drawn the places of at least two
 *   steps, so its "n steps" is the count the person then walks, and never over a dialog the page
 *   opened. It is a note in a corner (an aside), not a dialog: it asks nothing and blocks nothing,
 *   and the page goes on under it.
 *
 *   AN AI CAN SHOW A PAGE: an address that ends in `#tour` starts that page's tour once the page has
 *   drawn (the handbook's tier "tours" tells an AI so), and the window event `aimeat-page-tour` starts
 *   it from the page itself. The tour ends when the page changes.
 *
 *   THE TOUR FOLLOWS THE ADDRESS AS IT IS NOW. A page writes its own state into the address with
 *   history.replaceState (Admin's ?tab=, App Catalog's ?view= and an open app's ?app=), and the
 *   header does not draw again for that. So the address writes are announced as the window event
 *   `aimeat-address` (announceAddressWrites), and the tour is chosen again on it and on Back: an
 *   open app's details walk the app's tour, never the list's tour under them.
 * @structure PageTour({ t, path, search, locale, invite }) — invite=false keeps the invitation away
 *   (the design lab's demo, whose path names another page than the one open, and which follows
 *   nothing) · announceAddressWrites()
 * @usage html`<${PageTour} t=${t} path=${currentPath} search=${location.search} locale=${locale} />`
 * @version-history
 *   v1.3.0 — 2026-12-29 — The tour loads aimeat-tour.js, not the whole kit; the compass answers the
 *     press at once; a language change during a tour draws it again at the same step instead of
 *     ending it (wish-opastuksen-nelj-korjausta-kielen-vaihto-hidas-lataus-turhat-).
 *   v1.2.0 — 2026-12-16 — The tour follows the address as it is now, not as the header last drew it:
 *     the app details in App Catalog walked the list's tour
 *     (wish-sovelluksen-tietojen-opastus-oma-kierros-ei-sovellukset-sivu).
 *   v1.1.0 — 2026-12-13 — The tours come from public/data/tours.json; an address ending in #tour
 *     starts the page's tour.
 *   v1.0.0 — 2026-12-13 — Initial (wish-opastettu-kierros-aimeatin-omille-sivuille-asetukset-koti-ch).
 */
import { h } from 'preact';
import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import htm from 'htm';
import { swallowed } from '/js/swallowed.js';
import { Loud, Action, Actions } from '/components/Action.js';
import { loadTours, tourFor, stepsNow, placeOf } from '/js/tours/registry.js';
import { readSeen, isSeen, markSeen } from '/js/tours/seen.js';

const html = htm.bind(h);

/** How long the page has to draw before the invitation looks at it. */
const SETTLE_MS = 1200;

/** The tour already on the page: the whole kit's, when another part loaded it, or the tour library's. */
function tourOnPage() {
  const a = window.AIMEAT;
  if (a?.atelier?.tour) return { tour: a.atelier.tour, i18n: a.atelier.i18n };
  if (a?.tour?.tour) return { tour: a.tour.tour, i18n: a.tour.i18n };
  return null;
}

let loading = null;
/**
 * The tour and its stylesheet, added to the page once: /v1/libs/aimeat-tour.js, the kit's tour served
 * alone. Resolves to { tour, i18n }.
 */
function loadTour() {
  const ready = tourOnPage();
  if (ready) return Promise.resolve(ready);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-tour-css]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/lib/aimeat-atelier/tour.css';
      link.dataset.tourCss = '1';
      // Before the page's own adapter (css/components/page-tour.css), so the adapter's tokens win.
      const adapter = document.querySelector('link[href*="page-tour.css"]');
      document.head.insertBefore(link, adapter || null);
    }
    const s = document.createElement('script');
    s.src = '/v1/libs/aimeat-tour.js';
    s.onload = () => { const got = tourOnPage(); if (got) resolve(got); else reject(new Error('the tour library has no tour')); };
    s.onerror = () => reject(new Error('the tour did not load'));
    document.head.appendChild(s);
  }).catch((e) => { loading = null; throw e; });
  return loading;
}

/** Is a dialog of the page open now (the site's one dialog, components/Modal.js, is a native <dialog>)? The invitation does not stand over one. */
function dialogOpen() {
  return !!document.querySelector('dialog[open]');
}

/**
 * Announce every address write of the page as the window event `aimeat-address`, once per page load.
 * The SPA shell's own navigation also dispatches `aimeat-navigated`; this covers the writes a view
 * makes itself, which nothing announced. The event is sent after the write, outside the caller's
 * own code path, so a listener that sets state never runs inside another component's render.
 */
let announcing = false;
export function announceAddressWrites() {
  if (typeof window === 'undefined' || announcing) return;
  announcing = true;
  for (const name of ['pushState', 'replaceState']) {
    const write = history[name];
    history[name] = function announced(...args) {
      const out = write.apply(this, args);
      queueMicrotask(() => window.dispatchEvent(new Event('aimeat-address')));
      return out;
    };
  }
}

/** The compass, as the kit's own tour button draws it. */
const COMPASS = html`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M15.5 8.5l-2 5-5 2 2-5z" /></svg>`;

export function PageTour({ t, path, search, locale, invite: offer = true }) {
  const [tours, setTours] = useState(/** @type {any[]|null} */ (null));
  useEffect(() => {
    let alive = true;
    loadTours().then((list) => { if (alive) setTours(list); });
    return () => { alive = false; };
  }, []);
  // The header's page is the open one: its address is read as it is now. The design lab names another
  // page and keeps the search it was given.
  const follows = typeof location !== 'undefined' && (path || '') === location.pathname;
  const [, setAddressSeen] = useState('');
  useEffect(() => {
    if (!follows) return undefined;
    announceAddressWrites();
    const follow = () => setAddressSeen(location.pathname + location.search);
    window.addEventListener('aimeat-address', follow);
    window.addEventListener('popstate', follow);
    return () => {
      window.removeEventListener('aimeat-address', follow);
      window.removeEventListener('popstate', follow);
    };
  }, [follows]);
  const here = follows ? location.search : (search || '');
  const def = tours ? tourFor(tours, path || '', here) : null;
  const [running, setRunning] = useState(false);
  const [invite, setInvite] = useState(/** @type {{ n: number }|null} */ (null));
  const [failed, setFailed] = useState(false);
  // Between the press and the first card the tour library may still be on its way: the compass shows it.
  const [opening, setOpening] = useState(false);
  const live = useRef(null);
  const button = useRef(null);
  // The step the person is on, and the language the running tour was drawn in.
  const at = useRef(0);
  const drawnIn = useRef(locale);
  // The tour of the page shown now, for a start that finishes loading after the person moved on.
  const shown = useRef(def);
  shown.current = def;
  // The header hands a new t() on every render; the tour reads the newest one without starting over.
  const words = useRef(t);
  words.current = t;
  const say = useCallback((key, vars) => words.current(key, vars), []);

  /** The tour is over: the keyboard focus comes back to the compass, where the person can start it again. */
  const refocus = () => {
    const b = button.current;
    if (b && b.isConnected && (!document.activeElement || document.activeElement === document.body)) b.focus({ preventScroll: true });
  };

  const end = useCallback(() => {
    const kit = live.current;
    live.current = null;
    if (kit) { try { kit.destroy(); } catch (err) { swallowed('page-tour: end', err); } refocus(); }
    setRunning(false);
  }, []);

  /**
   * Draw the page's tour and start it at step `from` (0 unless the same tour is drawn again in a new
   * language). The words are the page's own in the language the header now speaks.
   */
  const start = useCallback(async (from) => {
    if (!def) return;
    const again = typeof from === 'number' && from > 0;
    setInvite(null);
    setFailed(false);
    if (!again) markSeen(def);
    setOpening(true);
    let lib;
    try { lib = await loadTour(); } catch (err) {
      swallowed('page-tour: load the tour', err);
      setOpening(false);
      setFailed(true);
      return;
    }
    setOpening(false);
    // The person left the page while the tour was on its way: this tour is no longer the page's.
    if (shown.current !== def) return;
    const steps = stepsNow(def, say);
    if (!steps.length) return;
    // The tour drawn before (the same one in the old language) goes without moving the focus.
    const before = live.current;
    live.current = null;
    if (before) { try { before.destroy(); } catch (err) { swallowed('page-tour: draw again', err); } }
    const lang = drawnIn.current;
    try {
      if (lib.i18n && lang && lib.i18n.lang() !== lang) lib.i18n.setLang(lang);
    } catch (err) { swallowed('page-tour: tour language', err); }
    at.current = 0;
    const kit = lib.tour({
      tours: [{ id: `page-${def.id}`, version: def.version, title: say(def.titleKey), steps }],
      block: false,
      invite: false,
      labels: { next: say('tour.ui.next'), done: say('tour.ui.done'), skip: say('tour.ui.skip'), back: say('tour.ui.back') },
      onStep: (_step, n) => { at.current = n; },
      onDone: () => {
        if (live.current !== kit) return;
        live.current = null;
        setRunning(false);
        try { kit.destroy(); } catch (err) { swallowed('page-tour: done', err); }
        refocus();
      },
    });
    live.current = kit;
    setRunning(true);
    if (!kit.start(0, { at: again ? from : 0 })) end();
  }, [def, end, say]);

  // A new language during a tour: the same tour again, in the new words, at the step the person is on.
  useEffect(() => {
    if (drawnIn.current === locale) return;
    drawnIn.current = locale;
    if (live.current) start(at.current);
  }, [locale, start]);

  // A new page: whatever ran ends, and the invitation is looked at again.
  useEffect(() => {
    end();
    setInvite(null);
    setFailed(false);
    if (!def) return undefined;
    let alive = true;
    // An address that ends in #tour starts the page's tour: the link a person's AI gives them.
    const asked = location.hash === '#tour';
    const timer = setTimeout(() => {
      if (asked) {
        history.replaceState(history.state, '', location.pathname + location.search);
        start();
        return;
      }
      if (!offer) return;
      readSeen().then((seen) => {
        if (!alive || isSeen(seen, def) || live.current || dialogOpen()) return;
        const placed = def.steps.filter((s) => placeOf(s, say)).length;
        if (placed < 2) return;
        setInvite({ n: stepsNow(def, say).length });
      });
    }, SETTLE_MS);
    return () => { alive = false; clearTimeout(timer); };
    // The address as it is now, never the header's `search`: the header hands the address it read at
    // its own last render, and a later render of it (the bell, the balance) would end a running tour.
  }, [def, path, here, end, say, start, offer]);

  useEffect(() => () => end(), [end]);

  useEffect(() => {
    const onAsk = () => { start(); };
    // A #tour link to the page that is already open changes only the address's end: no new page.
    const onHash = () => {
      if (location.hash !== '#tour') return;
      history.replaceState(history.state, '', location.pathname + location.search);
      start();
    };
    window.addEventListener('aimeat-page-tour', onAsk);
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('aimeat-page-tour', onAsk);
      window.removeEventListener('hashchange', onHash);
    };
  }, [start]);

  if (!def) return null;

  const later = () => { setInvite(null); markSeen(def); };
  const label = running ? t('tour.ui.stop') : t('tour.ui.open');
  // Pressed from the moment of the press: on a slow connection the first card can take seconds.
  const on = running || opening;
  const press = () => { if (opening) return; if (running) end(); else start(); };

  return html`
    <div class="notif-bell page-tour">
      <button type="button" ref=${button} class=${`notif-bell-btn page-tour-btn${on ? ' page-tour-btn--on poster-chip--sun' : ''}`} aria-label=${label} title=${label}
        aria-pressed=${on ? 'true' : 'false'} aria-busy=${opening ? 'true' : 'false'} onClick=${press}>${COMPASS}</button>
    </div>
    ${invite && html`
      <aside class="page-tour-invite" aria-labelledby="page-tour-invite-title">
        <h2 class="page-tour-invite-title" id="page-tour-invite-title">${t('tour.ui.inviteTitle')}</h2>
        <p class="page-tour-invite-text">${t('tour.ui.inviteText', { title: t(def.titleKey), n: invite.n })}</p>
        <p class="page-tour-invite-hint">${t('tour.ui.inviteLaterHint')}</p>
        <${Actions} end>
          <${Action} onClick=${later}>${t('tour.ui.inviteLater')}<//>
          <${Loud} control onClick=${() => start()}>${t('tour.ui.inviteStart')}<//>
        <//>
      </aside>`}
    ${failed && html`
      <div class="page-tour-invite" role="alert">
        <p class="page-tour-invite-text">${t('tour.ui.failed')}</p>
        <${Actions} end><${Action} onClick=${() => setFailed(false)}>${t('tour.ui.close')}<//><//>
      </div>`}`;
}

export default PageTour;
