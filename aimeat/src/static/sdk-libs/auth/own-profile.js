/**
 * @file auth/own-profile.js
 * @description One GET /v1/ghii/me per session token, shared by the two readers in this library: the
 *   popup's account email (ai-state.js) and the person's display settings (display-prefs.js). Each
 *   started its own read, so a signed-in page that showed both asked the same profile twice.
 *
 *   The first reader's request is the one that runs; a reader that asks while it is on its way, or
 *   after it arrived, gets the same answer. The answer is the envelope, `{ ok: false, error }` for a
 *   refused or failed read, so each reader keeps its own rule for a refusal. A failed read is not
 *   kept: the next reader asks again. A session without a token (a test double) shares nothing.
 *   forgetOwnProfile() drops the kept answer: the account record changed, or the person signed out.
 * @structure ownProfile(session, read) · forgetOwnProfile()
 * @usage import { ownProfile } from './own-profile.js';
 *   ownProfile(session, function () { return session.fetch('/v1/ghii/me'); }).then(function (body) { … });
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 */

/** @type {{ key: string|null, answer: Promise<any>|null }} */
var kept = { key: null, answer: null };

/**
 * @param {any} session
 * @returns {string|null}
 */
function keyOf(session) {
  return session && session.jwt ? String(session.jwt) + '|' + (session._app || '') : null;
}

/**
 * @param {any} err
 * @returns {{ ok: false, error: { code: string, message: string } }}
 */
function refusalOf(err) {
  return { ok: false, error: { code: (err && err.code) || 'READ_FAILED', message: (err && err.message) || String(err) } };
}

/**
 * The person's own profile envelope for this session; `read` makes the request when no reader of
 * this session has.
 * @param {any} session
 * @param {() => any} read  makes GET /v1/ghii/me and resolves to its envelope (or throws)
 * @returns {Promise<any>}
 */
export function ownProfile(session, read) {
  var key = keyOf(session);
  var run = function () {
    var p;
    try { p = Promise.resolve(read()); } catch (e) { p = Promise.reject(e); }
    return p.then(function (body) { return body; }, refusalOf);
  };
  if (!key) return run();
  if (kept.key !== key || !kept.answer) {
    var answer = run();
    kept.key = key;
    kept.answer = answer;
    answer.then(function (body) {
      // A refused or failed read is asked again by the next reader.
      if ((!body || !body.ok) && kept.answer === answer) kept.answer = null;
    });
  }
  return kept.answer;
}

/** Drop the kept answer: the account record changed, or the person signed out. */
export function forgetOwnProfile() {
  kept.key = null;
  kept.answer = null;
}
