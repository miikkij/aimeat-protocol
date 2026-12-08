-- 0156_app_rows.sql
-- The rows of an app's own space (types/app-rows.ts, 2026-12-08): what an app's users append in their
-- own name, such as a leaderboard's scores. A table of its own beside "WorkspaceRow", which is not
-- touched (app space spec §18, Development doc-mxeh7z642pg1). Mirrors applyAppRowSchema in
-- providers/sqlite/schema-app-rows.ts. Times are ISO-8601 strings from Date.toISOString(). This file
-- only adds.

CREATE TABLE IF NOT EXISTS "AppRow" (
  "id"         TEXT PRIMARY KEY,
  "appId"      TEXT NOT NULL,
  -- 'live' or 'draft'.
  "side"       TEXT NOT NULL,
  -- The row space's name, as the app's data map declares it.
  "space"      TEXT NOT NULL,
  "rowId"      TEXT NOT NULL,
  -- The person in whose name the row was written (a GHII): the account erasure removes by it.
  "author"     TEXT NOT NULL,
  -- The exact principal that last wrote it.
  "writtenBy"  TEXT NOT NULL DEFAULT '',
  "k1"         TEXT NOT NULL DEFAULT '',
  "k2"         TEXT NOT NULL DEFAULT '',
  "k3"         TEXT NOT NULL DEFAULT '',
  -- The space's rankBy field as a number; NULL when it ranks nothing.
  "rank"       DOUBLE PRECISION,
  "occurredAt" TEXT NOT NULL,
  "createdAt"  TEXT NOT NULL,
  "updatedAt"  TEXT NOT NULL,
  "body"       JSONB NOT NULL DEFAULT '{}'::jsonb,
  "bytes"      INTEGER NOT NULL DEFAULT 0
);

-- The id a caller names. UNIQUE because a repeated rowId replaces rather than duplicates, and a
-- space that holds one row per person names that row from the person (services/app-space/rows.ts).
CREATE UNIQUE INDEX IF NOT EXISTS "AppRow_space_rowid_key" ON "AppRow" ("appId", "side", "space", "rowId");
-- The read, newest first; keyset pagination walks (occurredAt, id).
CREATE INDEX IF NOT EXISTS "AppRow_space_occurred_idx" ON "AppRow" ("appId", "side", "space", "occurredAt" DESC, "id" DESC);
-- A leaderboard, best first, walks (rank, id).
CREATE INDEX IF NOT EXISTS "AppRow_space_rank_idx" ON "AppRow" ("appId", "side", "space", "rank" DESC, "id" DESC);
-- One person's rows in one space (the per-minute limit, "my rows"), and the trim's oldest-first order.
CREATE INDEX IF NOT EXISTS "AppRow_space_author_idx" ON "AppRow" ("appId", "side", "space", "author", "createdAt");
CREATE INDEX IF NOT EXISTS "AppRow_space_created_idx" ON "AppRow" ("appId", "side", "space", "createdAt");
-- The account erasure.
CREATE INDEX IF NOT EXISTS "AppRow_author_idx" ON "AppRow" ("author");
