-- 0208_membership_added_directly.sql
-- True on a membership that an admin made by a direct add, so the person was not asked. "invitedBy" says
-- who added them. NULL on every other membership and on one from before this version.
-- This file only adds.

ALTER TABLE "OrganismMembership" ADD COLUMN IF NOT EXISTS "addedDirectly" BOOLEAN;
