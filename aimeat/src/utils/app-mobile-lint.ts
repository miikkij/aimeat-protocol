/**
 * @file src/utils/app-mobile-lint.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Conservative, NON-BLOCKING static lint of a published app's HTML for the recurring
 *   "it overflows / looks tiny on a phone" class of bug. Returns human-readable hints (never blocks
 *   a publish) that the publish routes surface in the response, so the builder fixes them before
 *   users hit them. Deliberately high-confidence + low-noise — only patterns that are almost always
 *   a real mobile problem. The login-pill overflow class is prevented at the library level (the
 *   compact pill is default on app origins), so it is NOT re-checked here.
 * @structure lintAppHtmlForMobile(html) -> string[]; gridTrackFindings(html) -> the grid hint as a
 *   finding with its curated pitfall
 * @usage import { lintAppHtmlForMobile } from '../utils/app-mobile-lint.js';
 * @version-history
 *   2026-12-16 — The viewport meta is found with tagAttributes (utils/html-tag-scan.ts), one pass, not
 *     `/<meta\b[^>]*>/g`, which was quadratic on a page of openers with no `>` (secaudit 2026-12,
 *     portion 23). Same hints.
 *   v1.1.0 — 2026-11-21 — gridTrackFindings: the grid hint as a publish finding carrying
 *     grid-track-blowout and its address, for app_hints. The string hints are unchanged.
 *   v1.0.0 — 2026-07-19 — initial: viewport-meta presence + width=device-width, and the CSS-grid
 *     1fr-blowout hint (appdev pitfall grid-track-blowout).
 *   v1.0.1 — 2026-09-06 — The viewport-meta match is two linear passes instead of one regex with an
 *     unbounded run either side of `name="viewport"`, which cost quadratic time on a page carrying
 *     many `<meta` starts (CodeQL js/polynomial-redos, alert 1611). Same hints, same wording.
 */
import { tagAttributes } from './html-tag-scan.js';

/** High-confidence, non-blocking mobile hints for a published app's HTML. Empty = looks fine. */
export function lintAppHtmlForMobile(html: string): string[] {
  if (!html || typeof html !== 'string') return [];
  const hints: string[] = [];
  const lower = html.toLowerCase();
  const noWs = lower.replace(/\s+/g, '');

  // 1) Viewport meta — without it, phones render at desktop width and every font looks tiny.
  //    Listed first, read second: one regex with an unbounded run on BOTH sides of the attribute it
  //    looks for (`<meta[^>]*name=…[^>]*>`) makes the engine rescan the same bytes once per `<meta`
  //    in the page, so a stranger's upload full of them costs quadratic time. The tags are found in
  //    one pass (tagAttributes), each ending at its first `>`, and each tag is then read on its own.
  //    `<meta\b[^>]*>` did the same per tag but still ran to the end of a page that closed no
  //    opener, 40 s for 1 MB of them (secaudit 2026-12, portion 23).
  const viewport = tagAttributes(lower, 'meta')
    .find(tag => /\bname\s*=\s*["']viewport["']/.test(tag));
  if (!viewport) {
    hints.push('No viewport meta tag — the app renders at desktop width on phones. Add: <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content">');
  } else if (!/width\s*=\s*device-width/.test(viewport)) {
    hints.push('The viewport meta is missing width=device-width — the app will not scale to the phone screen.');
  }

  // 2) CSS-grid 1fr blowout (appdev pitfall grid-track-blowout): a bare 1fr track with no
  //    minmax(0,…) or min-width:0 on children lets a wide non-wrapping child (table, <pre>, long
  //    code) inflate the track and overflow the whole page on mobile. Flag only when the safe
  //    idiom is entirely absent, to stay low-noise.
  if (gridTrackCanBlowOut(noWs)) hints.push(GRID_TRACK_HINT);

  return hints;
}

const GRID_TRACK_PITFALL = 'grid-track-blowout';
const GRID_TRACK_HINT = 'CSS grid uses `1fr` tracks but no `minmax(0,1fr)` or `min-width:0` on children — a wide child (table, <pre>, long code) can inflate the track and overflow the page on mobile. See appdev pitfall grid-track-blowout.';

/** The lowercased page with no whitespace has a bare 1fr track and neither safe idiom. */
function gridTrackCanBlowOut(noWs: string): boolean {
  return noWs.includes('grid-template-columns') && noWs.includes('1fr')
    && !noWs.includes('minmax(0') && !noWs.includes('min-width:0');
}

/**
 * The grid-track hint as a publish finding (the AppArtifactFinding shape, services/app/artifact-lint.ts),
 * carrying the curated pitfall it enforces and the address that opens it. The publish answer lists it
 * in app_hints beside the other findings; `mobile_hints` keeps the same sentence as a string.
 */
export function gridTrackFindings(html: string): Array<{ pitfall: string; severity: 'warn'; message: string; url: string }> {
  if (!html || typeof html !== 'string') return [];
  if (!gridTrackCanBlowOut(html.toLowerCase().replace(/\s+/g, ''))) return [];
  return [{ pitfall: GRID_TRACK_PITFALL, severity: 'warn', message: GRID_TRACK_HINT, url: `/v1/appdev/pitfalls/${GRID_TRACK_PITFALL}` }];
}
