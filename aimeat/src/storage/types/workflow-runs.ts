/**
 * @file src/storage/types/workflow-runs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Workflow runs and their run log, in tables of their own (PostgreSQL migration 0152,
 *   SQLite schema-workflow-runs.ts).
 *
 *   WHY TABLES. Until 2026-12-08 every run was one memory key `workflows.run.<workflowId>.<runId>`
 *   in the run holder's memory. A workflow that runs on a schedule adds a key per run, and the
 *   memory key ceiling is 1000 per principal by default, so one owner's runs alone passed it. A run
 *   is bookkeeping the engine writes, never a record the person writes, so it lives here and the
 *   owner's key budget holds what the owner writes. services/workflow-authority/run-store.ts is the one module
 *   that reads and writes these rows; services/workflow/run-table-move.ts moved what a node held.
 *
 *   A RUN ROW. `value` is the whole WorkflowRun record as the engine stores it (models/
 *   workflow-schemas.ts), the source of truth; the other columns are copies of its fields for the
 *   lists (owner and workflow, newest first; the runs in flight; a parent run's children). A row is
 *   replaced by ONE statement conditional on `version` (putWorkflowRun's expectedVersion), and
 *   expectedVersion 0 inserts a row that must not exist yet.
 *
 *   AN EVENT ROW. One line of a run's log, numbered by `seq` within its run. The log is append-only:
 *   the repository has no update, a second row with a taken seq is refused, and a run's events are
 *   deleted only with the run (retention, deletion, account erasure). The hash fields are computed by
 *   the caller and stored as given.
 *
 *   The storage layer takes no model type, so `value` and `detail` are plain JSON objects here; JSON
 *   is TEXT on both backends, read and written whole. Times are ISO-8601 strings.
 * @structure WorkflowRunRow · WorkflowRunEventRow · WorkflowRunListOpts · WorkflowRunRepository
 * @version-history
 *   v1.2.0 — 2026-12-21 — deleteWorkflowRunsByOwner takes writtenUpTo, for the erasure's sweep after the commit.
 *   v1.1.0 — 2026-12-08 — A run's log is its holder's: WorkflowRunEventRow.ownerGhii, in the key, and
 *     listWorkflowRunEvents / deleteWorkflowRunEvents take the holder (migration 0155; security review of L2, F1).
 *     getWorkflowRunHolder (whose run id is it) and listWorkflowRunsByStatus (the retention sweep, F4).
 *   v1.0.1 — 2026-12-08 — listChildWorkflowRuns takes a limit and an offset; three lists say they are not
 *     owner-scoped (security review of L1).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1).
 */

/** One workflow run. `value` is the whole run record. */
export interface WorkflowRunRow {
  runId: string;
  /** The identity that holds the run: the owner, or for a workspace workflow the member who published it. */
  ownerGhii: string;
  workflowId: string;
  /** The version of the definition the run started with, when the definition had one. */
  defVersion: number | null;
  /** The organism and workspace of a workspace workflow's run; null for a personal workflow. */
  organismId: string | null;
  ws: string | null;
  /** The run that started this one as a step, and that step; null for a run nothing started. */
  parentRunId: string | null;
  parentStep: string | null;
  mode: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
  /** Raised by one on every write; the compare-and-set of putWorkflowRun reads it. */
  version: number;
  value: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** One line of a run's log. `detail` is a JSON object the caller names. */
export interface WorkflowRunEventRow {
  /** The holder of the run the line belongs to: every read, append and delete names it, and the key holds it. */
  ownerGhii: string;
  runId: string;
  seq: number;
  at: string;
  kind: string;
  stepId: string | null;
  round: number | null;
  actor: string | null;
  onBehalfOf: string | null;
  model: string | null;
  provider: string | null;
  provenanceId: string | null;
  outputHash: string | null;
  prevHash: string | null;
  hash: string | null;
  detail: Record<string, unknown> | null;
}

/** How one owner's runs are listed: newest first by start time, then by run id. */
export interface WorkflowRunListOpts {
  ownerGhii: string;
  /** One workflow's runs; absent lists every workflow of the owner. */
  workflowId?: string;
  /** The checks (mode 'signals-only'): left out (the default), included, or only they. */
  checks?: 'exclude' | 'include' | 'only';
  /** At most this many rows (500 by default, at most 5000) from `offset`. */
  limit?: number;
  offset?: number;
}

export interface WorkflowRunRepository {
  /** One run of this holder. With `workflowId`, a row of another workflow answers null. */
  getWorkflowRun(ownerGhii: string, runId: string, workflowId?: string): Promise<WorkflowRunRow | null>;
  /**
   * Write one run on the version read. `expectedVersion` 0 inserts and is refused when the run id
   * exists; any other value replaces the row only while its version is that value. `row.version` is
   * the version written. False when another writer was first.
   */
  putWorkflowRun(row: WorkflowRunRow, expectedVersion: number): Promise<boolean>;
  /**
   * The holder of the run row with this id, or null when the table has none. Not owner-scoped, and it
   * answers the holder's identity alone: run-store.ts asks it to refuse a memory record, or a log append,
   * that names a run id another holder's row already has.
   */
  getWorkflowRunHolder(runId: string): Promise<string | null>;
  /** One holder's runs, newest first (WorkflowRunListOpts). */
  listWorkflowRuns(opts: WorkflowRunListOpts): Promise<WorkflowRunRow[]>;
  /** The runs in flight (status running or waiting-step): of one holder, or with no holder the whole node's. */
  // Without ownerGhii this is not owner-scoped: a caller serving its answer checks each run's ownership first.
  listActiveWorkflowRuns(opts?: { ownerGhii?: string; limit?: number }): Promise<WorkflowRunRow[]>;
  /**
   * The runs of every holder with this status, oldest `endedAt` first, only those that ended before
   * `endedBefore` when it is given; `limit` (500 by default, at most 5000). Not owner-scoped: the node's own
   * retention sweep removes the rows kept for their log alone (status 'log-only') once their time is up.
   */
  listWorkflowRunsByStatus(status: string, opts?: { endedBefore?: string; limit?: number }): Promise<WorkflowRunRow[]>;
  /** The runs a run started as its steps, oldest first, `limit` (500 by default, at most 5000) from `offset`. */
  // Not owner-scoped: the caller checks that the caller owns the parent run before it asks.
  listChildWorkflowRuns(parentRunId: string, opts?: { limit?: number; offset?: number }): Promise<WorkflowRunRow[]>;
  /** Remove one run of this holder and its log, in one transaction. Whether there was one. */
  deleteWorkflowRun(ownerGhii: string, runId: string): Promise<boolean>;
  /**
   * Remove every run this holder has and their logs (account erasure). The number of runs removed. With
   * `writtenUpTo` (an ISO time), only the runs last saved up to it and the log lines made up to it: the
   * erasure's sweep after the commit, which spares what the name's next holder wrote.
   */
  deleteWorkflowRunsByOwner(ownerGhii: string, writtenUpTo?: string): Promise<number>;

  /**
   * Append one line to the log of `row.ownerGhii`'s run. False, and nothing written, when that holder's
   * run already has that seq. Another holder's line under the same run id is another log.
   */
  appendWorkflowRunEvent(row: WorkflowRunEventRow): Promise<boolean>;
  /** One holder's log of one run in seq order, `limit` (500 by default, at most 5000) from `offset`. */
  listWorkflowRunEvents(ownerGhii: string, runId: string, opts?: { limit?: number; offset?: number }): Promise<WorkflowRunEventRow[]>;
  /** Remove one holder's whole log of one run; only a run that goes takes its log with it. The number of lines removed. */
  deleteWorkflowRunEvents(ownerGhii: string, runId: string): Promise<number>;
}
