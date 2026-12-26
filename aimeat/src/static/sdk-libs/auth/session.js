/**
 * @file auth/session.js
 * @description aimeat-auth stateful core (SDK-libs migration Phase 3). Holds the mutable module state
 *   (currentSession / refreshTimer / ownerRefreshInFlight / in-flight guards) so every reassignment
 *   stays in ONE module — no cross-module setter plumbing. Contains: api/authApi; the session object
 *   factory + persistence + refresh scheduling; the H-2 app-origin seamless SSO (silent same-site
 *   bridge, scope-drift self-heal, apex logout, PKCE consent popup); and the full AIMEAT.auth public
 *   API. The UI methods delegate out — mountLoginButton → pill.js, showLoginModal → modal.js — through
 *   session-ui.js, where auth.js registers both, because pill.js and modal.js import this file.
 *   A caller that opens a screen imports `auth` from ./auth.js, which re-exports this file.
 *   Merges the session code from auth-lib-part1/2/3.ts.
 * @structure state · api/authApi · persistSession/restoreSessionFromCookie · isAppOrigin/appScopeDrift/
 *   silentAppToken/apexLogout/PKCE consent/_buildAppSession/restoreSessionFromAppOrigin ·
 *   scheduleAutoRefresh/createSession · refreshOnFocus · the `auth` object.
 * @usage import { auth, api, isAppOrigin, restoreSessionFromAppOrigin } from './session.js';
 * @version-history
 *   v1.17.0 — 2026-12-26 — logout() removes what the node's pages kept for the person, their unsent
 *     messages first of all, and its 'logout' carries { reason: 'signed_out', ghii, owner }
 *     (sign-out-device.js announceLogOut; Jouni, 2026-12-26).
 *   v1.16.0 — 2026-12-25 — session.fetch sends a plain object or a list as JSON.
 *   v1.15.1 — 2026-12-25 — session.fetch refuses a path with a `.` or `..` part and one that names another
 *     host, and sends nothing (_core/node-path.js; security review portion 55).
 *   v1.15.0 — 2026-12-25 — Security review portion 55. Every place that replaces a token compares the
 *     person (session-person.js): another person's token ends the old session ('logout' with
 *     { reason: 'account_changed' }) and starts theirs, and a request that waited rejects with
 *     ACCOUNT_CHANGED instead of going out in their name. A session the node ended ends in the open
 *     page ('expired', then 'logout' with { reason: 'session_ended' }), never on a lost connection, a
 *     429 or a 5xx. After Log out nothing on its way writes a session back, and a late token is revoked.
 *     The scope repair of session.fetch runs now: it tested an array, which is always true, so it
 *     never took the new token. Token renewal moved to session-renew.js, requestParentAuth's session
 *     to parent-session.js.
 *   v1.14.0 — 2026-12-24 — logout() ends this browser's push notifications for the account: the revoke
 *     request names the push address, then the browser drops its subscription (sign-out-device.js;
 *     security review, item 32.1).
 *   v1.13.0 — 2026-12-24 — session.notify takes a link into the app itself (notify-link.js).
 *   v1.12.0 — 2026-12-22 — A press on Sign In on an app origin always shows something: the node's window or
 *     a bar that says why there is none (sign-in-notice.js). It did nothing when the silent bridge gave no
 *     answer, and when the page's own silent restore was still running.
 *   v1.11.0 — 2026-12-11 — A renewal that got no answer about the session (the network, a 5xx, a 429)
 *     keeps the stored session and asks again in 30 s; only the node's refusal ends it
 *     (refresh-failure.js). generatedPassword moved to generated-password.js (800-line ceiling).
 *   v1.11.0 — 2026-12-12 — pendingConsent() and the 'consent-needed' event: an app that was updated
 *     and asks for a new scope no longer looks like a signed-out page. The silent bridge's answer
 *     (consent_required, reason app_updated) is kept in consent-ask.js until a session is made, so the pill and the
 *     Atelier shell say the app asks for a new permission instead of "Sign in".
 *   2026-11-28 — Comments only: getSession and mountLoginButton name their types (AuthSession and
 *     MountLoginOptions, on-login.js). mountLoginButton's JSDoc said onLogin runs on a restore; it
 *     does not. The text is served as the library reference (tools/build-lib-reference.ts).
 *   v1.10.1 — 2026-11-23 — An app-origin session's refresh adopts the display name the silent bridge
 *     answers, as the owner-session refresh does, and emits 'session-updated' when it changed.
 *   v1.10.0 — 2026-11-21 — login() called inside a click that finds nothing to restore says so once in
 *     the console, naming signIn() (curated appdev pitfall login-is-silent-only). It still answers
 *     null and opens nothing; the restore itself moved unchanged to auth._restore().
 *   v1.9.1 — 2026-11-14 — mountPill and showLoginModal come from session-ui.js, not from pill.js and
 *     modal.js, which import this file: two import cycles end. auth.js registers both and re-exports
 *     this file. Same calls, same arguments.
 *   v1.9.0 — 2026-11-10 — auth.offlineIdentity(): the last person who signed in here, when the node
 *     gives no answer (last-identity.js); logout() removes the kept identity.
 *   v1.8.1 — 2026-11-01 — A boot with no stored session restores from the cookie only when the node's
 *     hint cookie is there, so a signed-out visitor's page asks no refresh (WP10e B15).
 *   v1.8.0 — 2026-11-02 — auth.adoptLoginAnswer(data): the session of a finished two-step enrolment.
 *   v1.7.1 — 2026-10-16 — Every caught error leaves a trace (QA audit F6-03). session.fetch's comment
 *     states its contract (ok:false is a refusal, never an empty result); a non-JSON refresh answer
 *     throws with its cause; a codeless cookie-restore failure and an unreachable sign-out log; a
 *     failed boot refresh emits 'expired' with its reason; scheduleAutoRefresh uses parseJwt.
 *   v1.7.0 — 2026-10-12 — register() without a password no longer signs in with the account key
 *     (POST /v1/auth/token, removed in node 4.0.0): it makes a random password, registers with it,
 *     signs in with POST /v1/ghii/login and hands the password back once as session.generatedPassword.
 *     Works the same on a 3.x node.
 *   v1.6.1 — 2026-10-05 — requestParentAuth waits through app-frame.js parentAuth: in the node's
 *     isolated frame with the frame's secret and a port, elsewhere from the parent window only
 *     (secaudit 2026-10, WEB-1; it took an answer from any window).
 *   v1.6.0 — 2026-10-04 — signIn({ register: true }) or { tab: 'register' } on an app origin opens the
 *     consent window on the create-account form (restoreSessionFromAppOrigin's `prompt`, 'create').
 *   v1.5.1 — 2026-09-25 — isAppOrigin()'s comment names the isolated frame too (app-origin.js v1.2.0).
 *   v1.5.0 — 2026-09-13 — Every 'login' says which road produced the session, as `{ restored }` in the
 *     listener's second argument: true for login()'s restore, the cookie, the unasked silent bridge
 *     and a parent-handed session; false for a password, passkey, registration, a click's bridge or
 *     popup, and a re-issued grant. signIn(opts) and showLoginModal(opts) call the caller's
 *     onSession(session, { restored }) and, for a sign-in, onLogin(session), once each, through
 *     on-login.js; the modal no longer calls onLogin itself, and on an app origin signIn() now does.
 *     reportUngrantableScopes moved to app-origin.js unchanged (800-line ceiling).
 *   v1.4.0 — 2026-09-13 — Four appdev pitfalls. AIMEAT.auth.signIn(), the public interactive sign-in
 *     (consent popup on an app origin, the modal elsewhere), so no app has to click the pill's
 *     button by position. session.fetch merges headers by name (http.js sessionHeaders), so a
 *     caller's lower-case content-type no longer doubles the header and empties req.body. An
 *     invalid_scope answer from the silent bridge is named in a console error instead of a Sign In
 *     that does nothing. And login() shares one stored-session restore between overlapping calls,
 *     because the pill now restores off an app origin too.
 *   v1.0.0 — 2026-07-19 — Merged from src/routes/libs/auth-lib-part1/2/3.ts (SDK-libs migration Phase 3).
 *   v1.3.0 — 2026-09-04 — signInWithPasskey / addPasskey / passkeySupported, and the session
 *     builder both login doors share (sessionFromLogin). The app-origin helpers moved to
 *     ./app-origin.js as a pure extraction when this file passed the 800-line ceiling.
 *   v1.2.0 — 2026-09-04 — loginWithPassword takes an optional second factor ({ totpCode } or
 *     { backupCode }). The login route has accepted both since July and no caller could send one,
 *     so an account with two-step sign-in could not get in through any AIMEAT front end.
 *   v1.1.0 — 2026-08-07 — logout() clears local state and emits BEFORE the server revoke, so
 *     "signed out" never depends on a network round-trip; PKCE helpers moved to ./pkce.js.
 */
import { importEd25519Key, storeKey, loadKey, deleteKey, migrateKeysToIndexedDB, load, remove, parseJwt, isExpired } from './crypto.js';
import { persistSession, ownerText, ghiiText, userGestureActive, warnLoginInGesture } from './session-store.js';
import { NODE_URL, NODE_ID, appDeclaredScopes } from './config.js';
import { emit, on, off } from './events.js';
import { mountPill, showLoginModal } from './session-ui.js';
import { isAppOrigin, appScopeDrift, silentAppToken, endNodeSession, apexLogout, openNodeSignOut, requestConsentPopup, reportUngrantableScopes } from './app-origin.js';
import { passkeySupported, passkeySignIn, passkeyAdd } from './passkey.js';
import { api, authApi, sessionHeaders, sentOptions } from './http.js';
import { nodeAddress } from '../_core/node-path.js';
import { onLoginWhileOpen } from './on-login.js';
import { parentSession } from './parent-session.js';
import { hasSessionHint } from './session-hint.js';
import { forgetLastIdentity, offlineIdentity } from './last-identity.js';
import { generatedPassword } from './generated-password.js';
import { sessionRefused, RENEW_RETRY_MS } from './refresh-failure.js';
import { noteConsentAsk, clearConsentAsk, pendingConsent } from './consent-ask.js';
import { visibleGrant, showNotice } from './sign-in-notice.js';
import { notifyLink } from './notify-link.js';
import { thisDevice, announceLogOut, revokeWithDevice, revokeLate } from './sign-out-device.js';
import { samePerson, accountChanged, signedOutMeanwhile, ACCOUNT_CHANGED } from './session-person.js';
import { freshToken } from './session-renew.js';

// The app-origin helpers moved to ./app-origin.js on 2026-09-04 (pure extraction, 800-line ceiling).
// Re-exported from here because pill.js and the SDK's consumers import them from './session.js'.
export { isAppOrigin, apexLogout, requestConsentPopup };

// ── Module state (every reassignment lives in this file) ──
/** @type {any} */ let currentSession = null;
/** @type {any} */ let refreshTimer = null;
/** @type {any} */ let ownerRefreshInFlight = null; // shared promise so concurrent owner refreshes don't each rotate
/** @type {any} */ let _appOriginLoginInFlight = null, _bridgeAnswer = null, _appOriginAsking = false; // the run, its bridge answer, whether a press asked
/** @type {any} */ let focusRefreshInFlight = null, loginInFlight = null; // the second: one stored-session restore shared by overlapping login() calls
/** @type {any} */ let restoring = null; // the stored session a restore is renewing; it is not the page's session yet
/** @type {Promise<void>|null} */ let signingOut = null; // the requests of a Log out; a restore waits for them
let ends = 0; // sessions this page ended, for any reason: a renewal compares it with the number it started at
let logOuts = 0; // presses of Log out: a sign-in or a restore compares it with the number it started at
let accessRemoved = false; // the running logout() follows the removal of this app's access (manageGrant)
let deniedAt = 0; // when a refused call last made the page ask whether the session still holds

// ── API helpers ──
//
// They live in ./http.js, at the bottom of the import graph. Keeping them here made a cycle the
// moment a module needed both them and a place in this file's own API (passkey.js). Re-exported
// so every existing `import { api } from './session.js'` keeps working.
export { api, authApi };

// What the browser keeps of a session is written in ./session-store.js.
export { persistSession };

// ── One person's session starts and ends (session-person.js) ──

/**
 * Drop the session in this page: its timer, its waiting renewal, what the browser stored of it. The
 * caller announces it. After an account change the running restore goes on, because it is what
 * brought the new person.
 * @param {boolean} changed another person signs in instead
 */
function dropSession(changed) {
  ends += 1;
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
  ownerRefreshInFlight = null;
  focusRefreshInFlight = null;
  deniedAt = 0;
  if (!changed) { _appOriginLoginInFlight = null; _bridgeAnswer = null; _appOriginAsking = false; loginInFlight = null; }
  currentSession = null;
  remove('session');
  remove('owner_key');
  forgetLastIdentity();   // before the event: a sign-out leaves nobody to open an offline copy for
}

/** Make `session` the page's session. Another person's session, open or stored, ends first. */
function install(session, restored) {
  const before = currentSession || load('session');
  if (before && before !== session && !samePerson(before, session.jwt)) {
    dropSession(true);
    void deleteKey('agent_key');
    if (!session._cryptoKey) void deleteKey('owner_key');
    emit('logout', { reason: 'account_changed' });
  }
  persistSession(session);
  currentSession = session;
  scheduleAutoRefresh(session);
  emit('login', session, { restored: !!restored });
  return session;
}

/** The node ended the session (its own refusal, never a lost connection): it ends in this page too. */
function endedByNode(message) {
  dropSession(false);
  void deleteKey('agent_key');
  void deleteKey('owner_key');
  // The reason tells a listener why; 'logout' is what every library clears its caches on.
  emit('expired', { reason: 'refresh_failed', error: message });
  emit('logout', { reason: 'session_ended' });
}

/** A token that arrived after the end of the session it belongs to is ended at the node, not kept. */
function dropLate(jwt) {
  const now = currentSession ? parseJwt(currentSession.jwt) : null;
  // The open session of the same sign-in stays: only a token of the ended one is revoked.
  if (now && samePerson(currentSession, jwt) && now.jti === (parseJwt(jwt) || {}).jti) return;
  void revokeLate(jwt, !currentSession);
}

/** A Log out pressed a moment ago has its requests under way: a restore waits, or it would find the old cookie. */
function afterSignOut() {
  return signingOut ? Promise.race([signingOut, new Promise((resolve) => { setTimeout(resolve, 3000); })]) : null;
}

/** The session a token of this node opens, or null for a token that names nobody. */
function sessionOfToken(token, displayName) {
  const payload = parseJwt(token) || {};
  const ownerName = payload.owner || payload.sub;
  if (!ownerName) return null;
  return createSession({
    owner: ownerName,
    ghii: String(ownerName).indexOf('@') >= 0 ? ownerName : (ownerName + '@' + NODE_ID),
    gaii: null, jwt: token, roles: payload.roles || [], displayName: displayName || '',
  });
}

/**
 * Take a renewed token into `session`. Another person's token never enters it: that person's own
 * session starts in the page, and the caller's request ends with ACCOUNT_CHANGED.
 * @param {any} session
 * @param {{ token: string, displayName?: string, app?: string|null, own?: boolean }} fresh
 * @param {number} began the value of `ends` when the token was asked for
 */
function adopt(session, fresh, began) {
  if (began !== ends) { dropLate(fresh.token); throw signedOutMeanwhile(); }
  const live = currentSession || (restoring === session ? session : null);
  if (live && !samePerson(live, fresh.token)) {
    if (live._appOrigin) _buildAppSession(fresh.token, fresh.app || live._app, !!fresh.own, fresh.displayName, true);
    else { const next = sessionOfToken(fresh.token, fresh.displayName); if (next) install(next, true); }
  }
  if (!samePerson(session, fresh.token)) throw accountChanged();
  session.jwt = fresh.token;
  session.roles = (parseJwt(session.jwt) || {}).roles || session.roles || [];
  if (session !== live) return session;   // an object the page no longer uses: nothing of it is stored
  // The node answers the display name with a renewal, so the pill stays current without a new sign-in.
  const renamed = typeof fresh.displayName === 'string' && fresh.displayName !== session.displayName;
  if (renamed) session.displayName = fresh.displayName;
  persistSession(session);
  scheduleAutoRefresh(session);
  if (renamed && session._appOrigin) emit('session-updated', session);
  return session;
}

/** Ask for the next token and take it in. The node's refusal ends the page's session. */
async function renew(session) {
  const began = ends;
  let fresh;
  try { fresh = await freshToken(session); }
  catch (e) {
    if (began === ends && session === currentSession && sessionRefused(e)) endedByNode(/** @type {Error} */ (e).message);
    throw e;
  }
  return adopt(session, fresh, began);
}

/** The node refused a call's token before its time: ask once a minute at most whether the session still holds. */
function askWhetherItHolds(session) {
  if (session !== currentSession || Date.now() - deniedAt < 60000) return;
  deniedAt = Date.now();
  session.refresh().catch((e) => { console.warn('[aimeat-auth] The node refused this session\'s token:', e && e.message); });
}

// Restore a session purely from the httpOnly refresh cookie, with NO local metadata. Makes the app
// boot "logged in" when a cookie exists but localStorage is empty. Returns null when no usable cookie.
export async function restoreSessionFromCookie() {
  try {
    if (signingOut) await afterSignOut();
    const began = logOuts;
    const data = await api('/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-AIMEAT-Refresh': '1' },
    });
    const token = data && data.data && data.data.token;
    if (!token) return null;
    if (began !== logOuts) { dropLate(token); return currentSession; }
    const session = sessionOfToken(token, '');
    return session ? install(session, true) : null;
  } catch (e) {
    // No usable cookie is the ordinary answer (the refresh route refuses with a code, which api()
    // keeps on the error), and a signed-out boot is right for it. A failure without a code (the
    // network, an answer that is not JSON) gets a console line, so a lost session has a trace.
    if (!(e && /** @type {any} */ (e).code)) console.warn('[aimeat-auth] Restoring the session from the cookie failed:', e && /** @type {Error} */ (e).message);
    return null;
  }
}

// Build + install an app-origin session from a freshly issued grant access token. `restored` is the
// road for the 'login' event (on-login.js): true when no click asked for this session.
export function _buildAppSession(accessToken, appId, own, displayName, restored) {
  var session = sessionOfToken(accessToken, displayName);
  if (!session) return null;
  session._appOrigin = true;
  session._app = appId || null;
  session._own = !!own;
  clearConsentAsk();
  return install(session, restored);
}

// Shared in-flight promise so concurrent callers reuse a single silent bridge instead of two iframes.
export function restoreSessionFromAppOrigin(interactive, prompt) {
  if (currentSession) return Promise.resolve(currentSession);
  // A press while the page's own silent restore runs waits for its answer, then asks the person. It used
  // to get the silent restore's promise, so the press ended with no window and no message.
  var silent = interactive && !_appOriginAsking ? _appOriginLoginInFlight : null;
  if (_appOriginLoginInFlight && !silent) return _appOriginLoginInFlight;
  _appOriginAsking = !!interactive;
  var began = logOuts;
  /** A grant that arrives after a Log out signs nobody in: it is ended at the node. */
  var late = function (/** @type {any} */ given) {
    if (began === logOuts) return false;
    if (given && given.access_token) dropLate(given.access_token);
    return true;
  };
  var run = _appOriginLoginInFlight = (async function () {
    if (signingOut) await afterSignOut();
    if (silent && await silent) return currentSession;
    var r = _bridgeAnswer = silent ? _bridgeAnswer : await silentAppToken();
    if (late(r)) return currentSession;
    var grant = (r && r.ok && r.access_token) ? r : null;
    // invalid_scope → the page's <meta name="aimeat-scopes"> names a word this node cannot grant,
    // and the node refuses the WHOLE list for it: the visible authorize answers 400 INVALID_SCOPE
    // too, so a popup could only show that refusal. None is opened; the words are named instead.
    if (!grant && r && r.error === 'invalid_scope') reportUngrantableScopes(r);
    if (!grant) noteConsentAsk(r); // an updated app asking for more is not a signed-out page
    // Every other answer, no answer included, takes the visible road on a user gesture: the node's
    // window, or a bar that says why there is none (sign-in-notice.js).
    if (!grant && interactive) grant = await visibleGrant(r, prompt, installGrant);
    if (late(grant)) return currentSession;
    // A click asked for it (signIn) → a sign-in; nobody did (login() on boot, the pill) → a restore.
    return grant ? installGrant(grant, !interactive) : null;
  })();
  run.finally(function () { if (_appOriginLoginInFlight === run) _appOriginLoginInFlight = null; });
  return run;
}

function installGrant(grant, restored) {
  return _buildAppSession(grant.access_token, grant.app, grant.own, grant.display_name, restored);
}

/** Renew the session 5 minutes before its token expires, or in `soonMs` when given (a retry). */
export function scheduleAutoRefresh(session, soonMs) {
  if (refreshTimer) clearTimeout(refreshTimer);
  if (!session?.jwt) return;
  // parseJwt answers null for a token it cannot decode, and such a token has nothing to schedule.
  const payload = parseJwt(session.jwt);
  if (!payload || !payload.exp) return;
  // Refresh 5 minutes before expiry (or immediately if less than 5 min left)
  const msUntilExpiry = (payload.exp * 1000) - Date.now();
  const refreshIn = soonMs || Math.max(msUntilExpiry - 5 * 60 * 1000, 10_000); // min 10s
  refreshTimer = setTimeout(async () => {
    try {
      await session.refresh();
      emit('refreshed', session);
      scheduleAutoRefresh(session); // Schedule next refresh
    } catch (e) {
      console.warn('[aimeat-auth] Auto-refresh failed:', e.message);
      if (session !== currentSession) return; // the refusal, or another person, ended it (renew, adopt)
      // No answer about the session, and its token still valid: ask again (refresh-failure.js).
      if (!sessionRefused(e) && !isExpired(session.jwt)) { scheduleAutoRefresh(session, RENEW_RETRY_MS); return; }
      emit('expired', { reason: 'refresh_failed', error: e.message });
    }
  }, refreshIn);
}

export function createSession(data) {
  const jwtPayload = data.jwt ? parseJwt(data.jwt) : null;
  const ownerVal = ownerText(data.owner);
  const ghiiVal = ghiiText(data.ghii);
  const session = /** @type {Record<string, any>} */ ({
    ghii: ghiiVal || null,
    owner: ownerVal,
    gaii: data.gaii || null,
    identity: data.gaii || ghiiVal || null,
    jwt: data.jwt,
    roles: jwtPayload?.roles || data.roles || [],
    displayName: data.displayName || '',
    // SECURITY: Private keys are non-extractable CryptoKeys in IndexedDB, NOT here. _cryptoKey = in-memory ref only.
    _cryptoKey: data._cryptoKey || null,
    publicKey: data.publicKey,
    nodeUrl: NODE_URL,
    federated: data.federated || false,
    homeNode: data.homeNode || '',
    homeUrl: data.homeUrl || '',

    // Authenticated fetch wrapper — returns the parsed envelope for every answer, ok or not, without
    // throwing, so a caller can branch on res.ok / res.error.code itself. A caller MUST branch: an
    // envelope with ok:false is a refused call (401, 403, 429, 5xx), never an empty result, and a read
    // that was refused is never the basis of a write (AIMEAT.data.get() resolves null only for
    // NOT_FOUND and throws for the rest). An answer that is not JSON rejects from resp.json().
    // A path with a `.` or `..` part, or one that names another host, rejects and is not sent (node-path.js).
    async fetch(path, given = {}) {
      const url = nodeAddress(path, NODE_URL), opts = sentOptions(given);
      if (isExpired(session.jwt)) await session.refresh();
      // Merged by header NAME (http.js sessionHeaders): an object spread let a lower-case
      // content-type become a second header and the route received an empty body.
      const headers = sessionHeaders(opts.headers, session.jwt, opts.body);
      const resp = await fetch(url, { ...opts, headers });
      // Scope-drift self-heal (H-2): a 403 on an app-origin session whose token is missing scopes the
      // app now DECLARES → one silent bridge re-run upgrades the owner's own app in place; else emit
      // 'scopes-stale'. One attempt per session — never a retry loop.
      if (resp.status === 403 && session._appOrigin && !session._scopeHealTried) {
        var missing = appScopeDrift(session);
        if (missing.length) {
          session._scopeHealTried = true;
          var began = ends;
          var t = await silentAppToken();
          var token = (t && t.ok && t.access_token) || '';
          if (token && (!samePerson(session, token) || !appScopeDrift({ _appOrigin: true, jwt: token }).length)) {
            // Another person's token, or one that came after a sign-out: the call is not repeated.
            try { adopt(session, { token: token, displayName: t.display_name || undefined, app: t.app, own: t.own }, began); }
            catch (e) { console.warn('[aimeat-auth] The refused call was not repeated:', e && /** @type {Error} */ (e).message); return resp.json(); }
            var retryHeaders = new Headers(headers);
            retryHeaders.set('Authorization', 'Bearer ' + session.jwt);
            var retry = await fetch(url, { ...opts, headers: retryHeaders });
            return retry.json();
          }
          emit('scopes-stale', { app: session._app || null, missing: missing });
        }
      }
      if (resp.status !== 401) return resp.json();
      // AUTH_REQUIRED on a request with a token is the node's word for a token that was ended early.
      const refusal = await resp.json();
      if (refusal && refusal.error && refusal.error.code === 'AUTH_REQUIRED') askWhetherItHolds(session);
      return refusal;
    },

    // Notify the signed-in owner (header bell + browser push if subscribed).
    async notify(title, opts = {}) {
      return session.fetch('/v1/notifications', {
        method: 'POST',
        body: JSON.stringify({ title, body: opts.body, link: notifyLink(opts.link, session), type: opts.type }),
      });
    },

    // Get a fresh access token of the same person (session-renew.js). A token of another person never
    // enters this object: that person's own session starts, and this rejects with ACCOUNT_CHANGED, so
    // a request that waited for it is not sent. The node's own refusal ends the session in the page.
    // Concurrent owner refreshes share one in-flight request (the cookie rotates).
    async refresh() {
      if (session._appOrigin || session.federated || session.gaii) return renew(session);
      const run = ownerRefreshInFlight || (ownerRefreshInFlight = renew(session));
      let done;
      try { done = await run; }
      finally { if (ownerRefreshInFlight === run) ownerRefreshInFlight = null; }
      if (done !== session) {
        if (!samePerson(session, done.jwt)) throw accountChanged();
        session.jwt = done.jwt;
      }
      return done;
    },

    // Check if session is valid
    get valid() { return session.jwt && !isExpired(session.jwt); },
  });
  return session;
}

// ── Refresh on focus / visibility ──
// The auto-refresh setTimeout fires 5 min before expiry, but timers do NOT fire while the machine is
// asleep or the tab is frozen. Re-check the token whenever the tab regains visibility/focus.
export function refreshOnFocus() {
  const session = currentSession;
  if (!session || !session.jwt || session.federated) return;
  const payload = parseJwt(session.jwt);
  if (!payload || !payload.exp) return;
  const msUntilExpiry = (payload.exp * 1000) - Date.now();
  if (msUntilExpiry > 5 * 60 * 1000) return; // still comfortably valid
  if (focusRefreshInFlight) return; // focus + visibilitychange can both fire — de-dupe
  const wasExpired = msUntilExpiry <= 0;
  focusRefreshInFlight = session.refresh()
    .then(() => { emit('refreshed', session); })
    .catch((e) => {
      console.warn('[aimeat-auth] Focus refresh failed:', e.message);
      // Only declare the session dead if the token had actually expired, and nothing ended it already.
      if (wasExpired && session === currentSession) emit('expired', { reason: 'refresh_failed', error: e.message });
    })
    .finally(() => { focusRefreshInFlight = null; });
}

/**
 * A login answered; make it the session. Shared by the password door and the passkey door, so a
 * session built one way cannot drift from one built the other — the server already answers both
 * with the same body, and this is the half that reads it. `began` is `logOuts` from when the sign-in
 * was sent: an answer that comes after a Log out signs nobody in.
 */
async function sessionFromLogin(data, began = logOuts) {
  const d = data.data;
  if (began !== logOuts) { dropLate(d.token); throw signedOutMeanwhile(); }

  // Federated logins may still return an owner key pair; store it if present (harmless).
  let ownerCryptoKey = null;
  if (d.owner_private_key) {
    ownerCryptoKey = await importEd25519Key(d.owner_private_key);
    await storeKey('owner_key', ownerCryptoKey);
  }

  const session = createSession({
    ghii: d.ghii.ghii,
    owner: d.owner.name,
    gaii: null,
    jwt: d.token,
    _cryptoKey: ownerCryptoKey,
    publicKey: d.owner_public_key || '',
    displayName: d.ghii.display_name || '',
    federated: d.federated || false,
    homeNode: d.home_node || '',
    homeUrl: d.home_url || '',
  });

  // First sign-in of a provisioned-code account issues durable credentials in the response.
  // Expose them once on the returned session (NOT persisted) so the entry surface can show them.
  if (d.key_credentials) session._keyCredentials = d.key_credentials;

  return install(session, false);
}

/**
 * Restore the session this browser stored: its metadata plus the httpOnly refresh cookie, refreshed
 * on the way in. The body of auth.login() off an app origin, unchanged; it moved here so login() can
 * share one run between overlapping callers.
 * @param {string} [username] Restore only if the stored session is this owner's.
 */
async function restoreStoredSession(username) {
  if (signingOut) await afterSignOut();
  const began = ends, open = currentSession;
  /** The page signed out, or somebody signed in, while this restore ran. */
  const overtaken = () => began !== ends || currentSession !== open;
  const stored = load('session');
  // No local metadata — but an httpOnly refresh cookie may exist. Restore from the cookie alone, when
  // the node's hint cookie says this browser was given one; a visitor who never signed in asks nothing,
  // so the page logs no refused refresh (services/owner-session.ts SESSION_HINT_COOKIE).
  if (!stored) return hasSessionHint() ? await restoreSessionFromCookie() : null;
  if (username && stored.owner !== username) return null;

  // SECURITY: Run one-time migration from localStorage to IndexedDB
  await migrateKeysToIndexedDB();

  // Migrate old agent sessions to owner sessions.
  if (stored.gaii) {
    stored.gaii = null;
  }

  const cryptoKey = stored.gaii ? await loadKey('agent_key') : await loadKey('owner_key');
  const session = createSession({ ...stored, _cryptoKey: cryptoKey });

  // Owner-local sessions ALWAYS refresh on boot (the httpOnly cookie is the source of truth).
  const isOwnerLocal = !session.federated && !session.gaii;
  if (!overtaken() && (isOwnerLocal || isExpired(session.jwt))) {
    restoring = session;
    try {
      await session.refresh();
    } catch (e) {
      const msg = e && /** @type {Error} */ (e).message;
      // The cookie signs another person in: adopt() has started their session.
      if (/** @type {any} */ (e)?.code === ACCOUNT_CHANGED || overtaken()) return currentSession;
      // No answer about the session (a deploy's 502, a rate limit, the network): the stored session
      // stays. With a token still valid the page is signed in and the renewal is asked again; without
      // one it boots signed out, and the next load tries again (refresh-failure.js).
      if (!sessionRefused(e)) {
        console.warn('[aimeat-auth] The session could not be renewed; it is kept:', msg);
        if (isExpired(session.jwt)) return null;
        currentSession = session;
        scheduleAutoRefresh(session, RENEW_RETRY_MS);
        emit('login', session, { restored: true });
        return session;
      }
      endedByNode(msg);
      return null;
    } finally {
      if (restoring === session) restoring = null;
    }
  }
  return overtaken() ? currentSession : install(session, true);
}

// ── Public API ──

export const auth = {
  nodeUrl: NODE_URL,
  nodeId: NODE_ID,

  /**
   * Register a new human identity (GHII) and get an authenticated session.
   *
   * The account signs in with a password, always: the session comes from POST /v1/ghii/login and
   * renews with the httpOnly refresh cookie. A call without `opts.password` used to sign in with the
   * account key (POST /v1/auth/token), which node 4.0.0 removes (OWNER_KEY_LOGIN_REMOVED_IN). Such a
   * call now gets a strong random password, made here and sent only to this node; the returned
   * session carries it once as `generatedPassword` (never stored), so the caller can show it to the
   * person, who needs it to sign in again on another device or after the session ends.
   * @param {string} username
   * @param {string} displayName
   * @param {{ password?: string, bio?: string, avatar?: string, locale?: string }} [opts]
   * @returns {Promise<object>} Session object with .fetch(), .refresh(), .jwt, .ghii (and
   *   .generatedPassword when the caller gave no password)
   */
  async register(username, displayName, opts = {}) {
    const generated = opts.password ? '' : generatedPassword();
    const password = opts.password || generated;
    await api('/v1/ghii', {
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({
        username,
        display_name: displayName,
        bio: opts.bio,
        avatar: opts.avatar,
        locale: opts.locale,
        password,
      }),
    });

    // A cookie-backed session through the login endpoint, the same as a typed sign-in.
    const session = await this.loginWithPassword(username, password);
    if (generated) session.generatedPassword = generated;
    return session;
  },

  /**
   * Login with stored credentials (auto-refreshes JWT if expired).
   * @returns {Promise<object|null>} Session or null if no stored credentials
   */
  async login(username) {
    // A Sign In button wired to login() did nothing: login() only restores, and with nothing to
    // restore it answers null. Asked inside a click, that null is said once in the console with the
    // call that asks (curated appdev pitfall login-is-silent-only). The answer itself is unchanged.
    const inGesture = userGestureActive();
    const s = await auth._restore(username);
    if (!s && inGesture) warnLoginInGesture();
    return s;
  },

  /**
   * login()'s restore, never a popup or a dialog. Internal: call login().
   * @param {string} [username]
   * @returns {Promise<any>}
   */
  async _restore(username) {
    // On an app origin the host-only cookie is unreachable; use the same-site silent bridge (H-2).
    // Non-interactive (no popup) — login() is commonly called on boot, not from a user gesture.
    if (isAppOrigin()) return await restoreSessionFromAppOrigin(false);
    if (username) return restoreStoredSession(username);
    // ONE restore at a time, as the app-origin bridge already does. mountLoginButton restores a
    // stored session itself (pill.js, 2026-09-13), and a page that also calls login() on boot, as the
    // docs tell it to, would otherwise run a second restore beside it: two session objects, the
    // second holding the stale token (the owner refresh is single-flight and hands its result to the
    // FIRST object only) and two 'login' events for one sign-in.
    if (!loginInFlight) {
      const run = loginInFlight = restoreStoredSession();
      const done = () => { if (loginInFlight === run) loginInFlight = null; };
      run.then(done, done);
    }
    return loginInFlight;
  },
  pendingConsent, // what an updated app asks the person to allow, or null (consent-ask.js)

  /**
   * Sign in, interactively. Call it from a click handler: on an app origin it may open the consent
   * popup, and a browser opens a popup only inside a user gesture.
   *
   * On an app origin this is the silent bridge with the visible consent step allowed; anywhere else
   * it opens the sign-in modal, with `opts` passed to it ({ tab: 'register', onLogin, i18n }).
   * Resolves to the session, or null when nobody signed in: the popup was closed or blocked, the
   * modal was dismissed, or the app asks for a scope this node cannot grant. An existing session is
   * returned as it is, and reports nothing.
   *
   * `opts.onLogin(session)` and `opts.onSession(session, { restored })` are called once, in both
   * cases, for the session this call produced (on-login.js). onLogin was the modal's to call until
   * 2026-09-13, so on an app origin nobody called it.
   *
   * Added 2026-09-13. Before it the login pill's own button was the only interactive sign-in, and
   * apps reached it by clicking `#login button`, which is the theme control that renders first.
   * @param {object & { onLogin?: Function, register?: boolean, tab?: string }} [opts]
   * @returns {Promise<object|null>}
   */
  signIn(opts) {
    var o = opts || {};
    if (currentSession) return Promise.resolve(currentSession);
    var stop = onLoginWhileOpen({ onLogin: o.onLogin, onSession: o.onSession });
    if (isAppOrigin()) {
      return restoreSessionFromAppOrigin(true, (o.register || o.tab === 'register') ? 'create' : (o.key || o.tab === 'key') ? 'key' : '').finally(stop);
    }
    return new Promise(function (resolve) {
      // The third argument hears the dialog leave the page, however it leaves; a finished sign-in
      // has already set the session, and called onLogin, by then.
      showLoginModal(o, function () {}, function () { stop(); resolve(currentSession); });
    });
  },

  /**
   * Login with username + password (works from any device).
   *
   * An account with two-step sign-in refuses the first call with code TOTP_REQUIRED; call again with
   * the second factor. The password travels a second time on purpose: the server holds no partial
   * login state between the two calls, so there is nothing a stolen intermediate token could carry.
   *
   * @param {string} username
   * @param {string} password
   * @param {{ totpCode?: string, backupCode?: string }} [secondFactor] The code from the
   *   authenticator app, or one unused backup code. Pass one, not both.
   * @returns {Promise<object>} Session object
   */
  async loginWithPassword(username, password, secondFactor) {
    /** @type {Record<string, string>} */
    const body = { username, password };
    if (secondFactor && secondFactor.totpCode) body.totp_code = secondFactor.totpCode;
    else if (secondFactor && secondFactor.backupCode) body.backup_code = secondFactor.backupCode;

    // Owner sessions refresh via the httpOnly cookie, so no signing key is needed. credentials:'include'
    // lets the server set the refresh cookie.
    const began = logOuts;
    const data = await api('/v1/ghii/login', {
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify(body),
    });

    return sessionFromLogin(data, began);
  },

  /**
   * Sign in with a passkey. `username` is optional and leaving it out is the better path: the
   * ceremony is discoverable, the device offers whatever it holds for this domain, and its answer
   * names the account. Ends in the same session the password path builds, because the server ends
   * in the same response.
   *
   * Throws with code PASSKEY_CANCELLED when the person closed the prompt, which a caller should
   * treat as "they changed their mind" rather than as a failure to show in red.
   */
  async signInWithPasskey(username) {
    const began = logOuts;
    const data = await passkeySignIn(username);
    return sessionFromLogin(data, began);
  },

  /** The answer of POST /v1/ghii/login/two-step/finish is a sign-in answer: the session it carries. */
  adoptLoginAnswer(data) { return sessionFromLogin(data); },

  /** Does this browser have WebAuthn? A caller shows the passkey button only when it does. */
  passkeySupported,

  /** Add THIS device to the signed-in account. Returns the stored passkey as the node describes it. */
  async addPasskey(label) {
    if (!currentSession?.jwt) throw new Error('Sign in first');
    const data = await passkeyAdd(currentSession.jwt, label);
    return data.data.passkey;
  },

  /**
   * The signed-in person's session, or null when nobody is signed in: the object onSession receives.
   * @returns {import('./on-login.js').AuthSession|null}
   */
  getSession() {
    return currentSession;
  },

  /**
   * Who to open an offline copy for: { owner, ghii, displayName, at } when this page load restored no
   * session because the node gave no answer and somebody signed in on this browser before; null while
   * a session is live and whenever the node was reached. It names a person and authorises nothing.
   * The 'offline' event carries the same value when it is found (last-identity.js).
   */
  offlineIdentity() {
    return currentSession ? null : offlineIdentity();
  },

  /**
   * Patch mutable, non-secret session metadata in place (e.g. displayName after a profile edit),
   * persist it, and notify the login pill so it re-renders live — no page reload.
   */
  updateSessionMeta(patch) {
    if (!currentSession || !patch) return;
    Object.assign(currentSession, patch);
    persistSession(currentSession);
    emit('session-updated', currentSession);
  },

  /**
   * Logout — clear stored credentials from localStorage and IndexedDB.
   * ORDER MATTERS: local state is dropped and 'logout' emitted SYNCHRONOUSLY, before the revoke.
   * "Logged out" must not depend on a network round-trip — with the revoke awaited first, every
   * subscriber reading getSession() meanwhile still saw the old session, which is how the header
   * kept the bell and "Me" next to a "Sign In" button (2026-08-07). Revoke + apex logout are
   * best-effort cleanup that runs after the UI already shows the truth.
   * What was still on its way (a renewal, a restore, a sign-in) writes no session back: its token is
   * ended at the node when it arrives, and a restore asked meanwhile waits for these requests.
   */
  async logout() {
    // A page that has not restored its session yet still signs the stored one out.
    const ended = currentSession || load('session'), jwt = ended?.jwt;
    const onAppOrigin = isAppOrigin();
    logOuts += 1;
    let done = () => {};
    const mine = signingOut = new Promise((resolve) => { done = () => resolve(undefined); });
    dropSession(false);
    announceLogOut(ended, onAppOrigin);
    try {
      const asked = thisDevice();   // read beside the key deletes, so the revoke waits no longer for it
      // SECURITY: Delete CryptoKeys from IndexedDB
      await deleteKey('agent_key');
      await deleteKey('owner_key');
      const device = await asked;
      // On an app origin, end the apex session too so EXIT sticks across the whole family. It goes
      // first, because the app's token is the proof that this person is signed in here; the revoke
      // below ends that token, and waits no more than three seconds for the bridge.
      const apex = onAppOrigin ? endNodeSession(jwt).catch((e) => { console.warn('[aimeat-auth] Sign-out on the node address failed:', e && e.message); }) : null;
      if (apex) await Promise.race([apex, new Promise((resolve) => { setTimeout(resolve, 3000); })]);
      // Revoke the session and clear the httpOnly refresh cookie server-side, this browser's push device included.
      await revokeWithDevice(jwt, device);
      const left = await apex;
      // The node ends its session on this app's token alone; without a live one the person presses there.
      if (left && left.error === 'confirm' && jwt && !accessRemoved && !currentSession) showNotice('still', openNodeSignOut);
    } finally {
      accessRemoved = false;
      done();
      if (signingOut === mine) signingOut = null;
    }
  },

  /**
   * Re-open the consent screen for the current app (H-2 in-app grant management).
   */
  async manageGrant() {
    const s = currentSession || load('session');
    if (!s || !s._app) return null;
    const began = logOuts;
    const res = await requestConsentPopup(s._app, appDeclaredScopes(), true);
    // The access of this app is removed, and nobody asked to leave the node: no bar about the node.
    if (res && res.revoked) { accessRemoved = true; await auth.logout(); return { revoked: true }; }
    if (res && res.access_token && began !== logOuts) { dropLate(res.access_token); return null; }
    if (res && res.access_token) return _buildAppSession(res.access_token, res.app || s._app, res.own != null ? !!res.own : s._own, undefined, false);
    return null;
  },

  /** True inside a published app that is kept apart from the node: on its own origin, or in the node's isolated frame. */
  isAppOrigin() { return isAppOrigin(); },

  /** Open the sign-in modal (password + Google if configured). If a session arrives while it is open,
   *  `opts.onLogin(session)` and `opts.onSession(session, { restored })` are called once (on-login.js).
   *  `opts.redirect` is where an emailed sign-in link returns the person; this page when absent. */
  showLoginModal(opts) {
    var o = opts || {};
    showLoginModal(o, function () {}, onLoginWhileOpen({ onLogin: o.onLogin, onSession: o.onSession }));
  },

  /** Check if there are stored credentials */
  get hasSession() { return !!load('session'); },

  /** Get stored GHII without authenticating */
  get storedGhii() { const s = load('session'); return s?.ghii || null; },

  /** Register an event listener. A 'login' listener gets (session, { restored }). */
  on(event, fn) { on(event, fn); },

  /** Remove an event listener */
  off(event, fn) { off(event, fn); },

  /** Check if running inside a sandboxed iframe (no localStorage access) */
  get inSandbox() {
    try { localStorage.getItem('_test'); return false; } catch { return true; }
  },

  /**
   * Request auth credentials from the parent window via postMessage (sandboxed-iframe fallback).
   * @returns {Promise<object|null>} Session-like object with .jwt and .fetch(), or null
   */
  requestParentAuth(timeout = 3000) {
    if (window === window.parent) return Promise.resolve(null);
    return parentSession(timeout).then((session) => {
      if (!session) return null;
      if (currentSession && !samePerson(currentSession, session.jwt)) { dropSession(true); emit('logout', { reason: 'account_changed' }); }
      currentSession = session;
      emit('login', session, { restored: true });   // handed over by the embedding page
      return session;
    });
  },

  // Capability flag so an embedding app can feature-detect the compact login pill.
  compactPill: true,

  /**
   * Mount the login button, which handles the whole sign-in and shows the signed-in person's name,
   * the language switch, the theme switch and sign-out. Delegates the render to pill.js.
   * SHOW THE APP FROM onSession: it runs once for every session that becomes available, the
   * restore on page load (`restored: true`) and a sign-in (`restored: false`), so it is the one
   * handler a page needs. onLogin runs after a sign-in or a registration only, never for a restored
   * session (on-login.js). Never reload the page from either.
   * @param {string|Element|object} selector - CSS selector, DOM element, OR (options-first) the opts.
   * @param {import('./on-login.js').MountLoginOptions} [opts]
   */
  mountLoginButton(selector, opts = {}) {
    return mountPill(auth, selector, opts);
  },
};
