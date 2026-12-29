/**
 * @file sqlite/schema-columns-owners.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The columns of owners added after the table, for existing SQLite databases: the closed state,
 *   the connection that manages the account, and the read-only state. Called by initializeSchema after the
 *   tables exist.
 * @structure applyOwnerColumns
 * @usage applyOwnerColumns(db, safeAddColumn);
 * @version-history
 *   2026-12-29 — Moved out of schema.ts unchanged (max-file-lines).
 */
import type Database from 'better-sqlite3';
import type { SafeAddColumn } from './schema-columns-scheduler.js';

export function applyOwnerColumns(db: Database.Database, safeAddColumn: SafeAddColumn): void {
  // ── Owner lifecycle (mirrors Postgres 0047, BR-04) ──
  // The first "account exists but cannot act" state: deactivation flag, who set it, and the SSO
  // connection that manages the account's lifecycle over SCIM. Index AFTER the ALTERs, and partial,
  // because unmanaged accounts are the common case.
  safeAddColumn('owners', 'disabledAt', 'TEXT');
  safeAddColumn('owners', 'disabledBy', 'TEXT');
  safeAddColumn('owners', 'managedBy', 'TEXT');
  // The read-only state of an account (mirrors Postgres 0210).
  safeAddColumn('owners', 'readOnlyAt', 'TEXT');
  safeAddColumn('owners', 'readOnlyBy', 'TEXT');
  safeAddColumn('owners', 'readOnlyReason', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_owners_managed_by ON owners(managedBy) WHERE managedBy IS NOT NULL;');
}
