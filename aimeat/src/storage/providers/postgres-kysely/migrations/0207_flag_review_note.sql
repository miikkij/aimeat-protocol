-- 0207_flag_review_note.sql
-- Why a moderator decided a flag so, in their words. The owner of the content reads it with the decision.
-- An appeal has had the same field since 0001. "reviewedAs" says in which role the decision was made:
-- 'node' for an operator or a moderator of the node, 'organism' for an admin of the content's organism.
-- NULL on a decision from before this version: it is then read from the role the account has now.
-- "contentOwner" is whose content it was when the flag was made: deleted content names no owner any more,
-- and its owner still reads the decision, appeals it, exports it and has it erased with the account.
--
-- The two partial indexes hold only the rows that services/moderation/withheld.ts reads every few
-- seconds: the targets decided against, and the closed accounts. Both are a small part of their table.
-- This file only adds.

ALTER TABLE "Flag" ADD COLUMN IF NOT EXISTS "reviewNote" TEXT;
ALTER TABLE "Flag" ADD COLUMN IF NOT EXISTS "reviewedAs" TEXT;
ALTER TABLE "Flag" ADD COLUMN IF NOT EXISTS "contentOwner" TEXT;
CREATE INDEX IF NOT EXISTS "Flag_actioned_idx" ON "Flag" ("targetType", "targetId") WHERE "status" = 'actioned';
CREATE INDEX IF NOT EXISTS "Owner_disabledAt_idx" ON "Owner" ("disabledAt") WHERE "disabledAt" IS NOT NULL;
