/**
 * @file src/storage/providers/postgres-kysely/methods/finance-books.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQL condition of BooksMatch (models/finance-schemas.ts) on PostgreSQL: the rows of one
 *   set of books, by the organism or, for a row of no known organism, by the seller. Invoices keep the
 *   seller in a jsonb column and quotes keep it inside the record's JSON text, so the caller names the
 *   expression. Mirrors the SQLite file of the same name.
 * @structure booksWhere(books, seller)
 * @usage q = q.where(booksWhere(query.books, invoiceSeller));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { sql, type RawBuilder } from 'kysely';
import type { BooksMatch, SellerMatch } from '../../../../models/finance-schemas.js';

/** The SQL expressions of the seller's business id and name in the caller's table. */
export interface SellerColumns { businessId: RawBuilder<string | null>; name: RawBuilder<string | null> }

const columns = (businessId: SellerColumns['businessId'], name: SellerColumns['name']): SellerColumns => ({ businessId, name });

export const invoiceSeller = columns(sql`"seller"->>'businessId'`, sql`"seller"->>'name'`);

export const quoteSeller = columns(sql`("record"::jsonb)->'seller'->>'businessId'`, sql`("record"::jsonb)->'seller'->>'name'`);

function sellerIs(match: SellerMatch, col: SellerColumns): RawBuilder<boolean> {
  const parts: RawBuilder<boolean>[] = [];
  // Both sides are folded by the database, so a letter it does not fold still equals itself.
  if (match.businessId !== undefined) parts.push(sql<boolean>`lower(trim(${col.businessId})) = lower(trim(${match.businessId}::text))`);
  if (match.name !== undefined) parts.push(sql<boolean>`lower(trim(${col.name})) = lower(trim(${match.name}::text))`);
  if (parts.length === 0) return sql<boolean>`false`;
  if (match.notBusinessIds?.length) {
    parts.push(sql<boolean>`lower(trim(COALESCE(${col.businessId}, ''))) NOT IN (${sql.join(match.notBusinessIds.map((id) => sql`lower(trim(${id}::text))`))})`);
  }
  if (match.noBusinessId) parts.push(sql<boolean>`trim(COALESCE(${col.businessId}, '')) = ''`);
  const named = sql<boolean>`COALESCE(${sql.join(parts, sql` AND `)}, false)`;
  if (match.nameWithoutId === undefined) return named;
  return sql<boolean>`(${named} OR (trim(COALESCE(${col.businessId}, '')) = '' AND COALESCE(lower(trim(${col.name})) = lower(trim(${match.nameWithoutId}::text)), false)))`;
}

export function booksWhere(books: BooksMatch, col: SellerColumns): RawBuilder<boolean> {
  const own = books.organismId ? sql<boolean>`"organismId" = ${books.organismId}` : sql<boolean>`false`;
  // Books that name neither a seller nor sellers to leave out are the organism's rows alone.
  if (!books.seller && !books.notSellers) return sql<boolean>`(${own})`;
  const parts: RawBuilder<boolean>[] = [];
  if (books.sellerRowsWithoutOrganism) parts.push(sql<boolean>`"organismId" IS NULL`);
  else if (books.otherOrganismIds.length > 0) {
    parts.push(sql<boolean>`("organismId" IS NULL OR "organismId" NOT IN (${sql.join(books.otherOrganismIds)}))`);
  }
  if (books.seller) parts.push(sellerIs(books.seller, col));
  for (const s of books.notSellers ?? []) parts.push(sql<boolean>`NOT ${sellerIs(s, col)}`);
  const bySeller = parts.length > 0 ? sql.join(parts, sql` AND `) : sql`true`;
  return sql<boolean>`(${own} OR (${bySeller}))`;
}
