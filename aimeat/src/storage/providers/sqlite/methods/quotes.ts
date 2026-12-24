/**
 * @file src/storage/providers/sqlite/methods/quotes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description QuoteRepository on SQLite (table finance_quotes; schema-quotes.ts). Mirrors the
 *   PostgreSQL methods of the same file name. A row is replaced by ONE UPDATE conditional on its
 *   version. The record is JSON text, read and written whole.
 * @structure quoteMethods · toQuote · quoteWhere
 * @usage Object.assign(SqliteStorage.prototype, quoteMethods) in ../index.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — QuoteQuery.books, deleteQuote on a version, highestQuoteNumber (security review
 *     portion 44).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10).
 */
import type Database from 'better-sqlite3';
import { booksWhere, quoteSeller } from './finance-books.js';
import type { BooksMatch } from '../../../../models/finance-schemas.js';
import type { QuoteRecord, QuoteQuery } from '../../../../models/quote-schemas.js';

/** Only `db` is used here; importing SqliteStorage from ../index.js would be an import cycle. */
type Db = { db: Database.Database };
type Row = Record<string, unknown>;

/** The stored record, with the row's own version: the column is what a write is conditional on. */
function toQuote(r: Row): QuoteRecord {
  return { ...(JSON.parse(r.record as string) as QuoteRecord), version: Number(r.version ?? 1) };
}

function quoteWhere(query: QuoteQuery): { sql: string; params: unknown[] } {
  const clauses = ['ownerGhii = ?'];
  const params: unknown[] = [query.ownerGhii];
  if (query.organismId) { clauses.push('organismId = ?'); params.push(query.organismId); }
  if (query.books) { const m = booksWhere(query.books, quoteSeller); clauses.push(m.sql); params.push(...m.params); }
  if (query.status) { clauses.push('status = ?'); params.push(query.status); }
  return { sql: clauses.join(' AND '), params };
}

export const quoteMethods = {
  async createQuote(this: Db, row: QuoteRecord): Promise<void> {
    this.db.prepare(`INSERT INTO finance_quotes (id, ownerGhii, organismId, status, validUntil, record, createdAt, updatedAt, version)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(row.id, row.ownerGhii, row.organismId, row.status, row.validUntil, JSON.stringify(row), row.createdAt, row.updatedAt, row.version || 1);
  },

  async getQuote(this: Db, id: string): Promise<QuoteRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM finance_quotes WHERE id = ?').get(id) as Row | undefined;
    return r ? toQuote(r) : undefined;
  },

  async listQuotes(this: Db, query: QuoteQuery): Promise<QuoteRecord[]> {
    const { sql, params } = quoteWhere(query);
    let stmt = `SELECT * FROM finance_quotes WHERE ${sql} ORDER BY createdAt DESC`;
    if (query.limit !== undefined) { stmt += ' LIMIT ?'; params.push(query.limit); }
    if (query.offset !== undefined) { stmt += query.limit === undefined ? ' LIMIT -1 OFFSET ?' : ' OFFSET ?'; params.push(query.offset); }
    return (this.db.prepare(stmt).all(...params) as Row[]).map(toQuote);
  },

  async countQuotes(this: Db, query: QuoteQuery): Promise<number> {
    const { sql, params } = quoteWhere(query);
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM finance_quotes WHERE ${sql}`).get(...params) as { n: number };
    return Number(r.n);
  },

  async updateQuote(this: Db, row: QuoteRecord, expectedVersion: number): Promise<boolean> {
    // The id, the owner and the creation time never change.
    const res = this.db.prepare(`UPDATE finance_quotes SET organismId = ?, status = ?, validUntil = ?, record = ?, updatedAt = ?, version = ?
      WHERE id = ? AND version = ?`)
      .run(row.organismId, row.status, row.validUntil, JSON.stringify({ ...row, version: expectedVersion + 1 }), row.updatedAt, expectedVersion + 1, row.id, expectedVersion);
    return res.changes === 1;
  },

  async deleteQuote(this: Db, id: string, expectedVersion?: number): Promise<boolean> {
    if (expectedVersion === undefined) return this.db.prepare('DELETE FROM finance_quotes WHERE id = ?').run(id).changes > 0;
    return this.db.prepare('DELETE FROM finance_quotes WHERE id = ? AND version = ?').run(id, expectedVersion).changes > 0;
  },

  async highestQuoteNumber(this: Db, ownerGhii: string, books: BooksMatch): Promise<number> {
    const m = booksWhere(books, quoteSeller);
    const number = `json_extract(record, '$.quoteNumber')`;
    const r = this.db.prepare(`SELECT MAX(CAST(substr(${number}, instr(${number}, '-') + 1) AS INTEGER)) AS n
      FROM finance_quotes WHERE ownerGhii = ? AND ${number} IS NOT NULL AND ${m.sql}`).get(ownerGhii, ...m.params) as { n: number | null };
    return Number(r.n ?? 0);
  },
};
