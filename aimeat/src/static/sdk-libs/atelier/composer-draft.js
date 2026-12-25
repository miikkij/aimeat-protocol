/**
 * @file atelier/composer-draft.js
 * @description The unfinished message of composer.js, kept in this browser until it is sent or discarded.
 *   It is kept for the signed-in person, so another account in the same browser does not get it.
 * @structure draftOf(key) → { read, write, drop, moveTo }
 * @usage const draft = draftOf('offer-42'); draft.write(values); draft.read();
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { accountNow } from '../_core/account-change.js';

/** @param {string} name  the app's `draftKey` */
export function draftOf(name) {
  // A sign-out does not change whose text it is: a session can end while the person writes.
  let who = accountNow();
  const key = function () { return 'ak.draft.' + who + '.' + name; };
  const tried = function (/** @type {() => any} */ step) {
    try { return step(); } catch (e) { console.warn('[aimeat-atelier] the draft "' + name + '" is not kept in this browser:', e); return null; }
  };
  return {
    /** Keep it for this person from now on. Answers whether it was another person's before. @param {string} next */
    moveTo(next) {
      const other = !!who && who !== next;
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
