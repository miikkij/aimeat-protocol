/**
 * @file app-space/index.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.appSpace: an app's own space, for the content every user of the app shares
 *   (pictures, sounds, game data, configuration). It belongs to the app's owner and is kept apart
 *   from anyone's personal memory: AIMEAT.data is the signed-in PERSON's memory, this is the APP's.
 *   Served as /v1/libs/aimeat-app-space.js; reads work without a sign-in for the parts the app's data
 *   map declares public, and everything else needs aimeat-auth.js loaded first.
 *
 *   The app's id comes from the page itself (the `#aimeat-app-ref` block the node injects), so the
 *   app never names it. On the app's preview (its draft origin) the node gives the session a draft
 *   token, and every call here works on the draft side by itself; the live app never sees the draft.
 *   Only the owner and the app's collaborators write. A team's data never belongs here: it goes in
 *   the team's organism.
 * @structure id · get · set · remove · list · fileUrl · upload · files · removeFile · usage
 * @usage
 *   <script src="https://aimeat.io/v1/libs/aimeat-auth.js"></script>
 *   <script src="https://aimeat.io/v1/libs/aimeat-app-space.js"></script>
 *   const level = await AIMEAT.appSpace.get('levels.one');            // null when there is none
 *   img.src = AIMEAT.appSpace.fileUrl('art/ship.png');                // a public part, for anyone
 *   await AIMEAT.appSpace.set('levels.one', { size: 3 });             // the owner or a collaborator
 *   await AIMEAT.appSpace.upload('art/ship.png', fileFromInput);      // the same
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { NODE_URL } from '../_core/config.js';
import { appRef } from '../_core/app-ref.js';
import { publicFetch } from '../_core/public-fetch.js';
import { attach } from '../_core/namespace.js';

/** The signed-in session, or null: a read of a public part needs none. */
function session() {
  const auth = window.AIMEAT && window.AIMEAT.auth;
  return auth && typeof auth.getSession === 'function' ? auth.getSession() : null;
}

function appId() {
  const ref = appRef();
  if (!ref || !ref.stableId) {
    throw Object.assign(new Error('This page names no app id: AIMEAT.appSpace works in an app served by an AIMEAT node.'), { code: 'NO_APP_ID' });
  }
  return ref.stableId;
}

const path = (rest) => '/v1/apps/' + encodeURIComponent(appId()) + '/space' + rest;
const filePath = (p) => String(p).split('/').map(encodeURIComponent).join('/');

function fail(res, fallback) {
  // The node's own sentence and its code: a refusal (DRAFT_ONLY, QUOTA_EXCEEDED, SECRET_IN_VALUE) is
  // one the app shows the person, never swallows.
  throw Object.assign(new Error((res && res.error && res.error.message) || fallback),
    { code: res && res.error ? res.error.code : undefined });
}

/** A call with the session when there is one, and a plain read without. Answers the envelope. */
async function call(rest, opts) {
  const s = session();
  if (s) return s.fetch(path(rest), opts);
  const res = await publicFetch(NODE_URL + path(rest), opts || {});
  return res.json();
}

const appSpace = {
  /** The app's stable id (`app_<uuidv7>`), or null on a page the node did not serve. */
  id() {
    const ref = appRef();
    return ref && ref.stableId ? ref.stableId : null;
  },

  /** One key's value, or null when the space holds none. Throws on any other refusal. */
  async get(key) {
    const res = await call('/keys/' + encodeURIComponent(key));
    if (res && res.ok) return res.data.value;
    if (res && res.error && res.error.code === 'NOT_FOUND') return null;
    return fail(res, 'Failed to read the app space');
  },

  /**
   * Write one key. `opts.expectedVersion` writes only when the key is at that version (0: only when
   * it does not exist yet). Answers `{ version }`.
   */
  async set(key, value, opts) {
    const body = { value: value };
    if (opts && typeof opts.expectedVersion === 'number') body.expected_version = opts.expectedVersion;
    const res = await call('/keys/' + encodeURIComponent(key), { method: 'PUT', body: JSON.stringify(body) });
    if (!res || !res.ok) fail(res, 'Failed to write the app space');
    return { version: res.data.version };
  },

  async remove(key) {
    const res = await call('/keys/' + encodeURIComponent(key), { method: 'DELETE' });
    if (!res || !res.ok) fail(res, 'Failed to delete from the app space');
    return true;
  },

  /** One page of keys (no values): `{ items: [{ key, size, version, updated_at }], next_cursor }`. */
  async list(opts) {
    const o = opts || {};
    const q = ['prefix', 'limit', 'cursor'].filter(k => o[k] !== undefined && o[k] !== null && o[k] !== '')
      .map(k => k + '=' + encodeURIComponent(o[k])).join('&');
    const res = await call('/keys' + (q ? '?' + q : ''));
    if (!res || !res.ok) fail(res, 'Failed to list the app space');
    return { items: res.data.items, next_cursor: res.data.next_cursor };
  },

  /** The address of one file, for an <img>, an <audio> or a fetch. A public part needs no sign-in. */
  fileUrl(p) {
    return NODE_URL + path('/files/' + filePath(p));
  },

  /**
   * Store one file (a File or a Blob). The node gives an address for the bytes, and they go there
   * in one PUT; the quota and the key check run when they land. Answers `{ path }`.
   */
  async upload(p, blob, opts) {
    const s = session();
    if (!s) throw Object.assign(new Error('Writing in the app space needs a sign-in.'), { code: 'AUTH_REQUIRED' });
    const type = (opts && opts.mimeType) || (blob && blob.type) || 'application/octet-stream';
    const res = await s.fetch(path('/upload-url'), { method: 'POST', body: JSON.stringify({ path: p, mime_type: type }) });
    if (!res || !res.ok) fail(res, 'Failed to start the upload');
    const put = await fetch(res.data.upload_url, { method: 'PUT', headers: { 'Content-Type': type }, body: blob });
    if (!put.ok) {
      // A refusal that is not JSON is named by its status alone.
      const body = /json/i.test(put.headers.get('content-type') || '') ? await put.json() : null;
      fail(body, 'The upload was refused (' + put.status + ')');
    }
    return { path: p };
  },

  /** One page of files under `opts.folder`: `{ items: [{ path, size, mime_type, created_at }], next_cursor }`. */
  async files(opts) {
    const o = opts || {};
    const q = ['folder', 'limit', 'cursor'].filter(k => o[k] !== undefined && o[k] !== null && o[k] !== '')
      .map(k => k + '=' + encodeURIComponent(o[k])).join('&');
    const res = await call('/files' + (q ? '?' + q : ''));
    if (!res || !res.ok) fail(res, 'Failed to list the app space files');
    return { items: res.data.items, next_cursor: res.data.next_cursor };
  },

  async removeFile(p) {
    const res = await call('/files/' + filePath(p), { method: 'DELETE' });
    if (!res || !res.ok) fail(res, 'Failed to delete the file');
    return true;
  },

  /** What the space holds and may hold, for the owner and the collaborators. */
  async usage() {
    const res = await call('/usage');
    if (!res || !res.ok) fail(res, 'Failed to read the app space use');
    return res.data;
  },
};

attach('appSpace', appSpace);
export default appSpace;
