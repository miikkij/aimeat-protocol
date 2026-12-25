/**
 * @file auth/session-store.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a session keeps in the browser between page loads, and how a stored or answered
 *   identity is read as text. Also the one console line for login() called from a click.
 * @structure persistSession(session) · ownerText(value) · ghiiText(value) · userGestureActive() ·
 *   warnLoginInGesture()
 * @usage import { persistSession, ownerText, ghiiText } from './session-store.js';
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved out of session.js unchanged (security review portion 55; 800-line limit).
 */
import { save } from './crypto.js';

// Persist non-secret session metadata (+ short-lived access token) to localStorage.
// The long-lived refresh token is an httpOnly cookie and is never readable here.
export function persistSession(session) {
  save('session', {
    owner: session.owner, gaii: session.gaii, ghii: session.ghii,
    jwt: session.jwt, publicKey: session.publicKey, roles: session.roles,
    displayName: session.displayName || '',
    federated: session.federated || false,
    homeNode: session.homeNode || '',
    homeUrl: session.homeUrl || '',
    // H-2 app-origin grant session metadata (drives the consent gear on the login pill).
    _appOrigin: session._appOrigin || false,
    _app: session._app || null,
    _own: session._own || false,
  });
}

/** owner MUST be a string (or null): downstream code calls owner.split (identicon avatar). */
export function ownerText(value) {
  if (value == null || typeof value === 'string') return value;
  return (typeof value === 'object' && typeof value.name === 'string') ? value.name : String(value);
}

/** ghii MUST be a string (or null): downstream calls ghii.split('@'). Some writers persisted the whole
 *  ghii object; the string is taken out at the one place every path goes through. */
export function ghiiText(value) {
  if (value == null || typeof value === 'string') return value;
  return (typeof value === 'object' && typeof value.ghii === 'string') ? value.ghii : String(value);
}

/** Whether the page runs inside a person's click or key press (the User Activation API). */
export function userGestureActive() {
  const ua = typeof navigator !== 'undefined' ? /** @type {any} */ (navigator).userActivation : null;
  return !!(ua && ua.isActive);
}

let loginGestureWarned = false;
export function warnLoginInGesture() {
  if (loginGestureWarned) return;
  loginGestureWarned = true;
  console.warn('[aimeat-auth] AIMEAT.auth.login() was called from a click and found no session to restore, so nothing opened. '
    + 'login() only restores a session; call AIMEAT.auth.signIn() from your Sign In button to sign the person in.');
}
