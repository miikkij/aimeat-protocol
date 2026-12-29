-- 0211_execution_log_account.sql
-- The account a schedule's run was for, on the run-log row itself. The account's erasure found the rows
-- through the schedules it still had, so the runs of a schedule deleted earlier stayed until the prune
-- (security review portion 92, I-3; services/owner/internal/erasure-schedules.ts).
--
--   ownerScope  the schedule's own ownerScope, or who made it; NULL on a core job.
--
-- A row whose schedule still exists is filled here. A row whose schedule is gone names no account, stays
-- NULL and leaves with the prune (tasks.execution_log_retention_days).
--
-- This file only adds.

ALTER TABLE "ExecutionLog" ADD COLUMN IF NOT EXISTS "ownerScope" text;

UPDATE "ExecutionLog" l SET "ownerScope" = coalesce(j."ownerScope", j."createdBy")
  FROM "ScheduledJob" j
  WHERE j."id" = l."jobId" AND j."type" <> 'core' AND l."ownerScope" IS NULL;

CREATE INDEX IF NOT EXISTS "ExecutionLog_ownerScope_idx" ON "ExecutionLog"("ownerScope") WHERE "ownerScope" IS NOT NULL;
