/**
 * @file src/storage/providers/postgres-kysely/methods/quotes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description QuoteRepository on PostgreSQL (table "FinanceQuote"; migration 0147). Mirrors the
 *   SQLite methods of the same file name. A row is replaced by ONE UPDATE conditional on its
 *   version, so under READ COMMITTED a second writer re-reads the row the first one changed and
 *   its version test fails. The record is JSON text, so both backends store the same bytes.
 * @structure quoteMethods · toQuote
 * @usage Object.assign(PostgresKyselyStorage.prototype, quoteMethods) in ../index.ts
 * @version-history
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   v1.1.0 — 2026-12-23 — QuoteQuery.books, deleteQuote on a version, highestQuoteNumber (security review
 *     portion 44).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10).
 */
import { jsonText } from '../json-text.js';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { booksWhere, quoteSeller } from './finance-books.js';
import type { BooksMatch } from '../../../../models/finance-schemas.js';
import type { QuoteRecord, QuoteQuery } from '../../../../models/quote-schemas.js';

/** Only `db` is used here; importing PostgresKyselyStorage from ../index.js would be an import cycle. */
type Db = { db: Kysely<DB> };

/** The stored record, with the row's own version: the column is what a write is conditional on. */
function toQuote(r: { record: string; version: number }): QuoteRecord {
  return { ...(JSON.parse(r.record) as QuoteRecord), version: Number(r.version ?? 1) };
}

export const quoteMethods = {
  async createQuote(this: Db, row: QuoteRecord): Promise<void> {
    await this.db.insertInto('FinanceQuote').values({
      id: row.id, ownerGhii: row.ownerGhii, organismId: row.organismId, status: row.status, validUntil: row.validUntil,
      record: jsonText(row), createdAt: row.createdAt, updatedAt: row.updatedAt, version: row.version || 1,
    }).execute();
  },

  async getQuote(this: Db, id: string): Promise<QuoteRecord | undefined> {
    const r = await this.db.selectFrom('FinanceQuote').select(['record', 'version']).where('id', '=', id).executeTakeFirst();
    return r ? toQuote(r) : undefined;
  },

  async listQuotes(this: Db, query: QuoteQuery): Promise<QuoteRecord[]> {
    let q = this.db.selectFrom('FinanceQuote').select(['record', 'version']).where('ownerGhii', '=', query.ownerGhii);
    if (query.organismId) q = q.where('organismId', '=', query.organismId);
    if (query.books) q = q.where(booksWhere(query.books, quoteSeller));
    if (query.status) q = q.where('status', '=', query.status);
    q = q.orderBy('createdAt', 'desc');
    if (query.limit !== undefined) q = q.limit(query.limit);
    if (query.offset !== undefined) q = q.offset(query.offset);
    return (await q.execute()).map(toQuote);
  },

  async countQuotes(this: Db, query: QuoteQuery): Promise<number> {
    let q = this.db.selectFrom('FinanceQuote').select(sql<number>`count(*)`.as('n')).where('ownerGhii', '=', query.ownerGhii);
    if (query.organismId) q = q.where('organismId', '=', query.organismId);
    if (query.books) q = q.where(booksWhere(query.books, quoteSeller));
    if (query.status) q = q.where('status', '=', query.status);
    return Number((await q.executeTakeFirst())?.n ?? 0);
  },

  async updateQuote(this: Db, row: QuoteRecord, expectedVersion: number): Promise<boolean> {
    // The id, the owner and the creation time never change.
    const res = await this.db.updateTable('FinanceQuote')
      .set({
        organismId: row.organismId, status: row.status, validUntil: row.validUntil,
        record: jsonText({ ...row, version: expectedVersion + 1 }), updatedAt: row.updatedAt, version: expectedVersion + 1,
      })
      .where('id', '=', row.id).where('version', '=', expectedVersion)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  },

  async deleteQuote(this: Db, id: string, expectedVersion?: number): Promise<boolean> {
    let q = this.db.deleteFrom('FinanceQuote').where('id', '=', id);
    if (expectedVersion !== undefined) q = q.where('version', '=', expectedVersion);
    return Number((await q.executeTakeFirst()).numDeletedRows) > 0;
  },

  async highestQuoteNumber(this: Db, ownerGhii: string, books: BooksMatch): Promise<number> {
    const r = await this.db.selectFrom('FinanceQuote')
      .select(sql<string | null>`max(substring(("record"::jsonb)->>'quoteNumber' from '-([0-9]+)$')::bigint)`.as('n'))
      .where('ownerGhii', '=', ownerGhii).where(booksWhere(books, quoteSeller))
      .executeTakeFirst();
    return Number(r?.n ?? 0);
  },
};
