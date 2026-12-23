/**
 * @file src/services/usage-watch/app-signal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tells the usage watch that an app was published and what in its page could serve harm
 *   (kind 7 of the brief: a published app or page that phishes for credentials, poses as someone else
 *   or spreads harmful code): a password field, and code hidden from reading (decoded and run at run
 *   time). The app is not changed, refused or judged here; the watch records a finding the operator
 *   reads, and a published app already runs without the right to post a form anywhere (its CSP).
 *
 *   ONLY WHAT A PATTERN SAYS. The page's text is read for these few shapes and nothing of it is kept:
 *   the signal carries the app's name and the words for the shapes found.
 * @structure appRiskShapes(html) · watchAppPublished(input)
 * @version-history
 *   2026-12-23 — The scan takes time in proportion to the page, and runs only while the watch tracks
 *     (security review portion 49, F-56c243d683).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { watchSignal, watchTracking } from './watch.js';

/**
 * Whether the page has a password field. One tag at a time: each match takes the whole tag, up to its
 * `>` or the end of the page, and the next search starts after it, so the work grows with the page's
 * size. The page is text a caller chose, and it is up to 5 MB.
 */
function hasPasswordField(html: string): boolean {
  for (const tag of html.matchAll(/<input\b[^>]*/gi)) {
    if (/\btype\s*=\s*["']?password\b/i.test(tag[0])) return true;
  }
  return false;
}

/** The page shapes worth a look: a password field, and code decoded and run at run time. */
export function appRiskShapes(html: string): string[] {
  const shapes: string[] = [];
  if (hasPasswordField(html)) shapes.push('credential_form');
  const hidden = /\beval\s*\(\s*(atob|unescape|decodeURIComponent|String\.fromCharCode)\s*\(/i.test(html)
    || /\bnew\s+Function\s*\(\s*(atob|unescape|decodeURIComponent)\s*\(/i.test(html)
    || /document\.write\s*\(\s*(unescape|atob)\s*\(/i.test(html)
    || /\b(atob|unescape)\s*\(\s*["'][A-Za-z0-9+/=%]{2000,}["']\s*\)/.test(html);
  if (hidden) shapes.push('obfuscated');
  return shapes;
}

/** Signal a published app with the shapes its page holds; nothing when it holds none, or while the watch does not track. */
export function watchAppPublished(input: { ownerGhii: string; callerGaii: string; ownerName: string; filename: string; html: string }): void {
  if (!watchTracking()) return;
  const shapes = appRiskShapes(input.html);
  if (!shapes.length) return;
  watchSignal({
    name: 'app_published', actor: input.callerGaii, owner: input.ownerGhii,
    target: `${input.ownerName}/${input.filename}`, code: shapes.join(','), entry: 'apps',
  });
}
