/**
 * @file src/storage/providers/sqlite/schema-app-space-tables.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite schema steps of an app's stable id and its own space, in the order they were
 *   added: the stable id (Postgres 0152), the row spaces (0156), custody and former names (0157), the
 *   organism binding (0158) and the space's last read and write (0159). Moved out of
 *   schema-tables-4.ts unchanged at the max-file-lines boundary; applySchemaTables4 calls it where the
 *   five calls stood. Every step is idempotent on every boot.
 * @structure applyAppSpaceTables(db)
 * @usage applyAppSpaceTables(db);
 * @version-history
 *   2026-12-08 — Moved out of schema-tables-4.ts (app space phase 4 put that file past 800 lines).
 */
import type Database from 'better-sqlite3';
import { applyAppIdentitySchema } from './schema-app-identity.js';
import { applyAppRowSchema } from './schema-app-rows.js';
import { applyAppMoveSchema } from './schema-app-moves.js';
import { applyAppOrganismSchema } from './schema-app-organism.js';
import { applyAppSpaceReadSchema } from './schema-app-space-reads.js';

export function applyAppSpaceTables(db: Database.Database): void {
  // An app's stable id (Postgres 0152).
  applyAppIdentitySchema(db);
  // The rows an app's users append in its own space (Postgres 0156).
  applyAppRowSchema(db);
  // The custody column and an app's former names (Postgres 0157).
  applyAppMoveSchema(db);
  // The organism an app is bound to (Postgres 0158).
  applyAppOrganismSchema(db);
  // The last read and write of an app space and its unused mark (Postgres 0159).
  applyAppSpaceReadSchema(db);
}
