/**
 * @file src/storage/organism-filter.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The comparison behind the `city` and `interest` filters of listOrganisms, for both
 *   providers. An organism's location and interests are stored as the caller gave them, so a value that
 *   is not text matches nothing instead of stopping the whole list.
 * @structure sameText(stored, wanted)
 * @usage results.filter(o => sameText(o.location?.city, opts.city))
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-32d4d91399).
 */

/** Is `stored` the text `wanted`, whatever the letter case. */
export function sameText(stored: unknown, wanted: string): boolean {
  return typeof stored === 'string' && stored.toLowerCase() === wanted.toLowerCase();
}
