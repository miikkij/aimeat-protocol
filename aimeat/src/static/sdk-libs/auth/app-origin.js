/**
 * @file auth/app-origin.js
 * @description The app-origin half of aimeat-auth (H-2): when this SDK runs on an app origin rather
 *   than on the apex, the session cookie is not first-party there, so a session has to be fetched
 *   through a same-site bridge and, when the app needs scopes the person has not granted, through a
 *   visible consent popup. Pure functions over the config and the crypto helpers: no module state,
 *   which is why they could leave session.js unchanged.
 *
 *   PURE EXTRACTION from session.js on 2026-09-04, moved because that file passed the 800-line
 *   ceiling. Nothing here was rewritten; session.js re-exports the three public names, so every
 *   module that imports isAppOrigin, apexLogout or requestConsentPopup from './session.js' is
 *   untouched.
 *
 * @structure isAppOrigin · appScopeDrift · silentAppToken · endNodeSession · apexLogout · openNodeSignOut ·
 *   requestConsentPopup · reportUngrantableScopes
 * @usage import { isAppOrigin, silentAppToken } from './app-origin.js';
 * @version-history
 *   v1.7.0 — 2026-12-25 — The sign-out hands the bridge the app's token, which the node asks for before it ends
 *     the session, and says when the person has to confirm in the node's window (security review portion 55).
 *   v1.6.0 — 2026-12-22 — The silent sign-in and the sign-out share askBridge, which stops waiting when the
 *     browser refused the bridge frame. requestConsentPopup works without an app name and says why it gave
 *     no grant (`tell`), for the bar in sign-in-notice.js. An opaque page with no frame page asks no bridge.
 *   v1.5.0 — 2026-12-21 — requestConsentPopup passes `prompt` 'key' too: the window opens on the code key field.
 *   v1.4.0 — 2026-10-31 — requestConsentPopup sends the app's language as `lang`, which the authorize
 *     route carries to the consent page (v27 P1: an English store path got a Finnish sign-in mail).
 *   v1.3.0 — 2026-10-04 — requestConsentPopup takes `prompt` ('create'), sent as `prompt=create` to the
 *     authorize route and to the isolated frame's host page, so a new person starts on the
 *     create-account form.
 *   v1.2.0 — 2026-09-25 — The isolated frame (audit A7-1). An app the node serves into its isolated
 *     frame counts as isolated too (isAppOrigin is true there), and silentAppToken, apexLogout and
 *     requestConsentPopup ask the page around the frame (./app-frame.js) instead of a bridge iframe or
 *     a popup of their own, which an opaque origin cannot use. Every caller in session.js and pill.js
 *     is unchanged, so an app written for the app origin works in the frame as it is.
 *   v1.1.0 — 2026-09-13 — reportUngrantableScopes moved here from session.js, unchanged, when the
 *     onLogin decision took that file past the 800-line ceiling. It reads the bridge's answer and
 *     writes to the console, and nothing else, so it sits with the bridge it reports on.
 *   v1.0.0 — 2026-09-04 — Extracted verbatim from auth/session.js (lines 109-234).
 */
import { APEX_URL, appDeclaredScopes } from './config.js';
import { parseJwt, isExpired } from './crypto.js';
import { personOf } from './session-person.js';
import { revokeLate } from './sign-out-device.js';
import { emit } from './events.js';
import { b64url, pkce } from './pkce.js';
import { inIsolatedFrame, withoutFramePage, askFrameHost } from './app-frame.js';
import { readLang } from '../_core/lang.js';
import { appLang } from './i18n.js';

// ── App-origin seamless SSO (H-2) ──
// When this SDK runs on an APP ORIGIN (a *.apps.<domain> host, different from the node/apex), the
// host-only session cookie can't be read directly. The same-site silent bridge (a hidden iframe to
// the apex, where the cookie IS first-party) mints a SCOPED, revocable grant token and posts it back.
// An app in the node's ISOLATED FRAME (a node several people share with no app origin) is just as far
// from the session: its URL is the node's own, its origin is opaque, and the page around the frame
// gets the grant for it (./app-frame.js). It takes every app-origin road below.
export function isAppOrigin() {
  if (inIsolatedFrame()) return true;
  try { return location.origin !== new URL(APEX_URL).origin; } catch { return false; }
}

// Scopes the app DECLARES that this app-origin session's token does NOT carry — the self-heal signal.
export function appScopeDrift(session) {
  if (!session || !session._appOrigin || !session.jwt) return [];
  var have = (parseJwt(session.jwt) || {}).scopes || [];
  return appDeclaredScopes().split(' ').filter(function (s) { return s && have.indexOf(s) < 0; });
}

/**
 * Ask the node's bridge page in a hidden iframe, and resolve to the result it posts under `type`, or
 * null when it gave none. The bridge says it is there ('aimeat_app_bridge') before it asks the node. A
 * frame that has loaded and said nothing is one the browser refused (a CSP frame-ancestors that does
 * not cover this address, a content blocker), so the wait ends there, inside the time a browser still
 * lets a press open a window. A bridge that did say it is there gets the whole eight seconds.
 * @param {string} query  the bridge page's query string
 * @param {string} type  the message that carries the answer
 * @param {object} [told]  sent to the bridge, and to no other address, when it says it is there
 * @returns {Promise<any>}
 */
function askBridge(query, type, told) {
  return new Promise(function (resolve) {
    var apexOrigin;
    try { apexOrigin = new URL(APEX_URL).origin; } catch { resolve(null); return; }
    if (location.origin === apexOrigin) { resolve(null); return; }
    var settled = false, iframe = null, timer = null, refused = null, there = false;
    function finish(v) {
      if (settled) return; settled = true;
      window.removeEventListener('message', onMsg);
      if (timer) clearTimeout(timer);
      if (refused) clearTimeout(refused);
      if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe);
      resolve(v);
    }
    function onMsg(e) {
      if (e.origin !== apexOrigin) return;
      var d = e.data || {};
      if (d.type === 'aimeat_app_bridge') {
        there = true;
        if (told && iframe && iframe.contentWindow && e.source === iframe.contentWindow) iframe.contentWindow.postMessage(told, apexOrigin);
        return;
      }
      if (d.type !== type) return;
      finish(d.result || null);
    }
    window.addEventListener('message', onMsg);
    iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.onload = function () {
      refused = setTimeout(function () { if (!there) finish(null); }, 1000);
    };
    iframe.src = apexOrigin + '/app-silent.html?' + query;
    (document.body || document.documentElement).appendChild(iframe);
    timer = setTimeout(function () { finish(null); }, 8000);
  });
}

// The FULL result: the token on success, or { error:'consent_required', app, scope } so the caller can
// launch the visible consent popup. null only when the bridge produced nothing.
export function silentAppToken() {
  // The page around the isolated frame answers with the same shape the bridge does.
  if (inIsolatedFrame()) return askFrameHost('login', { scope: appDeclaredScopes() }, 8000);
  if (withoutFramePage()) return Promise.resolve({ ok: false, error: 'no_frame_page' });
  return askBridge('scope=' + encodeURIComponent(appDeclaredScopes()), 'aimeat_app_login');
}

/**
 * Say, in the console, why nobody can sign in to this app. The bridge names the app and the words
 * (routes/app-grants.ts); an older node sends neither, and then the sentence says less but still
 * says what to check.
 * @param {{ app?: string, unknown?: string }} r
 */
export function reportUngrantableScopes(r) {
  try {
    console.error('[aimeat-auth] Nobody can sign in to ' + (r.app || 'this app') + ': its <meta name="aimeat-scopes"> asks for '
      + (r.unknown ? r.unknown : 'a scope') + ', which this node cannot grant, and one such scope refuses the whole sign-in. '
      + 'Take the scopes from GET /v1/app-grants/scopes and publish the app again.');
  } catch { /* no console */ }
}

/**
 * End the shared apex session from an APP ORIGIN (frames the same-site apex bridge in ?mode=logout).
 * `jwt` is the token this app holds: the node ends the session only for an app the same person is signed
 * in to (app-silent.js). A token that has run out while the page was open is replaced first, by the
 * grant the node still gives this person. `error: 'confirm'` says the node wants the person's own press.
 * @param {string} [jwt]
 * @returns {Promise<{ ok: boolean, error?: string }|null>} null when nothing answered
 */
export async function endNodeSession(jwt) {
  if (inIsolatedFrame()) return askFrameHost('logout', {}, 8000);
  if (withoutFramePage()) return null;
  var token = jwt || '', fresh = '';
  if (token && isExpired(token)) {
    var again = await silentAppToken();
    fresh = (again && again.ok && again.access_token) || '';
    // Another person's session on the node is not this page's to end.
    if (fresh && personOf(fresh) === personOf(token)) token = fresh;
  }
  try {
    return await askBridge('mode=logout', 'aimeat_app_logout', { type: 'aimeat_app_logout_proof', token: token });
  } finally {
    if (fresh) void revokeLate(fresh, false);
  }
}

/** endNodeSession, as the yes or no this function has always answered. */
export function apexLogout(jwt) {
  return endNodeSession(jwt).then(function (r) { return !!(r && r.ok); });
}

/** Open the node's own sign-out page in a window, inside a press. */
export function openNodeSignOut() {
  window.open(new URL(APEX_URL).origin + '/app-silent.html?mode=logout&lang=' + encodeURIComponent(appLang()), 'aimeat_sign_out', 'width=560,height=520');
}

// ── App-grant consent popup (H-2, PKCE code flow; b64url/pkce live in ./pkce.js) ──
// `prompt` 'create' is the OIDC registration hint: the window opens on the create-account form, for a
// new person the app knows is new (signIn({ register: true })). 'key' opens it on the code key field
// (signIn({ key: true })): the holder types the key in the node's window, never in the app.
// With no `app` the node reads it from this page's own address (routes/app-grants.ts).
// `tell('blocked' | 'failed')` hears why a null came back when the person did not choose it.
export async function requestConsentPopup(app, scopeStr, manage, prompt, tell) {
  var hint = prompt === 'create' || prompt === 'key' ? prompt : '';
  // In the isolated frame the page around it opens the consent window and exchanges the code: a
  // window this frame opened could not hand the code back to an opaque origin. The page may take as
  // long as the person reads; it answers null when they close the window or say no.
  if (inIsolatedFrame()) {
    var given = await askFrameHost('consent', { scope: scopeStr || appDeclaredScopes(), manage: !!manage, prompt: hint, lang: appLang() }, 15 * 60 * 1000);
    if (!given || given.error !== 'failed') return given;
    if (tell) tell('failed');
    return null;
  }
  var apexOrigin;
  try { apexOrigin = new URL(APEX_URL).origin; } catch { return null; }
  var p = await pkce();
  var state = b64url(crypto.getRandomValues(new Uint8Array(16)).buffer);
  var redirectUri = location.origin + '/'; // app origin; never navigated in web_message mode (origin binding only)
  var scope = scopeStr || appDeclaredScopes();
  // manage=1 → the consent page always shows the management screen (the gear).
  var url = apexOrigin + '/v1/app-grants/authorize?response_type=code&response_mode=web_message'
    + (manage ? '&manage=1' : '')
    + (hint ? '&prompt=' + hint : '')
    // The app's language, so the consent page, its sign-in dialog and a mailed link speak it (v27 P1).
    + '&lang=' + encodeURIComponent(String(readLang(['en', 'fi', 'es'])))
    + (app ? '&app=' + encodeURIComponent(app) : '')
    + '&scope=' + encodeURIComponent(scope)
    + '&redirect_uri=' + encodeURIComponent(redirectUri)
    + '&code_challenge=' + encodeURIComponent(p.challenge)
    + '&code_challenge_method=' + encodeURIComponent(p.method)
    + '&state=' + encodeURIComponent(state);
  var w = 460, h = 660;
  var left = (window.screen && window.screen.width ? (window.screen.width - w) / 2 : 0);
  var top = (window.screen && window.screen.height ? (window.screen.height - h) / 2 : 0);
  var popup = window.open(url, 'aimeat_consent', 'width=' + w + ',height=' + h + ',left=' + left + ',top=' + top);
  if (!popup) {
    // Popup blocked (no user activation / aggressive blocker). Fail LOUDLY so the app can react.
    try { console.warn('[aimeat-auth] consent popup blocked — app-origin sign-in needs a real user click (user activation). Synthetic/automated clicks cannot open the consent window.'); } catch { /* no console */ }
    emit('popup-blocked', { app: app });
    if (tell) tell('blocked');
    return null;
  }
  var msg = await new Promise(function (resolve) {
    var done = false, iv = null;
    function onMsg(e) {
      if (e.origin !== apexOrigin) return;
      var d = e.data || {};
      if (d.type !== 'aimeat_app_grant' || d.state !== state) return;
      done = true; cleanup(); resolve(d);
    }
    function cleanup() { window.removeEventListener('message', onMsg); if (iv) clearInterval(iv); }
    window.addEventListener('message', onMsg);
    iv = setInterval(function () { if (popup.closed && !done) { cleanup(); resolve(null); } }, 500);
  });
  if (msg && msg.revoked) return { revoked: true };       // user revoked from the consent screen
  if (!msg || !msg.code) return null;                     // denied / closed
  try {
    var resp = await fetch(apexOrigin + '/v1/app-grants/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'authorization_code', code: msg.code, code_verifier: p.verifier, redirect_uri: redirectUri }),
    });
    var j = await resp.json();
    if (j && j.ok && j.data && j.data.access_token) return j.data;
  } catch (e) { console.warn('[aimeat-auth] the grant could not be fetched:', e && /** @type {Error} */ (e).message); }
  if (tell) tell('failed');
  return null;
}
