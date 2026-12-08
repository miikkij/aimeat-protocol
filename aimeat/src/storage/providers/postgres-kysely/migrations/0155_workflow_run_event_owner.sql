-- 0155_workflow_run_event_owner.sql
-- A workflow run's log is bound to the holder of its run (types/workflow-runs.ts, 2026-12-08). Until now
-- "WorkflowRunEvent" was keyed by ("runId", "seq") alone, so a read by run id did not say whose log it
-- was, and a run record forged in another account's memory under the same run id reached it. Every read,
-- append and delete of an event now names its holder, and the primary key is ("ownerGhii", "runId", "seq"):
-- one holder's log can neither be read through nor numbered by another's.
--
-- The holder of an event already written is the holder of its run ("WorkflowRun"."ownerGhii"). Nothing
-- appended events before this release, so no row is expected; an event whose run row is gone keeps an
-- empty holder, which no reader names, and goes with nothing (positive evidence only: no row is
-- deleted here). Mirrors applyWorkflowRunSchema in providers/sqlite/schema-workflow-runs.ts.

ALTER TABLE "WorkflowRunEvent" ADD COLUMN IF NOT EXISTS "ownerGhii" TEXT;

UPDATE "WorkflowRunEvent" e SET "ownerGhii" = r."ownerGhii"
  FROM "WorkflowRun" r
  WHERE e."ownerGhii" IS NULL AND r."runId" = e."runId";

UPDATE "WorkflowRunEvent" SET "ownerGhii" = '' WHERE "ownerGhii" IS NULL;

ALTER TABLE "WorkflowRunEvent" ALTER COLUMN "ownerGhii" SET NOT NULL;

ALTER TABLE "WorkflowRunEvent" DROP CONSTRAINT IF EXISTS "WorkflowRunEvent_pkey";
ALTER TABLE "WorkflowRunEvent" ADD PRIMARY KEY ("ownerGhii", "runId", "seq");
