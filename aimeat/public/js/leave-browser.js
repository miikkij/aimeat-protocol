/**
 * @file leave-browser.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What leaves this browser with a person. At Log out: their unsent messages, what they
 *   opened last, the words of the broadcasts they sent (the kind, the time and the id stay, because this
 *   browser holds the only way back to a broadcast's results), and every private copy. When they delete
 *   their account here, everything kept under their name (Jouni, 2026-12-26).
 *
 *   A session that only ended (it expired, or the node ended it) is not a log out: the person did not
 *   leave, and their unsent message stays for them. Another person's things are never touched.
 *
 *   AFTER THE LOG OUT NOTHING IS WRITTEN BACK. A page saves a message a moment after the last key, and
 *   another open tab still draws the person until it asks the node. Both ask mayKeep() at the write. The
 *   other tabs hear of the log out through the browser's storage event, from a record that is written
 *   and removed at once, so nothing that names the person is left behind.
 *
 *   Every sign-out calls leaveBrowser: the sign-in library (sdk-libs/auth/sign-out-device.js, which bundles
 *   this file), the SPA (services/auth.js, for this page's own memory), the sign-out an app asks the node's
 *   page for (src/static/app-frame-core.js) and "Use another account" (sign-in-return.js). It imports
 *   nothing, because pages without an importmap load it too.
 * @structure OWN_PREFIX · PRIVATE_COPY_PREFIX · personOf(session) · personIn(text) · storedPerson() ·
 *   leaveBrowser(person, opts?) · mayKeep(person)
 * @usage import { leaveBrowser, storedPerson } from '/js/leave-browser.js';
 *   const who = storedPerson();  …sign out…  leaveBrowser(who);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: unsent messages leave at Log out and with the account (Jouni, 2026-12-26).
 */

/** Before the person's name in the key of everything a page keeps for one person (person-copies.js). */
export const OWN_PREFIX = 'aimeat.own|';
/** Before the key of a copy a page keeps to draw itself before the server answers (services/auth.js). */
export const PRIVATE_COPY_PREFIX = 'aimeat.private.';

const BROADCASTS = 'aimeat.inbox.broadcasts';
const SESSION = 'aimeat_session';
/** Written and removed at once: the other tabs of this browser hear it as a storage event. */
const LEFT = 'aimeat.left';

/** Who logged out while this page was open, and has not signed in again since. @type {Set<string>} */
const left = new Set();

/**
 * The name a session's things are kept under, '' for no session.
 * @param {{ ghii?: string|null, owner?: string|null }|null|undefined} session
 * @returns {string}
 */
export function personOf(session) {
  return session?.ghii || (session?.owner ? session.owner + '@unknown' : '');
}

/** The person a stored sign-in record names. @param {string|null} text the record as stored @returns {string} */
export function personIn(text) {
  try { return personOf(JSON.parse(text || 'null')); }
  catch (err) { console.warn('[aimeat] a stored sign-in record could not be read:', err); return ''; }
}

/** The same for the record under a key. @param {string} key @returns {string} */
const personAt = (key) => personIn(localStorage.getItem(key));

/**
 * Whose browser this is now: the stored session, else the last person who signed in here. Read it
 * before a sign-out removes both.
 * @returns {string}
 */
export function storedPerson() {
  return typeof localStorage === 'undefined' ? '' : personAt(SESSION) || personAt('aimeat_last_identity');
}

/** The list of sent broadcasts without their words, or null when the text is no such list. */
function withoutWords(text) {
  try { return JSON.stringify(JSON.parse(text).map(({ id, type, createdAt }) => ({ id, type, createdAt }))); }
  catch (err) { console.warn('[aimeat] the list of sent broadcasts could not be read, so it goes:', err); return null; }
}

/** Remove what goes, and refuse what this page would still write for the person. */
function drop(person, account) {
  if (person) left.add(person);
  const mine = `${OWN_PREFIX}${person}|`;
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) || '');
  for (const key of keys) {
    if (!key.startsWith(PRIVATE_COPY_PREFIX) && !(person && key.startsWith(mine))) continue;
    const rest = !account && key === mine + BROADCASTS ? withoutWords(localStorage.getItem(key) || '') : null;
    if (rest) localStorage.setItem(key, rest); else localStorage.removeItem(key);
  }
}

/**
 * The person leaves this browser: they logged out, or (`account`) deleted their account here. The
 * other tabs do the same.
 * @param {string|null|undefined} person their GHII, from storedPerson() or personOf(session)
 * @param {{ account?: boolean }} [opts]
 */
export function leaveBrowser(person, { account = false } = {}) {
  if (typeof localStorage === 'undefined') return;
  try {
    drop(person || '', account);
    if (!person) return;
    localStorage.setItem(LEFT, JSON.stringify({ person, account }));
    localStorage.removeItem(LEFT);
  } catch (err) { console.warn('[aimeat] what this browser kept of the person could not be removed:', err); }
}

/**
 * Whether a page may still write something for this person here: not after they logged out, until the
 * browser's session is theirs again.
 * @param {string} person
 * @returns {boolean}
 */
export function mayKeep(person) {
  if (left.has(person) && personAt(SESSION) === person) left.delete(person);
  return !left.has(person);
}

// Another tab of this browser. globalThis: the unit tests load this file where there is no window.
globalThis.addEventListener?.('storage', (e) => {
  if (e.key !== LEFT || !e.newValue) return;
  try {
    const { person, account } = JSON.parse(e.newValue);
    if (person && personAt(SESSION) !== person) drop(person, account === true);   // not when they are back already
  } catch (err) { console.warn('[aimeat] the log out in another tab could not be followed here:', err); }
});
