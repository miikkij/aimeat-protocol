/**
 * @file _core/node-path.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared SDK-libs core: the address a library sends a request to is the path its caller
 *   named on this node, and nothing else.
 *
 *   A browser's URL parser changes a path before the request leaves the page. It removes a `.` or
 *   `..` part (also written `%2e`), so `/v1/apps/x/space/files/../../../../memory/notes` is
 *   `/v1/memory/notes`, and encodeURIComponent('..') is `..`. And a text joined straight after a host
 *   name can become a part of the host: `https://node` + `.other.test/x`. An app builds its paths from
 *   file names and keys that other people wrote, and the request carries the session's token, so such a
 *   path is refused here with an error that says so. The dot rule is the node's own
 *   (src/utils/same-origin-path.ts hasDotSegment) and the SPA's (public/js/api.js).
 * @structure hasDotSegment(path) · namedPath(path) · nodeAddress(path, base)
 * @usage import { nodeAddress } from '../_core/node-path.js'; await fetch(nodeAddress(path, NODE_URL), init);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */

/** `text` as a URL parser reads it: no tab or line break anywhere, no space or control character at the end. */
function asParsed(text) {
  const t = String(text).replace(/[\t\n\r]/g, '');
  let end = t.length;
  while (end > 0 && t.charCodeAt(end - 1) <= 32) end--;
  return t.slice(0, end);
}

/**
 * True when the path part of `path` (before `?` or `#`) holds a `.` or `..` part, in any spelling a
 * browser's URL parser removes. A backslash separates parts too, as it does in an http(s) address.
 * @param {string} path
 * @returns {boolean}
 */
export function hasDotSegment(path) {
  return asParsed(path).split(/[?#]/)[0].split(/[/\\]/).some((part) => {
    const s = part.toLowerCase().replace(/%2e/g, '.');
    return s === '.' || s === '..';
  });
}

/** @param {string} message @returns {Error & { code: string, status: number }} the node's own code and status for a path it refuses */
function refused(message) {
  return Object.assign(new Error(message), { code: 'INVALID_INPUT', status: 400 });
}

/**
 * `path` as it is, or an error when it holds a `.` or `..` part.
 * @param {string} path
 * @returns {string}
 */
export function namedPath(path) {
  if (hasDotSegment(path)) {
    throw refused('"' + path + '" has a "." or ".." part. The browser removes such a part and asks for another address, so the request was not sent. Use a path, a file name or a key without one.');
  }
  return path;
}

/**
 * The address of `path` on the node. With a node address the path starts with `/` (a bare query or
 * nothing is fine too); on a page whose node address is empty it is an address of the page's own
 * host. Anything else would send the request, and its token, to another host, and is refused.
 * @param {string} path
 * @param {string} base the node's address (NODE_URL, _core/config.js)
 * @returns {string}
 */
export function nodeAddress(path, base) {
  const text = asParsed(namedPath(path));
  const leaves = base
    ? !/^(?:[/\\?#]|$)/.test(text)
    : /^\s*(?:[/\\]{2}|[a-z][a-z\d+.-]*:)/i.test(text);
  if (leaves) throw refused('"' + path + '" is not a path on this node. A path starts with one "/", for example "/v1/memory".');
  return base + path;
}
