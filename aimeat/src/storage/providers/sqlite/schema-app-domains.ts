/**
 * @file src/storage/providers/sqlite/schema-app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0140_app_domains.sql: an app's own domains
 *   (types/app-domains.ts). JSON is TEXT, times are ISO strings. Called at the end of
 *   applySchemaTables4; idempotent on every boot.
 * @structure applyAppDomainSchema(db)
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial
 */
import type Database from 'better-sqlite3';

export function applyAppDomainSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_domains (
      domain    TEXT PRIMARY KEY,
      ownerGhii TEXT NOT NULL,
      appId     TEXT NOT NULL,
      state     TEXT NOT NULL,
      record    TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      version   INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_app_domains_app ON app_domains(appId);
    CREATE INDEX IF NOT EXISTS idx_app_domains_owner ON app_domains(ownerGhii);
  `);
}
