/**
 * @file public/js/services/auth.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE frontend session source of truth. Every read of "who is signed in" and every
 *   subscription to that changing goes through this module — nothing in public/ touches
 *   window.AIMEAT.auth directly (enforced by the `aimeat/no-direct-auth` lint rule, which allows
 *   exactly this file).
 *
 *   Why it is a module and not a convention. Session state lived in three places that nothing kept
 *   in agreement: localStorage, the auth lib's `currentSession`, and a private `useState` copy in
 *   every view, synchronised by a payload-less `aimeat-auth-change` window event with no ordering
 *   guarantee. On 2026-08-07 that produced a header rendering the notification bell and the "Me"
 *   menu next to a "Sign In / Register" button: the login pill called its host's onLogout callback
 *   synchronously, before the un-awaited async logout() had cleared anything, so every listener
 *   re-read the OLD session and re-rendered a signed-in header. The same race had already been
 *   found once and worked around inside a single view (portfolio.js) instead of at the source.
 *
 *   Two properties make that class of bug unrepresentable here:
 *     1. Subscribers are driven by the auth lib's OWN 'login'/'logout'/'session-updated' events,
 *        which fire after the state has changed — not by a caller remembering to announce it.
 *        The legacy window event is accepted too, so no existing emitter has to be found and fixed.
 *     2. Every notification re-reads the session and is deduped by signature, so an early or
 *        duplicated event can neither deliver a stale session nor cause a redundant re-render.
 *
 *   The auth lib loads asynchronously (spa.html injects /v1/libs/aimeat-auth.js during boot), so
 *   wiring retries until it appears rather than assuming it is there at import time.
 *
 * @structure
 *   - getSession/hasSession/getOwner/getGhii/getJwt/getNodeUrl/getStoredGhii: read the session
 *   - authHeaders: Authorization header for a raw fetch (empty object when signed out)
 *   - onAuthChange: subscribe to real session changes, returns unsubscribe
 *   - logout/showLoginModal/updateSessionMeta/restoreSession: the lifecycle actions a view may trigger
 *   - openSignIn: what a page's own "Sign in" does, the dialog or else the front page
 *   - passkeySupported/addPasskey: the passkey ceremony, run by the auth lib
 *   - getProfile/updateProfile/changePassword: the current user's GHII profile
 *
 * @usage
 *   import { getSession, onAuthChange } from '/js/services/auth.js';
 *   // In a Preact view prefer the hook: import { useSession } from '/js/use-session.js';
 *
 * @version-history
 *   v2.6.0 — 2026-12-26 — A session of another person first clears what the former person left in this tab
 *     (leave-browser.js settleTab; security review portion 82).
 *   v2.5.0 — 2026-12-26 — At Log out the person's unsent messages leave this browser (leave-browser.js);
 *     a session that only ended keeps them (Jouni, 2026-12-26).
 *   v2.4.0 — 2026-12-25 — openSignIn(): one handler for a page's own "Sign in".
 *   v2.3.0 — 2026-10-31 — restoreSession(): pick up a session another tab of this origin opened (the
 *     consent page while a mailed sign-in link opens in another tab; v27 P1).
 *   v2.2.0 — 2026-10-25 — PRIVATE_COPY_PREFIX: a page's browser copy of the person's own data is
 *     removed on the auth lib's 'logout' event (the Messages list keeps one to draw at once).
 *   v2.1.0 — 2026-09-27 — authLoaded(): whether the auth lib is there yet (appcat's ?add=1 waits for it).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v2.0.0 — 2026-08-07 — Becomes the single session source: subscribes to the auth lib's own
 *     post-change events (killing the stale-session race for every consumer at once), dedupes by
 *     signature, and absorbs the lifecycle + jwt/header surface that views were reaching past it for.
 *   v2.0.1 — 2026-09-12 — getProfile()'s docblock stops promising the email. GET /v1/ghii/me now
 *     renders its account-security half only for the person and their own agents, so a caller
 *     running as a published app reads four of those fields as absent rather than null.
 */

/* eslint-disable aimeat/no-direct-auth -- THIS is the module the rule points everything else to;
   it is the one place allowed to touch the auth lib. */
import { PRIVATE_COPY_PREFIX, leaveBrowser, mayKeep, personOf, settleTab } from '/js/leave-browser.js';

/**
 * The localStorage prefix for a copy of the signed-in person's own data that a page keeps to draw
 * itself before the server answers (the Messages list). Every such key goes on sign-out, so the next
 * person at the same browser finds none of it.
 */
export { PRIVATE_COPY_PREFIX };

/** The auth lib object, or null until /v1/libs/aimeat-auth.js has loaded. */
function lib() {
  return (typeof window !== 'undefined' && window.AIMEAT && window.AIMEAT.auth) || null;
}

// ── Reads ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Get the current auth session, or null if not logged in.
 * A session without a jwt is treated as no session — that is the only definition of "signed in"
 * the whole frontend uses, so a half-populated object can never render as a logged-in state.
 * @returns {any}
 */
export function getSession() {
  const a = lib();
  if (!a || typeof a.getSession !== 'function') return null;
  const s = a.getSession();
  return (s && s.jwt) ? s : null;
}

/**
 * Whether the auth lib has loaded (added for appcat: a deep link that opens the Add dialog waits
 * for it, so the sign-in dialog can open first). @returns {boolean}
 */
export function authLoaded() {
  return lib() !== null;
}

/** Check if a session is active. @returns {boolean} */
export function hasSession() {
  return getSession() !== null;
}

/** Get owner name from session. @returns {string|null} */
export function getOwner() {
  return getSession()?.owner || null;
}

/** Get GHII from session. @returns {string|null} */
export function getGhii() {
  return personOf(getSession()) || null;
}

/**
 * The raw JWT of the active session, or '' when signed out. Returning '' (never null/undefined)
 * keeps the common `Authorization: 'Bearer ' + getJwt()` call sites free of guards.
 * @returns {string}
 */
export function getJwt() {
  return getSession()?.jwt || '';
}

/**
 * Authorization header for a raw fetch — `{}` when signed out, so it always spreads safely:
 * `headers: { 'Content-Type': 'application/json', ...authHeaders() }`.
 * @returns {Record<string, string>}
 */
export function authHeaders() {
  const jwt = getJwt();
  return jwt ? { Authorization: 'Bearer ' + jwt } : {};
}

/** Get the node URL (current origin). @returns {string} */
export function getNodeUrl() {
  return typeof window !== 'undefined' ? window.location.origin : '';
}

/** The node id the auth lib was built against (used to compose a GHII when the session lacks one). */
export function getNodeId() {
  return lib()?.nodeId || '';
}

/**
 * The GHII persisted in localStorage, readable WITHOUT an active session — the one legitimate
 * "who was here last" read (an invite/grant screen showing which account a stale link belongs to).
 * @returns {string|null}
 */
export function getStoredGhii() {
  return lib()?.storedGhii || null;
}

/** True when the page is a published app on its isolated origin rather than the apex. */
export function isAppOrigin() {
  const a = lib();
  return !!(a && typeof a.isAppOrigin === 'function' && a.isAppOrigin());
}

// ── Lifecycle ───────────────────────────────────────────────────────────────────────────────────

/**
 * Sign out. Resolves once the session is gone locally; the server-side revoke completes in the
 * background. Subscribers are notified by the auth lib's 'logout' event, so callers do NOT need
 * to announce it — announcing it by hand, before this resolved, is what caused the header bug.
 * @returns {Promise<void>}
 */
export async function logout() {
  const a = lib();
  if (a && typeof a.logout === 'function') await a.logout();
}

/**
 * Open the sign-in modal. Sign-in notifies subscribers through the auth lib's 'login' event, so a
 * caller does not pass an onLogin callback — it subscribes (or uses useSession) like everything else.
 * Returns false when the auth lib has not loaded and no modal could be shown, so a caller can fall
 * back to a full-page sign-in route instead of leaving the user with a dead button.
 * @param {object} [opts]
 * @returns {boolean}
 */
export function showLoginModal(opts) {
  const a = lib();
  if (!a || typeof a.showLoginModal !== 'function') return false;
  a.showLoginModal(opts || {});
  return true;
}

/**
 * What a signed-out page's own "Sign in" does: the dialog opens on that page, so the person is still
 * where they were afterwards. Without the auth lib it goes to the front page.
 * @param {(path: string) => void} navigate
 */
export function openSignIn(navigate) {
  if (!showLoginModal({})) navigate('/v1/portal');
}

/**
 * Pick up a session another tab of this origin opened: the stored session and the refresh cookie,
 * through the auth lib's own restore. Subscribers hear it through the lib's 'login' event. Resolves
 * to whether this page is now signed in. Used by the consent page while a mailed sign-in link is
 * opened in another tab (views/app-grant.js; v27 P1).
 * @returns {Promise<boolean>}
 */
export async function restoreSession() {
  const a = lib();
  if (!a || typeof a.login !== 'function') return false;
  try { await a.login(); } catch (err) { console.warn('[aimeat] the session from another tab was not restored:', err); }
  return hasSession();
}

/**
 * Can this browser do passkeys at all? A view shows the "add this device" control only when it can,
 * because an offer that cannot be taken is worse than no offer.
 * @returns {boolean}
 */
export function passkeySupported() {
  const a = lib();
  return !!(a && typeof a.passkeySupported === 'function' && a.passkeySupported());
}

/**
 * Add THIS device to the signed-in account: runs the WebAuthn ceremony in the auth lib, which is
 * the same code the sign-in modal runs for the other half of the flow, and returns the stored
 * passkey as the node describes it.
 *
 * Throws with code PASSKEY_CANCELLED when the person closed the device prompt, which a caller
 * should treat as "they changed their mind" rather than as a failure to show in red.
 * @param {string} [label]
 * @returns {Promise<object>}
 */
export async function addPasskey(label) {
  const a = lib();
  if (!a || typeof a.addPasskey !== 'function') throw new Error('Passkeys are not available here');
  return a.addPasskey(label);
}

/**
 * Patch mutable, non-secret session metadata (e.g. displayName after a profile edit) and let every
 * subscriber re-render — no page reload.
 * @param {Record<string, unknown>} patch
 */
export function updateSessionMeta(patch) {
  const a = lib();
  if (a && typeof a.updateSessionMeta === 'function') a.updateSessionMeta(patch);
}

// ── Change notification ─────────────────────────────────────────────────────────────────────────

/** @type {Set<(session: any) => void>} */
const subscribers = new Set();
/** Signature of the session subscribers were last told about — the dedupe key. */
let lastSignature = signatureOf(null);
/** The person of the last session this page had, also after it ended. */
let lastPerson = '';
let wired = false;
/** @type {any} */ let wireTimer = null;

/**
 * Identity of a session for change detection. jwt alone is not enough: a display-name edit keeps
 * the same token but must still re-render, and a token refresh rotates the jwt without being a
 * change of WHO is signed in — including all three keeps both cases correct.
 * @param {any} s
 */
function signatureOf(s) {
  if (!s) return '-';
  return (s.ghii || s.owner || '') + '|' + (s.displayName || '') + '|' + (s.jwt || '');
}

/** Re-read the session and notify subscribers, but only when it actually differs. */
function publish() {
  settleTab();   // before a view reads this tab's store for the person who is here now
  const s = getSession();
  const sig = signatureOf(s);
  if (sig === lastSignature) return;
  lastSignature = sig;
  if (s) { lastPerson = personOf(s); mayKeep(lastPerson); }   // somebody who logged out here before is back
  for (const cb of Array.from(subscribers)) {
    try { cb(s); } catch (err) { console.error('[aimeat] auth subscriber failed:', err); }
  }
}

function clearPrivateCopies() {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PRIVATE_COPY_PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch (err) { console.warn('[aimeat] private copies not cleared:', err); }
}

/**
 * The end of a session. Only a log out takes the person's unsent messages with it (leave-browser.js;
 * Jouni, 2026-12-26): a session that expired, that the node ended or that another person's sign-in
 * replaced keeps them, because the person did not leave.
 * @param {{ reason?: string, ghii?: string|null, owner?: string|null }} [why] the auth lib's 'logout' data
 */
function sessionEnded(why) {
  clearPrivateCopies();
  // The node may have ended the session a moment before the press: then it is the last person here.
  if (why?.reason === 'signed_out') leaveBrowser(personOf(why) || lastPerson);
}

/**
 * Attach to the auth lib's own events. The lib is injected during boot, so this retries until it
 * exists instead of silently doing nothing when the module happens to import first.
 */
function ensureWired() {
  if (wired || typeof window === 'undefined') return;
  const a = lib();
  if (!a || typeof a.on !== 'function') {
    if (wireTimer === null) wireTimer = setInterval(() => { ensureWired(); }, 50);
    return;
  }
  wired = true;
  if (wireTimer !== null) { clearInterval(wireTimer); wireTimer = null; }
  // These three fire AFTER the lib's state changed — the property the whole module rests on.
  a.on('login', publish);
  a.on('logout', sessionEnded);
  a.on('logout', publish);
  a.on('session-updated', publish);
  publish(); // the lib may have restored a session before we attached
}

if (typeof window !== 'undefined') {
  // The legacy channel: hosts that announce auth changes by hand (spa.html boot, the session-expiry
  // handler). Kept so no emitter has to be hunted down — publish() re-reads and dedupes, so an
  // early or duplicate announcement is harmless rather than a stale render.
  window.addEventListener('aimeat-auth-change', publish);
  ensureWired();
}

/**
 * Listen for auth state changes. The callback receives the new session (or null) and fires only on
 * a real change. Returns an unsubscribe function.
 * @param {(session: any) => void} callback
 * @returns {() => void}
 */
export function onAuthChange(callback) {
  ensureWired();
  subscribers.add(callback);
  return () => { subscribers.delete(callback); };
}

// ── Profile ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Fetch the current user's own profile.
 *
 * What comes back depends on WHOSE software is asking. A person's own session or one of their own
 * agents gets the account-security half too — the recovery address, whether a password is set, the
 * verification timestamp and the registration public key. A published app holding a grant, and an
 * ecosystem app, get the identity half without those four unless the person granted them the
 * account-security permission, so read them as optional and render around their absence.
 */
export async function getProfile() {
  const s = getSession();
  if (!s) return null;
  return s.fetch('/v1/ghii/me');
}

/** Update the current user's profile via PUT /v1/ghii. */
export async function updateProfile(fields) {
  const s = getSession();
  if (!s) throw new Error('Not logged in');
  return s.fetch('/v1/ghii', { method: 'PUT', body: JSON.stringify(fields) });
}

/** Change the current user's password via POST /v1/ghii/password/change. */
export async function changePassword(currentPassword, newPassword) {
  const s = getSession();
  if (!s) throw new Error('Not logged in');
  return s.fetch('/v1/ghii/password/change', {
    method: 'POST',
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  });
}
