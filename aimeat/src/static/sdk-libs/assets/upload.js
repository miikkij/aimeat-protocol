/**
 * @file assets/upload.js
 * @description Putting a file where everyone can load it, and getting back the address a manifest
 *   entry carries.
 *
 *   THERE ARE TWO ADDRESSES FOR A STORED FILE AND ONLY ONE OF THEM IS FOR ASSETS.
 *   /v1/storage/<key> (which AIMEAT.storage.publicUrl builds) needs an Authorization header, so it
 *   works for the person who owns the file and for nobody else: a player who is signed out, or
 *   signed in as themselves, gets nothing. /v1/pub/<owner-ghii>/<key> is the anonymous read, and it
 *   is the address every asset in a manifest uses. That is why an asset is stored public unless the
 *   app or the node's operator says otherwise, and why anything else is called out at the time it
 *   is uploaded, rather than discovered as a broken sprite later.
 *
 *   THE APP SPACE FIRST, WHEN THE PAGE HAS ONE. With aimeat-app-space.js loaded, an app id on the
 *   page and a signed-in person who writes the space, the file goes to the space at
 *   assets/<kind>/<file> (assets/<key> when the app names a key) and the answer carries the space
 *   address, <node>/v1/apps/<appId>/space/files/<path>. A signed-out player reads it when the data
 *   map declares the folder `assets/` public. A 401 or 403 from the space (a person who is not a
 *   builder of the app) sends the file to the publisher's storage as before.
 *
 *   THE UPLOAD IS THE APP'S OWN CALL. This library never uploads on its own, never sweeps a
 *   folder, never retries in the background. The app hands it a file, it hands back an address.
 * @structure publicAddress() · upload(file, opts)
 * @usage
 *   const put = await AIMEAT.assets.upload(pngBlob, { app: 'ridge', key: 'ridge/hero.png' });
 *   lib.add('images', 'hero', { file: put.url, w: 32, h: 40, bytes: put.bytes });
 *   await lib.save();
 * @version-history
 *   2026-12-25 — A JPEG that holds the place where it was taken, stored where everybody can read it, is
 *     named in the console; the bytes are not changed (security review portion 57, decisions).
 *   2026-12-25 — A visibility other than public is kept: the app space's assets folder is public, so such a
 *     file goes to the person's own storage at the level that was named (security review portion 57).
 *   v1.3.0 — 2026-12-09 — upload() stores the file in the app's own space at assets/<kind>/<file>
 *     when the page has AIMEAT.appSpace with an app id and the signed-in person writes it, and
 *     answers the space address with a `?v=` stamp; 401 or 403 falls back to storage (app space
 *     phase 5). Base64 text is decoded to bytes for the space.
 *   v1.2.0 — 2026-10-18 — upload() sends visibility 'default' when the app named none, and the node
 *     applies its starting level for an app's upload (visibility.app_upload_default, code default
 *     public, plan doc-mvcn6c7e4e5q V5.2). A stored level other than public is warned about as before.
 *   v1.1.0 — 2026-09-13 — upload() returns the node's versioned address (`?v=` that changes on every
 *     write) when there is one, so re-uploading an asset under the same key reaches players at once
 *     instead of after the five-minute cache on /v1/pub.
 *   v1.0.0 — 2026-09-02 — Initial: the public upload and the /v1/pub address it answers with.
 */
import { refuse } from './manifest.js';
import { usableSpace, signedIn, fallsBack, spacePath, toBlob } from './space.js';
import { holdsPlace } from './photo-place.js';

/** The storage library, when the page loaded one. */
function storageLib() {
  const root = typeof window !== 'undefined' ? /** @type {any} */ (window).AIMEAT : null;
  return root && root.storage ? root.storage : null;
}

/**
 * The anonymous address of a stored file: what a player's browser asks for, with no header and no
 * account. Each path segment is encoded on its own, so a key with a slash in it stays a path.
 * @param {string} ownerGhii   the file owner, 'alice@node-id'
 * @param {string} key
 * @returns {string}
 */
export function publicAddress(ownerGhii, key) {
  const owner = encodeURIComponent(String(ownerGhii || ''));
  const path = String(key || '').split('/').map(encodeURIComponent).join('/');
  return '/v1/pub/' + owner + '/' + path;
}

/**
 * What a file is called in storage when the app did not say: the app's own folder, the kind, and
 * the file's name. It reads as a path in a listing, which is what makes a manifest base worth having.
 * @param {any} file
 * @param {{ app?: string, kind?: string, key?: string }} opts
 * @returns {string}
 */
function storageKey(file, opts) {
  if (opts.key) return String(opts.key);
  const name = (file && typeof file.name === 'string' && file.name) ? file.name : 'file-' + Date.now();
  const parts = [];
  if (opts.app) parts.push(String(opts.app));
  if (opts.kind) parts.push(String(opts.kind));
  parts.push(name);
  return parts.join('/');
}

/**
 * Say, at upload time, that an asset is not readable by every player.
 * @param {string} key
 * @param {string} level
 */
function warnNotPublic(key, level) {
  console.warn('[aimeat-assets] "' + key + '" is stored as ' + level + '. A player '
    + 'who is not you cannot read it, so a manifest entry pointing at it will draw nothing. '
    + 'Upload assets as public and keep saves private.');
}

/**
 * Say, once a photo is stored where everybody can read it, that it holds the place where it was taken.
 * The file itself is stored as it was given.
 * @param {any} file
 * @param {string} key  what the file is called when it has no name of its own
 */
async function warnPlace(file, key) {
  if (!(await holdsPlace(file))) return;
  console.warn('[aimeat-assets] "' + ((file && file.name) || key) + '" is a photo that holds the place '
    + 'where it was taken, and everybody can read it now. upload() keeps a file as it is; '
    + 'AIMEAT.picture.store() (aimeat-picture.js) removes the place from a photo before it stores it.');
}

/**
 * @typedef {object} UploadOptions
 * @property {string} [app]         the app this file belongs to, used to name it in storage
 * @property {string} [key]         the storage key, when the app names it itself
 * @property {string} [kind]        'images' | 'audio' | 'fonts' | …, a folder inside the app's
 * @property {'public'|'private'} [visibility]  when absent the node decides (public unless its
 *   operator chose otherwise), because a player has to read it
 * @property {string} [mime_type]
 */

/**
 * Upload one file and get back the address to write into the manifest. The bytes are stored as given,
 * the place in a photo included; a JPEG that has one and that everybody can read is named in the console.
 *
 * @param {File|Blob|string} file    a File, a Blob, or base64 text
 * @param {UploadOptions} [opts]
 * @returns {Promise<{ key: string, url: string, bytes: number }>}
 */
export async function upload(file, opts) {
  const o = opts || /** @type {UploadOptions} */ ({});
  // The assets folder of an app space is read by everybody, so it can hold only what may be public.
  const space = o.visibility && o.visibility !== 'public' ? null : usableSpace();
  if (space && typeof space.upload === 'function' && signedIn()) {
    const path = spacePath(file, o);
    const mimeType = o.mime_type || (file && /** @type {any} */ (file).type) || undefined;
    const blob = toBlob(file, mimeType);
    try {
      await space.upload(path, blob, mimeType ? { mimeType: mimeType } : undefined);
      await warnPlace(file, path);
      // The space serves a public file with five minutes of cache, like /v1/pub, so the address
      // carries this write's stamp: a re-upload under the same path reaches players at once.
      return {
        key: path,
        url: space.fileUrl(path) + '?v=' + Date.now().toString(36),
        bytes: typeof blob.size === 'number' ? blob.size : 0,
      };
    } catch (err) {
      if (!fallsBack(err)) throw err;
    }
  }
  const store = storageLib();
  if (!store || typeof store.upload !== 'function') {
    refuse('upload() needs the storage library. Add '
      + '<script src="/v1/libs/aimeat-storage.js"></script> to the page (after aimeat-auth.js), or '
      + 'upload the file another way and pass its /v1/pub/<owner>/<key> address to add() yourself.');
  }
  const key = storageKey(file, o);
  // The app's own visibility when it named one. Without it the storage library sends 'default'
  // (nodeDefault), and the node decides from its starting level for an app's upload
  // (visibility.app_upload_default, public unless the operator chose otherwise), so a node that
  // keeps everything signed-in can keep assets so too.
  const named = o.visibility;
  if (named && named !== 'public') warnNotPublic(key, named);

  /** @type {any} */
  const written = await store.upload(file, {
    key: key,
    visibility: named || undefined,
    nodeDefault: true,
    mime_type: o.mime_type || (file && /** @type {any} */ (file).type) || undefined,
  });
  const stored = written && written.visibility;
  if (!named && stored && stored !== 'public') warnNotPublic(key, stored);
  // An answer without a level is an older node's, which stored the file at the level named or as public.
  if ((stored || named || 'public') === 'public') await warnPlace(file, key);

  const owner = written && (written.owner_gaii || written.ownerGaii);
  // The VERSIONED address first. /v1/pub answers with five minutes of browser freshness and a
  // re-upload replaces the file under the same key, so a manifest carrying the plain address kept
  // drawing the old picture after the upload that replaced it. `versioned_url` is the same address
  // with `?v=<this write>`, which the node ignores and every cache treats as a new file.
  const url = (written && written.versioned_url)
    || (written && written.embed_url)
    || (owner ? publicAddress(owner, written.key || key) : '');
  if (!url) {
    refuse('the upload of "' + key + '" answered without an address. Nothing was written to the '
      + 'manifest; check the file in storage before trying again.');
  }
  return {
    key: (written && written.key) || key,
    url: url,
    bytes: (written && typeof written.size === 'number') ? written.size : 0,
  };
}
