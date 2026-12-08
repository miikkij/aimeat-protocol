/**
 * @file src/storage/providers/sqlite/schema-workflow-runs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0152_workflow_runs.sql: workflow runs and their
 *   run log (types/workflow-runs.ts). JSON fields are TEXT, times are ISO strings. Called at the end of
 *   applySchemaTables4; idempotent on every boot.
 * @structure applyWorkflowRunSchema(db)
 * @version-history
 *   v1.1.0 — 2026-12-08 — workflow_run_events has `ownerGhii`, the holder of the run, in its primary key; a
 *     database with the older table is rebuilt once (the twin of migration 0155_workflow_run_event_owner.sql).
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

  `);
  // A database made before the log was bound to its holder has the table without `ownerGhii`: it is
  // rebuilt once, each event taking the holder of its run (an event whose run is gone keeps an empty
  // holder, which no reader names; nothing is deleted). Postgres: migration 0155.
  const cols = db.prepare('PRAGMA table_info(workflow_run_events)').all() as Array<{ name: string }>;
  if (cols.length > 0 && !cols.some(c => c.name === 'ownerGhii')) {
    db.transaction(() => {
      db.exec('ALTER TABLE workflow_run_events RENAME TO workflow_run_events_unbound');
      db.exec(EVENTS_TABLE);
      db.exec(`INSERT INTO workflow_run_events (ownerGhii, runId, seq, at, kind, stepId, round, actor, onBehalfOf, model, provider,
          provenanceId, outputHash, prevHash, hash, detail)
        SELECT COALESCE((SELECT r.ownerGhii FROM workflow_runs r WHERE r.runId = e.runId), ''), e.runId, e.seq, e.at, e.kind, e.stepId,
          e.round, e.actor, e.onBehalfOf, e.model, e.provider, e.provenanceId, e.outputHash, e.prevHash, e.hash, e.detail
        FROM workflow_run_events_unbound e`);
      db.exec('DROP TABLE workflow_run_events_unbound');
    })();
  } else {
    db.exec(EVENTS_TABLE);
  }
}

/** The run log table: one holder's lines of one run, numbered by `seq` (PRIMARY KEY ownerGhii, runId, seq). */
const EVENTS_TABLE = `
    CREATE TABLE IF NOT EXISTS workflow_run_events (
      ownerGhii    TEXT NOT NULL,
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
      PRIMARY KEY (ownerGhii, runId, seq)
    );`;
