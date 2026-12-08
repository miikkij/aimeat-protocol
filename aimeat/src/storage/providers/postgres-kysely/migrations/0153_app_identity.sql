-- 0153_app_identity.sql
-- An app's stable identity (types/app-identity.ts, 2026-12-08): one "appId", app_<uuidv7>, per app,
-- where an app is (ownerGhii, filename). A table of its own because "App" holds one row per version,
-- so a column there could not be unique. The boot step services/app-space/id-migration.ts gives every
-- existing app its id. Mirrors applyAppIdentitySchema in providers/sqlite/schema-app-identity.ts.
-- Times are ISO-8601 strings from Date.toISOString(). This file only adds.

CREATE TABLE IF NOT EXISTS "AppIdentity" (
  "appId"     TEXT PRIMARY KEY,
  "ownerGhii" TEXT NOT NULL,
  "ownerName" TEXT NOT NULL,
  "filename"  TEXT NOT NULL,
  "createdAt" TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "AppIdentity_app_key" ON "AppIdentity" ("ownerGhii", "filename");
CREATE INDEX IF NOT EXISTS "AppIdentity_owner_idx" ON "AppIdentity" ("ownerGhii");
