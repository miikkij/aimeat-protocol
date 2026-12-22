-- 0173_board_subscription_state.sql
-- Two facts about a board subscription (security review portion 32). "appGrantId": the app grant that
-- made it, NULL when the person or an agent did; the subscription ends when that grant is taken back.
-- "failureCount": how many calls in a row its callback address did not take; at the limit
-- (services/boards/subscribers.ts) the node stops calling until the reader subscribes again.
-- The index serves the reply list, which is read one page at a time and deleted with its post.
-- Mirrors providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "BoardSubscription" ADD COLUMN IF NOT EXISTS "appGrantId" TEXT;
ALTER TABLE "BoardSubscription" ADD COLUMN IF NOT EXISTS "failureCount" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "BoardPost_boardId_replyTo_createdAt_idx" ON "BoardPost" ("boardId", "replyTo", "createdAt");
