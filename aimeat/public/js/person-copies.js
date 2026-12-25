/**
 * @file person-copies.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node's own pages keep in this browser for one person: an unsent message, what
 *   was opened last, the broadcasts they sent. Each is kept under a key that names the person, so the
 *   next person who signs in at the same browser does not see it, and the first one finds it again.
 *
 *   It stays at Log out, unlike a copy under PRIVATE_COPY_PREFIX (services/auth.js), because an unsent
 *   message exists nowhere else.
 *
 *   WHAT WAS KEPT BEFORE THE KEYS NAMED A PERSON is settled once, when a page loads this module and
 *   before anybody can sign in on it. It goes to the person whose session this browser holds, when
 *   nothing in the browser names another person; in every other case it is removed.
 * @structure ownKey(base, person?) · readOwn(base) · writeOwn(base, text) · settleUnnamed()
 * @usage import { ownKey, readOwn, writeOwn } from '/js/person-copies.js';
 *   writeOwn('aimeat.recents', JSON.stringify(list));  const raw = readOwn('aimeat.recents');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { getGhii } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';

const PREFIX = 'aimeat.own|';
/** The keys that named no person: whole keys, and the prefixes of a key per conversation. */
const UNNAMED = ['aimeat.recents', 'aimeat.inbox.broadcasts'];
const UNNAMED_PREFIXES = ['aimeat.inbox.draft.', 'aimeat.agents-hub.draft.'];
/** The home page keeps one of these for each person who has opened it here (views/home/index.js). */
const HOME_PREFIX = 'aimeat.home.initialized.';

/**
 * The storage key of one thing of one person. '' when nobody is signed in: then nothing is kept.
 * A page that writes later (a delayed save) takes the key once, so a late write is still its person's.
 * @param {string} base
 * @param {string|null} [person] the GHII; the signed-in person when left out
 * @returns {string}
 */
export function ownKey(base, person = getGhii()) {
  return base && person ? `${PREFIX}${person}|${base}` : '';
}

/** The text kept for the signed-in person, or null. @param {string} base @returns {string|null} */
export function readOwn(base) {
  const key = ownKey(base);
  try { return key ? localStorage.getItem(key) : null; }
  catch (err) { swallowed('person-copies: read', err); return null; }
}

/** Keep a text for the signed-in person. @param {string} base @param {string} text */
export function writeOwn(base, text) {
  const key = ownKey(base);
  try { if (key) localStorage.setItem(key, text); }
  catch (err) { swallowed('person-copies: write', err); }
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
