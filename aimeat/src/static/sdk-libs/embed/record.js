/**
 * @file embed/record.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The signed-in person's memory record of one framed application, key `embed.<host>`,
 *   value `{ app, id, granted, grantedAt, items: { <name>: { value, updatedAt } } }`. Every change
 *   is written on the version it was read at (POST /v1/memory with expected_version, 0 for a record
 *   that does not exist yet), and a VERSION_CONFLICT reads the record again and applies the change
 *   again, so two tabs that write at the same time both keep their write. The record is private.
 *   The calls go through the signed-in session (aimeat-auth's session.fetch, _core/session.js), the
 *   same routes AIMEAT.data.get, set and delete use.
 * @structure readRecord(key) · changeRecord(key, change) · deleteRecord(key) · listRecords() · isRecord(v)
 * @usage import { readRecord, changeRecord } from './record.js';
 * @version-history
 *   v1.0.0 - 2026-12-15 - Initial: the host side of msc-host/1.
 */
import { makeSession } from '../_core/session.js';
import { EmbedError, KEY_PREFIX } from './rules.js';

const { authFetch } = makeSession('aimeat-embed.js');

/** How many times a change is tried when another tab wrote the record in between. */
const TRIES = 5;

/**
 * @typedef {Object} AppItem
 * @property {unknown} value
 * @property {string} updatedAt
 */

/**
 * @typedef {Object} AppRecord
 * @property {string} app        The application's origin.
 * @property {string} id         The person's identifier for this application.
 * @property {string[]} granted  The capabilities the person allowed.
 * @property {string} grantedAt
 * @property {Record<string, AppItem>} items
 */

/**
 * Whether a stored value has the shape of an application record.
 * @param {any} v
 * @returns {boolean}
 */
export function isRecord(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.app === 'string'
    && typeof v.id === 'string' && Array.isArray(v.granted)
    && !!v.items && typeof v.items === 'object' && !Array.isArray(v.items);
}

/**
 * The node's refusal as a `failed` answer, with its sentence.
 * @param {any} res
 * @param {string} fallback
 * @returns {EmbedError}
 */
function failed(res, fallback) {
  const e = res && res.error;
  return new EmbedError('failed', (e && e.message) || fallback);
}

/**
 * Read the record and its version. `record` is null when the key does not exist; a stored value
 * that is not an application record is a `failed` refusal, so nothing writes over it.
 * @param {string} key
 * @returns {Promise<{ record: AppRecord|null, version: number }>}
 */
export async function readRecord(key) {
  const res = await authFetch('/v1/memory/' + encodeURIComponent(key) + '?soft=1');
  if (!res || !res.ok) {
    if (res && res.error && res.error.code === 'NOT_FOUND') return { record: null, version: 0 };
    throw failed(res, 'The record ' + key + ' could not be read.');
  }
  const d = res.data || {};
  if (d.exists === false || (d.value == null && !d.exists)) return { record: null, version: 0 };
  if (!isRecord(d.value)) throw new EmbedError('failed', 'The record ' + key + ' is not an application record, and it was left as it is.');
  return { record: /** @type {AppRecord} */ (d.value), version: typeof d.version === 'number' ? d.version : 0 };
}

/**
 * Change the record on the version it was read at. `change(current)` returns the new record, or
 * null when nothing needs writing; it may throw an EmbedError, which is passed on. On a version
 * conflict the record is read again and `change` runs again on the newer copy.
 * @template T
 * @param {string} key
 * @param {(current: AppRecord|null) => { record: AppRecord, result: T } | { record: null, result: T }} change
 * @returns {Promise<T>}
 */
export async function changeRecord(key, change) {
  for (let i = 0; i < TRIES; i++) {
    const { record, version } = await readRecord(key);
    const next = change(record ? JSON.parse(JSON.stringify(record)) : null);
    if (!next.record) return next.result;
    const res = await authFetch('/v1/memory', {
      method: 'POST',
      body: JSON.stringify({ key, value: next.record, visibility: 'private', expected_version: record ? version : 0 }),
    });
    if (res && res.ok) return next.result;
    if (!(res && res.error && res.error.code === 'VERSION_CONFLICT')) throw failed(res, 'The record ' + key + ' could not be written.');
  }
  throw new EmbedError('failed', 'The record ' + key + ' changed in another tab ' + TRIES + ' times in a row. Try again.');
}

/**
 * Delete the record. True when it was there.
 * @param {string} key
 * @returns {Promise<boolean>}
 */
export async function deleteRecord(key) {
  const res = await authFetch('/v1/memory/' + encodeURIComponent(key), { method: 'DELETE' });
  if (res && res.ok) return true;
  if (res && res.error && res.error.code === 'NOT_FOUND') return false;
  throw failed(res, 'The record ' + key + ' could not be deleted.');
}

/**
 * Every application record of the signed-in person, with its key.
 * @returns {Promise<Array<{ key: string, record: AppRecord }>>}
 */
export async function listRecords() {
  const res = await authFetch('/v1/memory?prefix=' + encodeURIComponent(KEY_PREFIX));
  if (!res || !res.ok) throw failed(res, 'The application records could not be listed.');
  const items = (res.data && res.data.items) || [];
  /** @type {Array<{ key: string, record: AppRecord }>} */
  const out = [];
  for (const it of items) {
    if (it && typeof it.key === 'string' && it.key.indexOf(KEY_PREFIX) === 0 && isRecord(it.value)) {
      out.push({ key: it.key, record: it.value });
    }
  }
  return out;
}
