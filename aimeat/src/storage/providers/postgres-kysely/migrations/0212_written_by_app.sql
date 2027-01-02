-- 0212_written_by_app.sql
-- The app whose grant wrote a stored file's bytes, a board post or a workspace row (Core ID-04,
-- 2027-01-02), by the app's stable id app_<uuidv7> (AppIdentity, 0152), as "Memory"."writtenByApp"
-- (0154) names it for a record. NULL means that no app wrote it, or that it is from before this
-- column. Mirrors the SQLite columns in schema-columns-files.ts, schema.ts and
-- schema-workspace-row-revisions.ts. This file only adds.

ALTER TABLE "StorageFile" ADD COLUMN IF NOT EXISTS "writtenByApp" TEXT;
ALTER TABLE "BoardPost" ADD COLUMN IF NOT EXISTS "writtenByApp" TEXT;
ALTER TABLE "WorkspaceRow" ADD COLUMN IF NOT EXISTS "writtenByApp" TEXT;
