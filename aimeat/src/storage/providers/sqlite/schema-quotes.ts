/**
 * @file src/storage/providers/sqlite/schema-quotes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0147_finance_quotes.sql: sales quotes
 *   (models/quote-schemas.ts). `record` is the whole quote as JSON text; ownerGhii, organismId,
 *   status and validUntil are copies of its fields for the lookups. Called at the end of
 *   applySchemaTables4; idempotent on every boot.
 * @structure applyQuoteSchema(db)
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10).
 */
import type Database from 'better-sqlite3';

export function applyQuoteSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS finance_quotes (
      id         TEXT PRIMARY KEY,
      ownerGhii  TEXT NOT NULL,
      organismId TEXT,
      status     TEXT NOT NULL,
      validUntil TEXT,
      record     TEXT NOT NULL,
      createdAt  TEXT NOT NULL,
      updatedAt  TEXT NOT NULL,
      version    INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_finance_quotes_owner ON finance_quotes(ownerGhii, createdAt);
  `);
}
