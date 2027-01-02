/**
 * @file _core/app-ref.js
 * @description The served app's own identity, read from the `#aimeat-app-ref` block the node injects.
 *   Moved unchanged out of atelier/mosaic-layout.js so aimeat-data can read it too
 *   (AIMEAT.data.appConfig()); mosaic-layout.js re-exports it, so no importer changes.
 * @structure appRef() · layoutInPage(owner, filename) · isClosedPageApp(url)
 * @usage import { appRef } from '../_core/app-ref.js';
 * @version-history
 *   v1.4.0 — 2027-01-02 — isClosedPageApp(): a read about this page's app, when that app needs a sign-in.
 *   v1.3.0 — 2026-12-27 — layoutInPage(): the stored layout the page of a closed app carries (`ui_layout`).
 *   v1.2.0 — 2026-12-08 — `stableId`: the app's stable id from the block's `stable_id`, when the node gives one.
 *   v1.1.0 — 2026-11-22 — `tourInvite: false` when the block says the owner switched the guided tour's
 *     invitation off; absent otherwise.
 *   v1.0.0 — 2026-09-28 — Moved from atelier/mosaic-layout.js (v0.53.2), unchanged.
 */

/** The block as the node wrote it, or null when the page has none or it names no app. */
function refBlock() {
  try {
    const node = document.getElementById('aimeat-app-ref');
    if (!node) return null;
    const raw = node.textContent || '';
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // A page served before 2026-09-13 carries the block HTML-escaped, and script content is raw
      // text, so the entities arrive literal and have to be decoded by hand.
      parsed = JSON.parse(raw
        .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
    }
    return parsed && parsed.owner && parsed.app_id ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The app's own identity, from the `#aimeat-app-ref` block the node injects into the head of every
 * served app, so it is readable from the app's first line of script. Null when absent (a raw file
 * open, a test page), and the mosaic then renders the fallback.
 * @returns {{ owner: string, filename: string, tourInvite?: false, stableId?: string }|null}
 */
export function appRef() {
  const block = refBlock();
  if (!block) return null;
  /** @type {{ owner: string, filename: string, tourInvite?: false, stableId?: string }} */
  const ref = { owner: String(block.owner), filename: String(block.app_id) };
  // The app's stable id (app_<uuidv7>), which its own space is addressed by (aimeat-app-space.js).
  if (typeof block.stable_id === 'string' && block.stable_id) ref.stableId = block.stable_id;
  // The owner switched the guided tour's invitation off (atelier/tour.js); written only then.
  if (block.tour_invite === false) ref.tourInvite = false;
  return ref;
}

/**
 * The stored layout the page of an app that is not open to anyone carries, or null when the page carries
 * none or is another app's. `layout` is null when that app has no stored layout. The app may name itself as
 * the node's addresses take it: the owner with `@node`, the file without `.html`.
 * @param {string} owner @param {string} filename
 * @returns {{ layout: object|null }|null}
 */
export function layoutInPage(owner, filename) {
  const block = refBlock();
  if (!block || block.ui_layout === undefined) return null;
  const sameOwner = String(owner) === block.owner || String(owner).startsWith(block.owner + '@');
  const sameFile = [filename, filename + '.html', filename + '.htm'].includes(block.app_id);
  return sameOwner && sameFile ? { layout: block.ui_layout || null } : null;
}

/**
 * Whether an address of the node is about the app this page is (`/v1/apps/<owner>/<file>/…`), and the block
 * says that app needs a sign-in (`sign_in`). The node refuses such a read without a session. The owner may
 * be written with `@node` and the file without `.html`, as the node's addresses take them.
 * @param {string} url
 * @returns {boolean}
 */
export function isClosedPageApp(url) {
  const named = /\/v1\/apps\/([^/?#]+)\/([^/?#]+)/.exec(String(url));
  if (!named) return false;
  const block = refBlock();
  if (!block || block.sign_in !== true) return false;
  const owner = encodeURIComponent(block.owner);
  const sameOwner = named[1] === owner || named[1].startsWith(owner + '%40') || named[1].startsWith(owner + '@');
  return sameOwner && [named[2], named[2] + '.html', named[2] + '.htm'].includes(encodeURIComponent(block.app_id));
}
