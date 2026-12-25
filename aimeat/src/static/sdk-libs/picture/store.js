/**
 * @file picture/store.js
 * @description The storing step of aimeat-picture: a shrunk picture stored on the node through
 *   aimeat-storage (AIMEAT.storage.upload, one PUT of the raw bytes to a presigned upload address),
 *   answering its key and its address. The page loads aimeat-storage itself; this library does
 *   not bundle a second upload. A picture that shrink() did not make is encoded again first, so its
 *   location data is not stored (given.js says which files are stored as they are).
 * @structure store(blob, opts) · defaultKey(type, name) · extOf(type) · today() · newId()
 * @usage const s = await AIMEAT.picture.store(r.blob); // s.key, s.url
 * @version-history
 *   v1.2.0 — 2026-12-25 — A photo this browser cannot read is not stored as public without keepOriginal
 *     (security review portion 57, decisions).
 *   v1.1.0 — 2026-12-25 — A picture shrink() did not make is encoded again before it is stored;
 *     keepOriginal stores the bytes given, and the answer says `encoded` (security review portion 57).
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */
import { pictureError, isBlob } from './errors.js';
import { encodeGiven } from './given.js';
import { madeByShrink } from './shrink.js';

/**
 * @typedef {{ key?: string, visibility?: 'private'|'public', name?: string, keepOriginal?: boolean }} StoreOptions
 *   key: the storage key; default pictures/yyyy-mm-dd/id.ext (the device's local date). visibility:
 *   'private' (default) or 'public'. name: a file name used in place of the id in the default key
 *   (its extension is replaced by the one of the encoded type; the same name on the same day writes
 *   over the earlier file). keepOriginal: true stores exactly the bytes given, the location of a
 *   phone photo included.
 * @typedef {{ key: string, url: string, bytes: number, width?: number, height?: number, encoded: boolean }} StoreResult
 *   key: the key the node stored the file under. url: the node's address for it (versioned_url,
 *   else embed_url, else AIMEAT.storage.publicUrl). A private file's address loads in an img
 *   element only through AIMEAT.storage.viewUrl(url). bytes: the stored size. width, height: the
 *   pixel size stored, when the caller passed the result of shrink(). encoded: true when this library
 *   encoded the stored bytes, so they hold no metadata; false when they are the bytes given.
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
 * the blob that shrink() answered (or that whole result, which adds width and height), and exactly
 * those bytes are sent. Any other picture, such as the File of pick(), is encoded again first at its
 * own size and in its own type, which removes its location data; an SVG, a GIF, a moving picture and
 * a picture this browser cannot read are sent as they are, and the answer says encoded: false.
 *
 * Throws an Error with code STORAGE_NOT_LOADED when the page has not loaded aimeat-storage,
 * DECODE_FAILED when this browser cannot read a photo that would be public (store it as private, or
 * with keepOriginal: true), and ENCODE_FAILED when the browser cannot encode the picture again;
 * nothing is stored then. An upload
 * the node refuses throws the error of AIMEAT.storage.upload (its message, code and status).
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
  const source = isBlob(blob) ? blob : (given && given.blob);
  if (!isBlob(source)) throw new TypeError('AIMEAT.picture.store needs a Blob or the result of shrink()');
  const o = opts || {};
  const visibility = o.visibility === 'public' ? 'public' : 'private';
  /** @type {{ blob: Blob, encoded: boolean, width?: number, height?: number }} */
  const ready = o.keepOriginal === true ? { blob: source, encoded: madeByShrink(source) } : await encodeGiven(source, visibility);
  const data = ready.blob;
  const key = typeof o.key === 'string' && o.key ? o.key : defaultKey(data.type, o.name);
  const stored = (await storage.upload(data, { key, visibility, mime_type: data.type || undefined })) || {};
  const finalKey = typeof stored.key === 'string' && stored.key ? stored.key : key;
  const url = stored.versioned_url || stored.embed_url || (typeof storage.publicUrl === 'function' ? storage.publicUrl(finalKey) : '');
  /** @type {StoreResult} */
  const out = { key: finalKey, url: String(url || ''), bytes: typeof stored.size === 'number' ? stored.size : data.size, encoded: ready.encoded };
  if (!isBlob(blob) && given && typeof given.width === 'number') out.width = ready.width || given.width;
  if (!isBlob(blob) && given && typeof given.height === 'number') out.height = ready.height || given.height;
  return out;
}
