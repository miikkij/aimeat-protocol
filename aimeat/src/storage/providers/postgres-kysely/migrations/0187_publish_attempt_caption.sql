-- 0187_publish_attempt_caption.sql
-- The text of a post the person published through their own connected account, kept with the attempt,
-- so their publish history and the Statistics page can say what a post said and which app it linked
-- to. NULL on every attempt from before this column, on a publish through somebody else's shared
-- channel, and on a recorded calendar write.
-- Mirrors providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "PublishAttempt" ADD COLUMN IF NOT EXISTS "caption" TEXT;
