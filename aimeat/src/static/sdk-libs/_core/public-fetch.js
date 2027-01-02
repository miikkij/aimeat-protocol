/**
 * @file public-fetch.js
 * @description Shared SDK-libs core: a read of what is public on an open node, which also works on a
 *   node that shows its content to its own signed-in accounts only.
 *
 *   The libs read an app's config, its WebMCP manifest, a public record, the product feed and the
 *   like with a plain fetch and no credential, because on an open node anyone may read them. A
 *   signed-in-only node answers such a read 401 SIGN_IN_REQUIRED (middleware/content-access-gate.ts),
 *   so an app opened by a SIGNED-IN person lost its config and its tools (signed-in browser audit,
 *   2026-10-19). publicFetch() sends the read as before; when the node answers SIGN_IN_REQUIRED and
 *   the page has a session, it sends it again with the session, and from then on it sends the
 *   session first. On an open node nothing changes: the first answer is never that refusal.
 * @structure publicFetch(url, init) · knownSignedInOnly() · wantsSession(url) · sessionJwt()
 * @usage import { publicFetch } from '../_core/public-fetch.js'; const r = await publicFetch(NODE_URL + '/v1/commerce/feed');
 * @version-history
 *   v1.5.0 — 2027-01-02 — A read about the page's own app, when that app needs a sign-in, carries the session
 *     from its first request (wantsSession). On an open node the WebMCP listing of such an app drew one 401
 *     in the console at every open.
 *   v1.4.2 — 2026-12-27 — sessionJwt() is exported: the layout of a closed app is asked with the session.
 *   v1.4.1 — 2026-12-25 — An address with a `.` or `..` part is refused and not sent: the session may go
 *     along, and the browser would ask for another address (node-path.js; security review portion 55).
 *   v1.4.0 — 2026-12-16 — `opts.mayBeOpen` for a route the node may keep open on a signed-in-only
 *     node (the intake library's form routes): the request is always sent and never waits for a
 *     sign-in, so an internet-opened app's visitor still submits, and a signed-in member's request
 *     carries the session after a SIGN_IN_REQUIRED.
 *   v1.3.1 — 2026-12-14 — knownSignedInOnly() is exported: the WebMCP lib asks it before it asks again.
 *   v1.3.0 — 2026-12-14 — The node says it in the served prelude (`signedInOnly`), and a read that is
 *     known to need a session and has none is answered here with the node's refusal instead of being
 *     sent. An app origin drops the `access=` mark with its first answer, so on a sold place every
 *     app's WebMCP listing still drew 401s in the console as the page loaded.
 *   v1.2.0 — 2026-12-12 — A page known to need a session waits for it (the auth lib's 'login' event,
 *     at most four seconds) before its first read. The WebMCP lib lists the app's tools as the page
 *     loads, before the app grant has made the session, so on a sold place that read still drew one
 *     401 and a second request (Corp Home, after v1.1.0).
 *   v1.1.0 — 2026-12-12 — What one lib learns, every lib knows: each lib bundles its own copy of this
 *     file, so on a sold signed-in-only place the data lib, the WebMCP lib and the rest each sent a
 *     first read without the session and drew a 401 in the console (Corp Home, five at its open). The
 *     answer is now kept on `window` for all of them, and a page whose address carries an app grant
 *     (`access=`, which /v1/app-open gives only where the node asked for sign-in) sends the session
 *     from its first read.
 *   v1.0.0 — 2026-10-19 — Initial.
 */

import { isClosedPageApp } from './app-ref.js';
import { namedPath } from './node-path.js';

/** Learned from the node's own answer: it refuses a read without a session. */
let signedInOnly = false;
/** The same answer for every lib on the page: each bundles its own copy of this module. */
const SHARED_FLAG = '__aimeatSignedInOnly';

/**
 * Whether this page already knows the node wants a session on its reads: the node said so in the
 * served prelude (routes/libs/sdk-serve.ts), a lib learned it from a refusal, or the address carries
 * an app grant. The prelude is the one that holds on an app origin: that origin moves `access=` into
 * a cookie with its first answer, so the page never sees the mark there.
 */
export function knownSignedInOnly() {
  if (signedInOnly) return true;
  const w = typeof window !== 'undefined' ? window : null;
  if (!w) return false;
  if (w[SHARED_FLAG] === true) return true;
  if (w.__AIMEAT_SDK_CFG__ && w.__AIMEAT_SDK_CFG__.signedInOnly === true) return true;
  const search = w.location && typeof w.location.search === 'string' ? w.location.search : '';
  return /[?&]access=/.test(search);
}

/**
 * Whether the node is known to refuse this read without a session: the whole node does, or the address
 * names the app this page is, and the page says that app needs a sign-in (app-ref.js).
 * @param {string} url
 */
export function wantsSession(url) {
  return knownSignedInOnly() || isClosedPageApp(url);
}

/**
 * The node's answer to a read without a session, made here and not asked: on a node that shows its
 * content to its own accounts only, every read these libs make is refused without one, and each
 * refusal the browser fetched was an error in the app's console (middleware/content-access-gate.ts).
 * The same status, code and sentence as the node's own.
 */
function refusedWithoutSession() {
  const body = {
    ok: false,
    error: {
      code: 'SIGN_IN_REQUIRED',
      message: 'This server shows its content to its own signed-in accounts only. Sign in, or connect your AI to this server, and ask again.',
    },
  };
  return new Response(JSON.stringify(body), { status: 401, headers: { 'Content-Type': 'application/json' } });
}

function learnSignedInOnly() {
  signedInOnly = true;
  if (typeof window !== 'undefined' && window) window[SHARED_FLAG] = true;
}

/** The page's session token, or null when nobody is signed in or aimeat-auth.js is absent. */
export function sessionJwt() {
  const auth = typeof window !== 'undefined' && window.AIMEAT && window.AIMEAT.auth;
  const s = auth && typeof auth.getSession === 'function' ? auth.getSession() : null;
  return (s && s.jwt) || null;
}

/** How long a read waits for the session on a page that is known to need one. */
const SESSION_WAIT_MS = 4000;

/**
 * The session token once aimeat-auth.js has one: at once when it is there, else at its next 'login'
 * event, else null after `ms`. Without aimeat-auth.js (no `on`) it answers null at once.
 * @param {number} ms
 * @returns {Promise<string|null>}
 */
function sessionSoon(ms) {
  const now = sessionJwt();
  if (now) return Promise.resolve(now);
  const auth = typeof window !== 'undefined' && window.AIMEAT && window.AIMEAT.auth;
  if (!auth || typeof auth.on !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (typeof auth.off === 'function') auth.off('login', finish);
      resolve(sessionJwt());
    };
    const timer = setTimeout(finish, ms);
    auth.on('login', finish);
  });
}

/**
 * @param {RequestInit} init
 * @param {string} jwt
 * @returns {RequestInit}
 */
function withSession(init, jwt) {
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer ' + jwt);
  return { ...init, headers };
}

/**
 * fetch() for a public read: the session goes along only where the node asks for one.
 * `mayBeOpen`: the route can stay open to a visitor with no session on a signed-in-only node (an
 * intake form of an app opened to the internet, middleware/content-access-gate.ts), so the request
 * is always sent, with the session when there already is one, and never waits for a sign-in.
 * @param {string} url
 * @param {RequestInit} [init]
 * @param {{ mayBeOpen?: boolean }} [opts]
 * @returns {Promise<Response>}
 */
export async function publicFetch(url, init = {}, opts = {}) {
  namedPath(url);
  const known = wantsSession(url);
  const early = known ? (opts.mayBeOpen ? sessionJwt() : await sessionSoon(SESSION_WAIT_MS)) : null;
  // Known to need a session and none came: the node would refuse the read, so it is not sent.
  if (known && !early && !opts.mayBeOpen) return refusedWithoutSession();
  const r = await fetch(url, early ? withSession(init, early) : init);
  if (r.status !== 401 || early) return r;
  if (!(r.headers.get('content-type') || '').includes('json')) return r;
  const body = await r.clone().json();
  if (!body || !body.error || body.error.code !== 'SIGN_IN_REQUIRED') return r;
  learnSignedInOnly();
  const jwt = sessionJwt();
  return jwt ? fetch(url, withSession(init, jwt)) : r;
}
