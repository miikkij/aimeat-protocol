-- 0182_work_across_index.sql
-- Work with another server is read on its own each minute, for the finished items whose person was erased
-- here and whose name the other server is asked to replace (listWorkToForget; Jouni, 2026-12-24). Most
-- work has both parties on this server, so the index holds only the rows that do not.
--
-- Mirrors idx_work_across in providers/sqlite/schema.ts. This file only adds.

CREATE INDEX IF NOT EXISTS "Work_across_idx" ON "Work"("createdAt") WHERE "federation" IS NOT NULL;
