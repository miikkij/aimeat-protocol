/**
 * @file src/storage/providers/sqlite/schema-memory-indexes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twins of PostgreSQL migration 0124_memory_query_indexes.sql: indexes for
 *   the query shapes on `memory` that no index served (codebase analysis 2026-11-03, item C6).
 *   - idx_memory_expiry: the TTL sweep (repos/memory.ts deleteExpiredMemory), by the expression the
 *     sweep compares, only over rows that carry a time to live. julianday() of a stored column is
 *     deterministic, which an index expression requires.
 *   - idx_memory_public_recent: the newest public records (listAllMemory and listAllMemoryMeta with a
 *     visibility and newestFirst). The visibility is the first column rather than a partial-index
 *     condition, because the statement binds it as a parameter and SQLite uses a partial index only
 *     when the statement names the condition's literal; the bin condition is a literal there.
 *   - idx_memory_facts: the count of an owner's keys and the sums of their bytes, which every write asks
 *     for the quota. SQLite reaches a column after `value` only by reading the value, so these read all
 *     of an owner's values: 780 ms a write at 83,000 records (330 MB), under 60 ms from this index. It
 *     has no PostgreSQL twin, because PostgreSQL keeps a long value outside the row.
 *   - idx_memory_archived_by, idx_memory_deleted_by: the records an erased account archived or put in the
 *     bin, which the erasure looks up for each of its identities (PostgreSQL migration 0194).
 *   - The owner prefix list needs no index here: the primary key (ownerGaii, key) is BINARY, and a
 *     GLOB prefix is a range on it.
 *   Run from SqliteStorage's constructor after initializeSchema, on every start (IF NOT EXISTS).
 * @structure applyMemoryQueryIndexes(db)
 * @usage applyMemoryQueryIndexes(db);
 * @version-history
 *   2026-12-25 — idx_memory_archived_by, idx_memory_deleted_by (security review portion 59).
 *   2026-12-23 — idx_memory_facts.
 *   2026-11-04 — Initial (codebase analysis 2026-11-03, item C6).
 */
import type Database from 'better-sqlite3';

export function applyMemoryQueryIndexes(db: Database.Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_memory_expiry ON memory ((julianday(createdAt) + ttlHours / 24.0))
      WHERE ttlHours IS NOT NULL AND ttlHours <> 0;
    CREATE INDEX IF NOT EXISTS idx_memory_public_recent ON memory (visibility, updatedAt DESC, key, ownerGaii)
      WHERE deletedAt IS NULL;
    CREATE INDEX IF NOT EXISTS idx_memory_facts ON memory (ownerGaii, key, archived, deletedAt, visibility, ttlHours, createdAt, byteSize);
    CREATE INDEX IF NOT EXISTS idx_memory_archived_by ON memory (archivedBy) WHERE archivedBy IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_memory_deleted_by ON memory (deletedBy) WHERE deletedBy IS NOT NULL;
  `);
}
