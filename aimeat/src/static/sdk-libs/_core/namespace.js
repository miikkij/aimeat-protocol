/**
 * @file namespace.js
 * @description Shared SDK-libs core — the idempotent `window.AIMEAT` attach that ~21 libs each
 *   re-implemented as `if (!global.AIMEAT) global.AIMEAT = {}; global.AIMEAT.x = x;`. `namespace()`
 *   returns the (lazily created) global object; `attach(key, value)` mounts one library surface
 *   onto it. Serving each bundle as a self-contained IIFE means load order between libs never
 *   matters — whichever runs first creates `window.AIMEAT`, the rest extend it.
 * @structure namespace() · attach(key, value)
 * @usage import { attach } from '../_core/namespace.js';  attach('speech', speech);
 * @version-history
 *   v1.3.0 — 2026-12-20 — The namespace carries AIMEAT.fmt (_core/format.js coreFmt) when no other
 *     formatter is there, and AIMEAT.id (_core/id.js), so an app that loads any library writes a date
 *     in the person's format and gives a record an id without a pack of its own.
 *   v1.2.0 — 2026-12-19 — The namespace carries AIMEAT.copyText (_core/clipboard.js), the clipboard
 *     write with its fallback, so an app that loads any library has it.
 *   v1.1.0 — 2026-11-21 — The namespace carries AIMEAT.escapeHtml (_core/escape.js), the escape for
 *     text and quoted attributes, so an app does not write one that leaves quotes as they are.
 *   v1.0.0 — 2026-07-19 — Initial: extracted from the per-lib inline global attach (SDK-libs migration Phase 0).
 */
import { escapeHtml } from './escape.js';
import { copyText } from './clipboard.js';
import { coreFmt } from './format.js';
import { id } from './id.js';

/**
 * The global `window.AIMEAT` object, created on first use.
 * @returns {Record<string, any>}
 */
export function namespace() {
  if (!window.AIMEAT) window.AIMEAT = {};
  // The one escape for markup an app builds as a string (_core/escape.js), on whichever library
  // the page loads first. An app's own `escapeHtml` set before is left as it is.
  if (typeof window.AIMEAT.escapeHtml !== 'function') window.AIMEAT.escapeHtml = escapeHtml;
  // The one clipboard write (_core/clipboard.js), on whichever library the page loads first, for
  // the same reason: of 76 published apps that copied to the clipboard, 70 wrote their own, because
  // the shared one was reached only through the agent face library, whose name says something else.
  if (typeof window.AIMEAT.copyText !== 'function') window.AIMEAT.copyText = copyText;
  // The one formatter (_core/format.js coreFmt) and the one record id (_core/id.js), for the same
  // reason: 97 of 283 published apps wrote dates by hand while AIMEAT.fmt lived only in the
  // aimeat-i18n pack, and 52 made ids with Math.random. The pack, when the app installs it,
  // replaces this AIMEAT.fmt with its own, which has the same calls and two more.
  if (!window.AIMEAT.fmt || typeof window.AIMEAT.fmt !== 'object') window.AIMEAT.fmt = coreFmt;
  if (typeof window.AIMEAT.id !== 'function') window.AIMEAT.id = id;
  return window.AIMEAT;
}

/**
 * Mount one library surface onto `window.AIMEAT` (idempotent — last writer wins, as before).
 * @param {string} key    The namespace key (e.g. `'speech'`, `'data'`).
 * @param {any} value     The library object to expose.
 * @returns {Record<string, any>}  The `window.AIMEAT` object.
 */
export function attach(key, value) {
  const ns = namespace();
  ns[key] = value;
  return ns;
}
