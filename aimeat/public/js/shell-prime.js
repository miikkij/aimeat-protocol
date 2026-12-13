/**
 * @file public/js/shell-prime.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The header's reads from one request: GET /v1/shell answers the paths below in one
 *   response (src/routes/shell/shell.ts), and api.js hands each answer to the apiGet() of that path, so a
 *   signed-in page load makes one request where it made seven.
 *
 *   WHEN. The first apiGet() of a covered path in a session starts the one GET /v1/shell; every
 *   covered apiGet() made while it runs waits for it. Its answers serve for FRESH_MS after they arrive.
 *   After that, or for a path the answer left out (a route that refused, or failed), the call goes to
 *   the route as before. One GET /v1/shell per session: a later page in the same session reads the
 *   routes themselves.
 *
 *   WHAT DROPS THE ANSWERS. A write through api() (the answer may be what it changed), an
 *   `aimeat-live-update` event (the node said a domain changed) and a session change. A dropped
 *   answer means one more request, never a stale value.
 * @structure SHELL_PATHS · ACCOUNT_PATHS · FRESH_MS · primedAnswer(path, sessionKey, load) · dropPrimed()
 * @usage In api.js: `const primed = await primedAnswer(path, key, () => api('/v1/shell', …)); if (primed) return primed;`
 * @version-history
 *   2026-12-13 — ACCOUNT_PATHS: the shell paths a visitor from another server is not asked for.
 *   2026-12-02 — Initial.
 */

/**
 * The paths GET /v1/shell answers, exactly as the shell asks them. The waiting limit is WAITING_MAX
 * in /views/home/waiting-data.js and SHELL_WAITING_LIMIT in src/routes/home/waiting.ts.
 */
export const SHELL_PATHS = new Set([
  '/v1/ghii/me',
  '/v1/open-items/count',
  '/v1/themes/choice',
  '/v1/notifications',
  '/v1/home/waiting?limit=12',
  '/v1/site/header-nav',
  '/v1/wallet',
]);

/**
 * The shell paths that read the signed-in account's own records. A visitor from another server
 * (session `federated`) holds no account here, so api.js answers these for it without a request:
 * the routes would only refuse it. The header's navigation is the node's, and a visitor reads it.
 */
export const ACCOUNT_PATHS = new Set([...SHELL_PATHS].filter((p) => p !== '/v1/site/header-nav'));

/** How long the answers serve after they arrive: the page's first render, not its life. */
export const FRESH_MS = 5000;

let primedFor = null;   // the session the one GET /v1/shell was made for
let pending = null;     // its promise, while it runs
let parts = null;       // Map path → envelope, once it arrived
let arrivedAt = 0;

/** Drop the answers: a write, a live update or a session change may have made them stale. */
export function dropPrimed() {
  parts = null;
  pending = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('aimeat-live-update', dropPrimed);
  window.addEventListener('aimeat-auth-change', () => { dropPrimed(); primedFor = null; });
}

/**
 * The shell's answer for `path`, a copy the caller may change, or undefined when the call should go
 * to the route. `load` makes GET /v1/shell and resolves to its envelope.
 * @param {string} path
 * @param {string | null | undefined} sessionKey
 * @param {() => Promise<any>} load
 * @returns {Promise<any>}
 */
export async function primedAnswer(path, sessionKey, load) {
  if (!sessionKey || !SHELL_PATHS.has(path)) return undefined;
  if (primedFor !== sessionKey) {
    primedFor = sessionKey;
    parts = null;
    const run = Promise.resolve().then(load).then(
      (env) => new Map(Object.entries(env?.data?.parts ?? {})),
      () => new Map(),   // refused or failed: every path goes to its route
    );
    pending = run;
    run.then((map) => {
      if (pending !== run) return;   // dropped while it ran
      parts = map;
      arrivedAt = Date.now();
      pending = null;
    });
  }
  if (pending) {
    const asked = pending;
    const map = await asked;
    // The wait counts only if nothing dropped the answers meanwhile.
    if (pending !== asked && parts === null) return undefined;
    return copyOf(map.get(path));
  }
  if (!parts || Date.now() - arrivedAt > FRESH_MS) return undefined;
  return copyOf(parts.get(path));
}

function copyOf(envelope) {
  return envelope === undefined ? undefined : JSON.parse(JSON.stringify(envelope));
}
