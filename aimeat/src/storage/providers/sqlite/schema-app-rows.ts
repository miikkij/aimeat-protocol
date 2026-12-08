/**
 * @file src/storage/providers/sqlite/schema-app-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0156_app_rows.sql: the rows an app's users
 *   append in its own space (types/app-rows.ts). Times are ISO strings, the body JSON text. Called
 *   at the end of applySchemaTables4; idempotent on every boot.
 * @structure applyAppRowSchema(db)
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial
 */
import type Database from 'better-sqlite3';

export function applyAppRowSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_rows (
      id         TEXT PRIMARY KEY,
      appId      TEXT NOT NULL,
      side       TEXT NOT NULL,
      space      TEXT NOT NULL,
      rowId      TEXT NOT NULL,
      author     TEXT NOT NULL,
      writtenBy  TEXT NOT NULL DEFAULT '',
      k1         TEXT NOT NULL DEFAULT '',
      k2         TEXT NOT NULL DEFAULT '',
      k3         TEXT NOT NULL DEFAULT '',
      rank       REAL,
      occurredAt TEXT NOT NULL,
      createdAt  TEXT NOT NULL,
      updatedAt  TEXT NOT NULL,
      body       TEXT NOT NULL DEFAULT '{}',
      bytes      INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_app_rows_rowid ON app_rows(appId, side, space, rowId);
    CREATE INDEX IF NOT EXISTS idx_app_rows_occurred ON app_rows(appId, side, space, occurredAt DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_app_rows_rank ON app_rows(appId, side, space, rank DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_app_rows_author_in_space ON app_rows(appId, side, space, author, createdAt);
    CREATE INDEX IF NOT EXISTS idx_app_rows_created ON app_rows(appId, side, space, createdAt);
    CREATE INDEX IF NOT EXISTS idx_app_rows_author ON app_rows(author);
  `);
}
