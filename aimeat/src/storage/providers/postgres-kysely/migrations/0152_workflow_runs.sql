-- 0152_workflow_runs.sql
-- Workflow runs and their run log (types/workflow-runs.ts, 2026-12-08). Until now every run was one
-- memory key `workflows.run.<workflowId>.<runId>` in the holder's memory, and a workflow on a schedule
-- filled the holder's key ceiling. services/workflow/run-table-move.ts moves what a node already holds
-- at start; services/workflow/run-store.ts is the one module that reads and writes these rows.
--
-- "WorkflowRun" is one run. "value" is the whole run record as JSON text, the source of truth; the
-- other columns are copies of its fields for the lists: one holder's runs of one workflow newest first,
-- the runs in flight, a parent run's children. A row is replaced by ONE UPDATE conditional on "version".
-- "WorkflowRunEvent" is one line of a run's log, numbered by "seq" within the run. The repository has
-- no update for it, and the primary key refuses a second line with a taken seq.
--
-- Times are ISO-8601 strings from Date.toISOString(), so a TEXT comparison orders them. The owner
-- column is "ownerGhii". Mirrors applyWorkflowRunSchema in providers/sqlite/schema-workflow-runs.ts.
-- This file only adds.

CREATE TABLE IF NOT EXISTS "WorkflowRun" (
  "runId"       TEXT PRIMARY KEY,
  "ownerGhii"   TEXT NOT NULL,
  "workflowId"  TEXT NOT NULL,
  "defVersion"  INTEGER,
  "organismId"  TEXT,
  "ws"          TEXT,
  "parentRunId" TEXT,
  "parentStep"  TEXT,
  "mode"        TEXT NOT NULL,
  "status"      TEXT NOT NULL,
  "startedAt"   TEXT NOT NULL,
  "endedAt"     TEXT,
  "version"     INTEGER NOT NULL DEFAULT 1,
  "value"       TEXT NOT NULL,
  "createdAt"   TEXT NOT NULL,
  "updatedAt"   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "WorkflowRun_owner_workflow_started_idx" ON "WorkflowRun" ("ownerGhii", "workflowId", "startedAt" DESC);
CREATE INDEX IF NOT EXISTS "WorkflowRun_owner_status_idx" ON "WorkflowRun" ("ownerGhii", "status");
CREATE INDEX IF NOT EXISTS "WorkflowRun_status_idx" ON "WorkflowRun" ("status");
CREATE INDEX IF NOT EXISTS "WorkflowRun_parent_idx" ON "WorkflowRun" ("parentRunId");

CREATE TABLE IF NOT EXISTS "WorkflowRunEvent" (
  "runId"        TEXT NOT NULL,
  "seq"          INTEGER NOT NULL,
  "at"           TEXT NOT NULL,
  "kind"         TEXT NOT NULL,
  "stepId"       TEXT,
  "round"        INTEGER,
  "actor"        TEXT,
  "onBehalfOf"   TEXT,
  "model"        TEXT,
  "provider"     TEXT,
  "provenanceId" TEXT,
  "outputHash"   TEXT,
  "prevHash"     TEXT,
  "hash"         TEXT,
  "detail"       TEXT,
  PRIMARY KEY ("runId", "seq")
);
