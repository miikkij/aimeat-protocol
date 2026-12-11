/**
 * @file auth/refresh-failure.js
 * @description What a failed owner-session renewal (POST /v1/auth/refresh) means. Two kinds, and only
 *   one of them ends the session in this browser:
 *   - the node REFUSED the session: a 401 or 403 that carries the node's refusal code
 *     (INVALID_GRANT, SESSION_REVOKED, SESSION_EXPIRED, ACCOUNT_DISABLED, AUTH_REQUIRED, ...). The
 *     session is over and the stored one goes;
 *   - the node gave NO ANSWER about the session: the network, a 5xx (a deploy's 502, the maintenance
 *     page), a 429 rate limit, an answer that is not the node's JSON. The session may hold, and the
 *     renewal is asked again later.
 *   Until 2026-12-11 every failure removed the stored session, so a page loaded during a deploy showed
 *   the person signed out, and some browsers did not recover (Safari sweep, 2026-12-11).
 * @structure refreshFailure(resp, body, unreadable) · sessionRefused(err) · RENEW_RETRY_MS
 * @usage import { refreshFailure, sessionRefused, RENEW_RETRY_MS } from './refresh-failure.js';
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial.
 */

/** How long a renewal that got no answer waits before it asks again. */
export var RENEW_RETRY_MS = 30000;

/**
 * The error a failed renewal throws: the node's message, or a sentence with the HTTP status, and the
 * status and the node's code on the error, so a caller can tell a refusal from no answer.
 * @param {Response} resp
 * @param {any} body the parsed JSON body, or null
 * @param {unknown} unreadable the parse error when the body was not JSON
 * @returns {Error & { status: number, code: string }}
 */
export function refreshFailure(resp, body, unreadable) {
  var message = (body && body.error && body.error.message)
    || ('Session refresh failed' + (unreadable ? ' (HTTP ' + resp.status + ', the answer was not JSON)' : ''));
  var err = /** @type {Error & { status: number, code: string }} */ (unreadable ? new Error(message, { cause: unreadable }) : new Error(message));
  err.status = resp.status;
  err.code = (body && body.error && typeof body.error.code === 'string') ? body.error.code : '';
  return err;
}

/**
 * Whether a renewal's error says the session is over: the node answered 401 or 403 with its own
 * refusal code. A thrown fetch (no answer), a 5xx, a 429 and a codeless answer are not.
 * @param {any} err
 * @returns {boolean}
 */
export function sessionRefused(err) {
  return !!err && (err.status === 401 || err.status === 403) && typeof err.code === 'string' && err.code !== '';
}
