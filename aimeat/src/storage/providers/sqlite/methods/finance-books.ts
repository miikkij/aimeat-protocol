/**
 * @file src/storage/providers/sqlite/methods/finance-books.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQL condition of BooksMatch (models/finance-schemas.ts) on SQLite: the rows of one set
 *   of books, by the organism or, for a row of no known organism, by the seller. Invoices keep the seller
 *   in a column and quotes keep it inside the record, so the caller names the expression.
 * @structure booksWhere(books, seller)
 * @usage const m = booksWhere(query.books, invoiceSeller); clauses.push(m.sql); params.push(...m.params);
 * @version-history
 *   v1.0.1 — 2026-12-25 — A name is folded by aimeat_lower: lower() leaves Å, Ä and Ö as they are, so a
 *     seller written in capitals had a second set of books (security review portion 60).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import type { BooksMatch, SellerMatch } from '../../../../models/finance-schemas.js';

/** The SQL expressions of the seller's business id and name in the caller's table. */
export interface SellerColumns { businessId: string; name: string }

const columns = (businessId: string, name: string): SellerColumns => ({ businessId, name });

export const invoiceSeller = columns(`json_extract(seller, '$.businessId')`, `json_extract(seller, '$.name')`);

export const quoteSeller = columns(`json_extract(record, '$.seller.businessId')`, `json_extract(record, '$.seller.name')`);

function sellerIs(match: SellerMatch, col: SellerColumns): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  // Both sides are folded by the database. A name takes aimeat_lower (index.ts), which folds every letter
  // as PostgreSQL does; a business id has the letters of lower() only.
  if (match.businessId !== undefined) { parts.push(`lower(trim(${col.businessId})) = lower(trim(?))`); params.push(match.businessId); }
  if (match.name !== undefined) { parts.push(`aimeat_lower(trim(${col.name})) = aimeat_lower(trim(?))`); params.push(match.name); }
  if (parts.length === 0) return { sql: '0', params };
  if (match.notBusinessIds?.length) {
    parts.push(`lower(trim(COALESCE(${col.businessId}, ''))) NOT IN (${match.notBusinessIds.map(() => 'lower(trim(?))').join(',')})`);
    params.push(...match.notBusinessIds);
  }
  if (match.noBusinessId) parts.push(`trim(COALESCE(${col.businessId}, '')) = ''`);
  const named = `COALESCE(${parts.join(' AND ')}, 0)`;
  if (match.nameWithoutId === undefined) return { sql: named, params };
  params.push(match.nameWithoutId);
  return { sql: `(${named} OR (trim(COALESCE(${col.businessId}, '')) = '' AND COALESCE(aimeat_lower(trim(${col.name})) = aimeat_lower(trim(?)), 0)))`, params };
}

export function booksWhere(books: BooksMatch, col: SellerColumns): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const own = books.organismId ? 'organismId = ?' : '0';
  if (books.organismId) params.push(books.organismId);
  const parts: string[] = [];
  const others = books.otherOrganismIds;
  if (books.sellerRowsWithoutOrganism) parts.push('organismId IS NULL');
  else if (others.length > 0) { parts.push(`(organismId IS NULL OR organismId NOT IN (${others.map(() => '?').join(',')}))`); params.push(...others); }
  if (books.seller) { const m = sellerIs(books.seller, col); parts.push(m.sql); params.push(...m.params); }
  for (const s of books.notSellers ?? []) { const m = sellerIs(s, col); parts.push(`NOT ${m.sql}`); params.push(...m.params); }
  // Books that name neither a seller nor sellers to leave out are the organism's rows alone.
  const bySeller = books.seller || books.notSellers ? (parts.join(' AND ') || '1') : '0';
  if (bySeller === '0') return { sql: `(${own})`, params: books.organismId ? [books.organismId] : [] };
  return { sql: `(${own} OR (${bySeller}))`, params };
}
