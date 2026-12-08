-- 0157_app_moves.sql
-- Moving an app to another owner (types/app-moves.ts, 2026-12-08, app space phase 3): an app in
-- operator custody is marked on its stable id, and the names an app had before a move are kept beside
-- the id, so a purchase made under an old name still opens the app. Mirrors applyAppMoveSchema in
-- providers/sqlite/schema-app-moves.ts. Times are ISO-8601 strings. This file only adds.

ALTER TABLE "AppIdentity" ADD COLUMN IF NOT EXISTS "custody" TEXT;
CREATE INDEX IF NOT EXISTS "AppIdentity_custody_idx" ON "AppIdentity" ("custody", "appId");

CREATE TABLE IF NOT EXISTS "AppFormerName" (
  "appId"     TEXT NOT NULL,
  "ownerGhii" TEXT NOT NULL,
  "ownerName" TEXT NOT NULL,
  "filename"  TEXT NOT NULL,
  "movedAt"   TEXT NOT NULL,
  CONSTRAINT "AppFormerName_pkey" PRIMARY KEY ("appId", "movedAt")
);
CREATE INDEX IF NOT EXISTS "AppFormerName_name_idx" ON "AppFormerName" ("ownerGhii", "filename");
