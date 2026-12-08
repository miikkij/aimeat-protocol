-- 0158_app_organism.sql
-- An organism's app (types/app-organism.ts, 2026-12-08, app space phase 3b): the organism an app is
-- bound to, on its stable id, or null for a personal app. The custody column of 0157 now also holds
-- 'organism': the responsible person left the organism or erased the account, and the organism names a
-- new one. The owner-name index serves the builder check, which has the bare account name. Mirrors
-- applyAppOrganismSchema in providers/sqlite/schema-app-organism.ts. This file only adds.

ALTER TABLE "AppIdentity" ADD COLUMN IF NOT EXISTS "organismId" TEXT;
CREATE INDEX IF NOT EXISTS "AppIdentity_organism_idx" ON "AppIdentity" ("organismId", "appId");
CREATE INDEX IF NOT EXISTS "AppIdentity_ownerName_idx" ON "AppIdentity" ("ownerName", "filename");
