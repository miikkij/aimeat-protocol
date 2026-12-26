/**
 * @file person-copies.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node's own pages keep in this browser for one person: an unsent message, what
 *   was opened last, the broadcasts they sent. Each is kept under a key that names the person, so the
 *   next person who signs in at the same browser does not see it.
 *
 *   It leaves the browser when the person logs out or deletes their account here, so the next person at a
 *   shared computer does not find the first one's text (Jouni, 2026-12-26; leave-browser.js says what goes).
 *   Until then it stays, also when the session only ended: an unsent message exists nowhere else, and its
 *   writer finds it again after the next sign-in.
 *
 *   WHAT WAS KEPT BEFORE THE KEYS NAMED A PERSON is settled once, when a page loads this module and
 *   before anybody can sign in on it. It goes to the person whose session this browser holds, when
 *   nothing in the browser names another person; in every other case it is removed.
 * @structure ownKey(base, person?) · readOwn(base) · writeOwn(base, text) · saveAt(key, text) · settleUnnamed()
 * @usage import { ownKey, readOwn, writeOwn } from '/js/person-copies.js';
 *   writeOwn('aimeat.recents', JSON.stringify(list));  const raw = readOwn('aimeat.recents');
 * @version-history
 *   v1.2.0 — 2026-12-26 — The hidden link cards of the messages are the person's own (security review portion 82).
 *   v1.1.0 — 2026-12-26 — What is kept leaves at Log out and with the account, and a late save writes
 *     nothing back: saveAt() (Jouni, 2026-12-26). It stayed at Log out before.
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { getGhii } from '/js/services/auth.js';
import { OWN_PREFIX, mayKeep } from '/js/leave-browser.js';
import { swallowed } from '/js/swallowed.js';

/** The keys that named no person: whole keys, and the prefixes of a key per conversation. */
const UNNAMED = ['aimeat.recents', 'aimeat.inbox.broadcasts', 'aimeat.inbox.linkcard.dismissed'];
const UNNAMED_PREFIXES = ['aimeat.inbox.draft.', 'aimeat.agents-hub.draft.'];
/** The home page keeps one of these for each person who has opened it here (views/home/index.js). */
const HOME_PREFIX = 'aimeat.home.initialized.';

/**
 * The storage key of one thing of one person. '' when nobody is signed in: then nothing is kept.
 * A page that writes later (a delayed save) takes the key once and writes with saveAt(), so a late write
 * is still its person's, and nothing is written for a person who logged out.
 * @param {string} base
 * @param {string|null} [person] the GHII; the signed-in person when left out
 * @returns {string}
 */
export function ownKey(base, person = getGhii()) {
  return base && person ? `${OWN_PREFIX}${person}|${base}` : '';
}

/** The text kept for the signed-in person, or null. @param {string} base @returns {string|null} */
export function readOwn(base) {
  const key = ownKey(base);
  try { return key ? localStorage.getItem(key) : null; }
  catch (err) { swallowed('person-copies: read', err); return null; }
}

/** Keep a text for the signed-in person. @param {string} base @param {string} text */
export function writeOwn(base, text) {
  saveAt(ownKey(base), text);
}

/**
 * Keep a text under a key ownKey() gave, or remove what is there when the text is empty. Nothing is
 * written once the key's person has logged out, in this tab or another.
 * @param {string} key '' keeps nothing
 * @param {string} text
 */
export function saveAt(key, text) {
  try {
    if (!key || !mayKeep(key.slice(OWN_PREFIX.length).split('|')[0])) return;
    if (text && text.trim()) localStorage.setItem(key, text); else localStorage.removeItem(key);
  } catch (err) { swallowed('person-copies: write', err); }
}

/** A stored record of the auth library, or null. */
function stored(key) {
  const v = JSON.parse(localStorage.getItem(key) || 'null');
  return v && typeof v === 'object' ? v : null;
}

/** Settle what was kept with no name. Runs when the module loads; a second run finds nothing. */
export function settleUnnamed() {
  if (typeof localStorage === 'undefined') return;
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) || '');
    const old = keys.filter((k) => UNNAMED.includes(k) || UNNAMED_PREFIXES.some((p) => k.startsWith(p)));
    if (!old.length) return;
    const session = stored('aimeat_session');
    const person = session?.ghii || '';
    const last = stored('aimeat_last_identity');
    const others = keys.filter((k) => k.startsWith(HOME_PREFIX)).map((k) => k.slice(HOME_PREFIX.length))
      .concat(last?.owner || [])
      .filter((owner) => owner !== session?.owner);
    for (const k of old) {
      const text = localStorage.getItem(k);
      if (person && !others.length && text !== null && localStorage.getItem(ownKey(k, person)) === null) {
        localStorage.setItem(ownKey(k, person), text);
      }
      localStorage.removeItem(k);
    }
  } catch (err) { swallowed('person-copies: settle', err); }
}

settleUnnamed();
