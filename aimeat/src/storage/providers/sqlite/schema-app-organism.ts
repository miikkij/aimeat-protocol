/**
 * @file src/storage/providers/sqlite/schema-app-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0158_app_organism.sql: the organism an app is
 *   bound to, on app_identity (types/app-organism.ts), and the owner-name index the builder check
 *   reads. Called at the end of applySchemaTables4, after applyAppMoveSchema; idempotent on every boot.
 * @structure applyAppOrganismSchema(db)
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial
 */
import type Database from 'better-sqlite3';

export function applyAppOrganismSchema(db: Database.Database): void {
  const cols = db.prepare('PRAGMA table_info(app_identity)').all() as Array<{ name: string }>;
  if (!cols.some(c => c.name === 'organismId')) db.exec('ALTER TABLE app_identity ADD COLUMN organismId TEXT');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_app_identity_organism ON app_identity(organismId, appId);
    CREATE INDEX IF NOT EXISTS idx_app_identity_owner_name ON app_identity(ownerName, filename);
  `);
}
