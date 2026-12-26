/**
 * @file public/js/connect-window.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The window a connect round opens at an outside service (Email, Access, and the app library
 *   AIMEAT.connect). The page keeps the window, so it sees that the browser blocked it; the window gets no
 *   handle on the page. Nothing in the round needs one: the done page speaks on a BroadcastChannel and the
 *   node announces the new connection (js/connection-wait.js).
 *
 *   Each round gets a new window. A window opened under a name that is taken is handed over with its opener
 *   set again, and once it shows another site the opener can no longer be cleared.
 *
 *   It imports nothing, because the browser library bundles it (src/static/sdk-libs/connect/).
 * @structure openConnectWindow(url) → the window, or null when the browser blocked it
 * @usage const win = openConnectWindow(url); if (!win) throw new Error('popup blocked');
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: one helper for the three places that open such a window (security review
 *     portion 82).
 */

/** The window of the round before. @type {Window|null} */
let last = null;

/**
 * @param {string} url the address the node gave for the round
 * @returns {Window|null}
 */
export function openConnectWindow(url) {
  try { last?.close(); } catch (err) { console.warn('[aimeat-connect] the window of the round before stays open:', err); }
  last = window.open(url, '_blank', 'width=620,height=760');
  // A new window still holds an empty page of this site here, so its opener can be cleared.
  if (last) last.opener = null;
  return last;
}
