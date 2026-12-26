/**
 * @file public/js/services/node-file-address.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is this address a file of this node? Asked before a page puts the reader's session on a
 *   request whose address stands in a text another person or an agent wrote. The answer is read from the
 *   address as the browser resolves it: the text `/v1/pub/a/../../auth/x` is another route once the
 *   dots are removed, and `https://other.example/v1/pub/a` is another site. The page asks for the
 *   address this function answers, never for the text it was given. The images of a Markdown text that
 *   are such files are found and shown here too, for the document view and the shared page.
 * @structure FILE_ROUTES · PUBLIC_FILES · nodeAddress(address, starts) · nodeImages(md, starts) ·
 *   showImages(md, starts, shown)
 * @usage
 *   const own = nodeAddress(href, FILE_ROUTES);
 *   if (own) await fetch(own, { headers: authHeaders() });
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portions 81 and 82).
 */
import { parseUrl } from '/js/parse-url.js';
import { linkSpans } from '/js/services/markdown-links.js';

/** The routes that serve a stored file: by its key for its owner, and by its owner and key. */
export const FILE_ROUTES = ['/v1/storage/', '/v1/memory/files/', '/v1/pub/'];

/** The route that names the file's owner, the only one a visitor of a shared page can read. */
export const PUBLIC_FILES = ['/v1/pub/'];

const under = (path, starts) => starts.some(start => path.startsWith(start) && path.length > start.length);

/**
 * The path and query of `address` when it is on this node and under one of `starts`; null otherwise.
 * @param {unknown} address
 * @param {string[]} starts
 * @returns {string | null}
 */
export function nodeAddress(address, starts) {
  const page = parseUrl(globalThis.location?.href || 'http://node.invalid/');
  const url = page && parseUrl(String(address), page);
  if (!url || url.origin !== page.origin || !under(url.pathname, starts)) return null;
  return url.pathname + url.search;
}

/** The images of a text whose written address begins as one of `starts`. */
const imagesUnder = (md, starts) => linkSpans(md, { open: '![', noSpace: true, accept: (_alt, address) => under(address, starts) });

/**
 * The files of this node that the images of a Markdown text name, each once: the address as it is
 * written and the address to ask for. One that resolves to another route is left out.
 * @param {string} md
 * @param {string[]} starts
 * @returns {Array<{ written: string, file: string }>}
 */
export function nodeImages(md, starts) {
  const out = [];
  for (const written of new Set(imagesUnder(md, starts).map(link => link.address))) {
    const file = nodeAddress(written, starts);
    if (file) out.push({ written, file });
  }
  return out;
}

/**
 * The Markdown text with the address of each image in `shown` (written address → address to draw)
 * replaced. Only the image's own address changes: a link to the same file keeps its address, and so
 * does an image whose longer address begins with this one.
 * @param {string} md
 * @param {string[]} starts the same ones nodeImages was asked with
 * @param {Map<string, string>} shown
 * @returns {string}
 */
export function showImages(md, starts, shown) {
  let out = '';
  let at = 0;
  for (const link of imagesUnder(md, starts)) {
    out += md.slice(at, link.addressAt) + (shown.get(link.address) ?? link.address);
    at = link.addressAt + link.address.length;
  }
  return out + md.slice(at);
}
