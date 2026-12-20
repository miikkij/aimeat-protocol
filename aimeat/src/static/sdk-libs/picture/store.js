/**
 * @file picture/store.js
 * @description The storing step of aimeat-picture: a shrunk picture stored on the node through
 *   aimeat-storage (AIMEAT.storage.upload, one PUT of the raw bytes to a presigned upload address),
 *   answering its key and its address. The page loads aimeat-storage itself; this library does
 *   not bundle a second upload.
 * @structure store(blob, opts) · defaultKey(type, name) · extOf(type) · today() · newId()
 * @usage const s = await AIMEAT.picture.store(r.blob); // s.key, s.url
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */
import { pictureError, isBlob } from './errors.js';

/**
 * @typedef {{ key?: string, visibility?: 'private'|'public', name?: string }} StoreOptions
 *   key: the storage key; default pictures/yyyy-mm-dd/id.ext (the device's local date). visibility:
 *   'private' (default) or 'public'. name: a file name used in place of the id in the default key
 *   (its extension is replaced by the one of the encoded type; the same name on the same day writes
 *   over the earlier file).
 * @typedef {{ key: string, url: string, bytes: number, width?: number, height?: number }} StoreResult
 *   key: the key the node stored the file under. url: the node's address for it (versioned_url,
 *   else embed_url, else AIMEAT.storage.publicUrl). A private file's address loads in an img
 *   element only through AIMEAT.storage.viewUrl(url). bytes: the stored size. width, height: the
 *   pixel size, when the caller passed the result of shrink().
 */

/** The library a page loads for store() to work. */
const STORAGE_LIB = '/v1/libs/aimeat-storage.js';

/**
 * The file extension of an encoded type.
 * @param {string} type
 * @returns {string}
 */
function extOf(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'image/jpeg' || t === 'image/jpg') return 'jpg';
  if (t === 'image/png') return 'png';
  if (t === 'image/webp') return 'webp';
  const sub = t.split('/')[1] || '';
  return sub.replace(/[^a-z0-9]/g, '') || 'bin';
}

/**
 * The device's local date as yyyy-mm-dd: the day the person took the picture.
 * @returns {string}
 */
function today() {
  const d = new Date();
  const two = (/** @type {number} */ n) => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}

/**
 * A new id: AIMEAT.id() when a library put it in place, else crypto.randomUUID(), else a time and
 * random string (crypto.randomUUID exists only on an https page).
 * @returns {string}
 */
function newId() {
  const ns = /** @type {any} */ (window).AIMEAT;
  if (ns && typeof ns.id === 'function') return String(ns.id());
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/**
 * The default key of a picture: pictures/yyyy-mm-dd/id.ext, or the name in place of the id.
 * @param {string} type  the encoded MIME type
 * @param {string} [name]
 * @returns {string}
 */
export function defaultKey(type, name) {
  let base = '';
  if (typeof name === 'string' && name.trim()) {
    base = name.trim().replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80);
  }
  return 'pictures/' + today() + '/' + (base || newId()) + '.' + extOf(type);
}

/**
 * Store a picture on the node through AIMEAT.storage.upload and answer its key and address. Pass
 * the blob that shrink() answered (or that whole result, which adds width and height): the bytes
 * sent are exactly the bytes given, so a blob from shrink() carries no location data.
 *
 * Throws an Error with code STORAGE_NOT_LOADED when the page has not loaded aimeat-storage. An
 * upload the node refuses throws the error of AIMEAT.storage.upload (its message, code and status).
 * @param {Blob|{ blob: Blob, width?: number, height?: number }} blob
 * @param {StoreOptions} [opts]
 * @returns {Promise<StoreResult>}
 */
export async function store(blob, opts) {
  const ns = /** @type {any} */ (window).AIMEAT;
  const storage = ns && ns.storage;
  if (!storage || typeof storage.upload !== 'function') {
    throw pictureError('AIMEAT.picture.store needs the aimeat-storage library: load ' + STORAGE_LIB + ' on the page before storing', 'STORAGE_NOT_LOADED');
  }
  const given = /** @type {any} */ (blob);
  const data = isBlob(blob) ? blob : (given && given.blob);
  if (!isBlob(data)) throw new TypeError('AIMEAT.picture.store needs a Blob or the result of shrink()');
  const o = opts || {};
  const key = typeof o.key === 'string' && o.key ? o.key : defaultKey(data.type, o.name);
  const visibility = o.visibility === 'public' ? 'public' : 'private';
  const stored = (await storage.upload(data, { key, visibility, mime_type: data.type || undefined })) || {};
  const finalKey = typeof stored.key === 'string' && stored.key ? stored.key : key;
  const url = stored.versioned_url || stored.embed_url || (typeof storage.publicUrl === 'function' ? storage.publicUrl(finalKey) : '');
  /** @type {StoreResult} */
  const out = { key: finalKey, url: String(url || ''), bytes: typeof stored.size === 'number' ? stored.size : data.size };
  if (!isBlob(blob) && given && typeof given.width === 'number') out.width = given.width;
  if (!isBlob(blob) && given && typeof given.height === 'number') out.height = given.height;
  return out;
}
