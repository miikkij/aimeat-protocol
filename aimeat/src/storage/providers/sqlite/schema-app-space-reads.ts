/**
 * @file src/storage/providers/sqlite/schema-app-space-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0159_app_space_reads.sql: the last read and
 *   the last write of an app's own space and its unused mark, on app_identity
 *   (types/app-space-stats.ts). Called by applyAppSpaceTables (schema-app-space-tables.ts), after applyAppOrganismSchema;
 *   idempotent on every boot.
 * @structure applyAppSpaceReadSchema(db)
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial
 */
import type Database from 'better-sqlite3';

export function applyAppSpaceReadSchema(db: Database.Database): void {
  const cols = new Set((db.prepare('PRAGMA table_info(app_identity)').all() as Array<{ name: string }>).map(c => c.name));
  for (const col of ['lastReadAt', 'lastWriteAt', 'unusedAt']) {
    if (!cols.has(col)) db.exec(`ALTER TABLE app_identity ADD COLUMN ${col} TEXT`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_app_identity_unused ON app_identity(unusedAt, appId)');
}
