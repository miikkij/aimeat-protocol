/**
 * @file src/storage/providers/sqlite/schema-app-identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0153_app_identity.sql: an app's stable
 *   identity (types/app-identity.ts), one app_<uuidv7> per (ownerGhii, filename). Times are ISO
 *   strings. Called at the end of applySchemaTables4; idempotent on every boot.
 * @structure applyAppIdentitySchema(db)
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial
 */
import type Database from 'better-sqlite3';

export function applyAppIdentitySchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_identity (
      appId     TEXT PRIMARY KEY,
      ownerGhii TEXT NOT NULL,
      ownerName TEXT NOT NULL,
      filename  TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_app_identity_app ON app_identity(ownerGhii, filename);
    CREATE INDEX IF NOT EXISTS idx_app_identity_owner ON app_identity(ownerGhii);
  `);
}
