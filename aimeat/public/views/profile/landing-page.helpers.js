/**
 * @file public/views/profile/landing-page.helpers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Time, tab-navigation, and number/byte format helpers. Extracted from landing-page.js to satisfy max-file-lines.
 * @version-history
 *   v1.8.3 — 2026-12-25 — The address keeps what the card page added (aimeat_checkout, stripe_session,
 *     cancelled) until the Packages page has finished the purchase and cleaned it (security review portion 56).
 *   v1.8.2 — 2026-12-24 — The address keeps `folder` (a shared folder's page in Discover, a credit line's address).
 *   v1.8.1 — 2026-12-23 — The address keeps `finish`: the code of an identity check that was finished in
 *     another browser (?tab=identify&finish=…), which the identify page saves.
 *   v1.8.0 — 2026-12-12 — The address keeps `conversation` and `message` when a link arrives, so a link
 *     to one conversation on the Messages page reaches the tab (TARGET-098).
 *   v1.7.1 — 2026-12-07 — A link to one section of a page (`?tab=help#hp-handover`) scrolls to that
 *     section once it is drawn: the browser's own scroll ran before the section existed.
 *   v1.7.0 — 2026-12-05 — startTabHistory and forgetOpenItem: a press on a menu item shows the page at
 *     its start, so the address names the page alone and the item a page remembered is forgotten.
 *   v1.6.0 — 2026-12-05 — gotoWorkspaceSpace: open a workspace on one of its spaces.
 *   v1.5.3 — 2026-12-05 — syncTabHistory also keeps `workflow` and `run`: a notice's link to one workspace workflow or one run of it.
 *   v1.5.2 — 2026-11-20 — syncTabHistory also keeps `word`: the permissions a notice names for the Agents
 *     page's "Allow always" section, which it reads after the tab loads.
 *   v1.5.1 — 2026-11-19 — syncTabHistory also keeps `token`: the identify link of customer due
 *     diligence (?tab=identify&token=…) lost its token before the tab read it.
 *   v1.5.0 — 2026-11-15 — syncTabHistory also keeps `agent`, `package` and a fragment that names
 *     an item (#agreements/<id>), so a notification's link reaches the tab it opens
 *     (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v1.4.1 — 2026-11-14 — syncTabHistory keeps `org`, `ws` and `joined`. It dropped them on load, so a link
 *     into one organism opened the list, and the welcome banner after an accepted invitation never showed.
 *   v1.4.0 — 2026-11-02 — redirectMovedTab: ?tab=offers&product=… opens the product on "Data you share" (WP11).
 *   v1.3.0 — 2026-11-01 — openTabAt(href): a link inside the profile opens the tab at its item; the
 *     history keeps `product` and `party` of an address that already names the tab (WP10e B2).
 *   v1.2.0 — 2026-10-14 — The mount reflection keeps `section` too (a link into a page's section).
 *   v1.1.0 — 2026-10-02 — syncTabHistory's mount reflection keeps `open` and `test`, so a link into a
 *     tab still names its target when the tab loads after the address was rewritten.
 *   v1.0.0 — 2026-07-13 — Extracted from views/profile/landing-page.js (max-file-lines)
 */
import { date as fmtDate, time as fmtTime, dateTime as fmtDateTime, sameDay, ago } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';

/* ───── Small time helpers (reuse the organisms rel-time keys) ───── */

export function fmtDateLocal(s) {
  return fmtDate(s);
}
/**
 * Relative time for a Home card. This was a byte-for-byte copy of the organisms list's helper,
 * down to the same keys and the same week-long horizon, kept in step by hand. One of them is it now.
 */
export function relTime(s) {
  return ago(s, { horizonDays: 7 });
}
export function fmtClock(s) {
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return '';
  return sameDay(d, new Date())
    ? fmtTime(d, { hour: '2-digit', minute: '2-digit' })
    : fmtDateTime(d, { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/* ───── Home-card navigation: prime the organisms tab's sessionStorage, then open it ───── */

export function openProfileTab(tabId) {
  window.dispatchEvent(new CustomEvent('aimeat-open-tab', { detail: { tabId } }));
}

/**
 * Open a profile tab at one of its items from inside the profile: the address takes the link's own
 * query (?tab=offers&product=…), then the tab opens and reads it as a deep link does. The profile reads
 * ?tab= only on mount, so a plain link changed the address and not the view.
 */
/**
 * An address that names a tab's item where it lived before rewritten to where it lives now, in place,
 * before the profile reads ?tab=. The data products moved from Offers to "Data you share" (WP11): a
 * link `?tab=offers&product=<name>` (a mail, a bookmark, an AI's answer) opens the product there.
 */
export function redirectMovedTab() {
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('tab') === 'offers' && url.searchParams.get('product')) {
      url.searchParams.set('tab', 'sharedData');
      history.replaceState(history.state, '', url.pathname + url.search);
    }
  } catch (err) { swallowed('landing-page.helpers: redirectMovedTab', err); }
}

export function openTabAt(href) {
  try {
    const url = new URL(href, window.location.origin);
    const tabId = url.searchParams.get('tab');
    if (!tabId) return false;
    history.pushState({ aimeatTab: tabId }, '', url.pathname + url.search);
    openProfileTab(tabId);
    return true;
  } catch (err) { swallowed('landing-page.helpers: openTabAt', err); return false; }
}
export function gotoWorkspace(orgId, wsId, wsTab) {
  try {
    sessionStorage.setItem('aimeat.ws.openId', orgId);
    sessionStorage.setItem('aimeat.ws.openWs', wsId);
    if (wsTab) sessionStorage.setItem(`aimeat.ws.${orgId}.${wsId}.tab`, wsTab);
  // eslint-disable-next-line aimeat/no-silent-catch -- noop
  } catch { /* noop */ }
  openProfileTab('organisms');
}
/** Open a workspace on one of its spaces (a record space or a row space, by its name). */
export function gotoWorkspaceSpace(orgId, wsId, space) {
  try {
    sessionStorage.setItem('aimeat.ws.openSpace', space);
  } catch (err) { swallowed('landing-page.helpers: gotoWorkspaceSpace', err); }
  gotoWorkspace(orgId, wsId);
}
export function gotoOrganism(orgId, homeTab) {
  try {
    sessionStorage.setItem('aimeat.ws.openId', orgId);
    sessionStorage.removeItem('aimeat.ws.openWs');
    if (homeTab) sessionStorage.setItem('aimeat.org.tab', homeTab);
  // eslint-disable-next-line aimeat/no-silent-catch -- noop
  } catch { /* noop */ }
  openProfileTab('organisms');
}
export function gotoOrganismsList() {
  try { sessionStorage.removeItem('aimeat.ws.openId'); sessionStorage.removeItem('aimeat.ws.openWs'); } catch { /* noop */ }   // eslint-disable-line aimeat/no-silent-catch -- noop
  openProfileTab('organisms');
}

/**
 * Scroll to the element with this id when it appears and the page has settled: a section draws
 * after its page has read its data, and the sections above it may still grow, so the page is
 * watched (at most 20 s) and the scroll is made again while what is above keeps changing.
 */
function scrollToSectionWhenDrawn(id) {
  let settle = null;
  const look = () => {
    const el = document.getElementById(id);
    if (!el) return;
    clearTimeout(settle);
    settle = setTimeout(() => el.scrollIntoView({ behavior: 'auto', block: 'start' }), 150);
  };
  const watch = new MutationObserver(look);
  const stop = () => { watch.disconnect(); };
  setTimeout(stop, 20000);
  // A person who scrolls takes over: the page is no longer moved for them.
  window.addEventListener('wheel', stop, { once: true, passive: true });
  window.addEventListener('touchmove', stop, { once: true, passive: true });
  watch.observe(document.body, { childList: true, subtree: true });
  look();
}

/* Keep the URL + browser history in step with the open profile tab, so the browser
 * Back button moves between tabs (and Home) INSIDE the profile instead of leaving
 * /v1/profile entirely. Tab navigation is internal (no SPA route change), so without
 * this a Back press popped straight out of the profile. `replace` is used on mount to
 * reflect a restored tab without adding a spurious entry; it keeps the link's `open`, `test` and `section`
 * (a link into a tab, such as the AI models page's settingsUrl), which the tab reads once it has loaded. */
export function syncTabHistory(tabId, replace) {
  try {
    const q = new URLSearchParams(tabId ? { tab: tabId } : {});
    const here = new URLSearchParams(window.location.search);
    // A link inside the profile that already put this tab and its own item in the address (openTabAt:
    // ?tab=offers&product=…, ?tab=dataWallet&party=…) keeps them, and adds no second history entry.
    const arrived = !!tabId && here.get('tab') === tabId;
    // A notification's link names its item the same way (?agent=, ?org=&ws=, ?package=) and may carry a
    // fragment the page reads (#agreements/<id>); the tab reads them when it mounts, after this runs.
    if (replace || arrived) {
      // org, ws and joined: a link into one organism (?tab=organisms&org=…&ws=…) and the invitation
      // accept's ?joined=1, which the organisms tab reads after it loads. agent and package: a
      // notification's link to one agent or one package. token: a firm's identify link
      // (?tab=identify&token=…), which views/profile/kyc/identify.js reads after it loads. word: the
      // permissions a notice names for the Agents page's "Allow always" section (?section=allow-always&word=…).
      // workflow and run: a notice's link to one workspace workflow or one run of it
      // (?tab=workflows&org=…&ws=…&workflow=…&run=…), which the Workflows page reads after it loads.
      // conversation and message: a link to one conversation or one message on the Messages page
      // (inbox-tab/address.js), which the tab reads at its first draw. reuse and q: the Discover page's
      // data and content search and its words (?tab=discover&reuse=find&q=…), read the same way.
      // aimeat_checkout, stripe_session and cancelled: the return from the card page, which the Packages
      // page finishes after it loads and then takes out of the address (packages.js finishCheckout).
      for (const k of ['open', 'test', 'section', 'product', 'party', 'agent', 'org', 'ws', 'joined', 'package', 'token', 'finish', 'word', 'workflow', 'run', 'conversation', 'message', 'reuse', 'folder', 'q', 'aimeat_checkout', 'stripe_session', 'cancelled']) if (here.get(k)) q.set(k, here.get(k));
    }
    if (arrived) replace = true;
    const qs = q.toString();
    const keepHash = arrived && /^#[a-z]+\/./i.test(window.location.hash) ? window.location.hash : '';
    // A link to one section of the page (`#hp-handover`, a section's id): the page is scrolled to
    // that section once it is drawn, which is after the tab has read its data. The browser's own
    // scroll to the fragment ran while the section did not yet exist, and the page stayed at its top.
    const section = arrived && /^#[a-z][a-z0-9-]*$/i.test(window.location.hash) ? window.location.hash.slice(1) : '';
    if (section) scrollToSectionWhenDrawn(section);
    const path = (qs ? `/v1/profile?${qs}` : '/v1/profile') + keepHash;
    const state = { aimeatTab: tabId || null };
    if (replace) history.replaceState(state, '', path);
    else history.pushState(state, '', path);
  } catch (err) { swallowed('landing-page.helpers: syncTabHistory', err); }
}

/**
 * The address of a page at its start: the page's name and nothing else. A press on a menu item (or on
 * the page's name in the path over a title) shows the page at its start, so an item, a section or a
 * record the address still named must not open again when the page is drawn. One history entry per
 * change of address; a press on the page that is already at this address adds none.
 */
export function startTabHistory(tabId) {
  try {
    const path = `/v1/profile?tab=${encodeURIComponent(tabId)}`;
    if (window.location.pathname + window.location.search + window.location.hash === path) return;
    history.pushState({ aimeatTab: tabId }, '', path);
  } catch (err) { swallowed('landing-page.helpers: startTabHistory', err); }
}

/**
 * The item a page remembers having open, kept in this browser tab so that a reload or a way back from
 * another page shows it again. A press on the page's menu item asks for the page's start, so what it
 * remembered is forgotten first. A page that keeps such a key names it here.
 */
const OPEN_ITEM_KEYS = {
  organisms: ['aimeat.ws.openId', 'aimeat.ws.openWs'],
};
export function forgetOpenItem(tabId) {
  // No storage (a private window): nothing was remembered.
  try { for (const key of OPEN_ITEM_KEYS[tabId] || []) sessionStorage.removeItem(key); } catch (err) { swallowed('landing-page.helpers: forgetOpenItem', err); }
}

export function fmtBytes(n) {
  if (n == null) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

export function fmtUsd(n) {
  const v = Number(n) || 0;
  return '$' + (v < 1 ? v.toFixed(4) : v.toFixed(2));
}
export function fmtCompact(n) {
  const v = Number(n) || 0;
  if (v < 1000) return String(Math.round(v));
  if (v < 1_000_000) return (v / 1000).toFixed(v < 10_000 ? 1 : 0) + 'k';
  return (v / 1_000_000).toFixed(1) + 'M';
}
