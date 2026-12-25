/**
 * @file auth/index.js
 * @description Entry for the aimeat-auth library (SDK-libs migration Phase 3). Assembles the auth
 *   surface from its modules (crypto/config/events/i18n/theme/session/pill/modal/signup), wires boot
 *   (first-time OIDC signup prompt on load; token refresh on tab focus/visibility), and exposes
 *   window.AIMEAT.auth + AIMEAT.version. esbuild bundles this + all imports into the classic IIFE
 *   served, unchanged, at /v1/libs/aimeat-auth.js. Replaces the ~2200-line JS-in-a-string monolith
 *   (auth-lib.ts + auth-lib-part1/2/3.ts).
 * @structure imports auth + refreshOnFocus (session) + maybeShowGoogleSignup (signup) + attach; boot
 *   listeners; attach('auth', auth) + version.
 * @usage <script src="/v1/libs/aimeat-auth.js"></script>  const s = await AIMEAT.auth.login();
 * @version-history
 *   v1.16.0 — 2026-12-25 — A sign-in from the person's home node that this browser did not start, and an
 *     emailed sign-in link, wait for a press that names the account (security review portion 55).
 *   v1.15.0 — 2026-12-24 — On a phone the account button, Sign in and their panel's controls are at
 *     least 44px (theme.js); the bundle version moves.
 *   v1.14.0 — 2026-12-22 — A press on Sign In in an app never ends with nothing on the screen
 *     (sign-in-notice.js); the bundle version moves.
 *   v1.13.0 — 2026-12-21 — On a node that refuses sign-in from an app's address, the password,
 *     registration and passkey calls refuse on an app's page and showLoginModal() opens signIn()
 *     (auth/app-sign-in.js, guarded in auth.js).
 *   v1.12.2 — 2026-12-14 — The bundle version moves: the check whether the node answers is one HEAD
 *     request per page load (last-identity.js, pill.js), so an app page reaches network idle.
 *   v1.12.1 — 2026-12-13 — The bundle version moves: a checked emailed link closed unposted comes back
 *     to the next sign-in dialog (modal-link-confirm.js heldLoginLink).
 *   v1.12.0 — 2026-12-13 — A federated sign-in in which the password stays at home (decision
 *     2026-12-13, P5): `?auth_step=federated_start` opens the home node's confirm step
 *     (modal-federated.js), and `?auth_step=federated_signin` with the attestation in the fragment
 *     posts it to POST /v1/ghii/login/federated and adopts the visitor session it answers.
 *   v1.11.0 — 2026-12-01 — `?auth_step=login_link` with the checked link in the fragment opens the
 *     dialog on the press that spends it (modal-link-confirm.js). The surface apps see stays the same.
 *   v1.10.2 — 2026-11-28 — The owed sign-in details step restores the session with auth._restore(), so
 *     a page load never prints login()'s click warning. The surface apps see stays the same.
 *   2026-11-28 — Comments only: setLang, setPalette and getPalettes say what they do.
 *   v1.10.1 — 2026-11-14 — auth, refreshOnFocus and authApi come from auth.js, which registers the
 *     sign-in dialog and the pill for session.js (two import cycles end). The surface apps see, and
 *     the bundle version, stay the same.
 *   v1.10.0 — 2026-11-08 — `?auth_step=key_credentials` opens the sign-in dialog on a code key's new
 *     sign-in details (secaudit2026nov08 round 14); the bundle version moves.
 *   v1.9.0 — 2026-11-05 — AIMEAT.auth.displayPrefs(): the signed-in person's own region and clock,
 *     read from their profile (display-prefs.js), which the served libraries' dates and numbers now
 *     follow; the bundle version moves. Codebase analysis 2026-11-03, decision 10b of 2026-11-05.
 *   v1.8.0 — 2026-11-02 — `?auth_step=two_step_setup#two_step=<token>` opens the sign-in dialog on the
 *     two-step enrolment step (required two-step sign-in); the bundle version moves.
 *   v1.7.0 — 2026-10-09 — `?auth_step=second_factor` opens the sign-in dialog on its code view: an
 *     emailed link on an account with two-step sign-in (secaudit 2026-10-09, S1); the bundle version moves.
 *   v1.6.1 — 2026-10-01 — <html lang> names the stored language at load (aimeatRestoreLang), beside
 *     the mode and palette restores; the bundle version moves.
 *   v1.6.0 — 2026-09-29 — A refused sign-in (?auth_error=) opens the sign-in dialog with the reason
 *     (auth-error.js); the bundle version moves.
 *   v1.5.1 — 2026-09-25 — The bundle version moves: an app in the node's isolated frame signs in
 *     through the page around the frame (app-frame.js, app-origin.js v1.2.0).
 *   v1.5.0 — 2026-09-24 — AIMEAT.auth.getPalettes() answers the styles of the theme the page wears on
 *     AIMEAT's own pages (palette.js paletteRegistry, Themes & Styles), and PALETTES everywhere else.
 *   v1.4.0 — 2026-09-06 — The page says whether it keeps its own light, and the register no longer
 *     answers for it. v1.3.0 disabled the control on any body naming a `genre-…` register, which
 *     was right for the twenty-one that hardcode their palette and wrong for genre-living, whose
 *     every colour is a token — and wrong for every app forked from it, where the switch went dead
 *     and the operating system decided. The signal is `<meta name="aimeat-light" content="fixed">`
 *     now, declared in the body and inherited by a fork; absent or `follows` means the switch
 *     works. Same rendering, same wording (theme.js v1.5.0).
 *   v1.3.0 — 2026-09-05 — The light/dark control stands down on a page that keeps its own palette.
 *     A body declaring `<meta name="aimeat-register" content="genre-…">` gets the switch rendered
 *     disabled, saying "This register keeps its own light" in the pill's three languages, and it
 *     binds no handler at all — the stored preference and the operating system's setting are left
 *     as they are. Twenty-two genre bodies had a control that did nothing (theme.js v1.4.0,
 *     cluster.js v1.2.0, pill-strings.js v1.1.0).
 *   v1.2.0 — 2026-07-26 — An embedded app inherits the embedder's look: aimeatRestoreMode() joins
 *     aimeatRestorePalette() at parse time, so ?mode= / ?palette= in the frame URL win over an
 *     origin's own storage without overwriting it.
 *   v1.1.0 — 2026-07-25 — Palette surface: AIMEAT.auth.getPalette/setPalette/getPalettes + the
 *     stored palette applied at parse time (theme system v2).
 *   v1.0.0 — 2026-07-19 — Componentized rewrite of src/routes/libs/auth-lib*.ts (SDK-libs migration Phase 3).
 */
import { auth, refreshOnFocus, authApi } from './auth.js';
import { maybeShowGoogleSignup } from './signup.js';
import { readAuthError, readAuthStep, readTwoStepToken, readLoginLinkFragment, readFederatedStart, readFederatedFragment } from './auth-error.js';
import { api } from './http.js';
import { FED_PENDING_KEY, keepPendingFederatedStart, takePendingFederatedStart } from './modal-federated.js';
import { finishFederatedReturn } from './modal-federated-return.js';
import { showLoginModal } from './modal.js';
import { currentModalLang, loadModalI18n } from './i18n.js';
import { attach } from '../_core/namespace.js';
import { readLocales, aimeatReadLang, aimeatApplyLang, aimeatRestoreLang } from './locale.js';
import { paletteRegistry, aimeatReadPalette, aimeatApplyPalette, aimeatRestorePalette } from './palette.js';
import { aimeatRestoreMode } from './theme.js';
import { makeDisplayPrefs } from './display-prefs.js';
import { on } from './events.js';

// ── Boot: first-time OIDC signup prompt (after the callback bounced back with ?aimeat_signup=1) ──
if (typeof document !== 'undefined' && document.addEventListener) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', maybeShowGoogleSignup);
  else maybeShowGoogleSignup();
}

// ── Boot: a refused sign-in (?auth_error=<CODE> from the emailed link or an OAuth/SAML callback)
//    opens the sign-in dialog with the reason, where the next step is. ──
function maybeShowAuthError() {
  var code = readAuthError();
  if (code) showLoginModal({ authError: code }, function () {});
  // An emailed sign-in link on an account with two-step sign-in (?auth_step=second_factor): the
  // dialog opens on its code view. The dictionary is loaded first, because the dialog does not
  // redraw in a new language while a step is open (modal.js busyOrAway).
  var step = readAuthStep();
  if (step === 'second_factor') {
    loadModalI18n(currentModalLang()).then(function (i18n) {
      showLoginModal({ i18n: i18n || {}, secondFactorLink: true }, function () {});
    });
  }
  // The operator requires two-step sign-in and the link's account has no app yet: the enrolment step.
  var setupToken = step === 'two_step_setup' ? readTwoStepToken() : null;
  if (setupToken) {
    loadModalI18n(currentModalLang()).then(function (i18n) {
      showLoginModal({ i18n: i18n || {}, twoStepSetup: setupToken }, function () {});
    });
  }
  // A code key's first sign-in by an emailed link or a provider: signed in, and the new sign-in
  // details wait for this browser's session, once (POST /v1/ghii/key-credentials).
  if (step === 'key_credentials') showOwedKeyCredentials();
  // An emailed sign-in link the node checked and did not spend: the dialog asks for the press that
  // spends it, because a mail scanner fetches the link too (modal-link-confirm.js).
  var checkedLink = step === 'login_link' ? readLoginLinkFragment() : null;
  if (checkedLink) {
    // Restored first, so the step can say when this browser is signed in as somebody else.
    Promise.all([loadModalI18n(currentModalLang()), restoredOrNone()]).then(function (got) {
      showLoginModal({ i18n: got[0] || {}, loginLink: checkedLink }, function () {});
    });
  }
  // Another node asks this one, the person's home, to vouch for them (modal-federated.js): the
  // session is restored first, so a signed-in person sees the question at once.
  var fedStart = step === 'federated_start' ? readFederatedStart() : null;
  if (fedStart) {
    Promise.all([loadModalI18n(currentModalLang()), auth._restore()]).then(function (got) {
      var signedIn = /** @type {any} */ (got[1]);
      // Not signed in here yet: the sign-in may lead to another page, where the step resumes.
      if (!signedIn || !signedIn.jwt) keepPendingFederatedStart(fedStart);
      showLoginModal({ i18n: got[0] || {}, federatedStart: fedStart }, function () {});
    });
  } else {
    resumeFederatedStart();
  }
  // Back on the node the person signs in on, with the attestation their home node signed for it.
  var fedBack = step === 'federated_signin' ? readFederatedFragment() : null;
  if (fedBack) finishFederatedSignIn(fedBack);
}

/** A request another node made before the person signed in here: the step opens once they are. */
function resumeFederatedStart() {
  var raw;
  try { raw = sessionStorage.getItem(FED_PENDING_KEY); } catch { return; }
  if (!raw) return;
  Promise.all([loadModalI18n(currentModalLang()), auth._restore()]).then(function (got) {
    var signedIn = /** @type {any} */ (got[1]);
    if (!signedIn || !signedIn.jwt) return;
    var req = takePendingFederatedStart();
    if (req) showLoginModal({ i18n: got[0] || {}, federatedStart: req }, function () {});
  });
}

/** The restored session, or null: a restore that fails must not keep the press from being asked. */
function restoredOrNone() {
  return auth._restore().catch(function (e) {
    console.warn('[aimeat-auth] The session could not be restored before the sign-in step:', e && e.message);
    return null;
  });
}

/**
 * Hand the home node's attestation to this node and adopt the visitor session it answers: at once for
 * a sign-in this browser started, after a press that names the account for any other
 * (modal-federated-return.js).
 */
function finishFederatedSignIn(fed) {
  function post(body) {
    return api('/v1/ghii/login/federated', { method: 'POST', credentials: 'include', body: JSON.stringify(body) });
  }
  function done(data) {
    auth.adoptLoginAnswer(data);
    location.replace(fed.back || '/');
  }
  finishFederatedReturn(fed, {
    post: post,
    done: done,
    // The session is restored first, so the step can say who this browser is signed in as now.
    ask: function () {
      Promise.all([loadModalI18n(currentModalLang()), restoredOrNone()]).then(function (got) {
        showLoginModal({ i18n: got[0] || {}, federatedReturn: fed, postFederated: post, onFederated: done }, function () {});
      });
    },
    fail: function (e) {
      loadModalI18n(currentModalLang()).then(function (i18n) {
        showLoginModal({ i18n: i18n || {}, authError: (e && e.code) || 'UNKNOWN' }, function () {});
      });
    },
  });
}

function showOwedKeyCredentials() {
  // The restore itself, not login(): this runs on load, and login()'s click warning is for a button.
  Promise.all([loadModalI18n(currentModalLang()), auth._restore()]).then(function (got) {
    var session = /** @type {any} */ (got[1]);
    if (!session || !session.jwt) return null;
    return authApi('/v1/ghii/key-credentials', session.jwt, { method: 'POST', body: '{}' }).then(function (r) {
      showLoginModal({ i18n: got[0] || {}, keyCredentials: {
        credentials: r.data.key_credentials, jwt: session.jwt, continueTo: r.data.continue_to || null,
      } }, function () {});
    });
  }).catch(function (e) {
    // Already shown once, or the wait lapsed: the person is signed in either way.
    console.warn('[aimeat-auth] The new sign-in details could not be shown:', e && e.message);
  });
}
if (typeof document !== 'undefined' && document.addEventListener) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', maybeShowAuthError);
  else maybeShowAuthError();
}

// ── Boot: refresh on focus / visibility (timers don't fire while asleep/frozen) ──
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshOnFocus();
  });
}
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('focus', refreshOnFocus);
}

// ── Expose globally ──
// Locale, resolved the ONE way this platform resolves it ('aimeat-lang': ?lang= -> localStorage
// -> cookie -> navigator). The pill renders the control; these let an app read and set the same
// value without re-implementing the lookup and drifting from it. They hang off `auth` (NOT the
// return of attach(), which is the whole window.AIMEAT namespace) so they land on AIMEAT.auth.
auth.getLang = function (locales) { return aimeatReadLang(readLocales({ locales: locales })); };
// Set the language for this browser, as the login button's own switch does: it is remembered and
// 'aimeat-lang-change' fires on window, which is the event to draw the screen again from.
auth.setLang = function (lang) { aimeatApplyLang(String(lang).toLowerCase()); };
// Palette (the designed look, orthogonal to light/dark — 'aimeat-palette' + <html data-palette>).
// The pill renders the picker; these let an app read/set/enumerate the same value.
auth.getPalette = function () { return aimeatReadPalette(); };
// Set the palette by its id, one of getPalettes().
auth.setPalette = function (id) { aimeatApplyPalette(String(id).toLowerCase()); };
// Every palette this node has, as { id, label, swatch }.
auth.getPalettes = function () { return paletteRegistry().map(function (p) { return { id: p.id, label: p.label, swatch: p.swatch }; }); };
// The signed-in person's own date-and-number format and clock, { region, timezone } (null = the
// browser's). Every served library's _core/format.js asks this; the profile read starts at the
// first call, and 'aimeat-prefs-change' on window says when it changed what is shown.
var displayPrefs = makeDisplayPrefs(function () { return auth.getSession(); });
auth.displayPrefs = displayPrefs.current;
on('logout', displayPrefs.forget);

// Apply the stored palette at parse time (before any UI mounts), so a published app follows the
// user's chosen look with zero app code — the same free ride the mode snippet gives light/dark.
if (typeof document !== 'undefined') { aimeatRestorePalette(); aimeatRestoreMode(); aimeatRestoreLang(); }
// The language comes from the aimeat-locales meta, which a script placed above it in <head> cannot
// see yet: mark it again once the document is parsed.
if (typeof document !== 'undefined' && document.readyState === 'loading' && document.addEventListener) {
  document.addEventListener('DOMContentLoaded', function () { aimeatRestoreLang(); });
}

const ns = attach('auth', auth);
ns.version = '2026-12-24-001';
