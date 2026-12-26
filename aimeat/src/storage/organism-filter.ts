/**
 * @file src/storage/organism-filter.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The comparison behind the `city` and `interest` filters of listOrganisms, for both
 *   providers. An organism's location and interests are stored as the caller gave them, so a value that
 *   is not text matches nothing instead of stopping the whole list. Also which listOrganisms calls the
 *   database pages itself, one answer for both providers.
 * @structure sameText(stored, wanted) · organismSqlPage(opts)
 * @usage results.filter(o => sameText(o.location?.city, opts.city))
 *   const page = organismSqlPage(opts); // null: read the rows and cut the page from them
 * @version-history
 *   2026-12-26 — organismSqlPage: a page of the plain list is read by the database, so a reader of every
 *     organism does not read the whole table for each page (security review U4-16).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-32d4d91399).
 */

/** The largest page the database is asked for; a caller who asks for more wants every row. */
const LARGEST_SQL_PAGE = 100_000;

/**
 * The page of this list as LIMIT and OFFSET, or null when the page must be cut from the filtered rows:
 * the city, interest and member filters are compared in code, and a page or a size that is not a whole
 * number from 1 up keeps the answer `slice` gives it.
 */
export function organismSqlPage(
  opts: { city?: string; interest?: string; member?: string } | undefined, page: number, perPage: number,
): { limit: number; offset: number } | null {
  if (opts?.city || opts?.interest || opts?.member) return null;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(perPage) || perPage < 1 || perPage > LARGEST_SQL_PAGE) return null;
  const offset = (page - 1) * perPage;
  return Number.isSafeInteger(offset) ? { limit: perPage, offset } : null;
}

/** Is `stored` the text `wanted`, whatever the letter case. */
export function sameText(stored: unknown, wanted: string): boolean {
  return typeof stored === 'string' && stored.toLowerCase() === wanted.toLowerCase();
}
