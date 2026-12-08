/**
 * @file src/storage/providers/sqlite/schema-app-moves.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0157_app_moves.sql: the custody column on
 *   app_identity and the former names of a moved app (types/app-moves.ts). Called at the end of
 *   applySchemaTables4, after applyAppIdentitySchema; idempotent on every boot.
 * @structure applyAppMoveSchema(db)
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial
 */
import type Database from 'better-sqlite3';

export function applyAppMoveSchema(db: Database.Database): void {
  const cols = db.prepare('PRAGMA table_info(app_identity)').all() as Array<{ name: string }>;
  if (!cols.some(c => c.name === 'custody')) db.exec('ALTER TABLE app_identity ADD COLUMN custody TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_app_identity_custody ON app_identity(custody, appId);
    CREATE TABLE IF NOT EXISTS app_former_names (
      appId     TEXT NOT NULL,
      ownerGhii TEXT NOT NULL,
      ownerName TEXT NOT NULL,
      filename  TEXT NOT NULL,
      movedAt   TEXT NOT NULL,
      PRIMARY KEY (appId, movedAt)
    );
    CREATE INDEX IF NOT EXISTS idx_app_former_names_name ON app_former_names(ownerGhii, filename);
  `);
}
