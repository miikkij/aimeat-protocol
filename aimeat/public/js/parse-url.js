/**
 * @file parse-url.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An address read as a URL, or null when it does not parse. This is what
 *   `URL.parse()` answers, for the browsers the node serves: `URL.parse` arrived in Safari 18 and
 *   `URL.canParse` in Safari 17, and the served code runs on Safari 15.4 and later
 *   (test/unit/safari-floor.test.ts). The session fetch of a signed-in-only node called
 *   `URL.canParse` on every signed-in request, so on an older Safari every such request threw.
 * @structure parseUrl(url, base?) → URL | null
 * @usage import { parseUrl } from '/js/parse-url.js';  const host = parseUrl(addr)?.hostname ?? '';
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 */

/**
 * @param {string | URL} url
 * @param {string | URL} [base]
 * @returns {URL | null}
 */
export function parseUrl(url, base) {
  try {
    return new URL(url, base);
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- an address that does not parse is an answer (null), not a failure to record.
    return null;
  }
}
