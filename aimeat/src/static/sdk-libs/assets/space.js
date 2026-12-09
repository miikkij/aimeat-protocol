/**
 * @file assets/space.js
 * @description The app's own space (AIMEAT.appSpace, /v1/libs/aimeat-app-space.js) as the home of
 *   the manifest and the files, when the page has one.
 *
 *   THE SPACE IS USED ONLY WHEN THE PAGE LOADED IT AND NAMES AN APP ID. This library does not bundle
 *   its own app space client: an app that does not load aimeat-app-space.js makes no request here
 *   and keeps the old path (the publisher's public memory key and storage) unchanged.
 *
 *   A WRITE THAT THE SPACE REFUSES FOR WHO IS ASKING FALLS BACK. A 401 or 403 (a person who is not a
 *   builder of the app, a drafter on the live side, an agent without app:write) and a missing app
 *   (APP_NOT_FOUND) send the write to the old path. Any other refusal (QUOTA_EXCEEDED,
 *   SECRET_IN_VALUE, VERSION_CONFLICT) is thrown, because writing somewhere else would hide it.
 *
 *   THE DATA MAP IS NOT WRITTEN HERE. Who reads a part of the space is the app's data map (its
 *   `space.parts`), which is the owner's statement about the app's data and is replaced whole by
 *   PUT /v1/datamap/apps/<owner>/<file>. publicParts() reads the space signed out, with no token,
 *   and answers which of the two parts this library uses a signed-out player cannot read.
 * @structure SPACE_KEY · SPACE_FOLDER · PUBLIC_PARTS · signedIn · usableSpace · fallsBack ·
 *   spacePath · toBlob · publicParts
 * @usage
 *   const space = usableSpace();
 *   if (space && signedIn()) await space.set(SPACE_KEY, manifest);
 * @version-history
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5, item 5).
 */
import { NODE_URL } from '../_core/config.js';

/** The space key that holds the manifest. */
export const SPACE_KEY = 'assets';

/** The space folder that holds the files: assets/<kind>/<file>. */
export const SPACE_FOLDER = 'assets/';

/** The two parts of the data map's `space.parts` that make the manifest and the files public. */
export const PUBLIC_PARTS = [
  { kind: 'keys', prefix: SPACE_KEY, audience: 'public' },
  { kind: 'files', prefix: SPACE_FOLDER, audience: 'public' },
];

/** Refusal codes that say this caller does not write the space, so the old path is used. */
const FALLBACK_CODES = [
  'AUTH_REQUIRED', 'UNAUTHORIZED', 'SIGN_IN_REQUIRED', 'FORBIDDEN', 'DRAFT_ONLY', 'SCOPE_DENIED',
  'APP_NOT_FOUND', 'NO_APP_ID',
];

/** A path segment the app space takes: letters, digits, '.', '_' and '-', starting with a letter or digit. */
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** @returns {any} window.AIMEAT, or null outside a browser */
function root() {
  return typeof window !== 'undefined' ? /** @type {any} */ (window).AIMEAT || null : null;
}

/**
 * Is somebody signed in on this page. A read with AIMEAT.data.get() throws without a session, and a
 * write to the space needs one, so the callers ask first instead of collecting a refusal.
 * @returns {boolean}
 */
export function signedIn() {
  const r = root();
  const auth = r && r.auth;
  if (!auth || typeof auth.getSession !== 'function') return false;
  try {
    return !!auth.getSession();
  } catch (err) {
    // getSession() throws only on a broken auth library: logged, then read as no session.
    console.warn('[aimeat-assets] auth.getSession failed, reading as a guest:', err);
    return false;
  }
}

/**
 * AIMEAT.appSpace when the page loaded it and the page names an app id; null otherwise.
 * @returns {any}
 */
export function usableSpace() {
  const r = root();
  const space = r && r.appSpace;
  if (!space || typeof space.id !== 'function') return null;
  try {
    return space.id() ? space : null;
  } catch (err) {
    // id() throws only on a broken app-space library: logged, then the old path is used.
    console.warn('[aimeat-assets] AIMEAT.appSpace.id failed, using the old path:', err);
    return null;
  }
}

/**
 * Does this refusal mean the caller does not write the space, so the old path takes the write.
 * @param {any} err
 * @returns {boolean}
 */
export function fallsBack(err) {
  return !!err && FALLBACK_CODES.indexOf(err.code) >= 0;
}

/**
 * One path segment in the form the app space takes. Characters it does not take become '-'.
 * @param {string} raw
 * @returns {string}
 */
function segment(raw) {
  let s = String(raw).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 100);
  if (!SEGMENT_RE.test(s)) s = 'file-' + Date.now();
  return s;
}

/**
 * Where a file goes in the space: assets/<kind>/<name>, the name being the key the app named or
 * else the file's own name. A key that already starts with assets/ is taken as the whole path. The
 * app's name is not part of the path, because the space belongs to the app already.
 * @param {any} file
 * @param {{ kind?: string, key?: string }} opts
 * @returns {string}
 */
export function spacePath(file, opts) {
  const kind = opts.kind ? String(opts.kind) + '/' : '';
  let rest;
  if (opts.key) {
    rest = String(opts.key).replace(/^\/+/, '');
    rest = rest.indexOf(SPACE_FOLDER) === 0 ? rest.slice(SPACE_FOLDER.length) : kind + rest;
  } else {
    const name = (file && typeof file.name === 'string' && file.name) ? file.name : 'file-' + Date.now();
    rest = kind + name;
  }
  const parts = rest.split('/').filter(function (p) { return p && p !== '.' && p !== '..'; }).map(segment);
  return SPACE_FOLDER + parts.join('/');
}

/**
 * The bytes AIMEAT.appSpace.upload() sends: a Blob as it is, base64 text decoded.
 * @param {File|Blob|string} file
 * @param {string} [mimeType]
 * @returns {Blob}
 */
export function toBlob(file, mimeType) {
  if (typeof file !== 'string') return /** @type {Blob} */ (file);
  const text = atob(file.replace(/^data:[^,]*,/, ''));
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

/**
 * Whether a signed-out player reads one address of the space's live side: a 2xx or a 404 is a read
 * the data map allows, AUTH_REQUIRED is a part that is not public, anything else is unknown (null),
 * such as a node that shows its content to signed-in accounts only.
 * @param {string} url
 * @returns {Promise<boolean|null>}
 */
async function readableSignedOut(url) {
  try {
    const res = await fetch(url, { method: 'GET', credentials: 'omit' });
    if ((res.status >= 200 && res.status < 300) || res.status === 404) return true;
    if (res.status !== 401) return null;
    const body = await res.json().catch(function (err) {
      console.warn('[aimeat-assets] the 401 answer had no JSON body:', err);
      return null;
    });
    return body && body.error && body.error.code === 'AUTH_REQUIRED' ? false : null;
  } catch (err) {
    // The check could not be made (network): unknown, and save() says nothing about the part.
    console.warn('[aimeat-assets] could not check whether a signed-out player reads', url, err);
    return null;
  }
}

/**
 * Which of the two parts this library uses a signed-out player reads on the live side, asked with
 * two plain reads and no token. `declare` lists the `space.parts` entries still missing.
 * @param {string} appId
 * @returns {Promise<{ public: { keys: boolean|null, files: boolean|null }, declare?: any[] }>}
 */
export async function publicParts(appId) {
  const base = NODE_URL + '/v1/apps/' + encodeURIComponent(appId) + '/space';
  const [keys, files] = await Promise.all([
    readableSignedOut(base + '/keys/' + SPACE_KEY),
    readableSignedOut(base + '/files/' + SPACE_FOLDER + 'public-check.txt'),
  ]);
  /** @type {{ public: { keys: boolean|null, files: boolean|null }, declare?: any[] }} */
  const out = { public: { keys: keys, files: files } };
  const missing = PUBLIC_PARTS.filter(function (p) { return (p.kind === 'keys' ? keys : files) === false; });
  if (missing.length) out.declare = missing.map(function (p) { return Object.assign({}, p); });
  return out;
}
