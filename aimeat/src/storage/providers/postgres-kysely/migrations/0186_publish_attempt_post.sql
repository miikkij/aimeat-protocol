-- 0186_publish_attempt_post.sql
-- "post" on a publish attempt: the text and the parameters of a post that waits, for the channel owner
-- (held) or for the provider's allowance (queued), and the owner's yes once given. NULL on every other
-- attempt, and on a waiting one from before this column, which can only be refused or asked again.
-- The index is what a person's waiting posts and the publish-waiting job are read by.
-- Mirrors safeAddColumn('publish_attempts', ...) in providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "PublishAttempt" ADD COLUMN IF NOT EXISTS "post" JSONB;

CREATE INDEX IF NOT EXISTS "PublishAttempt_status_idx" ON "PublishAttempt"("status", "createdAt");
