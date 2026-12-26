-- 0194_memory_removed_by_index.sql
-- Who archived a memory record and who put it in the bin. An account erasure looks both columns up for
-- every identity of the account (storage/erased-account-records.ts), and without an index each lookup
-- reads the whole table. Partial, because most records are neither archived nor in the bin.
-- Measured on 100 000 records: one erasure 506 ms without the two indexes and 281 ms with them.
-- Mirrors idx_memory_archived_by and idx_memory_deleted_by in providers/sqlite/schema-memory-indexes.ts.
-- This file only adds.

CREATE INDEX IF NOT EXISTS "Memory_archivedBy_idx" ON "Memory" ("archivedBy") WHERE "archivedBy" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "Memory_deletedBy_idx" ON "Memory" ("deletedBy") WHERE "deletedBy" IS NOT NULL;
