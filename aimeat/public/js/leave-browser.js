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
 *
 *   A TAB'S OWN STORE (the open place, a wish on its way to the chat, the password token of a shared page)
 *   goes at Log out too. When another person signs in with no Log out before it, the first person's part
 *   is put away under their name and given back when they return (settleTab).
 *
 *   A NOTE OR A SHARE THAT WAITS FOR THE CHAT stays with its writer, also after a Log out, and nobody else
 *   is shown it (Jouni, 2026-12-26). It goes with the account.
 * @structure OWN_PREFIX · PRIVATE_COPY_PREFIX · personOf(session) · personIn(text) · storedPerson() ·
 *   settleTab() · openIntake() · eachIntake(each) · nameIntake(person) · leaveBrowser(person, opts?) · mayKeep(person)
 * @usage import { leaveBrowser, storedPerson } from '/js/leave-browser.js';
 *   const who = storedPerson();  …sign out…  leaveBrowser(who);
 * @version-history
 *   v1.1.0 — 2026-12-26 — The tab's own store, the memory page's collection, the agents page's keys and the notes
 *     that wait for the chat (security review portion 82; Jouni, 2026-12-26).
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

/** The memory page's collection as it was kept before its key named the person as ownKey() does. */
const LEAVE_KEYS = ['aimeat.mem.cart.'];
/**
 * How the person likes the agents page (the order, the folded groups, what they have looked at) and that
 * they have a home here. It is no content of theirs, so it stays at a Log out and goes with the account.
 */
const ACCOUNT_KEYS = ['aimeat-agent-order:', 'aimeat-agent-groups-collapsed:', 'aimeat-agent-seen:', 'aimeat-agent-fold:', 'aimeat.home.initialized.'];
/** "Later" to an offer about one agent; the key ends with the agent's name and names no person. */
const OFFER_KEYS = 'aimeat.home.appOffer.';

/** What a tab keeps to open the right place, and an unsent wish; a key that ends with a dot is a prefix. */
const TAB_KEYS = [
  'aimeat.wish', 'aimeat.landing.builder', 'aimeat.pwv.st.', 'aimeat.ws.', 'aimeat.org.', 'aimeat.open.item', 'aimeat.inbox.open',
  'aimeat.agents.open', 'aimeat.access.focus', 'aimeat.mem.groups.collapsed', 'aimeat.kyc.organism', 'aimeat.home-task.', 'aimeat-profile-tab',
];
/** Whose the open things of this tab are. */
const TAB_PERSON = 'aimeat.tab.person';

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

/** The keys of a browser store. @param {Storage} store @returns {string[]} */
const keysOf = (store) => Array.from({ length: store.length }, (_, i) => store.key(i) || '');

/** This tab's store, or null: a worker and the unit tests have none, and a browser may refuse it. */
function tabStore() {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; }
  catch (err) { console.warn('[aimeat] this tab\'s storage could not be opened:', err); return null; }
}

/** Whether the key is the person's own in one of the kinds of keys that name the account. */
function names(kinds, person, key) {
  const owner = person.slice(0, person.lastIndexOf('@'));
  return !!owner && kinds.some((kind) => key === kind + owner || key.startsWith(`${kind}${owner}:`));
}

/** Remove what goes, and refuse what this page would still write for the person. */
function drop(person, account) {
  if (person) left.add(person);
  const mine = `${OWN_PREFIX}${person}|`;
  for (const key of keysOf(localStorage)) {
    const theirs = !!person && (key.startsWith(mine) || names(LEAVE_KEYS, person, key)
      || (account && (names(ACCOUNT_KEYS, person, key) || key.startsWith(OFFER_KEYS))));
    if (!key.startsWith(PRIVATE_COPY_PREFIX) && !theirs) continue;
    const rest = !account && key === mine + BROADCASTS ? withoutWords(localStorage.getItem(key) || '') : null;
    if (rest) localStorage.setItem(key, rest); else localStorage.removeItem(key);
  }
  if (person) dropTab(person);
}

// ── This tab: where the person was, a wish on its way to the chat, the password token of a shared page ──

const isTabKey = (key) => TAB_KEYS.some((k) => key === k || (k.endsWith('.') && key.startsWith(k)));

/** What this tab holds of a person who leaves: what is put away for them, and what is open when the tab is theirs. */
function dropTab(person) {
  const tab = tabStore();
  if (!tab) return;
  const whose = tab.getItem(TAB_PERSON);
  const open = !whose || whose === person;
  for (const key of keysOf(tab)) {
    if (key.startsWith(`${OWN_PREFIX}${person}|`) || (open && isTabKey(key))) tab.removeItem(key);
  }
  if (open) tab.removeItem(TAB_PERSON);
}

/**
 * What a tab holds follows the person whose session the browser holds. When it is not theirs any more,
 * their part is put away under their name; it is given back when they return, and nobody else reads it.
 * What is made while nobody is signed in belongs to whoever signs in next: a visitor's wish goes on to
 * the chat of the account they make. Call it before anything reads the tab for a person.
 */
export function settleTab() {
  const tab = tabStore();
  if (!tab || typeof localStorage === 'undefined') return;
  try {
    const person = personAt(SESSION);
    const whose = tab.getItem(TAB_PERSON) || '';
    if (person === whose) return;
    if (whose) {
      for (const key of keysOf(tab).filter(isTabKey)) {
        tab.setItem(`${OWN_PREFIX}${whose}|${key}`, tab.getItem(key) || '');
        tab.removeItem(key);
      }
      tab.removeItem(TAB_PERSON);
      // What came from the share sheet has no name yet, and it is theirs.
      void nameIntake(whose);
    }
    if (!person) return;
    const mine = `${OWN_PREFIX}${person}|`;
    for (const key of keysOf(tab).filter((k) => k.startsWith(mine))) {
      const open = key.slice(mine.length);
      // What the person made since is newer.
      if (tab.getItem(open) === null) tab.setItem(open, tab.getItem(key) || '');
      tab.removeItem(key);
    }
    tab.setItem(TAB_PERSON, person);
  } catch (err) { console.warn('[aimeat] what this tab holds could not be sorted by person:', err); }
}

// ── The notes and shares that wait for the chat (the contract is in intake.js) ──

const INTAKE = 'items';

/** The queue's database. @returns {Promise<IDBDatabase>} */
export function openIntake() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('aimeat-intake', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(INTAKE)) req.result.createObjectStore(INTAKE, { autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Go through the queue in one transaction. `each` gets the cursor of every item, oldest first.
 * @param {(cursor: any) => void} each
 * @returns {Promise<void>}
 */
export async function eachIntake(each) {
  const db = await openIntake();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(INTAKE, 'readwrite');
      const req = tx.objectStore(INTAKE).openCursor();
      req.onsuccess = () => { const cursor = req.result; if (cursor) { each(cursor); cursor.continue(); } };
      tx.oncomplete = () => resolve(undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

/** An item without a writer gets this one. A note stays with its writer (Jouni, 2026-12-26). */
function nameItem(cursor, person) {
  if (cursor.value.by) return cursor.value;
  const item = { ...cursor.value, by: person };
  cursor.update(item);
  return item;
}

/**
 * Name the writer of every item that has none: `person`, whose browser this is.
 * @param {string} person
 * @returns {Promise<void>}
 */
export async function nameIntake(person) {
  if (!person || typeof indexedDB === 'undefined') return;
  try { await eachIntake((cursor) => { nameItem(cursor, person); }); }
  catch (err) { console.warn('[aimeat] the notes that wait for the chat could not be given their writer:', err); }
}

/** The account is gone: its items go, with those that had no writer in its browser. @param {string} person */
async function forgetIntake(person) {
  if (typeof indexedDB === 'undefined') return;
  try { await eachIntake((cursor) => { if (!cursor.value.by || cursor.value.by === person) cursor.delete(); }); }
  catch (err) { console.warn('[aimeat] the notes that waited for the chat could not be removed:', err); }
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
    void (account ? forgetIntake(person) : nameIntake(person));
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
