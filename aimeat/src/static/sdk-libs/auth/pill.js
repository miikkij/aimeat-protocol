/**
 * @file auth/pill.js
 * @description aimeat-auth login pill (SDK-libs migration Phase 3). mountPill() renders the
 *   login/logout pill (with the in-pill theme toggle, the H-2 permissions gear for external-app
 *   grants, and the compact button + popover that is the mobile-safe default everywhere)
 *   into a container, wires logout / manage-grant / theme / compact-popover, and re-renders on the
 *   'login'/'logout'/'session-updated' events. With a stored session and no live one it confirms it
 *   itself: the silent SSO bridge on an app origin, auth.login() elsewhere. The page's callbacks run
 *   from the 'login' event (on-login.js): opts.onSession once per session appearance, restores
 *   included, and opts.onLogin for a sign-in only. Extracted from
 *   mountLoginButton in auth-lib-part2.ts; receives `auth` so it never touches module state
 *   directly (reads via auth.getSession()).
 * @structure mountPill(auth, selector, opts) → render() + event wiring; a second mount into the same
 *   container replaces the first.
 * @usage import { mountPill } from './pill.js';  (auth.mountLoginButton delegates here)
 * @version-history
 *   v2.3.3 — 2026-12-29 — A mount with onLogin and no onSession on an app's page writes one console warning that
 *     names onSession (on-login.js warnLoginOnly; appdev pitfall handle-both-auth-paths). The pill, its callbacks
 *     and when they run are as before.
 *   v2.3.2 — 2026-12-20 — The compact account button's name starts with the initials it shows
 *     ("JM, Account"); it said only "Account".
 *   v2.3.1 — 2026-12-14 — A page load on an app origin asks whether the node answers once, not twice:
 *     the settle after the bridge reads the probe the restore started.
 *   v2.3.0 — 2026-12-12 — An updated app that asks for a new permission: the signed-out button says
 *     that (`consentBtn`, "Allow new permission") instead of "Sign In", because the person is signed
 *     in on the node and the click opens the grant page. Redrawn on the auth lib's 'consent-needed'.
 *   v2.2.0 — 2026-11-30 — The pill measures its ink against its paper after each draw and when the
 *     page's light, palette or theme changes (ink.js guardInk, watchInk): a light-only page in dark
 *     mode drew the pill and its AI panel in pale words on cream.
 *   v2.1.1 — 2026-11-28 — The pill's own restore calls auth._restore() rather than login(): a mount
 *     soon after a click (a page drawn by an SPA navigation) printed login()'s warning for a Sign In
 *     button that calls login(), on pages where no such button exists (usability review 2026-11-28).
 *   v2.1.0 — 2026-11-10 — On an app origin, a page load that restores no session asks whether the
 *     node answered at all before it signs the person out. With no answer the stored session stays,
 *     no 'logout' is emitted and the app hears 'offline' with the last identity (last-identity.js);
 *     the restore runs again when the browser reports a network.
 *   v2.0.0 — 2026-11-07 — The pill shows the person's AI (wish-resurssipalkki-teko-lybudjetti-
 *     tallennus-ja-nelj-ovea, design C): the light before the name is green when their own AI is
 *     connected, the bolt after it is yellow, red or grey for the AI power here, an app's needs show
 *     beside it, and a hover or a press opens the detail (ai-state.js). "logged in" is no longer
 *     written, light/dark is one button, the look picker wears a palette icon, and sign-out is a door
 *     icon. The compact button carries the light and the bolt.
 *   v1.8.0 — 2026-11-04 — opts.nameHref makes the name a link: the node's own pages pass the Home
 *     settings address (Jouni, 2026-11-04). An app passes nothing, and its name stays plain text.
 *   v1.7.3 — 2026-11-01 — The signed-in pill carries a title ("kirjautuneena"), so its green dot is
 *     explained under the pointer where a page hides the label (Jouni's review of v33).
 *   v1.7.2 — 2026-10-31 — On a page that names fewer than two languages the labels choose among the
 *     pill's own (en, fi, es) rather than English alone, so the place's language reaches them.
 *   v1.7.1 — 2026-10-01 — Languages passed as opts.locales mark <html lang> at mount, as the
 *     aimeat-locales meta does at load (aimeatRestoreLang).
 *   v1.7.0 — 2026-09-24 — The pill re-draws on 'aimeat-look-change': on the node's own pages the picker
 *     and the light/dark switch follow the theme the page wears (Themes & Styles).
 *   v1.6.0 — 2026-09-13 — onSession(session, { restored }), the developer's decision: called whenever a
 *     session appears while the pill is mounted, the restore on page load (restored: true) and a
 *     sign-in through its button or any other road (false), and for a session already live at mount
 *     (true). onLogin keeps its contract, a sign-in only, now also on an app origin where it never
 *     ran: firing it on a restore would loop three live apps that reload from it. Once per
 *     appearance, again after a sign-out. Sign In hands signIn() the pill's options without either
 *     callback, because signIn() calls the ones it is given. A second mount into the same container
 *     (the portal mounts again on every language change) takes the first one's event listeners
 *     down, so one sign-in cannot reach two copies of the callback.
 *   v1.5.0 — 2026-09-13 — Four appdev pitfalls. Compact is the default wherever the pill is mounted,
 *     not only on an app origin (`compact: false` keeps the full row). A signed-out pill gets a
 *     compact form too: its controls fold behind a settings button and Sign In stays in the row.
 *     Sign In calls auth.signIn(), the public interactive sign-in an app's own button can call.
 *     And off an app origin a stored session with no live one is confirmed through auth.login(),
 *     so the pill stops drawing "logged in" for a session no call has. onLogin is still not called
 *     on a restore; that stays open for the developer.
 *   v1.4.0 — 2026-08-29 — The gold is gone. The pill is an ink-framed row that reads the page's own
 *     tokens (--text, --bg, --accent, --sun, --success, with fallbacks for a page that defines none),
 *     so it is ink on paper in the shell, light on a dark page, and follows every palette. All of it
 *     is class-styled from theme.js (ensureAuthPillStyles); the markup carries no inline styles.
 *   v1.3.0 — 2026-08-13 — The pill speaks the reader's language on its own. It draws the language
 *     switch, so it always knows which language was chosen, yet its own labels fell back to English
 *     literals unless the host passed opts.i18n — which only the SPA did, so a Spanish CADENCE
 *     showed an English "Logout". Labels now come from pill-strings.js under whatever the caller
 *     passes, and the pill re-renders on 'aimeat-lang-change' so they follow its own switch.
 *   v1.2.0 — 2026-08-07 — The host's onLogout fires from the auth lib's 'logout' event (after the
 *     session is gone) instead of synchronously after the un-awaited logout() — the race that left
 *     hosts rendering a signed-in header next to a "Sign In" button.
 *   v1.1.0 — 2026-07-25 — The in-pill controls become the platform control cluster (segmented
 *     language switch + segmented ☀|☾ mode switch + palette swatch picker, styled by cluster.js),
 *     with outside-click/Escape closers for the cluster popovers.
 *   v1.0.0 — 2026-07-19 — Extracted from src/routes/libs/auth-lib-part2.ts (SDK-libs migration Phase 3).
 */
import { isAppOrigin, restoreSessionFromAppOrigin } from './session.js';
import { escHtml, modeSwitchHtml, wireModeSwitch, wireAutoMode, aimeatAutoChosen, aimeatFixedLight, ensureAuthPillStyles, pillInitials } from './theme.js';
import { readAiState, forgetAiState, aiStatusHtml, aiCompactHtml, aiDotClass, wireAiState, ensureAiStateStyles } from './ai-state.js';
import { readLocales, langSwitchHtml, wireLangSwitch, aimeatReadLang, aimeatRestoreLang } from './locale.js';
import { pillStrings } from './pill-strings.js';
import { MODAL_LANGS } from './i18n.js';
import { paletteControlHtml, wirePaletteControl } from './palette.js';
import { ensureClusterStyles, clampPopover } from './cluster.js';
import { guardInk, watchInk } from './ink.js';
import { load, remove } from './crypto.js';
import { emit } from './events.js';
import { loginWatcher, warnLoginOnly } from './on-login.js';
import { appRef } from '../_core/app-ref.js';
import { settleNoSession, nodeUnreachable } from './last-identity.js';

// The signed-out compact trigger: three sliders, the usual mark for "adjust how this looks". Inline
// SVG in currentColor, so it follows the pill's ink in every theme and palette.
var SETTINGS_ICON = '<svg class="cico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" '
  + 'stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M2 4h12M2 8h12M2 12h12"/>'
  + '<path d="M5 2.5v3M11 6.5v3M7 10.5v3"/></svg>';

// Sign out: a door with an arrow leaving it, the mark people know for "log out" (it was the word
// LOG OUT, Jouni 2026-11-07). The button carries the words as its label and title.
var LOGOUT_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>';

/** The look picker's "Automatic: follows your device" row, now that light/dark is one button. */
function autoRowHtml(i) {
  if (aimeatFixedLight()) return '';
  var w = i.autoMode || 'Automatic: follows your device';
  return '<button type="button" class="aimeat-pop-wide" data-mode-auto aria-pressed="' + aimeatAutoChosen() + '">' + escHtml(w) + '</button>';
}

export function mountPill(auth, selector, opts = {}) {
  // Resolve the mount container. Tolerate three call shapes so a common misuse doesn't crash:
  //   mountLoginButton('#bar', opts) · mountLoginButton(el, opts) · mountLoginButton({ onLogin })
  let container;
  if (selector && typeof selector === 'object' && selector.nodeType === 1) {
    container = selector;                     // a DOM element
  } else if (selector && typeof selector === 'object') {
    opts = selector;                          // the object IS the options — options-first call
    container = document.getElementById('aimeat-auth-bar');
    if (!container) { container = document.createElement('div'); container.id = 'aimeat-auth-bar'; document.body.appendChild(container); }
  } else {
    container = document.querySelector(selector);
    if (!container) { console.error('AIMEAT: mountLoginButton container not found for selector:', selector, '— pass a CSS selector string, a DOM element, or an options object.'); return; }
  }

  // onLogin without onSession on an app's page: one console line naming the fix (on-login.js). Nothing else changes.
  warnLoginOnly(opts, !!appRef() || isAppOrigin());

  // Languages the APP says it has: opts.locales, else <meta name="aimeat-locales" content="en fi">.
  // Empty when the app declares none or only one, and then no language control renders at all.
  const locales = readLocales(opts);
  // An app that names its languages here rather than in the meta gets <html lang> marked now.
  if (locales.length) aimeatRestoreLang({ locales: locales });
  // The pill's own labels follow the reader's language. The caller's strings always win, so the SPA
  // (which passes the node's full dictionary) is unaffected; an app that passes nothing stops
  // getting an English "Logout" under a Spanish page. Recomputed per render, because the pill's own
  // switch can change the language while the page is open. A page that names fewer than two
  // languages leaves the choice to the languages the pill itself speaks, so the place's own language
  // reaches it (it was ['en'], which could only ever answer English; crew33 check, 2026-10-31).
  const labelLangs = locales.length ? locales : MODAL_LANGS;
  let i = Object.assign({}, pillStrings(aimeatReadLang(labelLangs)), opts.i18n);
  // Compact pill (≤600px: one small button, the rest in a popover) is the mobile-safe DEFAULT at
  // every address. It was the default on an app origin only, so the same app opened on the node's
  // own /v1/apps/ path, or on a node without app origins, got the full row on a phone and pushed the
  // page sideways (appdev pitfall auth-pill-compact-not-default-off-app-origin). Above 600px the
  // compact markup looks exactly like the full row. `compact: false` keeps the full row everywhere.
  const useCompact = opts.compact !== undefined ? !!opts.compact : true;

  // The compact trigger toggles its popover, signed in or out. The outside-click / Escape closers
  // are registered ONCE per mount (below, after render()), not here, so re-renders don't stack them.
  function wireCompactTrigger() {
    var compactBtn = document.getElementById('aimeat-auth-compact');
    if (compactBtn) compactBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      var w = container.querySelector('.aimeat-auth-wrap');
      if (!w) return;
      var open = w.classList.toggle('aimeat-open');
      compactBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      // Keep the opened panel on the screen when the pill does not sit at the right edge.
      var pop = /** @type {HTMLElement|null} */ (w.querySelector(':scope > .aimeat-ctl, :scope > .aimeat-auth-pill'));
      if (open && pop) clampPopover(pop);
    });
  }

  // The AI state arrives after a fetch. By then the page may have taken the pill's container out
  // (an app re-rendering its header, a test tearing down), and render() on a detached container
  // finds none of its own buttons in the document.
  function redrawIfMounted() {
    if (container.isConnected) render();
  }

  function render() {
    i = Object.assign({}, pillStrings(aimeatReadLang(labelLangs)), opts.i18n);
    // Prefer the live session (carries the H-2 _app/_own grant metadata) over the persisted copy.
    const stored = auth.getSession() || load('session');
    if (stored) {
      // The pill is class-styled (ensureAuthPillStyles) and reads the page's own tokens, so it is
      // ink on paper here, light on a dark page, and whatever a palette says elsewhere.
      // The light before the name is the person's own AI (green: connected), the bolt after it the
      // AI power here (ai-state.js); the name says who is signed in, so "logged in" is no longer
      // written beside it (Jouni, 2026-11-07). The state is read once and kept; render() runs again
      // when it arrives.
      var live = auth.getSession();
      var ai = live ? readAiState(live, redrawIfMounted) : null;
      var nameText = escHtml(stored.displayName || stored.ghii || stored.owner);
      var pillHtml = '<div class="aimeat-auth-pill">'
        + aiStatusHtml(ai, i, 'led')
        + (opts.nameHref
          ? '<a class="aimeat-auth-ghii" href="' + escHtml(opts.nameHref) + '" title="' + escHtml(i.homeSettings || 'Home settings') + '">' + nameText + '</a>'
          : '<span class="aimeat-auth-ghii">' + nameText + '</span>')
        + (stored.federated ? '<span class="aimeat-auth-fed">\u{1F310} ' + escHtml(i.federated || 'Federated') + '</span>' : '')
        + aiStatusHtml(ai, i, 'bolt')
        // Permissions gear — only for an EXTERNAL app (a grant the user gave, not their own app).
        + ((stored._appOrigin && stored._app && !stored._own)
          ? '<button id="aimeat-grant-gear" class="aimeat-auth-gear" title="' + escHtml(i.manageAccess || 'Manage permissions') + '" '
            + 'aria-label="' + escHtml(i.manageAccess || 'Manage permissions') + '">⚙️</button>'
          : '')
        // The control cluster — language, light/dark mode, palette — inside the pill so every
        // embedding app inherits the SAME three controls for free.
        + '<span class="aimeat-ctl">' + langSwitchHtml(i, locales) + modeSwitchHtml(i) + paletteControlHtml(i, autoRowHtml(i)) + '</span>'
        + '<button type="button" id="aimeat-logout-btn" class="aimeat-icon-btn aimeat-auth-logout" '
        + 'aria-label="' + escHtml(i.logoutBtn || 'Log out') + '" title="' + escHtml(i.logoutBtn || 'Log out') + '">' + LOGOUT_ICON + '</button>'
        + '</div>';
      ensureAuthPillStyles();
      ensureAiStateStyles();
      // Compact mode (default ON on app origins): wrap the full pill behind a small "account" button.
      if (useCompact) {
        var ini = pillInitials(stored.displayName || stored.ghii || stored.owner);
        container.innerHTML = '<div class="aimeat-auth-wrap">'
          // The name starts with the initials the button shows, so a voice-control user who says what
          // they see reaches it (label-content-name-mismatch); then what it opens.
          + '<button class="aimeat-auth-compact" id="aimeat-auth-compact" aria-haspopup="true" aria-expanded="false" '
          + 'aria-label="' + escHtml(ini ? ini + ', ' + (i.account || 'Account') : (i.account || 'Account')) + '">'
          + '<span class="cdot' + aiDotClass(ai) + '" aria-hidden="true"></span><span class="cini">' + escHtml(ini) + '</span>'
          + aiCompactHtml(ai)
          + '<span class="ccar" aria-hidden="true">▾</span></button>'
          + pillHtml + '</div>';
      } else {
        container.innerHTML = pillHtml;
      }
      // Just ask for the logout — the render + opts.onLogout notification hang off the auth lib's
      // 'logout' event (wired once, below), which fires AFTER the session state is actually gone.
      document.getElementById('aimeat-logout-btn').addEventListener('click', () => { auth.logout(); });
      var gearBtn = document.getElementById('aimeat-grant-gear');
      if (gearBtn) gearBtn.addEventListener('click', () => {
        // A revoke routes through auth.logout() → the 'logout' event handles render + onLogout.
        auth.manageGrant().then(() => { render(); }).catch(() => {});
      });
      wireAiState(container);
      wireCompactTrigger();
    } else {
      ensureAuthPillStyles();
      // Keep the whole cluster (language + mode + palette) reachable even when signed out.
      var clusterHtml = '<span class="aimeat-ctl">' + langSwitchHtml(i, locales) + modeSwitchHtml(i) + paletteControlHtml(i, autoRowHtml(i)) + '</span>';
      container.innerHTML = ''
        + '<span class="aimeat-auth-out">'
        // Compact: on a phone the cluster folds behind one settings button and Sign In stays in the
        // row. Signed out had no compact form at all, so a first-time visitor on a phone got the full
        // row of controls (appdev pitfall login-pill-is-295px-and-will-not-shrink). The wrap and the
        // trigger reuse the signed-in popover's classes, so one set of closers serves both.
        + (useCompact
          ? '<span class="aimeat-auth-wrap">'
            + '<button class="aimeat-auth-compact" id="aimeat-auth-compact" aria-haspopup="true" aria-expanded="false" '
            + 'aria-label="' + escHtml(i.pageSettings || 'Settings') + '" title="' + escHtml(i.pageSettings || 'Settings') + '">'
            + SETTINGS_ICON + '<span class="ccar" aria-hidden="true">▾</span></button>'
            + clusterHtml + '</span>'
          : clusterHtml)
        + '<button id="aimeat-login-btn" class="aimeat-sign-btn">'
        // An updated app that asks for a new permission: the person is signed in on the node, so the
        // button says what the click does (it opens the grant page), not "Sign In".
        + ((typeof auth.pendingConsent === 'function' && auth.pendingConsent() && i.consentBtn)
          || opts.buttonText || i.signInBtn || '❤️ Sign In') + '</button>'
        + '</span>';
      document.getElementById('aimeat-login-btn').addEventListener('click', () => {
        // The one public interactive sign-in (session.js auth.signIn), so the pill and an app's own
        // button take the same road: on an app origin this click is the user gesture that opens the
        // consent popup; elsewhere it opens the sign-in modal with the pill's options. Without
        // onLogin and onSession: signIn() calls the callbacks it is given, and the pill already
        // reports this sign-in from the 'login' event below, so passing them on would call twice.
        var signInOpts = {};
        for (var k in opts) if (k !== 'onLogin' && k !== 'onSession') signInOpts[k] = opts[k];
        auth.signIn(signInOpts).then((s) => { if (s) render(); }).catch(() => {});
      });
      wireCompactTrigger();
    }
    wireModeSwitch(container, i); // the cluster is present in both signed-in and signed-out markup
    wireAutoMode(container);
    wireLangSwitch(container, i, locales);
    wirePaletteControl(container, clampPopover);
    // Words that read on the page's paper, also where the page broke the ink and paper pair (ink.js).
    guardInk(inkRoot(), container);
  }
  /** The element the pill's ink and paper are defined on: the pill signed in, the row signed out. */
  function inkRoot() { return container.querySelector('.aimeat-auth-pill, .aimeat-auth-out'); }
  // A second mount into the same container replaces the first. The portal mounts again on every
  // language change; with the earlier mount still listening, one sign-in would reach the page's
  // onLogin once per mount.
  const holder = /** @type {any} */ (container);
  if (typeof holder.__aimeatPillUnmount === 'function') holder.__aimeatPillUnmount();

  ensureClusterStyles();
  render();
  // The pill's own switch fires this, and so does an app that sets the language itself. Re-render so
  // the pill's labels follow the language it just changed rather than staying in the old one.
  window.addEventListener('aimeat-lang-change', render);
  // The node's own pages change their look on a route or a choice (Themes & Styles): the picker's
  // themes and styles, and whether light/dark stands down, follow it.
  window.addEventListener('aimeat-look-change', render);
  // A change of light, palette or theme measures the ink again (ink.js watchInk).
  const stopInk = watchInk(inkRoot, container);
  // Close any open cluster popover (palette / language list) and the AI popup (ai-state.js) on an
  // outside click or Escape.
  document.addEventListener('click', (ev) => {
    container.querySelectorAll('.aimeat-pop-wrap.aimeat-open, .aimeat-ai.aimeat-open').forEach((w) => {
      if (!w.contains(/** @type {Node} */ (ev.target))) {
        w.classList.remove('aimeat-open');
        var b = w.querySelector('.aimeat-pop-btn, .aimeat-ai-bolt');
        if (b) b.setAttribute('aria-expanded', 'false');
      }
    });
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    container.querySelectorAll('.aimeat-pop-wrap.aimeat-open, .aimeat-ai.aimeat-open').forEach((w) => {
      w.classList.remove('aimeat-open');
      var b = w.querySelector('.aimeat-pop-btn, .aimeat-ai-bolt');
      if (b) b.setAttribute('aria-expanded', 'false');
    });
  });
  // Close the compact popover on an outside click or Escape (registered ONCE per mount).
  if (useCompact) {
    var closeCompact = () => {
      var w = container.querySelector('.aimeat-auth-wrap.aimeat-open');
      if (!w) return;
      w.classList.remove('aimeat-open');
      var cb = w.querySelector('.aimeat-auth-compact');
      if (cb) cb.setAttribute('aria-expanded', 'false');
    };
    document.addEventListener('click', (ev) => {
      var w = container.querySelector('.aimeat-auth-wrap.aimeat-open');
      if (w && !w.contains(ev.target)) closeCompact();
    });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeCompact(); });
  }
  // The 'login' event is where the pill hears a session arrive by any road: its own restore below,
  // a sign-in through its button, an app's own signIn(), the silent SSO bridge. It re-renders, and
  // it is where the page's callbacks run (on-login.js): opts.onSession(session, { restored }) once for
  // every session that becomes available, a restore on page load included, and opts.onLogin(session)
  // only for a sign-in, as it always was. Not twice for the same person, again after a sign-out.
  const watcher = loginWatcher({ onLogin: opts.onLogin, onSession: opts.onSession }, auth.getSession());
  const onLoginEvent = (session, meta) => { render(); watcher.login(session, meta); };
  // Logout is the ONE place that also notifies the host: the event fires after the session is
  // already cleared, so every subscriber that then reads getSession()/hasSession sees the truth.
  // Calling opts.onLogout from the button handler instead raced the async logout() and left hosts
  // (the SPA header's bell + "Me" menu) rendering a signed-in state next to a "Sign In" button.
  // Routing it through the event also covers the paths the button never touches: a grant revoke
  // via manageGrant(), and the stale-cache drop below.
  const onLogoutEvent = () => { watcher.logout(); forgetAiState(); render(); if (opts.onLogout) opts.onLogout(); };
  auth.on('login', onLoginEvent);
  auth.on('logout', onLogoutEvent);
  auth.on('session-updated', render); // live display-name (etc.) edits
  auth.on('consent-needed', redrawIfMounted); // the button says the app asks for a new permission
  holder.__aimeatPillUnmount = () => {
    if (typeof auth.off === 'function') {
      auth.off('login', onLoginEvent);
      auth.off('logout', onLogoutEvent);
      auth.off('session-updated', render);
      auth.off('consent-needed', redrawIfMounted);
    }
    window.removeEventListener('aimeat-lang-change', render);
    window.removeEventListener('aimeat-look-change', render);
    stopInk();
  };
  // Silent SSO: on an app origin with no session yet, attempt the silent bridge ourselves. Always
  // re-confirm via the bridge on load (the cached session is only a UI cache); drop a stale cache.
  if (isAppOrigin() && !auth.getSession()) {
    // No session from the bridge means "signed out" only when the node answered. With no answer the
    // person keeps their stored session and the app hears 'offline' (last-identity.js); the node's
    // own answer is asked beside the bridge, because the bridge waits eight seconds for one.
    const tryRestore = () => {
      if (navigator.onLine === false) { settleNoSession(tryRestore, true); return; }
      let settled = false;
      // One probe per restore: the settle below reads its answer rather than asking the node again.
      const probe = nodeUnreachable();
      probe.then((down) => { if (down && !settled && !auth.getSession()) { settled = true; settleNoSession(tryRestore, true); } });
      restoreSessionFromAppOrigin(false).then((s) => {
        if (s || settled) return;
        settled = true;
        settleNoSession(tryRestore, probe);
      }).catch(() => {});
    };
    tryRestore();
  } else if (!auth.getSession() && load('session')) {
    // Anywhere else the stored blob is the same UI cache, and it used to be the only thing the pill
    // looked at: it drew "logged in" while getSession() stayed null and every call in the app had no
    // session (appdev pitfall pill-alone-does-not-sign-the-app-in). Confirm it the way the app-origin
    // branch does. auth.login() shares one restore with a page that calls it too; a restore that
    // lands comes back through the 'login' event above, which re-renders and calls onLogin with
    // restored: true, and one that finds nothing draws the truth.
    // The restore itself (auth._restore), not login(): this is a page load, never a Sign In button,
    // so login()'s "called from a click" console line has nothing to say here, even when the person
    // clicked a moment before and the browser still counts the click as active.
    (typeof auth._restore === 'function' ? auth._restore() : auth.login()).catch(() => null).then((s) => {
      if (s) return;
      if (load('session')) { remove('session'); emit('logout'); }
      else render();
    });
  }
}
