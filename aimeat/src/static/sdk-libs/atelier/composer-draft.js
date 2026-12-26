/**
 * @file atelier/composer-draft.js
 * @description The unfinished message of composer.js, kept in this browser until it is sent or discarded.
 *   It is kept for the signed-in person, so another account in the same browser does not get it.
 * @structure draftOf(key) → { read, write, drop, moveTo }
 * @usage const draft = draftOf('offer-42'); draft.write(values); draft.read();
 * @version-history
 *   v0.84.0 — 2026-12-26 — A guest's draft follows them when they sign in, and leaves the guest key
 *     (security review portion 84).
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { accountNow } from '../_core/account-change.js';

/** @param {string} name  the app's `draftKey` */
export function draftOf(name) {
  // A sign-out does not change whose text it is: a session can end while the person writes.
  let who = accountNow();
  const keyOf = function (/** @type {string} */ person) { return 'ak.draft.' + person + '.' + name; };
  const key = function () { return keyOf(who); };
  const tried = function (/** @type {() => any} */ step) {
    try { return step(); } catch (e) { console.warn('[aimeat-atelier] the draft "' + name + '" is not kept in this browser:', e); return null; }
  };
  return {
    /**
     * Keep it for this person from now on. Answers whether it was another person's before. What a guest
     * wrote goes with the guest who signs in, and does not stay for the next guest; a draft the person
     * already had is not replaced by it.
     * @param {string} next
     */
    moveTo(next) {
      const other = !!who && who !== next;
      if (!who && next) {
        tried(function () {
          const guest = localStorage.getItem(keyOf(''));
          if (guest === null) return;
          if (localStorage.getItem(keyOf(next)) === null) localStorage.setItem(keyOf(next), guest);
          localStorage.removeItem(keyOf(''));
        });
      }
      who = next;
      return other;
    },
    /** What was kept, or null. @returns {any} */
    read() {
      return tried(function () {
        const kept = JSON.parse(localStorage.getItem(key()) || 'null');
        return kept && typeof kept === 'object' ? kept : null;
      });
    },
    write(/** @type {any} */ values) { tried(function () { localStorage.setItem(key(), JSON.stringify(values)); }); },
    drop() { tried(function () { localStorage.removeItem(key()); }); },
  };
}
