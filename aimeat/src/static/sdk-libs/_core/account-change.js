/**
 * @file _core/account-change.js
 * @description Run a function when the signed-in account changes: AIMEAT.auth's 'login' (a sign-in,
 *   a restore, an account switch) and 'logout' events. A library that caches what one caller may
 *   reach (the AI capabilities and model lists, the agent list) drops its cache here, so the next
 *   account does not see the previous one's answers for up to an hour (appdev pitfall
 *   ai/invalidate-caller-catalogues-and-keep-ai-caller-stable).
 *
 *   aimeat-auth loads first by contract; when it is not on the page yet, the subscription is tried
 *   once more when the document has been parsed.
 *   A library that keeps something of the PERSON (what they read, what they said, a refusal they gave)
 *   uses onPersonChange: it calls only when the full name differs, so a renewed session of the same
 *   person ends nothing. A sign-out is a change to ''.
 * @structure onAccountChange(fn) → stop() · accountNow() · onPersonChange(fn) → stop()
 * @usage import { onAccountChange } from '../_core/account-change.js'; onAccountChange(clearCaches);
 * @version-history
 *   v1.2.0 — 2026-12-25 — accountNow() and onPersonChange() (security review portion 57).
 *   v1.1.0 — 2026-12-24 — onAccountChange() returns a function that stops the calls.
 *   v1.0.0 — 2026-11-21 — Initial.
 */

/**
 * @param {() => void} fn  called on every login and logout event; a throw in it is caught
 * @returns {() => void} stop: no call after it
 */
export function onAccountChange(fn) {
  let stopped = false;
  let leave = function () { /* nothing is subscribed yet */ };
  const safe = function () {
    if (stopped) return;
    try { fn(); } catch (e) { console.warn('[aimeat] a cache could not be cleared on an account change:', e && /** @type {Error} */ (e).message); }
  };
  function subscribe() {
    const auth = typeof window !== 'undefined' && window.AIMEAT && window.AIMEAT.auth;
    if (!auth || typeof auth.on !== 'function') return false;
    if (stopped) return true;
    auth.on('login', safe);
    auth.on('logout', safe);
    leave = function () {
      if (typeof auth.off !== 'function') return;
      auth.off('login', safe);
      auth.off('logout', safe);
    };
    return true;
  }
  const stop = function () { stopped = true; leave(); };
  if (subscribe()) return stop;
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { subscribe(); }, { once: true });
  }
  return stop;
}

/** The full name of the signed-in account with its server, '' for a guest. A bare name is not a person. */
export function accountNow() {
  const auth = typeof window !== 'undefined' && window.AIMEAT && window.AIMEAT.auth;
  const session = auth && typeof auth.getSession === 'function' ? auth.getSession() : null;
  return session ? String(session.ghii || '') : '';
}

/**
 * Run a function when another person, or nobody, is signed in on the page.
 * @param {(next: string, left: string) => void} fn  the full names now and before, '' for a guest
 * @returns {() => void} stop: no call after it
 */
export function onPersonChange(fn) {
  let who = accountNow();
  let stopped = false;
  const check = function () {
    const next = accountNow();
    if (stopped || next === who) return;
    const left = who;
    who = next;
    fn(next, left);
  };
  const stop = onAccountChange(check);
  // aimeat-auth is not here yet: a sign-in before the late subscription was not heard, so look once then.
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', check, { once: true });
  }
  return function () { stopped = true; stop(); };
}
