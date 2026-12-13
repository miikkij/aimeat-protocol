-- 0162_pat_parent.sql
-- The personal access token whose session made this one (routes/access-tokens.ts, 2026-12-13). A revoke
-- of that token revokes this one too, so a token made from a token never outlives it. Null on every
-- existing token: each was made by the person in another way or before the link was kept.
-- Mirrors safeAddColumn('personal_access_tokens', 'parentId') in providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "PersonalAccessToken" ADD COLUMN IF NOT EXISTS "parentId" TEXT;
CREATE INDEX IF NOT EXISTS "PersonalAccessToken_parentId_idx" ON "PersonalAccessToken"("parentId");
