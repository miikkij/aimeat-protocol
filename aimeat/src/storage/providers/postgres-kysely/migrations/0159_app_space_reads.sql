-- 0159_app_space_reads.sql
-- The last read and the last write of an app's own space, and the mark of a space nobody read in 12
-- months (types/app-space-stats.ts, 2026-12-08, app space phase 4, spec §13). Written at most once a
-- day per app. Null on an existing app until its space is read or written: nothing is filled in on
-- evidence the node does not have. Mirrors applyAppSpaceReadSchema in
-- providers/sqlite/schema-app-space-reads.ts. This file only adds.

ALTER TABLE "AppIdentity" ADD COLUMN IF NOT EXISTS "lastReadAt" TEXT;
ALTER TABLE "AppIdentity" ADD COLUMN IF NOT EXISTS "lastWriteAt" TEXT;
ALTER TABLE "AppIdentity" ADD COLUMN IF NOT EXISTS "unusedAt" TEXT;
CREATE INDEX IF NOT EXISTS "AppIdentity_unused_idx" ON "AppIdentity" ("unusedAt", "appId");
