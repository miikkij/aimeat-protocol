/**
 * @file src/storage/providers/sqlite/schema-workflow-runs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0152_workflow_runs.sql: workflow runs and their
 *   run log (types/workflow-runs.ts). JSON fields are TEXT, times are ISO strings. Called at the end of
 *   applySchemaTables4; idempotent on every boot.
 * @structure applyWorkflowRunSchema(db)
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial
 */
import type Database from 'better-sqlite3';

export function applyWorkflowRunSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workflow_runs (
      runId       TEXT PRIMARY KEY,
      ownerGhii   TEXT NOT NULL,
      workflowId  TEXT NOT NULL,
      defVersion  INTEGER,
      organismId  TEXT,
      ws          TEXT,
      parentRunId TEXT,
      parentStep  TEXT,
      mode        TEXT NOT NULL,
      status      TEXT NOT NULL,
      startedAt   TEXT NOT NULL,
      endedAt     TEXT,
      version     INTEGER NOT NULL DEFAULT 1,
      value       TEXT NOT NULL,
      createdAt   TEXT NOT NULL,
      updatedAt   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_owner_workflow_started ON workflow_runs(ownerGhii, workflowId, startedAt DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_owner_status ON workflow_runs(ownerGhii, status);
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_status ON workflow_runs(status);
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_parent ON workflow_runs(parentRunId);

    CREATE TABLE IF NOT EXISTS workflow_run_events (
      runId        TEXT NOT NULL,
      seq          INTEGER NOT NULL,
      at           TEXT NOT NULL,
      kind         TEXT NOT NULL,
      stepId       TEXT,
      round        INTEGER,
      actor        TEXT,
      onBehalfOf   TEXT,
      model        TEXT,
      provider     TEXT,
      provenanceId TEXT,
      outputHash   TEXT,
      prevHash     TEXT,
      hash         TEXT,
      detail       TEXT,
      PRIMARY KEY (runId, seq)
    );
  `);
}
