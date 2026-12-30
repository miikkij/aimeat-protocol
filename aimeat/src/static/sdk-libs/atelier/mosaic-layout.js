/**
 * @file atelier/mosaic-layout.js
 * @description The mosaic's identity-and-layout helpers, extracted whole from mosaic.js (pure
 *   extraction under the 800-line rule — the lines are mosaic's own, unchanged): `appRef` reads
 *   the app's own identity from the `#aimeat-app-ref` block the node injects, `loadLayout` is
 *   THE ONE FETCH the kit makes (the app's stored layout, sessionless, as public as the app),
 *   `labelOf` names a block for tabs, decks and tiles, and `applyViewerOverlay` lays one viewer's
 *   own hide, order and navigation choices over the owner's layout.
 * @structure appRef() · loadLayout(owner, filename) · labelOf(block) · applyViewerOverlay(layout, o)
 * @usage  import { appRef, loadLayout, labelOf, applyViewerOverlay } from './mosaic-layout.js';
 * @version-history
 *   v0.88.0 — 2026-12-30 — labelOf() reads a block's `heading` when it has no `title`.
 *   v0.84.0 — 2026-12-27 — loadLayout() draws the layout the page of a closed app carries, and asks the
 *     address with the session when there is one (security review U4, decision 8). An open app's read is as it was.
 *   v0.53.5 — 2026-10-19 — The layout read goes through _core/public-fetch.js (signed-in-only node).
 *   v0.53.4 — 2026-09-28 — appRef() moved unchanged to _core/app-ref.js and is re-exported here, so
 *     aimeat-data reads the same identity for AIMEAT.data.appConfig().
 *   v0.53.3 — 2026-09-20 — loadLayout() asks for the layout alone (?catalogue=none).
 *   v0.53.2 — 2026-09-13 — appRef() parses the block as served, because the node now writes it into
 *     the head as plain JSON (unicode escapes instead of HTML entities), and decodes entities only
 *     for a page served before that. applyViewerOverlay moved here whole from mosaic.js under the
 *     800-line rule, unchanged.
 *   v0.33.0 — 2026-08-29 — Extracted from mosaic.js when the ops/atlas/console cases pushed it
 *     past the 800-line rule. No behaviour change.
 */
import { APEX_URL } from '../_core/config.js';
import { layoutInPage } from '../_core/app-ref.js';
import { publicFetch, sessionJwt } from '../_core/public-fetch.js';

export { appRef } from '../_core/app-ref.js';

/**
 * What the layout's address answers, or null when the read failed.
 * @param {string} owner @param {string} filename @param {RequestInit} [init]
 * @returns {Promise<{ layout: object|null, source?: string }|null>}
 */
async function askLayout(owner, filename, init) {
  try {
    const base = APEX_URL || '';
    const res = await publicFetch(base + '/v1/apps/' + encodeURIComponent(owner)
      // The layout alone: without the parameter the route sends its whole 89 kB catalogue too,
      // on every open of every app, and a page reads none of it.
      + '/' + encodeURIComponent(filename) + '/ui?catalogue=none', init);
    if (!res.ok) return null;
    const body = await res.json();
    return (body && body.data) || null;
  } catch {
    return null;
  }
}

/**
 * This app's stored layout, or null (none stored, or the read failed — the caller falls back either
 * way). An open app's is read from its address without a session.
 *
 * The page of an app that is not open to anyone carries its layout, because the address does not answer
 * everybody the page opens for: a visitor who gave the access code has no session. With a session the
 * address is asked first, so a layout its owner has just changed is drawn; when it answers no layout for
 * this person ('unpublished'), refuses or cannot be reached, the page's own is drawn.
 * @param {string} owner @param {string} filename
 * @returns {Promise<object|null>}
 */
export async function loadLayout(owner, filename) {
  const inPage = layoutInPage(owner, filename);
  if (!inPage) {
    const stored = await askLayout(owner, filename);
    return (stored && stored.layout) || null;
  }
  const jwt = sessionJwt();
  const now = jwt ? await askLayout(owner, filename, { headers: { Authorization: 'Bearer ' + jwt } }) : null;
  return now && now.source !== 'unpublished' ? now.layout || null : inPage.layout;
}

/** The unit's tab/step/tile label: its own words first, the component name as the visible
 *  floor that nudges the layout author to give the block a `title`. */
export function labelOf(block) {
  const p = block.props || {};
  return p.title || p.heading || p.caption || block.component;
}

/**
 * Apply one viewer's overlay to a layout copy: `hidden` drops blocks, `order` re-sorts the
 * rest (ids it does not name keep their place at the end), `nav` re-projects. Props are
 * deliberately untouchable — an overlay arranges, it never rewrites content.
 * @param {any} layout @param {{ hidden?: string[], order?: string[], nav?: string }|null} o
 */
export function applyViewerOverlay(layout, o) {
  if (!o) return layout;
  const out = {
    v: layout.v, look: layout.look, nav: o.nav || layout.nav, choreography: layout.choreography,
    tokens: layout.tokens, ambient: layout.ambient, meta: layout.meta, blocks: layout.blocks.slice(),
  };
  if (Array.isArray(o.hidden) && o.hidden.length) {
    out.blocks = out.blocks.filter(function (b) { return o.hidden.indexOf(b.id) < 0; });
  }
  if (Array.isArray(o.order) && o.order.length) {
    out.blocks.sort(function (a, b) {
      const ia = o.order.indexOf(a.id); const ib = o.order.indexOf(b.id);
      return (ia < 0 ? o.order.length : ia) - (ib < 0 ? o.order.length : ib);
    });
  }
  return out;
}
