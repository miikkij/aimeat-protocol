/**
 * @file landing-page.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile landing page. Navigation is a PERSISTENT, grouped sidebar
 *   (every tab always visible — no activity-based hiding) plus a content column
 *   showing either the selected tab or the home dashboard (ProfileCard +
 *   tier-based onboarding/app-strip). On mobile the sidebar is an off-canvas
 *   drawer. The logged-in pill + Logout live in the global shell header
 *   (spa.html), not here. Replaced the old new/active/experienced tier-adaptive
 *   menu, which was unpredictable for humans and agentic developers.
 * @structure
 *   - computeTier() — exported heuristic; now gates only the home onboarding content
 *   - tierLevel() — exported numeric tier comparison helper
 *   - SIDEBAR_GROUPS — grouped, always-visible tab list
 *   - ProfileCard (with PresencePill), NextSteps, CortexSection — home/section sub-components
 *   - PresencePill + PresenceDialog — header status pill that opens the availability settings dialog
 *   - LandingPage — main orchestrator (default export)
 * @version-history
 *   2026-12-29 — "Waiting for you" gets the page's toast (security review portion 90).
 *   v3.32.0 — 2026-12-26 — In the new view the menu is focus-menu.js: twelve pages in sight and the rest in
 *     groups that open. A link to a page opens no group; the current view's menu is unchanged.
 *   v3.31.1 — 2026-12-26 — An operator's page named in the address, or remembered, opens the overview for
 *     anybody else on the first load too, as Back and the menu did already.
 *   v3.31.0 — 2026-12-05 — One press on a menu item shows that page at its start, whatever was open
 *     (openStart): a press on the open page no longer closes it to the overview, and a page with a
 *     company or an organism open is drawn again from its list. The words of the path over a page's
 *     title lead to their places (CrumbPlaces): the overview, the menu group, the page at its start.
 *   v3.30.0 — 2026-12-02 — A ?tab= no page answers (or such a tab remembered in this browser tab) opens the
 *     overview: ?tab=people drew the bare word as the whole page (Solo walk 2026-12-02, B11).
 *   v3.29.0 — 2026-11-30 — Every menu row passes its mark (the item's, the overview's, the customer's
 *     two links, the admin link), for the menu's column of marks (SettingsFrame v1.4.0).
 *   v3.28.0 — 2026-11-26 — The overview's "Waiting for you" gets the answer the menu counts from
 *     (useWaiting's `data`), so the overview lists what the top bar's number counts.
 *   v3.27.0 — 2026-11-26 — The menu says where something waits: the way home carries the count of
 *     what waits for the person, and a page where it is acted on (an agent's proposal or sign-in, an
 *     invitation, a request to publish, a workflow's question) carries its count and is drawn in the basic menu
 *     too (js/waiting-data.js, the home band's read). A short menu has no default pins, and
 *     the open page is marked on one row.
 *   v3.26.0 — 2026-11-15 — A plain link inside the profile opens its tab: the shell's aimeat-navigated is read as Back is. A team page's rows changed the address and nothing else.
 *   v3.25.0 —2026-11-14 — The overview has a contents rail beside it, as every Settings page does:
 *     its panels as numbered links (Agents with its count), then Home and, for an operator, Admin
 *     (components/ContentsRail.js; Jouni's design review, 2026-11-14).
 *   v3.24.0 — 2026-11-09 — The app strip asks for the owner's own apps (listApps({ own: true })) instead
 *     of walking the node's whole catalogue on every Settings page; the same apps, 600 kB less at 288
 *     apps on the node.
 *   v3.23.0 — 2026-11-02 — An old ?tab=offers&product=… address opens the product on "Data you share"
 *     (redirectMovedTab), on arrival and on Back (WP11).
 *   v3.22.0 — 2026-11-01 — On a customer's node a menu item reads its `Place` words when they exist:
 *     "Tekoälysaldo" (Jouni's review of v33). "Yhdistä ChatGPT, Claude tai Grok" did not fit the menu's width, so that item keeps "Yhdistä tekoälysi".
 *   v3.21.0 — 2026-10-29 — On a customer's node (site.js customerNode()) the menu before "Show all
 *     tools" is the eight Jouni chose, with no default pins; a "Your purchase" group links the
 *     store's orders and invoices and support; the node's maintenance is a link in the operator's
 *     group, since it left the top bar (UX review 2026-10-29, C and D).
 *   v3.20.0 — 2026-10-16 — The menu find also finds the person's own things by name (agents, shared
 *     places and workspaces, apps, schedules, workflows, companies, contacts, skills, extensions),
 *     first, and opens the page at the thing (js/services/your-things.js, js/open-item.js).
 *   v3.19.1 — 2026-10-16 — A pin toggle is refused with a toast until the stored pins have loaded: the
 *     toggle saves the whole list, and built on the defaults it replaced the person's pins (QA audit F6-04).
 *   v3.19.0 — 2026-10-14 — The menu find at the top of the side menu (components/MenuFind.js): typing
 *     narrows the menu to the places, the sections inside a page and, for an operator, the admin pages
 *     that match; ?section= in a link scrolls to that section (wish-pikahaku-settings-controls-ja-admin-sivuille).
 *   2026-10-03 — NextSteps reads the person's path itself; the extensions promo gets the app count and
 *     decides on its own when to show (after the apps stage, guidance A2).
 *   2026-09-26 — The open tab's crumb is SettingsFrameHead's `crumb`, the overview's panels stand in the
 *     CardGrid of panels, the start page is StartPageSetting's footer: this file writes no class (page group G8).
 *   2026-09-13 — Fix: a ?tab= in the address beats the tab remembered in sessionStorage, so the home
 *     settings' link to access opens access even after Scheduler was open earlier in the same tab.
 *   2026-09-13 — Compose overview B1 headings and row rules from shared poster classes.
 *   v3.18.0 -- 2026-09-25 -- The Settings & Controls frame and its side menu are library components (SettingsFrame, SideMenu; settings-frame.css, side-menu.css); the old .pf-shell, .pf-side- and .pf-content names are gone (UI consolidation phase 5, a move).
 *   v3.17.0 -- 2026-09-13 -- V2: select the shared poster crumb in the tab header.
 *   v3.16.0 — 2026-09-03 — The AI page's route id is 'ai'; 'generator' (its old name, which an
 *     app or a bookmark may still carry) resolves to it from the URL, from a remembered session,
 *     from open() and from the aimeat-open-tab event, and the URL is rewritten to ?tab=ai on load.
 *   v3.15.0 — 2026-09-03 — The hand-placed /v1/fleet link is gone from above the menu. It is a
 *     section of Settings & Controls now and comes through the menu like everything else; a
 *     capability a person has to be told the address of is not finished.
 *   v3.14.0 — 2026-08-29 — The sidebar's nameplate (avatar + name) is gone: the top bar's pill and the
 *     overview's masthead already carry the name, and three copies on one screen read as a tic.
 *   v3.13.0 — 2026-08-27 — This page is "Settings & Controls" in the header now, with the home in
 *     front of it: a "← Home" link at the top of the sidebar, the overview tab called Overview
 *     rather than Home, and the home-or-profile switch at the foot replaced by the start-page
 *     setting (components/StartPageSetting.js), which changes where a sign-in lands and nothing else.
 *   v3.12.1 — 2026-07-20 — Fix: the `aimeat-open-tab` handler force-opens (never toggles). Tapping a
 *     message push-notification while the Messages tab was already open toggled it CLOSED (back to
 *     Home) instead of switching to the new conversation; now it leaves the already-open tab in place
 *     and lets that tab's own listener consume the deep-link.
 *   v3.12.0 — 2026-07-16 — Drop the per-item emoji icons from the sidebar (Home, Inbox, and each
 *     grouped/pinned item render label-only) — cleaner, less visually noisy menu.
 *   v3.11.0 — 2026-07-13 — Split into sibling modules for max-file-lines: modals →
 *     landing-page.modals.js, home cards + sidebar → landing-page.cards.js, and time/nav/
 *     format helpers → landing-page.helpers.js. Behavior, exports (computeTier/tierLevel/
 *     default LandingPage), and hook order unchanged.
 *   v3.10.0 — 2026-07-11 — Home AgentLedgerCard: owner's agent LLM ledger (cost / tokens / LLM-calls
 *     tiles + a top-5 by-model breakdown) backed by GET /v1/ledger/usage?group_by=model. A distinct
 *     system from AiSpendCard (AI-apps spend) — the two are labeled and never summed. Hidden until
 *     there is any agent LLM spend.
 *   v3.9.0 — 2026-07-05 — Home AiSpendCard: 24h/7d/30d AI token + cost tiles, a per-app stacked bar
 *     of the last 30 days, and a "where it went" top-apps breakdown, backed by GET
 *     /v1/ai/usage/history. Hidden until there is any AI-apps spend.
 *   v3.8.0 — 2026-06-22 — Home UsageCard: quota usage bars (memory / files) + resource
 *     counts (agents, organisms, apps, connected apps, extensions, cortexes, services), backed by the
 *     cached GET /v1/owner/usage endpoint (60s server-side TTL).
 *   v3.7.0 — 2026-06-22 — WaitingForYou uses one getWaiting() call (server-aggregated) instead of the
 *     per-organism listApprovals + listJoinRequests + listWorkspaces fan-out.
 *   v3.6.0 — 2026-06-21 — Change-password modal handles OAuth accounts with no password yet
 *     (e.g. Google sign-in): fetches has_password from /v1/ghii/me and, when none is set, switches
 *     to a "set a password" flow — drops the current-password field, shows an explanatory hint, and
 *     no longer requires a current password. Lets such users enable username + password sign-in.
 *   v3.5.0 — 2026-06-20 — NextSteps recut to a curated, value-first set (write self-organizing
 *     notes → Notebook; create your portfolio → Portfolio; build an app → app-catalog create flow
 *     with ?lang=&create=1; use agents others shared → Offers) — dropped the package-manager /
 *     connect-agent steps. The portfolio step shows only when no portfolio is published yet, and
 *     the build-an-app step only when the user has no app of their own (both gated on KNOWN-missing
 *     data so an existing user never sees them flash). Browser Back now works INSIDE the profile:
 *     open()/close() push
 *     /v1/profile?tab= history entries and a popstate handler restores the tab, so Back steps
 *     through tabs to Home instead of leaving the profile (?tab= is also a working deep link now).
 *   v3.4.0 — 2026-06-20 — Home cleanup: removed the tier-'new' onboarding blocks (HeroOnboarding,
 *     KnowledgeCallout, GhostTiles) that flashed on every load (tier starts 'new' before stats land)
 *     then vanished for active/experienced users. Replaced with a state-aware <NextSteps> "suggested
 *     next steps" card computed from stats. Presence moved off the home body into a compact status
 *     pill in the ProfileCard header (<PresencePill>) that opens the settings <PresenceDialog>.
 *   v3.3.0 — 2026-06-19 — Add the PresenceControl card to the home dashboard (own availability:
 *     auto/manual status + who-can-see visibility), previewing the shared <PresenceDot>.
 *   v3.2.0 — 2026-06-10 — Sidebar reorg: groups follow the information-refinement pipeline
 *     (Information / Automation / Activity / Build & Share / Account / Infrastructure) —
 *     Daily/Personal/Technical are gone. Pinned section under Home (pin-on-hover 📌, max 5,
 *     defaults organisms/agents/memory/scheduler, persisted in user memory `sidebar.pins`);
 *     groups collapse/expand with localStorage memory; Infrastructure renders AND opens only
 *     for operators (open() refuses infra ids; APIs operator-gated server-side); Node Stats
 *     left the menu (now a sub-tab on the Nodes page); "work" parked at Build & Share bottom
 *     pending placement decision.
 *   v3.1.0 — 2026-06-10 — Sidebar identity shows the generated identicon (same seed as the profile
 *     card) instead of a plain accent ball; home-card list rows lightened (weight 500, dim color) so
 *     card titles read as headers again. Agents-card rows deep-link to the agent (primes
 *     aimeat.agents.open → agents tab expands + scrolls to it); the next-run row opens the Scheduler.
 *   v3.0.0 — 2026-06-10 — Home is a DASHBOARD ("what happened, what waits for me"): new
 *     WaitingForYou box (pending publish approvals per org/workspace + join requests + incoming
 *     invitations, with Review/View buttons that prime the organisms tab), Continue card (cross-type
 *     recents from /js/recents.js with real display names — replaces the AppStrip file listing) and
 *     Agents card (active today / last seen + next scheduled run). Extensions promo shows only while
 *     apps < 3 and is dismissable (localStorage). ProfileCard stats are navigation (click → section);
 *     profile editing moved behind a Profile button / avatar click. Edit-profile modal: avatar live
 *     preview, locale hint, real "Change in the Email tab" link, Change-password link in the footer.
 *     Change-password modal: live requirement checklist, inline mismatch, neutral Show/Hide toggles,
 *     button verb "Change password". Sidebar agents count badge removed (badges = action only).
 *   v2.3.0 — 2026-06-10 — Drop the "← Home" button from the content header (visual noise,
 *     duplicated the sidebar's 🏠 Home item); the header keeps the current-tab label.
 *   v2.2.0 — 2026-06-10 — Listen for the `aimeat-open-tab` CustomEvent so tab components can
 *     navigate to another profile tab (first user: organism home's Board tab → Boards view).
 *   v2.1.0 — 2026-06-09 — Remembered open view (openView) now persists in
 *     sessionStorage instead of localStorage, so it is per browser TAB: with
 *     multiple profile tabs open, an F5 restores that tab's own view rather than
 *     whichever tab last wrote the shared value.
 *   v2.0.0 — 2026-06-03 — Replace tier-adaptive menu with a persistent grouped sidebar
 *     + content column + mobile drawer; computeTier now only gates home onboarding.
 *   v1.2.0 — 2026-03-19 — Expandable AppStrip chips with launch button; remove Generator primary style
 *   v1.1.0 — 2026-03-19 — Persist open tab to localStorage across page reloads
 *   v1.0.0 — 2026-03-18 — Initial adaptive landing page implementation
 */
import { h } from "preact";
import { useState, useEffect, useCallback, useRef } from "preact/hooks";
import htm from "htm";
const html = htm.bind(h);
import { t, tOr, getLocale } from "/js/i18n.js";
import { listApps } from "/js/services/apps.js";
import { onLiveUpdate } from "/lib/live-updates.js";
import { getMemory, createMemory } from "/js/services/memory.js";
import { syncTabHistory, startTabHistory, forgetOpenItem, redirectMovedTab } from "./landing-page.helpers.js";
import { CrumbPlaces } from '/components/Crumb.js';
import { EditProfileModal, ChangePasswordModal } from "./landing-page.modals.js";
import { swallowed } from '/js/swallowed.js';
import { StartPageSetting } from '/components/StartPageSetting.js';
import { CardGrid } from '/components/Card.js';
import { SettingsFrame, SettingsFrameHead, SettingsFrameBody } from '/components/SettingsFrame.js';
import { SideMenuHome, SideMenuItem, SideMenuGroup, SideMenuMore } from '/components/SideMenu.js';
import { useWaiting } from '/js/waiting-data.js';
import { MenuFind } from '/components/MenuFind.js';
import { loadPlaces, placeWords, sectionsOf, indexGroups, scrollToSectionSoon } from '/js/services/places.js';
import { loadYourThings, openYourThing } from '/js/services/your-things.js';
import {
  ProfileCard, WaitingForYou, NextSteps, UsageCard, AiSpendCard, AgentLedgerCard,
  CommerceCard, ContinueCard, AgentsCard, CortexSection, InboxNavButton,
  SIDEBAR_GROUPS, SIDEBAR_ITEM_BY_ID, INFRA_TAB_IDS, DEFAULT_PINS, BASIC_TAB_IDS, CUSTOMER_TAB_IDS,
} from "./landing-page.cards.js";
import { FOCUS_ELSEWHERE, FOCUS_TOP, FocusMenu, focusFindGroups, focusPlaces, groupAnchor, groupOf, pageName, useOpenGroups } from './focus-menu.js';
import { useHomeView } from '/js/home-view.js';
import { customerNode, storeOrdersHref, contactHref } from '/js/site.js';
import { Rail } from '/components/Rail.js';
import { railFold } from '/components/SettingsPage.js';
import { useRailSections, contentsRail } from '/components/ContentsRail.js';

/** The menu before "Show all tools": the customer's eight on a node the store made, else the basic one. */
const basicTabs = () => (customerNode() ? CUSTOMER_TAB_IDS : BASIC_TAB_IDS);

/** A menu item's name; on a customer's node its `<labelKey>Place` words when there are some (review of v33),
 *  and in the new view the page's name there (focus-menu.js). */
const labelOf = (it) => {
  if (customerNode()) {
    const place = t(it.labelKey + 'Place');
    if (place && place !== it.labelKey + 'Place') return place;
  }
  return pageName(it.id, it.labelKey);
};

/**
 * One panel of the overview as a section of its contents rail: a marker with no box of its own
 * (css/components/tab-page.css .rail-mark), named and counted for the rail (components/ContentsRail.js).
 */
const railMark = (key, label, panel, count = null) => html`
  <div class="rail-mark" data-rail=${key} data-rail-label=${label}
    data-rail-count=${count == null ? undefined : String(count)}>${panel}</div>`;

/* ───── Tier heuristic ───── */

const TIER_LEVELS = { 'new': 0, 'active': 1, 'experienced': 2 };
/** Old tab ids that still arrive in links and in a remembered session ('generator' became 'ai'), with
 *  the ids that notices sent before 2026-12-25 carry. The same list is in ../profile.js. */
const TAB_ALIASES = { generator: 'ai', inbox: 'messages', connections: 'access', 'data-wallet': 'dataWallet', datawallet: 'dataWallet' };
const canonicalTab = (id) => (id && TAB_ALIASES[id]) || id;

/**
 * Compute user tier from stats and session data.
 * Runs on every profile load and on SSE events — no persistence needed.
 */
export function computeTier(stats, session) {
  const nodes  = typeof stats.nodes  === 'number' ? stats.nodes  : 0;
  const agents = typeof stats.agents === 'number' ? stats.agents : 0;
  const apps   = typeof stats.apps   === 'number' ? stats.apps   : 0;
  const hasOperatorRole = session.roles?.includes('operator');
  // Active requires deliberate action: installed apps or connected agents.
  // Memories alone don't count — they accumulate passively from system/agents.
  const hasActiveContent = apps > 0 || agents > 0;

  // Experienced: operator WITH active content, or has federation peers, or many agents
  if ((hasOperatorRole && hasActiveContent) || nodes > 0 || agents >= 5) return 'experienced';
  // Active: has installed apps or connected agents
  if (hasActiveContent) return 'active';
  // New: no apps, no agents (even with memories or operator role)
  return 'new';
}

/** Numeric tier level for comparison: new(0) < active(1) < experienced(2). */
export function tierLevel(tier) {
  return TIER_LEVELS[tier] || 0;
}

/* ───── Main landing page ───── */

export default function LandingPage({ tier, stats, homeUsage, homeAgents, session, navigate, showToast, renderTab, getTabLabel }) {
  const isOperator = (session?.roles || []).includes('operator');
  // A tab id a page answers for this person: one in the menu, or one the profile's registry names
  // (getTabLabel gives an unknown id back unchanged). An operator's page is one for an operator alone.
  const knownTab = useCallback((id) => (isOperator || !INFRA_TAB_IDS.has(id))
    && (!!SIDEBAR_ITEM_BY_ID[id] || (typeof getTabLabel === 'function' && getTabLabel(id) !== id)), [getTabLabel, isOperator]);
  const [apps, setApps] = useState([]);
  const [editOpen, setEditOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  // Which inline view is open (and under which slot), restored on F5. Stored in
  // sessionStorage, NOT localStorage, so the remembered position is per browser
  // TAB: with several profile tabs open, refreshing one restores ITS own view
  // instead of whichever tab last wrote a shared localStorage value.
  // A ?tab= in the address wins over the remembered view: a link that names a tab (the home
  // settings' "Sign-in security and access") arrives through the SPA router, where spa.html's
  // cold-open primer does not run, and the tab visited earlier in this browser tab used to open
  // instead. F5 is unaffected, because an open view keeps its ?tab= in the URL.
  const [openView, setOpenView] = useState(() => {
    try {
      // An old address of an item that moved tab (?tab=offers&product=…) names its new tab first (WP11).
      redirectMovedTab();
      const asked = canonicalTab(new URLSearchParams(window.location.search).get('tab'));
      // A tab no page answers (?tab=people, typed or from an old link) opens the overview: it drew
      // the bare word as the whole page (Solo walk 2026-12-02, B11).
      if (asked && knownTab(asked)) {
        const v = { tabId: asked, slot: 'main' };
        try { sessionStorage.setItem('aimeat-profile-tab', JSON.stringify(v)); } catch { /* noop */ }   // eslint-disable-line aimeat/no-silent-catch -- noop
        return v;
      }
      const saved = sessionStorage.getItem('aimeat-profile-tab');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.tabId && parsed.slot && knownTab(canonicalTab(parsed.tabId))) return { ...parsed, tabId: canonicalTab(parsed.tabId) };
      }
    // eslint-disable-next-line aimeat/no-silent-catch -- ignore
    } catch { /* ignore */ }
    return null;
  });
  // openViewRef mirrors openView for the toggle logic in open(); fromPopRef suppresses
  // history pushes while we are REACTING to a popstate (Back/Forward) event.
  const openViewRef = useRef(null);
  const fromPopRef = useRef(false);
  openViewRef.current = openView;
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Sidebar depth (K5): basic set by default, everything behind one remembered toggle. A user who
  // has already opened a non-basic tab is clearly past the basics — start them expanded.
  const [showAllTools, setShowAllTools] = useState(() => {
    try {
      const saved = localStorage.getItem('aimeat.sidebar.allTools');
      if (saved === '1') return true;
      if (saved === '0') return false;
    // eslint-disable-next-line aimeat/no-silent-catch -- blocked storage just means "no remembered choice"
    } catch { /* fall through to the heuristic */ }
    try {
      const saved = JSON.parse(sessionStorage.getItem('aimeat-profile-tab') || 'null');
      return !!(saved && saved.tabId && !basicTabs().has(saved.tabId));
    // eslint-disable-next-line aimeat/no-silent-catch -- no remembered tab means start basic
    } catch { return false; }
  });
  // Extensions promo: shown once the path's apps stage is done or there are three apps (CortexSection decides), dismissable for good.
  // The overview's contents rail reads the panels it has drawn (components/ContentsRail.js).
  const [railRoot, setRailRoot] = useState(null);
  const railSections = useRailSections(railRoot);
  const [showPromo, setShowPromo] = useState(() => { try { return localStorage.getItem('aimeat.cortexPromoDismissed') !== '1'; } catch { return true; } });
  const dismissPromo = () => { setShowPromo(false); try { localStorage.setItem('aimeat.cortexPromoDismissed', '1'); } catch { /* noop */ } };   // eslint-disable-line aimeat/no-silent-catch -- noop

  const owner = session.owner;

  // The view the person uses (js/home-view.js). In the new one the menu is focus-menu.js: the pages in
  // sight and three groups that open; everything else on this page is the same in both.
  const focus = useHomeView(owner) === 'focus';
  const openGroups = useOpenGroups();
  const places = focusPlaces(SIDEBAR_GROUPS.flatMap((g) => g.items.map((it) => it.id)),
    { top: customerNode() ? CUSTOMER_TAB_IDS : FOCUS_TOP, operator: isOperator });

  // Has this account produced ANYTHING yet? Gates the inventory cards (quotas, spend, commerce)
  // off a brand-new account's first screen (UX-remake v3, P5). Only KNOWN-positive counts flip it,
  // so the cards never flash in before the stats land and then disappear.
  // The field names are the composite's: `memory` and `files`, not `memories` and no `organisms` at
  // all (services/db/home-dashboard-service.ts). Reading names that were never in the payload made
  // this false for anyone whose account holds memory rather than agents or apps, and the whole
  // inventory — quotas, AI spend, the ledger, commerce — stayed hidden from them for good.
  const hasOwnContent = (apps.length > 0)
    || (typeof stats?.agents === 'number' && stats.agents > 0)
    || (typeof stats?.memory === 'number' && stats.memory > 0)
    || (typeof stats?.files === 'number' && stats.files > 0);

  /* Fetch app list for app strip */
  const loadApps = useCallback(async () => {
    try {
      // The owner's own apps only (GET /v1/apps?own=true), not the whole catalogue of the node.
      const list = await listApps({ own: true });
      setApps(Array.isArray(list) ? list.filter(a => a.owner === owner) : []);
    } catch (err) { swallowed('landing-page', err); setApps([]); }
  }, [owner]);

  useEffect(() => { loadApps(); }, [loadApps]);

  /* SSE live updates */
  const loadRef = useRef(loadApps);
  loadRef.current = loadApps;
  useEffect(() => onLiveUpdate(['apps'], () => loadRef.current()), []);

  /* Open a tab inline below a specific slot. Toggle if same tab clicked again. */
  const open = useCallback((rawTabId, slot) => {
    // An old id (a link an app still carries, an event from an older component) opens the tab it
    // became, and the URL below is written with the current id.
    const tabId = canonicalTab(rawTabId);
    // Infrastructure tabs are operator-only — refuse them here too so deep links
    // (sessionStorage restore, aimeat-open-tab events) can't open the views.
    // The underlying APIs enforce the role server-side regardless.
    if (INFRA_TAB_IDS.has(tabId) && !isOperator) return;
    const prev = openViewRef.current;
    const next = (prev?.tabId === tabId) ? null : { tabId, slot };
    try {
      if (next) sessionStorage.setItem('aimeat-profile-tab', JSON.stringify(next));
      else sessionStorage.removeItem('aimeat-profile-tab');
    // eslint-disable-next-line aimeat/no-silent-catch -- noop
    } catch { /* noop */ }
    // Push a history entry so Back returns here (skipped when reacting to popstate).
    if (!fromPopRef.current) syncTabHistory(next?.tabId || null, false);
    setOpenView(next);
  }, [isOperator]);

  /* A press on a menu item, and on a page's name in the path over a title: ONE press always shows
   * that page at its start, whatever was open (Jouni, 2026-12-05). It never closes the page (open()
   * above toggles, so a second press on the open page showed the overview), and it does not keep
   * what the page had open: a page with a company, an organism or a record open is drawn again from
   * its start, because `visit` is part of the page's key. The address names the page alone, so an
   * item or a section the address still named does not open again. */
  const [visit, setVisit] = useState(0);
  const openStart = useCallback((rawTabId) => {
    const tabId = canonicalTab(rawTabId);
    if (INFRA_TAB_IDS.has(tabId) && !isOperator) return;
    if (focus && FOCUS_ELSEWHERE[tabId]) { navigate(FOCUS_ELSEWHERE[tabId].href); return; }
    forgetOpenItem(tabId);
    const next = { tabId, slot: 'main' };
    // A blocked store only costs the remembered page.
    try { sessionStorage.setItem('aimeat-profile-tab', JSON.stringify(next)); } catch (err) { swallowed('landing-page: remember the open page', err); }
    startTabHistory(tabId);
    setOpenView(next);
    setVisit((v) => v + 1);
    // The page's top: the content column, wherever the last page was scrolled to.
    requestAnimationFrame(() => document.querySelector('.settings-frame-content')?.scrollIntoView({ block: 'start' }));
  }, [isOperator, focus, navigate]);
  // A page the new view shows on the Agents page (focus-menu.js FOCUS_ELSEWHERE), reached by a link, a
  // search or a remembered tab: go there, in the place of this address, so Back does not return to it.
  const elsewhere = focus && openView && FOCUS_ELSEWHERE[openView.tabId]?.row === false ? FOCUS_ELSEWHERE[openView.tabId].href : null;
  useEffect(() => {
    if (!elsewhere) return;
    try { sessionStorage.removeItem('aimeat-profile-tab'); } catch (err) { swallowed('landing-page: forget the open page', err); }
    navigate(elsewhere, true);
  }, [elsewhere, navigate]);

  /* ── The menu find (components/MenuFind.js): the menu's own places with their other words and
     the sections inside a page (public/data/places.json), and for an operator the admin pages.
     A found place opens even when it is the tab already open (open() would close it), a section
     is scrolled to once its page has drawn it, and an admin page loads the admin side. ── */
  const [placesIndex, setPlacesIndex] = useState(null);
  useEffect(() => { loadPlaces().then(setPlacesIndex); }, []);
  // A link into a section (?tab=agents&section=agp-connect, the address an AI gives from
  // aimeat_handbook_get { tier: "places" }): read before the first history sync rewrites the URL.
  const sectionAsked = useRef(new URLSearchParams(window.location.search).get('section'));
  useEffect(() => { if (sectionAsked.current) scrollToSectionSoon(sectionAsked.current); }, []);
  // The person's own things (js/services/your-things.js), read at the first letter of a search and
  // again when the last read is more than a minute old: Jouni searched an agent's name and the find,
  // which searched pages only, found nothing (2026-10-16).
  const [yours, setYours] = useState([]);
  const [yoursBusy, setYoursBusy] = useState(false);
  const yoursReadAt = useRef(0);
  const readYours = useCallback(() => {
    if (Date.now() - yoursReadAt.current < 60_000) return;
    yoursReadAt.current = Date.now();
    setYoursBusy(true);
    loadYourThings(owner)
      .then(setYours)
      .catch((err) => swallowed('landing-page: your things', err))
      .finally(() => setYoursBusy(false));
  }, [owner]);
  const findGroups = [
    { key: 'yours', title: t('menuFind.yours'), items: yours, byScore: true, max: 8 },
    { key: 'top', title: '', items: [{ id: 'messages', label: t('profile.tabs.inbox'), words: placeWords('settings', 'messages', 'profile.tabs.inbox') }] },
    ...focus ? focusFindGroups(places, (id) => {
      const it = SIDEBAR_ITEM_BY_ID[id];
      const words = placeWords('settings', id, it.labelKey);
      // A page with another name in this view is found by its usual name too.
      return { id, label: labelOf(it), words: labelOf(it) === t(it.labelKey) ? words : [t(it.labelKey), ...words], sections: sectionsOf(placesIndex, 'settings', id) };
    }) : SIDEBAR_GROUPS.filter(g => !g.adminOnly || isOperator).map(g => ({
      key: g.titleKey, title: t(g.titleKey),
      items: g.items.map(it => ({
        id: it.id, label: t(it.labelKey), words: placeWords('settings', it.id, it.labelKey),
        hidden: !showAllTools && !basicTabs().has(it.id), sections: sectionsOf(placesIndex, 'settings', it.id),
      })),
    })),
  ];
  const findOther = isOperator && placesIndex
    ? indexGroups(placesIndex, 'admin').map(g => ({ ...g, items: g.items.map(it => ({ ...it, tail: t('menuFind.tailAdmin') })) }))
    : [];
  const openFound = useCallback((row) => {
    if (row.place.data?.side === 'admin') { window.location.assign(`/v1/admin?tab=${encodeURIComponent(row.place.id)}`); return; }
    if (row.place.data?.open) { setDrawerOpen(false); openYourThing(row.place); return; }
    if (openViewRef.current?.tabId !== row.place.id) open(row.place.id, 'main');
    setDrawerOpen(false);
    if (row.section) scrollToSectionSoon(row.section.id);
  }, [open]);
  // The / key on a phone opens the drawer the find sits in.
  const wakeFind = useCallback(() => {
    if (window.matchMedia?.('(max-width: 900px)').matches) setDrawerOpen(true);
  }, []);
  const searchContent = (words) => window.dispatchEvent(new CustomEvent('aimeat-command-palette', { detail: { q: words } }));

  /* ── Pinned items: 3–5 favourites under Home, persisted per user (memory key
     `sidebar.pins`, same pattern as organisms.ui). Defaults for new users. ── */
  // The person's own list, or null while they never pinned. Without one the long menu ("Show all
  // tools") gets the default pins and a short menu gets none: a customer's menu is already the
  // eight and the basic menu the fifteen, and default pins there only repeated four of the rows
  // under them, with the open page marked twice (2026-11-26).
  const [ownPins, setOwnPins] = useState(null);
  const pins = ownPins ?? (focus || customerNode() || !showAllTools ? [] : DEFAULT_PINS);
  // A toggle saves the whole list, so it waits for the stored list: built on the defaults after a
  // failed read, it would replace the person's own pins.
  const [pinsLoaded, setPinsLoaded] = useState(false);
  const loadPins = useCallback(() => getMemory('sidebar.pins', { soft: true })
    .then(r => { const v = r?.data?.value; if (Array.isArray(v) && v.length) setOwnPins(v.filter(id => SIDEBAR_ITEM_BY_ID[id])); setPinsLoaded(true); })
    // The defaults stay on screen; a toggle is refused until a read works.
    .catch(err => { swallowed('landing-page: pins', err); }), []);
  useEffect(() => { loadPins(); }, [loadPins]);
  const togglePin = (id) => {
    if (!pinsLoaded) { showToast?.(t('common.settingsNotLoaded'), true); loadPins(); return; }
    let next;
    if (pins.includes(id)) next = pins.filter(x => x !== id);
    else if (pins.length >= 5) { showToast?.(t('profile.landing.pinLimit') || 'Max 5 pinned items'); return; }
    else next = [...pins, id];
    setOwnPins(next);
    createMemory('sidebar.pins', next, 'private').catch(err => { swallowed('landing-page', err); return {}; });
  };

  // What waits for the person, by the page it is acted on (js/waiting-data.js): the count
  // on a menu row, and the count on the way home. The read is the home band's and the top bar's.
  const waiting = useWaiting(true);
  const waitsOn = (id) => waiting.byTab[id] || 0;

  /* ── Group collapse/expand, remembered per browser. ── */
  const [collapsedGroups, setCollapsedGroups] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('aimeat.sidebar.collapsed') || '[]')); } catch { return new Set(); }
  });
  const toggleGroup = (key) => {
    setCollapsedGroups(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      try { localStorage.setItem('aimeat.sidebar.collapsed', JSON.stringify([...next])); } catch { /* noop */ }   // eslint-disable-line aimeat/no-silent-catch -- noop
      return next;
    });
  };

  const close = useCallback(() => {
    try { sessionStorage.removeItem('aimeat-profile-tab'); } catch { /* noop */ }   // eslint-disable-line aimeat/no-silent-catch -- noop
    if (!fromPopRef.current) syncTabHistory(null, false);
    setOpenView(null);
  }, []);

  /* Browser Back/Forward: read the tab from the URL and apply it WITHOUT pushing a new
   * history entry (fromPopRef guards open()/close()). This makes Back step through the
   * tabs you opened and finally land on Home, instead of leaving the profile. */
  useEffect(() => {
    const onPop = () => {
      redirectMovedTab();
      const tabId = canonicalTab(new URLSearchParams(window.location.search).get('tab'));
      fromPopRef.current = true;
      try {
        if (tabId && knownTab(tabId)) {
          const v = { tabId, slot: 'main' };
          try { sessionStorage.setItem('aimeat-profile-tab', JSON.stringify(v)); } catch { /* noop */ }   // eslint-disable-line aimeat/no-silent-catch -- noop
          setOpenView(v);
        } else {
          try { sessionStorage.removeItem('aimeat-profile-tab'); } catch { /* noop */ }   // eslint-disable-line aimeat/no-silent-catch -- noop
          setOpenView(null);
        }
      } finally {
        fromPopRef.current = false;
      }
    };
    // A plain link inside the profile (<a href="/v1/profile?tab=agents">, a LineList row) is routed by
    // the SPA shell, which pushes the address and dispatches aimeat-navigated while this view stays
    // mounted. Read the tab from it as Back does; a link to another page leaves this view alone.
    const onNavigated = () => { if (window.location.pathname === '/v1/profile') onPop(); };
    window.addEventListener('popstate', onPop);
    window.addEventListener('aimeat-navigated', onNavigated);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('aimeat-navigated', onNavigated);
    };
  }, [knownTab]);

  /* On first mount, reflect a sessionStorage/?tab=-restored tab in the URL via
   * replaceState so there is a consistent /v1/profile?tab= entry for Back to return to. The id
   * written is the canonical one, so a page loaded from an old link (?tab=generator) shows the
   * current address (?tab=ai) without a click. */
  useEffect(() => {
    if (openViewRef.current?.tabId) syncTabHistory(openViewRef.current.tabId, true);
  }, []);

  /* Cross-tab navigation: any tab component can dispatch
   * `new CustomEvent('aimeat-open-tab', { detail: { tabId } })` to open another
   * profile tab inline (e.g. an organism's Board tab → the Boards view). */
  useEffect(() => {
    const handler = (e) => {
      const tabId = canonicalTab(e.detail?.tabId);
      if (!tabId) return;
      // Force-OPEN semantics (never toggle): a deep-link/cross-nav must land ON the tab. open()
      // toggles, so calling it when that tab is already active would CLOSE it back to Home — the
      // exact bug when a message notification is tapped while the Messages tab is already open. If
      // it's already open, leave it; the tab's own aimeat-open-tab listener consumes the deep-link
      // (e.g. inbox-tab opens the freshly-arrived conversation).
      if (openViewRef.current?.tabId === tabId) return;
      open(tabId, e.detail?.slot || 'main');
    };
    window.addEventListener('aimeat-open-tab', handler);
    return () => window.removeEventListener('aimeat-open-tab', handler);
  }, [open]);

  const isOpen = (tabId) => openView?.tabId === tabId;

  const menu = html`
        ${/* The way back to the front room. The header's brand goes there too, but a person in the
              sidebar is looking at the sidebar, and until 2026-08-27 the only way from here to the
              home was a control that also changed the account's landing page. */''}
        <${SideMenuHome} href="/v1/home" count=${waiting.total}
          countTitle=${t('nav.waitingTitle', { n: waiting.total })}>← ${t('nav.home')}<//>
        ${/* The Agents v2 section used to hang here as a LINK to /v1/fleet, above the menu rather
              than in it, so a person had to be told the address. It is a section of Settings &
              Controls now — "Your agents", first in Automation — and comes through the same menu as
              everything else. The old Agents tab still sits below it, unchanged. /v1/fleet still
              resolves for anyone who bookmarked it. */''}
        ${/* No nameplate here: the pill in the top bar already says who is signed in and the
              overview's masthead is the name at full size, so a third copy in the index was the
              one Jouni counted out loud (2026-08-29). */''}

        <${MenuFind} label=${t('menuFind.labelSettings')} placeholder=${t('menuFind.placeholderSettings')}
          groups=${findGroups} other=${findOther} otherTitle=${t('menuFind.otherOperator')}
          hiddenNote=${t('menuFind.hiddenNote')} onOpen=${openFound} onWake=${wakeFind} onContentSearch=${searchContent}
          onSearchStart=${readYours} busyNote=${yoursBusy ? t('menuFind.readingYours') : ''}>

        <${SideMenuItem} active=${!openView} mark="overview" onClick=${() => { close(); setDrawerOpen(false); }}>
          ${t('profile.landing.home')}
        <//>

        <${InboxNavButton}
          active=${isOpen('messages')}
          onClick=${() => { openStart('messages'); setDrawerOpen(false); }}
        />

        ${(() => {
          const adminRow = html`<${SideMenuItem} key="admin" mark="wrench" onClick=${() => { window.location.href = '/v1/admin'; }}>${t('nav.admin')}<//>`;
          const customerGroup = customerNode() && html`
              <${SideMenuGroup} title=${t('profile.landing.menuCustomer')}>
                ${storeOrdersHref(getLocale()) && html`
                  <${SideMenuItem} mark="receipt" onClick=${() => window.open(storeOrdersHref(getLocale()), '_blank', 'noopener')}>
                    ${t('profile.landing.ordersInvoices')}
                  <//>`}
                <${SideMenuItem} mark="lifebuoy" onClick=${() => { window.location.href = contactHref(t('profile.landing.supportSubject')) || '/v1/help'; }}>
                  ${t('profile.landing.contactSupport')}
                <//>
              <//>`;
          // A pinned page has two rows, the pinned one at the top and its own in its group. The
          // open page is marked on the pinned row, which is in sight without scrolling.
          const renderItem = (it, pinned, words, key = (pinned ? 'pin-' : '') + it.id) => html`
            <${SideMenuItem} active=${isOpen(it.id) && (pinned || !pins.includes(it.id))} key=${key} mark=${it.mark}
              onClick=${() => { openStart(it.id); setDrawerOpen(false); }}
              count=${waitsOn(it.id) || (it.badgeStat && typeof stats?.[it.badgeStat] === 'number' ? stats[it.badgeStat] : null)}
              pin=${{ on: pins.includes(it.id),
                title: pins.includes(it.id) ? (t('profile.landing.pinRemove') || 'Unpin') : (t('profile.landing.pinAdd') || 'Pin'),
                onToggle: () => togglePin(it.id) }}>
              ${words || labelOf(it)}
            <//>`;
          const pinnedItems = pins.map(id => SIDEBAR_ITEM_BY_ID[id]).filter(Boolean)
            .filter(it => !(INFRA_TAB_IDS.has(it.id) && !isOperator));
          if (focus) return html`
            <${FocusMenu} places=${places} groups=${openGroups} openId=${openView?.tabId} pins=${pinnedItems.map(it => it.id)} waitsOn=${waitsOn}
              nameOf=${(id) => labelOf(SIDEBAR_ITEM_BY_ID[id])}
              renderItem=${(id, /** @type {{ words?: string, key?: string }} */ { words, key = id } = {}) => renderItem(SIDEBAR_ITEM_BY_ID[id], true, words, key)}
              extra=${{ operator: customerNode() ? adminRow : null }} />
            ${customerGroup}`;
          return html`
            ${pinnedItems.length > 0 && html`
              <${SideMenuGroup} title=${t('profile.landing.menuPinned') || 'Pinned'}>
                ${pinnedItems.map(it => renderItem(it, true))}
              <//>
            `}
            ${SIDEBAR_GROUPS.filter(g => !g.adminOnly || isOperator).map(g => {
              const collapsed = collapsedGroups.has(g.titleKey);
              // Basic view: only the everyday items. The rest are one toggle away, never gone. A
              // page where something waits for the person is drawn in either view, with its count.
              const items = showAllTools ? g.items : g.items.filter(it => basicTabs().has(it.id) || waitsOn(it.id) > 0);
              // On a customer's node the node's maintenance left the top bar (Jouni, 2026-10-29) and
              // lives here, with the operator's other tools, behind "Show all tools".
              const adminLink = g.adminOnly && customerNode() && showAllTools;
              if (items.length === 0 && !adminLink) return null;
              return html`
                <${SideMenuGroup} key=${g.titleKey} title=${t(g.titleKey)} collapsed=${collapsed}
                  onToggle=${() => toggleGroup(g.titleKey)}>
                  ${items.map(it => renderItem(it, false))}
                  ${adminLink && adminRow}
                <//>
              `;
            })}
            ${customerGroup}
            <${SideMenuMore} onClick=${() => setShowAllTools(v => {
              const next = !v;
              // eslint-disable-next-line aimeat/no-silent-catch -- a blocked store only costs the remembered choice
              try { localStorage.setItem('aimeat.sidebar.allTools', next ? '1' : '0'); } catch { /* not persisted */ }
              return next;
            })}>
              ${showAllTools
                ? tOr('profile.landing.showBasicTools', 'Show fewer tools')
                : tOr('profile.landing.showAllTools', 'Show all tools')}
            <//>
          `;
        })()}
        <//>`;

  /* Where each word of the path over a page's title leads (components/Crumb.js, CrumbPlaces): the
     first word to the overview, a menu group's name to that group in the menu, the open page's own
     name to the page at its start. A page writes the words; the shell alone knows the places. A
     press with a modifier key, or a middle press, is left to the browser (a new tab). */
  const plainPress = (e) => !(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button);
  const showGroup = (titleKey) => {
    setCollapsedGroups((prev) => {
      if (!prev.has(titleKey)) return prev;
      const next = new Set(prev);
      next.delete(titleKey);
      // A blocked store only costs the remembered fold.
      try { localStorage.setItem('aimeat.sidebar.collapsed', JSON.stringify([...next])); } catch (err) { swallowed('landing-page: remember the open group', err); }
      return next;
    });
    if (window.matchMedia?.('(max-width: 900px)').matches) setDrawerOpen(true);
    const word = t(titleKey);
    requestAnimationFrame(() => {
      const title = [...document.querySelectorAll('.settings-frame-menu .side-menu-group-title')].find((el) => el.textContent.trim() === word);
      title?.scrollIntoView({ block: 'nearest' });
      if (title instanceof HTMLElement) title.focus();
    });
  };
  const showFocusGroup = (key) => {
    openGroups.show(key);
    if (window.matchMedia?.('(max-width: 900px)').matches) setDrawerOpen(true);
    requestAnimationFrame(() => {
      const title = document.getElementById(groupAnchor(key));
      title?.scrollIntoView({ block: 'nearest' });
      title?.focus();
    });
  };
  const placeOf = (word, at) => {
    if (at === 0 && word === (t('nav.profile') || 'Settings')) {
      return { href: '/v1/profile', onClick: (e) => { if (plainPress(e)) { e.preventDefault(); close(); } } };
    }
    const tabId = openView?.tabId;
    const item = tabId ? SIDEBAR_ITEM_BY_ID[tabId] : null;
    if (tabId && (word === getTabLabel(tabId) || (item && (word === t(item.labelKey) || word === labelOf(item))))) {
      return { href: `/v1/profile?tab=${encodeURIComponent(tabId)}`, onClick: (e) => { if (plainPress(e)) { e.preventDefault(); openStart(tabId); } } };
    }
    const group = SIDEBAR_GROUPS.find((g) => (!g.adminOnly || isOperator) && t(g.titleKey) === word);
    // The new view's menu has its own groups: the word becomes the group this page is in there, and a
    // page that is in sight has none.
    if (group && focus) {
      const own = tabId ? groupOf(places, tabId) : null;
      return own ? { word: t(own.titleKey), onClick: () => showFocusGroup(own.key), title: t('profile.landing.crumbGroupTitle') } : { hide: true };
    }
    if (group) return { onClick: () => showGroup(group.titleKey), title: t('profile.landing.crumbGroupTitle') };
    return null;
  };

  // The overview's contents rail: its panels as they draw, then the home and, for an operator, the
  // admin. The side menu already lists every Settings page, so the rail names no other page.
  const overviewRail = !openView ? contentsRail({
    title: t('profile.landing.railTitle'),
    sections: railSections,
    pagesLabel: t('profile.landing.railPages'),
    pages: [
      { key: 'home', label: t('nav.home'), href: '/v1/home' },
      isOperator ? { key: 'admin', label: t('nav.admin'), href: '/v1/admin' } : null,
    ],
  }) : null;

  return html`
    <${SettingsFrame} open=${drawerOpen} onToggle=${() => setDrawerOpen(o => !o)} onClose=${() => setDrawerOpen(false)}
      menuLabel=${t('profile.landing.menu')} menu=${menu} overview=${!openView}
      dialogs=${html`
      ${editOpen && html`<${EditProfileModal}
        session=${session}
        onClose=${() => setEditOpen(false)}
        onSaved=${() => { setEditOpen(false); showToast?.(t('profile.landing.editSaved')); }}
        onChangePassword=${() => { setEditOpen(false); setPwOpen(true); }}
      />`}

      ${pwOpen && html`<${ChangePasswordModal}
        onClose=${() => setPwOpen(false)}
        onChanged=${() => { setPwOpen(false); showToast?.(t('profile.landing.passwordChanged')); }}
      />`}`}>
        ${openView ? html`
          <${SettingsFrameHead} crumb=${getTabLabel(openView.tabId)} />
          <${CrumbPlaces.Provider} value=${placeOf}>
            <${SettingsFrameBody} key=${`${openView.tabId}:${visit}`}>${renderTab(openView.tabId)}<//>
          <//>
        ` : html`
          ${overviewRail && railFold([overviewRail])}
          ${/* The page's name for a screen reader; the overview draws no visible title of its own. */''}
          <h1 class="visually-hidden">${t('nav.profile') || 'Settings & Controls'}</h1>
          <div class="og-grid">
          <div class="og-main og-main--flow" ref=${setRailRoot}>
          <${ProfileCard} tier=${tier} stats=${stats} session=${session}
            onEditProfile=${() => setEditOpen(true)}
            switchTab=${(id) => open(id, 'main')} />
          ${/* Each panel is a section of the contents rail: a marker with no box of its own, listed
                once the panel has drawn something (components/ContentsRail.js). */''}
          ${railMark('waiting', t('profile.landing.waitingTitle'), html`<${WaitingForYou} data=${waiting.data} showToast=${showToast} />`)}
          ${railMark('next', t('profile.landing.nextTitle'), html`<${NextSteps} switchTab=${(id) => open(id, 'main')} />`)}
          <${CardGrid} cols="panels">
            ${railMark('continue', t('profile.landing.continueTitle'), html`<${ContinueCard} />`)}
            ${railMark('agents', t('profile.landing.agentsTitle'), html`<${AgentsCard} owner=${owner} initialAgents=${homeAgents} />`,
              typeof stats?.agents === 'number' && stats.agents > 0 ? stats.agents : null)}
            ${/* Inventory (quotas, spend, commerce) stays OFF the first screen until the account
                  has produced something. A brand-new account measurably read the zero-rows as a
                  half-finished tool (UX-remake v3, P5); an established one still gets them. */
              hasOwnContent ? html`
              ${railMark('usage', t('profile.landing.usageTitle'), html`<${UsageCard} switchTab=${(id) => open(id, 'main')} initialUsage=${homeUsage} />`)}
              ${railMark('ai-spend', t('profile.landing.aiSpendTitle'), html`<${AiSpendCard} />`)}
              ${railMark('agent-ledger', t('profile.landing.agentLedgerTitle'), html`<${AgentLedgerCard} />`)}
              ${railMark('commerce', t('profile.landing.commerceTitle'), html`<${CommerceCard} />`)}` : null}
          <//>
          ${showPromo ? html`
            <${CortexSection} switchTab=${() => open('extensions', 'main')} onDismiss=${dismissPromo}
              appCount=${apps.length} />` : null}
          ${/* Where a sign-in lands. The same control the home mounts in its own settings, at the
                foot of this overview as a footer preference. The way to the home itself is the
                header and the top of the sidebar; this only decides the start page. */''}
          <${StartPageSetting} footer />
          </div>
          ${/* An empty column while no panel has drawn keeps the page column at its width. */''}
          ${overviewRail ? html`<${Rail} ...${overviewRail} />` : html`<div></div>`}
          </div>
        `}
    <//>
  `;
}
