/**
 * @file auth/consent-ask.js
 * @description What an updated app asks the person to allow before it can sign them in. The silent
 *   app-origin bridge answers consent_required with reason app_updated when the person is signed in
 *   on the node and the app now asks for a scope they have not granted. Such a page is not signed
 *   out, so the answer is kept here until a session is made: the login pill and the Atelier shell read
 *   it (AIMEAT.auth.pendingConsent()) and say the app asks for a new permission instead of "Sign in".
 * @structure noteConsentAsk(answer) · clearConsentAsk() · pendingConsent()
 * @usage import { noteConsentAsk, clearConsentAsk, pendingConsent } from './consent-ask.js';
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial: a sold place showed Corp Home 1.4.2 as signed out after the update
 *     added organism:write.
 */
import { emit } from './events.js';

/** @type {{ app: string|null, appName: string|null, added: string }|null} */
let ask = null;

/**
 * Keep the bridge's answer when it says the app was updated and asks for more; emits
 * 'consent-needed' with what was kept. Any other answer changes nothing.
 * @param {any} r  the silent bridge's answer
 */
export function noteConsentAsk(r) {
  if (!r || r.error !== 'consent_required' || r.reason !== 'app_updated') return;
  ask = { app: r.app || null, appName: r.app_name || null, added: typeof r.added === 'string' ? r.added : '' };
  emit('consent-needed', Object.assign({}, ask));
}

/** A session was made: nothing is asked any more. */
export function clearConsentAsk() {
  ask = null;
}

/**
 * What the app asks the person to allow before it can sign them in, or null. signIn() shows the
 * grant page for it. `added` is the new scopes, space-separated.
 * @returns {{ app: string|null, appName: string|null, added: string }|null}
 */
export function pendingConsent() {
  return ask ? Object.assign({}, ask) : null;
}
