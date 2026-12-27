/**
 * @file public/views/profile/memory-tab/file-helpers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Pure file helpers for the Memory tab — mime/extension categorization, category
 *   icons, authenticated blob fetch, and owner_gaii-aware byte-URL builders. Extracted from
 *   memory-tab.js to satisfy max-file-lines.
 * @version-history
 *   v1.4.0 -- 2026-11-27 -- fileIcon and categoryIcon return the drawn file mark (Glyph "file") in
 *     place of an emoji per kind: no emoji in the interface.
 *   v1.3.0 — 2026-10-30 — uploadFilesPresigned(…, store): the store the person picked; a store refusal in
 *     their words (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.3.0 — 2026-11-10 — CONTENT_TEXT_PREFIX, for the paged file reads that leave those files out.
 *   v1.2.0 — 2026-10-21 — userFiles(): the Files list leaves out the content class pipeline's text files.
 *   v1.1.0 — 2026-07-31 — uploadFilesPresigned(): the Files tab's upload loop, moved here whole.
 *   v1.0.0 — 2026-07-13 — Extracted from public/views/profile/memory-tab.js (max-file-lines)
 */
import { h } from 'preact';
import htm from 'htm';
import { Glyph } from '/components/Action.js';
import * as memoryService from '/js/services/memory.js';
import { swallowed } from '/js/swallowed.js';
import { authHeaders } from '/js/services/auth.js';
import { refusalWords } from '../storage/store-words.js';

const html = htm.bind(h);

/**
 * The files a person stored, without the content class pipeline's own text files
 * (`contentclass-text/<hash>.txt`, services/content-record/facts-store.ts). Those hold the words the node
 * took out of another file; a person reaches them from that file's fold "What is known about this
 * file" (memory-tab/file-facts.js), and as rows of their own they read as files nobody stored
 * (Jouni, 2026-10-21). They still count toward storage, which the server reports on its own.
 * @param {unknown} list @returns {any[]}
 */
export function userFiles(list) {
  return Array.isArray(list) ? list.filter((f) => !String(f?.key || f?.name || '').startsWith(CONTENT_TEXT_PREFIX)) : [];
}

/** The key prefix of those text files, which the paged reads ask the server to leave out. */
export const CONTENT_TEXT_PREFIX = 'contentclass-text/';

/**
 * The mark before a file in the upload list: the drawn file mark (components/Action.js Glyph) for
 * every kind, since an emoji in the interface is not drawn by the theme.
 */
export function fileIcon() {
  return html`<${Glyph} name="file" />`;
}

// Extensions treated as text when the upload's mime is a generic octet-stream.
const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'xml', 'yml', 'yaml',
  'js', 'mjs', 'ts', 'jsx', 'tsx', 'css', 'html', 'htm', 'py', 'sh', 'ini', 'conf', 'toml', 'sql']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg']);
const VIDEO_EXT = new Set(['mp4', 'webm', 'ogv', 'mov', 'mkv']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac']);

// Which preview element a file gets. Prefers the mime type; falls back to the key's
// extension for generic octet-stream uploads. 'other' → no inline preview (download only).
export function fileCategory(mime, key) {
  const m = (mime || '').toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m === 'application/pdf') return 'pdf';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('text/') || m === 'application/json' || m === 'application/xml'
    || m === 'application/javascript' || m.endsWith('+json') || m.endsWith('+xml')) return 'text';
  const ext = (key || '').split('.').pop()?.toLowerCase() || '';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'other';
}

/** A file category's mark: the drawn file mark for every category (no emoji in the interface). */
export function categoryIcon() {
  return html`<${Glyph} name="file" />`;
}

// Authenticated blob fetch — browser <img>/<video>/<a> can't attach the JWT, so private files
// are fetched with the session token and shown from an object URL (the AuthImage pattern).
export async function fetchFileBlob(url) {
  const headers = /** @type {Record<string,string>} */ ({ ...authHeaders() });
  const resp = await fetch(url, { headers });
  if (!resp.ok) throw new Error(String(resp.status));
  return resp.blob();
}

// Per-segment encode — keeps slashes literal for the /v1/pub wildcard route (keys like images/x.png).
export const encKeyPath = (k) => String(k || '').split('/').map(encodeURIComponent).join('/');

// Best single URL to fetch a file's bytes. The Files list AGGREGATES the owner's own GHII files AND
// every agent's files, but the auth route GET /v1/memory/files/:key is scoped to the CALLER's
// resolved gaii — so an agent-owned file 404s there. Public files therefore go through the
// owner_gaii-aware /v1/pub route (serves any owner's public bytes); everything else uses the auth
// route, which serves the caller's own GHII files (incl. private, no consent needed).
export function fileBytesUrl(f, nodeUrl) {
  return (f.visibility === 'public' && f.owner_gaii)
    ? `${nodeUrl}/v1/pub/${encodeURIComponent(f.owner_gaii)}/${encKeyPath(f.key || f.name)}`
    : `${nodeUrl}/v1/memory/files/${encodeURIComponent(f.key || f.name)}`;
}

// Fetch a file's bytes with a fallback: try the primary URL, then the owner_gaii /v1/pub route (with
// the JWT for consented reads). Covers own GHII files, public agent-owned files, and consented ones.
export async function fetchFileBytes(f, nodeUrl) {
  const primary = fileBytesUrl(f, nodeUrl);
  try { return await fetchFileBlob(primary); }
  catch (e) {
    if (f.owner_gaii) {
      const pub = `${nodeUrl}/v1/pub/${encodeURIComponent(f.owner_gaii)}/${encKeyPath(f.key || f.name)}`;
      if (pub !== primary) return fetchFileBlob(pub);
    }
    throw e;
  }
}

/** Upload queued files through the PRESIGNED path and report per-file outcomes.
 *
 *  PRESIGNED, never base64: the bytes are PUT raw to a one-shot URL, so the only ceiling is the
 *  node's own quota.storage_max_file_size_mb. Reading each file as base64 and posting it as JSON
 *  (the previous version) had to fit the file, inflated by 4/3, inside security.json_body_limit_mb —
 *  so anything over ~3.7 MB answered 413 Content Too Large on a node configured for 50 MB.
 *
 *  Failures are returned as MESSAGES, not counted. The reason is the useful part (too large / no
 *  URL / HTTP status); collapsing it to "Upload failed" hid a limit the user could fix in one
 *  setting.
 *
 *  `store` is the store the person picked for the bytes, or empty for where new files go now. A store
 *  refusal (no longer open, no longer reachable) reads in the person's words, not the server's. */
export async function uploadFilesPresigned(fileItems, visibility, tags, store) {
  if (!fileItems || fileItems.length === 0) return { ok: 0, failures: [] };
  let ok = 0;
  const failures = [];
  for (const item of fileItems) {
    try {
      await memoryService.uploadFilePresigned(item.file, item.key, item.file.type, visibility, tags, undefined, store || undefined);
      ok++;
    } catch (err) {
      swallowed('memory-tab: upload', err);
      failures.push(err && err.code ? refusalWords(err).text : err instanceof Error ? err.message : String(err));
    }
  }
  return { ok, failures };
}
