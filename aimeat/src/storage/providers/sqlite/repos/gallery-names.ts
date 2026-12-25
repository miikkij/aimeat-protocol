/**
 * @file src/storage/providers/sqlite/repos/gallery-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names that accounts erased before 2026-12-25 left in the template gallery: on their
 *   reviews and discussions beside the pseudonym, and on their listings. An erasure replaces them itself
 *   now (storage/erased-account-records.ts). The Postgres twin is migration 0190_gallery_erased_names.sql.
 * @structure nameErasedInGallery(db)
 * @usage nameErasedInGallery(db);   // schema.ts, at each start
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 60, F-3169997f0c).
 */
import type Database from 'better-sqlite3';
import { ERASED_PARTY_PREFIX } from '../../../erased-party.js';

/**
 * Put the pseudonym in place of the name, on evidence only: the row's author identity, or the author of
 * the listing's package, is the pseudonym already. A column of a listing changes only while it still
 * names the author the listing was published under. Writes only such rows.
 */
export function nameErasedInGallery(db: Database.Database): void {
  const erased = (column: string): string => `substr(${column}, 1, ${ERASED_PARTY_PREFIX.length}) = '${ERASED_PARTY_PREFIX}'`;
  for (const table of ['template_reviews', 'template_discussions']) {
    db.exec(`UPDATE ${table} SET authorName = authorGhii WHERE ${erased('authorGhii')} AND NOT ${erased('authorName')}`);
  }
  const author = `(SELECT min(p.author) FROM packages p WHERE p.packageGroupId = template_listings.packageGroupId AND ${erased('p.author')})`;
  const named = (column: string): string =>
    `${column} = CASE WHEN ${column} = packageAuthor OR instr(${column}, packageAuthor || '@') = 1 THEN ${author} ELSE ${column} END`;
  db.exec(`UPDATE template_listings SET packageAuthor = ${author}, ${['publishedBy', 'publishedByGhii', 'proposedBy', 'reviewedBy'].map(named).join(', ')}
    WHERE NOT ${erased('packageAuthor')} AND ${author} IS NOT NULL`);
}
