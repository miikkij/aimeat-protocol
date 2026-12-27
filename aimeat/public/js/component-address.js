/**
 * @file public/js/component-address.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a page names an extension or a cortex. Two of them can have the same short name on
 *   one node (`notes`, held by one account, and `alice/notes`), so the short name is a word to read and
 *   never what a call, a key or a state is kept under.
 *
 *   A record of GET /v1/extensions, /v1/cortex and their detail reads has three names beside `name`
 *   (src/services/component-address/address.ts, nameFieldsOf):
 *   - `full_name`, `<owner>/<name>`: the exact address, which reaches that one record from every session.
 *     A plain name does not: on a management call it means the caller's own first.
 *   - `stored_name`: the key the node keeps it under, the plain name or `<owner>/<name>`. The memory area
 *     `ext:<stored name>` and a scheduler job's `extensionName` are written with it.
 *   - `owner`: the account.
 *   An answer without the fields (an older node) falls back to `name`.
 * @structure addressOf · storedNameOf · sharedNames · isShared · shownName · callName · findByAddress
 * @usage
 *   import { addressOf, sharedNames, shownName } from '/js/component-address.js';
 *   await deactivateExtension(addressOf(ext));
 *   const shared = sharedNames(list);
 *   html`<${Row} key=${addressOf(ext)}>${shownName(ext, shared)}<//>`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: a page acted on the short name, so one row's button could reach another
 *     account's extension or cortex.
 */

/** @typedef {{ name: string, full_name?: string, stored_name?: string, installedBy?: string, installed_by?: string }} ComponentRow */

/** The exact address: what every call takes, and what every key and open or busy state is kept under. */
export const addressOf = (/** @type {ComponentRow} */ rec) => rec.full_name || rec.name;

/** The key the node keeps the record under: its memory area is `ext:<this>`, a job's `extensionName` is this. */
export const storedNameOf = (/** @type {ComponentRow} */ rec) => rec.stored_name || rec.name;

/** The name without its account: the cortex list answers `name` with the account when it is stored so. */
const shortOf = (/** @type {ComponentRow} */ rec) => String(rec.name || '').split('/').pop() || '';

/**
 * The short names that more than one record of a list has. Read once per list and handed to shownName and
 * callName, so a long list is not compared with itself for every row.
 * @param {ComponentRow[]} list
 * @returns {Set<string>}
 */
export function sharedNames(list) {
  const seen = new Set();
  const twice = new Set();
  for (const rec of list || []) {
    const short = shortOf(rec);
    if (seen.has(short)) twice.add(short); else seen.add(short);
  }
  return twice;
}

/** True when another record of the list has this one's short name. */
export const isShared = (/** @type {ComponentRow} */ rec, /** @type {Set<string>} */ shared) => shared.has(shortOf(rec));

/** The name a person reads where nothing beside it says whose it is: the full one for a shared short name. */
export const shownName = (/** @type {ComponentRow} */ rec, /** @type {Set<string>} */ shared) =>
  (isShared(rec, shared) ? addressOf(rec) : rec.name);

/**
 * The name in an address a person copies into an app or a request (`/v1/ext/<this>/...`, encoded as one
 * segment): the stored name, which is the plain one for a record that has it, and the full one when the
 * list has the short name twice, because a plain name in an app may mean the app owner's own.
 */
export const callName = (/** @type {ComponentRow} */ rec, /** @type {Set<string>} */ shared) =>
  (isShared(rec, shared) ? addressOf(rec) : storedNameOf(rec));

/**
 * The record an id from elsewhere names (the menu find, a link's `open`): the exact address, else a plain
 * name as a link made before the address was in it has: `isOwn`'s record first, then any of that name.
 * @template {ComponentRow} T
 * @param {T[]} list
 * @param {string} id
 * @param {(rec: T) => boolean} isOwn
 * @returns {T | undefined}
 */
export function findByAddress(list, id, isOwn) {
  const named = (list || []).filter((rec) => rec.name === id);
  return (list || []).find((rec) => addressOf(rec) === id) || named.find(isOwn) || named[0];
}
