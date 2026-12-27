/**
 * @file atelier/session-relay.js
 * @description The kit's one call that is made as the signed-in person. It goes through the session
 *   object the auth library made, so the credential stays in that library and the kit never reads or
 *   holds a token. Every component that needs such a call imports it from here: test/e2e-libs.ts
 *   counts the bundle's network calls and allows one of this kind.
 * @structure pageSession() · sessionFetch(session, path, opts)
 * @usage const res = await sessionFetch(pageSession(), '/v1/apps?limit=200'); if (res.ok === false) …
 * @version-history
 *   v0.85.0 — 2026-12-27 — Initial (moved out of commercial.js marksSwitches; the help menu uses it too).
 */

/** The session of the page's auth library, or null when nobody is signed in. */
export function pageSession() {
  const a = /** @type {any} */ (window).AIMEAT;
  const s = a && a.auth && typeof a.auth.getSession === 'function' ? a.auth.getSession() : null;
  return s && typeof s.fetch === 'function' ? s : null;
}

/**
 * A call to the node as the signed-in person. Resolves the parsed envelope of every answer, a refusal
 * included, so the caller reads `ok`. Rejects when there is no session.
 * @param {any} session
 * @param {string} path
 * @param {any} [opts]
 * @returns {Promise<any>}
 */
export function sessionFetch(session, path, opts) {
  if (session && typeof session.fetch === 'function') return session.fetch(path, opts).then(function (r) {
    return r && typeof r.json === 'function' ? r.json() : r;
  });
  return Promise.reject(new Error('no session'));
}
