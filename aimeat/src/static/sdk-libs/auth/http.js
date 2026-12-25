/**
 * @file auth/http.js
 * @description The two fetch helpers every part of aimeat-auth calls: one for this node's API, one
 *   for the same with a bearer token. They hold no session state and read nothing but the node's
 *   address, which is why they can sit at the bottom of the import graph.
 *
 *   PURE EXTRACTION from session.js on 2026-09-04. They lived there because everything else did,
 *   and that made a cycle the moment a module needed BOTH the helpers and a place in session.js's
 *   own API: passkey.js imports api/authApi, and session.js imports passkey.js to expose
 *   signInWithPasskey. Moving the two functions to a leaf breaks it. session.js still re-exports
 *   them, so every existing `import { api } from './session.js'` is untouched.
 *
 * @structure api(path, opts) · authApi(path, jwt, opts) · sessionHeaders(given, jwt, body) · sentOptions(given)
 * @usage import { api } from './http.js';
 * @version-history
 *   v1.3.0 — 2026-12-25 — sentOptions: a plain object or a list as the body goes out as JSON.
 *   v1.2.1 — 2026-12-25 — A path with a `.` or `..` part, or one that names another host, is refused and
 *     not sent (_core/node-path.js; security review portion 55).
 *   v1.2.0 — 2026-11-10 — The thrown error carries the HTTP status, so the sign-in dialog can tell
 *     "no route to that node" (400) from "that node did not answer" (502/504).
 *   v1.1.0 — 2026-09-13 — sessionHeaders: the one header merge behind every session's fetch, by name
 *     rather than by object key, so a caller's lower-case content-type no longer doubles the header
 *     and empties req.body, a Headers instance is kept, and a FormData body keeps its own type.
 *   v1.0.0 — 2026-09-04 — Extracted verbatim from auth/session.js.
 */
import { NODE_URL } from './config.js';
import { nodeAddress } from '../_core/node-path.js';

/**
 * The options a session's fetch sends. A plain object or a list as the body becomes JSON: the browser would send
 * the text "[object Object]", which no route can read. A string, FormData, Blob and the like go out as they are.
 * @param {Record<string, any>} given
 * @returns {Record<string, any>}
 */
export function sentOptions(given) {
  const { body } = given;
  if (!body || typeof body !== 'object') return given;
  const kind = Object.getPrototypeOf(body);
  return Array.isArray(body) || kind === null || kind === Object.prototype ? { ...given, body: JSON.stringify(body) } : given;
}

export async function api(path, opts = {}) {
  const url = nodeAddress(path, NODE_URL);
  const headers = { 'Content-Type': 'application/json', ...opts.headers };
  const resp = await fetch(url, { ...opts, headers });
  const data = await resp.json();
  if (!data.ok) {
    // Preserve the machine-readable code + details on the thrown Error so callers can branch
    // (e.g. EMAIL_NOT_VERIFIED → open the email-completion flow) instead of matching on text.
    // The HTTP status too: one code can mean two things (FEDERATION_UNREACHABLE is 400 when this
    // node has no route to the home node at all, 502/504 when the home node did not answer).
    const err = /** @type {Error & { code?: string, details?: unknown, status?: number }} */ (new Error(data.error?.message || 'API error'));
    err.code = data.error?.code;
    err.details = data.error?.details;
    err.status = resp.status;
    throw err;
  }
  return data;
}

export async function authApi(path, jwt, opts = {}) {
  return api(path, { ...opts, headers: { ...opts.headers, 'Authorization': 'Bearer ' + jwt } });
}

/**
 * The headers for a request made through a session's own fetch, merged the way the browser merges
 * them: by name, whatever the casing.
 *
 * They used to be an object spread, `{ 'Content-Type': …, Authorization: …, ...opts.headers }`, and
 * that shape broke three ways. A caller's `content-type` in lower case became a SECOND key, which
 * the browser joined into `application/json, application/json`; express.json() does not recognise
 * that type, so the route saw an empty body and failed as if the payload were wrong (appdev pitfall
 * session-fetch-no-own-content-type). A Headers instance spread to `{}` and was dropped whole. And a
 * FormData or Blob body went out labelled as JSON, which takes the multipart boundary away.
 *
 * What stays the same: a caller's own Authorization or Content-Type wins, as it did for the exact
 * spelling, and a request with a string body or no body still carries `application/json`.
 *
 * @param {any} given The caller's headers: a plain object in any casing, a Headers, or entries.
 * @param {string} jwt
 * @param {unknown} body
 * @returns {Headers}
 */
export function sessionHeaders(given, jwt, body) {
  const headers = new Headers(given || undefined);
  if (!headers.has('Authorization')) headers.set('Authorization', 'Bearer ' + jwt);
  if (!headers.has('Content-Type') && (body == null || typeof body === 'string')) {
    headers.set('Content-Type', 'application/json');
  }
  return headers;
}
