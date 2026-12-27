/**
 * @file public/js/services/organisms.images.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Document/image storage helpers for organism workspaces — blob→base64/dataURL, upload
 *   to private storage, session-token fetch, per-image visibility, and the markdown embed rewriter
 *   (public → /v1/pub, otherwise → /v1/storage). Extracted from organisms.js.
 * @usage import { uploadImage, uploadFile, extractStorageImages, applyImageVisibilityUrls } from './organisms.images.js';
 * @version-history
 *   v1.2.0 — 2026-12-26 — The images of a document are read in one pass (markdown-links.js), an address
 *     that cannot be decoded keeps its key as it stands, and a file is asked for only at this node's
 *     own file routes, on the address as the browser resolves it. A query in an image's address is no
 *     part of its key, so a save no longer breaks that image (security review portions 81 and 82).
 *   v1.1.0 — 2026-10-27 — fetchStorageTabUrl: the object URL a document's file link opens in a tab is
 *     made from an inert blob (secaudit2026oct26, workspace-document-file-link-blob-apex-origin).
 *   v1.0.0 — 2026-07-13 — Extracted from organisms.js (max-file-lines)
 */
import { apiGet, apiPost, apiPatch } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { authHeaders } from '/js/services/auth.js';
import { inertBlob } from '/views/profile/memory-tab/inert-blob.js';
import { linkSpans, replaceLinks } from '/js/services/markdown-links.js';
import { FILE_ROUTES, nodeAddress } from '/js/services/node-file-address.js';

/** ── Document images (stored in /v1/storage, fetched with the session for display) ── */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

/** Full data: URL (for immediate display in the editor before the storage upload finishes). */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

/** Upload an image blob to the organism's private storage. Returns a /v1/storage/<key> URL to
 *  embed in markdown; the document view resolves it with the session token (storage GET needs auth). */
export async function uploadImage(orgId, blob, mime) {
  const ext = (mime && mime.split('/')[1]) ? '.' + mime.split('/')[1].replace(/[^a-z0-9]/gi, '') : '';
  const key = `organism.${orgId}.img.${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}${ext}`;
  const resp = await apiPost('/v1/storage', { key, visibility: 'private', data: await blobToBase64(blob), mime_type: mime || 'application/octet-stream' });
  if (resp?.ok === false) throw new Error(resp?.error?.message || 'Upload failed');
  return `/v1/storage/${encodeURIComponent(resp?.data?.key || key)}`;
}

/** Upload any file blob (document or image) to an organism's private storage. Returns
 *  { key, url, mime } where url is a /v1/storage/<key> path (the owner fetches it with the
 *  session token). Generic sibling of uploadImage — used by the Secretary doc/image intake. */
export async function uploadFile(orgId, file) {
  const mime = (file && file.type) || 'application/octet-stream';
  const rawName = (file && file.name) || 'file';
  const safe = rawName.replace(/[^a-z0-9.\-_]/gi, '_').slice(-60);
  const key = `organism.${orgId}.files.${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}-${safe}`;
  const resp = await apiPost('/v1/storage', { key, visibility: 'private', data: await blobToBase64(file), mime_type: mime });
  if (resp?.ok === false) throw new Error(resp?.error?.message || 'Upload failed');
  const finalKey = resp?.data?.key || key;
  return { key: finalKey, url: `/v1/storage/${encodeURIComponent(finalKey)}`, mime };
}

/** The answer for a stored file, asked with the session token. The address stands in a text another
 *  person may have written, so it is asked only when it is a file address of this node. */
async function fetchFile(url) {
  const own = nodeAddress(url, FILE_ROUTES);
  if (!own) throw new Error('not a file address of this node');
  return fetch(own, { headers: authHeaders() });
}

/** Fetch a stored file with the session token and return an object URL (for <img>). */
export async function fetchStorageObjectUrl(url) {
  const resp = await fetchFile(url);
  if (!resp.ok) throw new Error('image fetch failed: ' + resp.status);
  return URL.createObjectURL(await resp.blob());
}

/**
 * Fetch a /v1/storage, /v1/memory/files or /v1/pub file with the session token for a NEW TAB. The
 * object URL belongs to the node's own origin, where the session lives, and the stored type is the
 * writer's choice (another workspace member, an agent, an app), so a type a browser runs script from
 * opens as plain text or is saved instead, as the Files view opens it (inert-blob.js;
 * secaudit2026oct26). A PDF, an image, audio, video and plain text open as themselves.
 */
export async function fetchStorageTabUrl(url) {
  const resp = await fetchFile(url);
  if (!resp.ok) throw new Error('file fetch failed: ' + resp.status);
  return URL.createObjectURL(inertBlob(await resp.blob()));
}

/** List the caller's storage files → map of key → visibility (for showing per-image visibility). */
export async function listStorageVisibilities() {
  const resp = await apiGet('/v1/storage');
  const out = {};
  for (const f of (resp?.data?.files || [])) out[f.key] = f.visibility;
  return out;
}

/** Change one stored image's visibility ('private' | 'owner' | 'public'). */
export async function setImageVisibility(key, visibility) {
  return apiPatch(`/v1/storage/${encodeURIComponent(key)}/visibility`, { visibility });
}

// The start of an embedded storage image's address, in either form; the object key is what follows it:
//   ![alt](/v1/storage/<key>)            — private, owner fetches with the session token
//   ![alt](/v1/pub/<ownerGhii>/<key>)    — public, anyone loads it via a plain <img>
const KEY_AFTER = /^\/v1\/(?:storage|pub\/[^/]+)\/(?=[^?#])/;
const storageImages = { open: /** @type {const} */ ('!['), noSpace: true, accept: (_alt, address) => KEY_AFTER.test(address) };

/** The object key an address names, as the server reads it (services/record/doc-images.ts): a query or a fragment
 *  is no part of it, and a part whose percent sign does not decode keeps its text. */
function keyOf(address) {
  return address.replace(KEY_AFTER, '').split(/[?#]/)[0].split('/').map((part) => {
    try { return decodeURIComponent(part); } catch (err) { swallowed('organisms.images: file key', err); return part; }
  }).join('/');
}

/** Pull the storage object keys (+ alt text) embedded in a markdown document, in order (both forms). */
export function extractStorageImages(markdown) {
  const out = []; const seen = new Set();
  for (const { text, address } of linkSpans(String(markdown || ''), storageImages)) {
    const key = keyOf(address);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, alt: text || key.split('.').pop() });
  }
  return out;
}

/** Rewrite each embedded image's URL to match its visibility: public → /v1/pub/<ghii>/<key> (loads
 *  for any viewer), otherwise → /v1/storage/<key> (owner-only, session-fetched). `visByKey` maps the
 *  bare object key → 'public' | 'private' | 'owner'; keys not present default to private. */
export function applyImageVisibilityUrls(markdown, visByKey, ghii) {
  return replaceLinks(String(markdown || ''), storageImages, (alt, address) => {
    const key = keyOf(address);
    const url = (visByKey[key] === 'public' && ghii)
      ? `/v1/pub/${encodeURIComponent(ghii)}/${encodeURIComponent(key)}`
      : `/v1/storage/${encodeURIComponent(key)}`;
    return `![${alt}](${url})`;
  });
}
