/**
 * @file sqlite/schema-columns-memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory columns added after the table, for existing SQLite databases: the app whose
 *   grant wrote a record's current value (MemoryRecord.writtenByApp). Called by initializeSchema
 *   beside applyFileColumns, because schema.ts is past the file-length limit.
 * @structure applyMemoryColumns
 * @usage applyMemoryColumns(safeAddColumn, sql => db.exec(sql));
 * @version-history
 *   v1.0.0 — 2026-12-08 — memory.writtenByApp and its index (mirrors Postgres 0154;
 *     wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { SafeAddColumn } from './schema-columns-scheduler.js';

export function applyMemoryColumns(safeAddColumn: SafeAddColumn, exec: (sql: string) => void): void {
  // The stable id of the app whose grant wrote the value, NULL when no app wrote it. The index serves
  // "what has this app written in my memory". Mirrors Postgres 0154.
  safeAddColumn('memory', 'writtenByApp', 'TEXT');
  exec('CREATE INDEX IF NOT EXISTS idx_memory_written_by_app ON memory(ownerGaii, writtenByApp) WHERE writtenByApp IS NOT NULL;');
}
