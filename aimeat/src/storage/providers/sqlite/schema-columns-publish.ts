/**
 * @file sqlite/schema-columns-publish.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The columns of publish_attempts added after the table, for existing SQLite databases,
 *   and the index that reads what waits. Called by initializeSchema after the tables exist.
 * @structure applyPublishColumns
 * @usage applyPublishColumns(db, safeAddColumn);
 * @version-history
 *   2026-12-25 — Moved out of schema.ts unchanged (max-file-lines), with the new column `caption`.
 */
import type Database from 'better-sqlite3';
import type { SafeAddColumn } from './schema-columns-scheduler.js';

export function applyPublishColumns(db: Database.Database, safeAddColumn: SafeAddColumn): void {
  // The post itself while its attempt waits for the channel owner or for the provider's allowance
  // (models/connection-schemas.ts WaitingPost), and the index what waits is read by. Mirrors Postgres 0186.
  safeAddColumn('publish_attempts', 'post', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_publish_status ON publish_attempts(status, createdAt)');
  // The text of a post published through the person's own account. Mirrors Postgres migration 0187.
  safeAddColumn('publish_attempts', 'caption', 'TEXT');
}
