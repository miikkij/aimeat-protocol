-- 0154_memory_written_by_app.sql
-- The app whose grant wrote a memory record's current value (types/commerce.ts MemoryRecord
-- .writtenByApp, 2026-12-08): the app's stable id, app_<uuidv7> (AppIdentity, 0152). Written through
-- on every write like "aiProvenanceId"; NULL means no app wrote the current value. Mirrors the SQLite
-- column added in providers/sqlite/schema-columns-memory.ts. This file only adds.

ALTER TABLE "Memory" ADD COLUMN IF NOT EXISTS "writtenByApp" TEXT;
CREATE INDEX IF NOT EXISTS "Memory_writtenByApp_idx" ON "Memory" ("ownerGaii", "writtenByApp") WHERE "writtenByApp" IS NOT NULL;
