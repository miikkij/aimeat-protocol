/**
 * @file public/views/appcat.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description appcat: the app catalogue at /v1/appcat, the old /app-catalog.html rebuilt on the
 *   component library, the same page on the same data, themable, in Preact and built from components
 *   (Jouni). This file is the shell:
 *   the index at the left, the masthead, the band, the search and order, the Active Extensions bar,
 *   the three lists and the foot, the page's keys and its deep links; it draws the dialog host, the
 *   detail view and the notice once. The site's own top bar, look picker and language switch stand in
 *   for the old page's bar. Nothing is kept in the browser's own storage: the view chosen lives in the
 *   address (?view=), the stars on the node. Writes no class; the parts are components.
 *
 *   Deep links (features.md F287–F291): ?lang= (the site reads it), ?view=library|stats|templates|get|community|favorites|building|org,
 *   ?entry=<package group id> (with view=get: that entry's own page),
 *   ?filter=<state or condition>, ?q=<search>, ?app=<owner>/<filename> (that app's details, in the view
 *   it belongs to), ?create=1 (the generate-with-AI dialog), ?add=1 (sign
 *   in, then the Add dialog on its Paste tab). Keys (F170–F173): Escape closes the app viewer, else
 *   the detail view; Ctrl/Cmd+N opens Add; Ctrl/Cmd+K brings the focus to the search; while a dialog
 *   is open the page's keys stand aside. Ctrl/Cmd+F is the browser's own find.
 * @structure AppCat({ navigate }) (default) · readView() · writeView(v)
 * @usage routed at /v1/appcat by spa.html (and portal.ts spaRoutes).
 * @version-history
 *   2026-12-27 — Ctrl/Cmd+F opens the browser's find, and Ctrl/Cmd+K goes to the catalogue's own search
 *     in place of the site's command palette (Jouni, 2026-12-27).
 *   2026-12-26 — In the new view (js/home-view.js, `focus`) an address that names no view, search or
 *     filter opens the page where a person says what they need (appcat/start.js; ?for= and ?need= hold
 *     its search), and Your apps is ?view=library, unchanged. The current view and a visitor see no
 *     difference (Jouni, 2026-12-26).
 *   2026-12-24 — ?view=stats: Statistics, the use of all the person's apps together and up to four of
 *     them beside the whole (appcat/stats/view.js), signed-in only (wish-tilastosivu-sovelluskatalogiin).
 *   2026-12-23 — The installed app has the page's name, App Catalog, in the page's language: one
 *     manifest per language (manifest-apps[.fi|.es].json).
 *   2026-12-22 — A longer failure stays in the notice until it can be read (components/Toast.js toastMs), an
 *     error is drawn for its whole six seconds (it faded at three), and the next notice starts its own time.
 *   2026-12-21 — Your apps opens with the apps that had page errors (errors-box.js ErrorsBox).
 *   2026-12-16 — Open details write ?app=<owner>/<file> into the address, as the deep link does, so a
 *     reload and the header's page tour see the app's page and not the list.
 *   2026-12-08 — The view Organisation apps (?view=orgapps, appcat/org-apps.js), in the rail when the
 *     person's organisations have apps (app space phase 4).
 *   2026-12-05 — Get apps gets chooseView, so an installed entry's "your apps" opens Your apps.
 *   v1.12.0 — 2026-12-04 — ?view=get: Get apps, the package repository's apps and packages as cards,
 *     and ?view=get&entry=<group id> one entry's own page with its pictures, presentation and one
 *     main action (appcat/get-list.js, get-page.js, get-state.js). Moved here from the Packages page
 *     of Settings & Controls after Jouni's review of the app catalogue's B3. Opening an entry adds a
 *     step to the browser's history; Back returns to the cards.
 *   v1.11.0 — 2026-12-02 — What the law still asks of the owner's apps stands first on Your apps
 *     (compliance-box.js ComplianceBox), with the filters lawMust and lawShould; it is read again on
 *     the `apps` and `compliance` change events.
 *   v1.10.0 — 2026-11-28 — Usability review of the catalogue: a signed-out visitor lands on the
 *     community's apps (an address without ?view= opens Your apps only for a signed-in person, and a
 *     signed-out ?view=library, favorites or templates falls back to the community); the masthead
 *     is named after the view and carries no owner actions for a visitor; the owner's "Something
 *     missing" counts stand first, in the waiting colour (gaps.js GapBox), where the red band of
 *     counts stood (that band stays only as the small line on a node the store sold).
 *   v1.9.0 — 2026-11-27 — ?view=templates: the person's own app templates (appcat/templates.js),
 *     signed-in only; signed out the address falls back to Your apps. The view has its own head, so
 *     the masthead, the search tools, the tags, the foot and the install offer stand aside
 *     (wish-omistaja-tekee-omia-sovelluspohjia-ja-aloittaa-seuraavan-app).
 *   v1.8.0 — 2026-11-23 — While a "Something missing" row filters Your apps, the list opens with
 *     what that condition is and one action that copies a fix prompt for the apps shown (gaps.js).
 *   v1.7.0 — 2026-11-20 — ?view=org: the organisation's app wall (appcat/org-wall.js), with ?org=<organism id>.
 *   v1.6.0 — 2026-11-14 — Recently opened (recent.js) over Your apps, and the own apps not used nor
 *     changed in six months in a folded section under it (RestingList), while no search, tag or state
 *     is on (wish-omien-sovellusten-l-yt-minen-kun-niit-on-satoja).
 *   v1.5.0 — 2026-11-14 — The page installs as an app of its own (manifest-apps.json, installAs): a
 *     phone's home screen gets a My Apps icon that opens straight to the apps. A signed-in person
 *     sees the offer under the masthead (InstallCta id "apps"), on a browser that makes one.
 *   v1.4.0 — 2026-11-01 — The page opens the live stream (relayLiveUpdates). The started apps and the
 *     internet-opening section listened for `aimeat-live-update` and nothing on this route dispatched
 *     it, so they showed what they read at load.
 *   v1.3.0 — 2026-10-29 — The apps the person started and has not published (started.js) stand over
 *     their own list, each with the way to its structure page.
 *   v1.2.0 — 2026-10-18 — ?app=<owner>/<filename> opens one app's details in its own view (Your apps,
 *     Building for others or the community): the link of the app-info mark on a served app. Jouni
 *     found the search link landing on Your apps with no match for another person's app.
 *   v1.1.0 — 2026-10-04 — The view Building for others (?view=building): the apps somebody else owns
 *     and the person may build, shown in the index only to a person who holds such a right (wish-appcatin-sovellussivulle-design-spec-roadmap-rakentajat-ja-l).
 *   v1.0.0 — 2026-09-27 — Initial (appcat, the shell builder).
 */
import { h } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { IndexFrame } from '/components/IndexFrame.js';
import { ToastBox, toastMs } from '/components/Toast.js';
import { onAuthChange, authLoaded, getSession } from '/js/services/auth.js';
import { useSession } from '/js/use-session.js';
import { relayLiveUpdates } from '/lib/live-updates.js';
import { onLocaleChange } from '/js/i18n.js';
import { x, lang } from '/views/appcat/i18n.js';
import { useCatalog, reloadCatalog, reloadCompliance, complianceOf, closeDetail, clearNotice, appRef, findApp, isOwn, openDetail, notice, openedOn } from '/views/appcat/store.js';
import { ComplianceBox } from '/views/appcat/compliance-box.js';
import { ErrorsBox } from '/views/appcat/errors-box.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { DialogHost, openDialog } from '/views/appcat/dialogs/host.js';
import * as detailModule from '/views/appcat/detail.js';
import { CatRail } from '/views/appcat/rail.js';
import { CatMasthead, openAdd } from '/views/appcat/masthead.js';
import { CatBand, CatTools, CortexBar, SEARCH_ID } from '/views/appcat/tools.js';
import { LibraryList, RestingList, CommunityList, FavouritesList, BuildingList, CatFoot } from '/views/appcat/lists.js';
import { OrgWall } from '/views/appcat/org-wall.js';
import { OrgAppsView, useOrgApps } from '/views/appcat/org-apps.js';
import { StartedList } from '/views/appcat/started.js';
import { RecentList } from '/views/appcat/recent.js';
import { TemplatesView, useTemplates } from '/views/appcat/templates.js';
import { StatsView } from '/views/appcat/stats/view.js';
import { InstallCta } from '/components/InstallCta.js';
import { installAs } from '/js/install-prompt.js';
import { t } from '/js/i18n.js';
import { KUNTO_KEYS, LAW_FILTERS, STATES, filterRows, sortRows, stateCounts, resting } from '/views/appcat/model.js';
import { GapLead, GapBox } from '/views/appcat/gaps.js';
import { customerNode } from '/js/site.js';
import { useGetApps } from '/views/profile/packages/get-state.js';
import { GetAppsView } from '/views/appcat/get-list.js';
import { useHomeView } from '/js/home-view.js';
import { StartView, START_PARAMS } from './appcat/start.js';

const html = htm.bind(h);
const VIEWS = ['library', 'stats', 'templates', 'get', 'community', 'favorites', 'building', 'orgapps', 'org'];
/** The views that hold only the signed-in person's own things: a visitor gets the community's apps. */
const OWN_VIEWS = ['library', 'stats', 'templates', 'favorites'];
/** The view the address names, or null when it names none. */
const addressView = () => new URLSearchParams(location.search).get('view');

/** The view the address names (F71, F262 → ?view=); an unknown one is the library (F70). */
export function readView() {
  const v = new URLSearchParams(location.search).get('view');
  return VIEWS.includes(v) ? v : 'library';
}

/**
 * Keep the chosen view in the address, so a reload or a shared link opens it again. `named`: Your apps
 * is written too; in the new view an address without ?view= is the first page (appcat/start.js).
 */
export function writeView(v, named) {
  const url = new URL(location.href);
  if (v === 'start' || (v === 'library' && !named)) url.searchParams.delete('view'); else url.searchParams.set('view', v);
  // The sentence and the group of the first page belong to it only.
  if (v !== 'start') for (const name of START_PARAMS) url.searchParams.delete(name);
  // An entry of Get apps belongs to that view only.
  url.searchParams.delete('entry');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

/** The entry of Get apps the address names (?view=get&entry=<group id>), or null. */
const addressEntry = () => (readView() === 'get' ? (new URLSearchParams(location.search).get('entry') || '').trim() || null : null);

/** Whether the address asks for no list: no view, no search of a list and no filter of one. In the new
 *  view it is then the first page; the links of other pages that carry ?q= or ?filter= open Your apps. */
const asksNoList = () => { const p = new URLSearchParams(location.search); return !['view', 'q', 'filter'].some((name) => p.get(name)); };

/** Whether a dialog of the page is open (F173): the page's own keys stand aside then. */
const dialogOpen = () => !!document.querySelector('dialog[open]');

export default function AppCat() {
  const cat = useCatalog();
  const params = useMemo(() => new URLSearchParams(location.search), []);
  const [picked, setView] = useState(readView);
  const session = useSession();
  // The new view (js/home-view.js) opens on the page where a person says what they need. A visitor and
  // the current view have no such page.
  const focus = useHomeView(session?.owner) === 'focus' && !!session;
  const [unnamed, setUnnamed] = useState(asksNoList);
  const view = focus && unnamed && picked === 'library' ? 'start' : picked;
  const [q, setQ] = useState(() => (params.get('q') || '').trim());
  const [tag, setTag] = useState(null);
  const [stateFilter, setStateFilter] = useState(() => {
    const f = params.get('filter');
    return STATES.includes(f) || KUNTO_KEYS.includes(f) || LAW_FILTERS.includes(f) ? f : null;
  });
  const [sort, setSort] = useState('newest');
  const [tagsOpen, setTagsOpen] = useState(false);
  const viewer = useRef(null);
  // The person's app templates: one read for the rail's count and the view (appcat/templates.js).
  const tpl = useTemplates(!!cat.me);
  // Get apps: the package repository's catalogue, read while the view is open (appcat/get-state.js),
  // and the entry whose own page is open (?entry=).
  const get = useGetApps({ active: view === 'get', me: cat.me, say: notice });
  // The apps of the person's organisations (appcat/org-apps.js): the rail shows the view when there are any.
  const orgApps = useOrgApps(cat.me);
  const [entry, setEntry] = useState(addressEntry);
  // An entry's page is a page of its own: opening one adds a step to the browser's history, so Back
  // returns to the cards, and Back and Forward redraw what the address names.
  const openEntry = (id) => {
    const url = new URL(location.href);
    url.searchParams.set('view', 'get');
    if (id) url.searchParams.set('entry', id); else url.searchParams.delete('entry');
    history.pushState(history.state, '', url.pathname + url.search + url.hash);
    setView('get');
    setEntry(id || null);
    // The site's shell scrolls its content box, not the window: a new page starts at its top.
    document.querySelector('.page-content')?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  };
  useEffect(() => {
    const onPop = () => { setView(readView()); setUnnamed(asksNoList()); setEntry(addressEntry()); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // A visitor has no apps of their own, so once the listing says nobody is signed in, a view of the
  // person's own things falls back to the community's apps; an address that named such a view says
  // community from then on. An address that names no view opens Your apps for a signed-in person
  // and the community for a visitor, and follows a sign-in or a sign-out.
  useEffect(() => {
    if (!cat.loaded) return;
    const named = addressView();
    if (!cat.me && OWN_VIEWS.includes(view)) {
      setView('community');
      if (named) writeView('community');
      return;
    }
    if (cat.me && !named && view === 'community') setView('library');
  }, [view, cat.loaded, cat.me]);

  // The stream that dispatches `aimeat-live-update` to the blocks that listen for it (started.js,
  // sections/internet.js): this route opens it, as the home's routes do.
  useEffect(() => (session ? relayLiveUpdates(() => getSession()?.jwt) : undefined), [session]);
  // What the law asks of the own apps changes with an app, a legal page or a compliance document.
  useEffect(() => (session ? onLiveUpdate(['apps', 'compliance'], () => reloadCompliance()) : undefined), [session]);

  // Installed from this page, the app is the App Catalog itself: its icon on a phone's home screen
  // opens straight to the apps, not to the site's home. One manifest per language, all with the same
  // `id`, so an app that is already installed stays the same app.
  const pageLang = lang();
  useEffect(() => installAs({ manifest: pageLang === 'en' ? '/manifest-apps.json' : `/manifest-apps.${pageLang}.json`, title: x('header.title') }), [pageLang]);

  // The listing: on load, on a sign-in or sign-out, and on a language change (F120, F86, F342).
  useEffect(() => {
    reloadCatalog();
    const offAuth = onAuthChange(() => reloadCatalog());
    const offLocale = onLocaleChange(() => { reloadCatalog(); document.title = x('header.title') + ' — AIMEAT'; });
    document.title = x('header.title') + ' — AIMEAT';
    // The app viewer is the detail builder's; the shell asks it whether it is open before Escape
    // closes the detail view (F170). A missing module or export only means there is no viewer yet.
    import('/views/appcat/viewer.js').then((m) => { viewer.current = m; }, () => { viewer.current = null; });
    return () => { offAuth(); offLocale(); };
  }, []);

  // Deep links that open a dialog (F290, F291). ?add=1 waits for the sign-in library (100 ms, up to
  // 50 times), so the Add dialog never opens with no session behind it.
  useEffect(() => {
    if (params.get('create') === '1') openDialog('generate', { mode: 'new' });
    if (params.get('add') === '1') {
      let tries = 50;
      const wait = () => {
        if (authLoaded() || tries <= 0) { openAdd(); return; }
        tries -= 1;
        setTimeout(wait, 100);
      };
      wait();
    }
  }, [params]);

  // ?app=<owner>/<filename> opens that app's details in the view it belongs to: Your apps when it is
  // the person's own, Building for others when they hold a right on it, the community's otherwise.
  // The app-info mark on a served app links here (utils/app-info-badge.ts). Once the listing is in,
  // and once per sign-in state, because signing in moves an app from the community to Your apps.
  const linked = useRef('');
  // Closing the details ends the link: the address loses ?app=, so a later redraw (a sign-out, a
  // language change) does not open them again over the page.
  const opened = useRef(false);
  useEffect(() => {
    if (cat.detail) {
      opened.current = true;
      // Open details are named in the address as the deep link names them, so a reload, a shared
      // link and the header's page tour (components/PageTour.js) all see the app's page, not the list.
      const ref = appRef(cat.detail);
      const url = new URL(location.href);
      if (url.searchParams.get('app') !== ref) {
        url.searchParams.set('app', ref);
        history.replaceState(history.state, '', url.pathname + url.search + url.hash);
      }
      // The deep-link effect below reads ?app= again on a sign-in or a reloaded listing: this app is
      // already open, so it must not move the view under it.
      linked.current = `${cat.me || ''}|${ref}`;
      return;
    }
    if (!opened.current) return;
    opened.current = false;
    const url = new URL(location.href);
    if (!url.searchParams.has('app')) return;
    url.searchParams.delete('app');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }, [cat.detail, cat.me]);
  useEffect(() => {
    const ref = (new URLSearchParams(location.search).get('app') || '').trim();
    const slash = ref.indexOf('/');
    if (!cat.loaded || slash <= 0 || linked.current === `${cat.me || ''}|${ref}`) return;
    linked.current = `${cat.me || ''}|${ref}`;
    const row = findApp(ref.slice(0, slash), ref.slice(slash + 1));
    if (!row) { notice(x('deepLink.notFound', { app: ref }), 'error'); return; }
    const next = isOwn(row) ? 'library'
      : (cat.building || []).some((b) => appRef(b) === appRef(row)) ? 'building' : 'community';
    // In the new view an address that names no list keeps the first page under the app's details.
    if (view !== 'start') { setView(next); writeView(next, focus); }
    openDetail(row);
  }, [cat.loaded, cat.me, cat.building, params, view, focus]);

  // The page's keys (F170–F173).
  const toSearch = useRef(() => {});
  useEffect(() => {
    const onKey = (e) => {
      if (dialogOpen()) return;
      if (e.key === 'Escape') {
        const v = viewer.current;
        if (v && typeof v.isViewerOpen === 'function' && v.isViewerOpen()) { v.closeViewer?.(); return; }
        closeDetail();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault();
        openDialog('add', { tab: 'paste' }); // as the old page: the key skips the sign-in step (F171)
        return;
      }
    };
    // Ctrl/Cmd+K is the catalogue's own search here. The capture phase runs before the site's command
    // palette, which leaves a key alone that a page has taken (views/command-palette.js). Over a dialog
    // or a running app the page does not take it. Ctrl/Cmd+F is never taken: it is the browser's find.
    const onSearchKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (e.key !== 'k' && e.key !== 'K')) return;
      if (dialogOpen() || viewer.current?.isViewerOpen?.()) return;
      e.preventDefault();
      toSearch.current();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('keydown', onSearchKey, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keydown', onSearchKey, true);
    };
  }, []);
  // The field is focused after the redraw, because closing the details or changing the view may draw it.
  const [searchAsked, askSearch] = useState(0);
  useEffect(() => {
    if (!searchAsked) return;
    const field = /** @type {HTMLInputElement|null} */ (document.getElementById(SEARCH_ID));
    field?.focus();
    field?.select();
  }, [searchAsked]);

  // A notice closes after 3.5 s, an error after 6.5 s (F344).
  const shownNotice = cat.notice;
  useEffect(() => {
    if (!shownNotice) return undefined;
    // A longer message stays as long as the toast draws it (components/Toast.js toastMs).
    const failed = shownNotice.kind === 'error';
    const tm = setTimeout(clearNotice, Math.max(failed ? 6500 : 3500, toastMs(shownNotice.text, shownNotice.kind, failed)));
    return () => clearTimeout(tm);
  }, [shownNotice]);

  const chooseView = (v) => {
    const next = VIEWS.includes(v) ? v : 'library';
    const toStart = focus && v === 'start';
    setUnnamed(toStart);
    setView(next);
    setEntry(null);
    writeView(toStart ? 'start' : next, focus);
  };
  // To the search of the view that is open; an entry's page of Get apps closes to its cards, and a view
  // with no search of its own gives way to the page's first list.
  toSearch.current = () => {
    closeDetail();
    if (entry) chooseView('get');
    else if (!document.getElementById(SEARCH_ID)) chooseView(focus ? 'start' : cat.me ? 'library' : 'community');
    askSearch((n) => n + 1);
  };
  const chooseState = (s) => setStateFilter((cur) => (cur === s ? null : s));

  const favRowsAll = cat.all.filter((sa) => cat.favourites.has(appRef(sa)));
  const filtering = !!(q.trim() || tag);
  const ownRows = sortRows(filterRows(cat.own, { tag, state: stateFilter, q, bound: cat.skillsBound, own: true, law: complianceOf }), sort);
  // The own apps not used nor changed in six months rest in a section of their own under Your apps,
  // while no search or tag is on: a search looks through every app in Your apps. When every app
  // rests, Your apps keeps them all, since an empty list over a folded one would read as no apps.
  const restingRows = filtering || stateFilter ? [] : ownRows.filter((sa) => resting(sa, openedOn(sa)));
  const activeRows = restingRows.length && restingRows.length < ownRows.length
    ? ownRows.filter((sa) => !restingRows.includes(sa)) : ownRows;
  const shownResting = activeRows === ownRows ? [] : restingRows;
  // The community and the favourites keep each row's number from the ordered list under a search
  // or a tag (the old page hid rows without numbering them anew).
  const communityOrder = sortRows(cat.community, sort);
  const favOrder = sortRows(favRowsAll, sort);
  const communityRows = filterRows(communityOrder, { tag, q });
  const favRows = filterRows(favOrder, { tag, q });
  const buildingOrder = sortRows(cat.building || [], sort);
  const buildingRows = filterRows(buildingOrder, { tag, q });
  // The moments the old page drew a list anew, which left no row open.
  const ownRedraw = [q, tag, stateFilter, sort, cat.favourites, cat.all];
  const serverRedraw = [sort, cat.favourites, cat.all];
  const counts = stateCounts(cat.own, cat.skillsBound);
  // The organisation's wall has its own sides and no tag filter: the rail shows no tags there. The
  // templates are not apps either: no tags, no search tools, no foot, no install offer, and the view
  // draws its own head in the masthead's place.
  const templatesView = view === 'templates';
  // Get apps is not the node's apps either: it draws its own head, cards and pages (appcat/get-list.js).
  const getView = view === 'get';
  // Statistics reads numbers and lists no apps to open: it draws its own head and choices too.
  const statsView = view === 'stats';
  // The new view's first page draws its own head, search and results (appcat/start.js).
  const startView = view === 'start';
  const tagRows = view === 'org' || view === 'orgapps' || templatesView || getView || statsView || startView ? null : view === 'community' ? cat.community : view === 'favorites' ? favRowsAll : view === 'building' ? (cat.building || []) : cat.own;
  const wall = view === 'org' || view === 'orgapps' || templatesView || getView || statsView || startView;
  const Detail = detailModule.Detail || detailModule.default;

  // The state rows count the person's own apps, so a visitor and a person with no apps get none: a
  // column of zeros told a visitor nothing.
  const ownStates = view === 'library' && cat.me && cat.own.length > 0;
  const rail = html`<${CatRail} view=${view} onView=${chooseView} loaded=${cat.loaded} signedIn=${!!cat.me} focus=${focus}
    counts=${{ library: cat.own.length, templates: tpl.loaded ? tpl.rows.length : '', get: get.read?.entries ? get.read.entries.length : '', community: cat.community.length, favorites: favRowsAll.length, building: (cat.building || []).length, orgapps: orgApps.count }}
    states=${ownStates ? counts : null} stateFilter=${stateFilter} onState=${chooseState}
    tagRows=${tagRows} tag=${tag} onTag=${setTag} tagsOpen=${tagsOpen} onTagsOpen=${() => setTagsOpen(!tagsOpen)} />`;
  // The number of apps the view shows, for the masthead's line.
  const shownCount = view === 'community' ? cat.community.length : view === 'favorites' ? favRowsAll.length
    : view === 'building' ? (cat.building || []).length : cat.own.length;

  return html`
    <${IndexFrame} dense index=${rail} label=${x('header.title')}>
      ${startView ? html`<${StartView} cat=${cat} onOwn=${() => chooseView('library')} />`
        : templatesView ? html`<${TemplatesView} data=${tpl} />`
        : statsView ? html`<${StatsView} signedIn=${!!cat.me} />`
        : getView ? html`<${GetAppsView} get=${get} signedIn=${!!cat.me} loaded=${cat.loaded} entry=${entry} onOpen=${openEntry} onView=${chooseView} />`
        : html`<${CatMasthead} view=${view} n=${shownCount} own=${cat.own} me=${cat.me} loaded=${cat.loaded} />`}
      ${ownStates ? html`<${ErrorsBox} />` : null}
      ${ownStates ? html`<${ComplianceBox} active=${stateFilter} onPick=${chooseState} />` : null}
      ${ownStates && !customerNode() ? html`<${GapBox} counts=${counts.kunto} skillsLoaded=${!!cat.skillsLoaded} active=${stateFilter} onPick=${chooseState} />` : null}
      ${cat.me && !wall ? html`<${InstallCta} id="apps" title=${t('install.titleApps')} body=${t('install.bodyApps')} />` : null}
      ${ownStates && customerNode() ? html`<${CatBand} counts=${counts} n=${cat.own.length} />` : null}
      ${wall ? null : html`<${CatTools} q=${q} onQuery=${setQ} sort=${sort} onSort=${setSort} />`}
      ${view === 'library' ? html`<${CortexBar} />` : null}
      ${view === 'library' && cat.me && !filtering && !stateFilter ? html`<${RecentList} rows=${cat.all} />` : null}
      ${view === 'library' ? html`<${StartedList} signedIn=${!!cat.me} />` : null}
      ${view === 'library' ? html`<${LibraryList} rows=${activeRows} total=${cat.own.length} loaded=${cat.loaded} filtering=${filtering} favourites=${cat.favourites} closeOn=${ownRedraw}
        lead=${KUNTO_KEYS.includes(stateFilter) ? html`<${GapLead} gap=${stateFilter} rows=${activeRows} />` : null} />` : null}
      ${view === 'library' ? html`<${RestingList} rows=${shownResting} favourites=${cat.favourites} closeOn=${ownRedraw} />` : null}
      ${view === 'community' ? html`<${CommunityList} rows=${communityRows} order=${communityOrder} total=${cat.community.length} loaded=${cat.loaded} filtering=${filtering} favourites=${cat.favourites} closeOn=${serverRedraw} />` : null}
      ${view === 'favorites' ? html`<${FavouritesList} rows=${favRows} order=${favOrder} total=${favRowsAll.length} favourites=${cat.favourites} closeOn=${serverRedraw} />` : null}
      ${view === 'org' ? html`<${OrgWall} owner=${cat.me} />` : null}
      ${view === 'orgapps' ? html`<${OrgAppsView} data=${orgApps.data} reload=${orgApps.reload} notice=${notice} />` : null}
      ${view === 'building' ? html`<${BuildingList} rows=${buildingRows} order=${buildingOrder} total=${(cat.building || []).length} favourites=${cat.favourites} closeOn=${serverRedraw} />` : null}
      ${wall ? null : html`<${CatFoot} loaded=${cat.loaded} n=${cat.own.length} />`}
    <//>
    <${DialogHost} />
    ${cat.detail && Detail ? html`<${Detail} app=${cat.detail} onClose=${closeDetail} />` : null}
    ${cat.notice ? html`<div onClick=${clearNotice}><${ToastBox} toast=${{ msg: cat.notice.text, type: cat.notice.kind, id: cat.notice.at }} hold=${cat.notice.kind === 'error'} role="status" /></div>` : null}`;
}
