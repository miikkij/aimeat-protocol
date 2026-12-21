/**
 * @file src/storage/providers/sqlite/methods/workflow-runs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description WorkflowRunRepository on SQLite (tables workflow_runs, workflow_run_events;
 *   schema-workflow-runs.ts). Mirrors the PostgreSQL methods of the same file name.
 *
 *   A run row is inserted with INSERT OR IGNORE (expectedVersion 0) or replaced by ONE UPDATE
 *   conditional on its version, so a second writer's stale version changes nothing. A log line is
 *   inserted with INSERT OR IGNORE, so a taken (runId, seq) answers false and the line stays as it
 *   was; there is no UPDATE of a log line. JSON is TEXT, read and written whole; times are ISO strings.
 * @structure workflowRunMethods · toRun · toEvent · runParams · listLimit · checksWhere
 * @usage Object.assign(SqliteStorage.prototype, workflowRunMethods) in ../index.ts
 * @version-history
 *   v1.2.0 — 2026-12-21 — deleteWorkflowRunsByOwner takes writtenUpTo (the erasure's sweep after the commit).
 *   v1.1.0 — 2026-12-08 — Run log lines are their holder's: every append, read and delete names ownerGhii
 *     (security review of L2, F1).
 *   v1.0.1 — 2026-12-08 — listChildWorkflowRuns takes a limit and an offset (check:unbounded-lists).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1).
 */
import type Database from 'better-sqlite3';
import { logger } from '../../../../utils/logger.js';
import type { WorkflowRunRow, WorkflowRunEventRow, WorkflowRunListOpts } from '../../../types/workflow-runs.js';

/**
 * Only `db` is used here, so the `this` type names that field rather than the whole storage class.
 * Importing SqliteStorage from ../index.js would be an import cycle, because index.ts binds this
 * module onto the prototype.
 */
type Db = { db: Database.Database };
type Row = Record<string, unknown>;

const ACTIVE = ['running', 'waiting-step'];

function parseObject(raw: unknown, what: string): Record<string, unknown> | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch (err) {
    // A malformed column reads as empty (repository contract), and the fault is logged.
    logger.warn(`workflow-runs: the ${what} column did not parse`, { error: String(err) });
    return null;
  }
}

const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const int = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function toRun(r: Row): WorkflowRunRow {
  return {
    runId: r.runId as string, ownerGhii: r.ownerGhii as string, workflowId: r.workflowId as string,
    defVersion: int(r.defVersion), organismId: str(r.organismId), ws: str(r.ws),
    parentRunId: str(r.parentRunId), parentStep: str(r.parentStep),
    mode: r.mode as string, status: r.status as string, startedAt: r.startedAt as string, endedAt: str(r.endedAt),
    version: Number(r.version ?? 1), value: parseObject(r.value, 'value') ?? {},
    createdAt: r.createdAt as string, updatedAt: r.updatedAt as string,
  };
}

function toEvent(r: Row): WorkflowRunEventRow {
  return {
    ownerGhii: r.ownerGhii as string, runId: r.runId as string, seq: Number(r.seq), at: r.at as string, kind: r.kind as string,
    stepId: str(r.stepId), round: int(r.round), actor: str(r.actor), onBehalfOf: str(r.onBehalfOf),
    model: str(r.model), provider: str(r.provider), provenanceId: str(r.provenanceId),
    outputHash: str(r.outputHash), prevHash: str(r.prevHash), hash: str(r.hash),
    detail: parseObject(r.detail, 'detail'),
  };
}

/** The named parameters of one run row. */
function runParams(w: WorkflowRunRow) {
  return {
    runId: w.runId, ownerGhii: w.ownerGhii, workflowId: w.workflowId, defVersion: w.defVersion,
    organismId: w.organismId, ws: w.ws, parentRunId: w.parentRunId, parentStep: w.parentStep,
    mode: w.mode, status: w.status, startedAt: w.startedAt, endedAt: w.endedAt, version: w.version,
    value: JSON.stringify(w.value ?? {}), createdAt: w.createdAt, updatedAt: w.updatedAt,
  };
}

const listLimit = (n: number | undefined): number => Math.min(Math.max(Math.trunc(n ?? 500), 1), 5000);
const listOffset = (n: number | undefined): number => Math.max(Math.trunc(n ?? 0), 0);

/** The mode filter of a listing: the checks (signals-only) out, in, or alone. */
function checksWhere(checks: WorkflowRunListOpts['checks']): string {
  if (checks === 'include') return '';
  return checks === 'only' ? ` AND mode = 'signals-only'` : ` AND mode <> 'signals-only'`;
}

export const workflowRunMethods = {
  async getWorkflowRun(this: Db, ownerGhii: string, runId: string, workflowId?: string): Promise<WorkflowRunRow | null> {
    const r = this.db.prepare('SELECT * FROM workflow_runs WHERE runId = ? AND ownerGhii = ?').get(runId, ownerGhii) as Row | undefined;
    if (!r) return null;
    const row = toRun(r);
    return workflowId !== undefined && row.workflowId !== workflowId ? null : row;
  },

  async putWorkflowRun(this: Db, row: WorkflowRunRow, expectedVersion: number): Promise<boolean> {
    const p = runParams(row);
    if (expectedVersion === 0) {
      const res = this.db.prepare(
        `INSERT OR IGNORE INTO workflow_runs (runId, ownerGhii, workflowId, defVersion, organismId, ws, parentRunId, parentStep,
           mode, status, startedAt, endedAt, version, value, createdAt, updatedAt)
         VALUES (@runId, @ownerGhii, @workflowId, @defVersion, @organismId, @ws, @parentRunId, @parentStep,
           @mode, @status, @startedAt, @endedAt, @version, @value, @createdAt, @updatedAt)`,
      ).run(p);
      return res.changes === 1;
    }
    // The holder, the workflow and the creation time never change.
    const res = this.db.prepare(
      `UPDATE workflow_runs SET defVersion = @defVersion, organismId = @organismId, ws = @ws, parentRunId = @parentRunId,
         parentStep = @parentStep, mode = @mode, status = @status, startedAt = @startedAt, endedAt = @endedAt,
         version = @version, value = @value, updatedAt = @updatedAt
       WHERE runId = @runId AND ownerGhii = @ownerGhii AND version = @expectedVersion`,
    ).run({ ...p, expectedVersion });
    return res.changes === 1;
  },

  async getWorkflowRunHolder(this: Db, runId: string): Promise<string | null> {
    const r = this.db.prepare('SELECT ownerGhii FROM workflow_runs WHERE runId = ?').get(runId) as { ownerGhii?: string } | undefined;
    return r?.ownerGhii ?? null;
  },

  async listWorkflowRuns(this: Db, opts: WorkflowRunListOpts): Promise<WorkflowRunRow[]> {
    const params: unknown[] = [opts.ownerGhii];
    let where = 'ownerGhii = ?';
    if (opts.workflowId !== undefined) { where += ' AND workflowId = ?'; params.push(opts.workflowId); }
    where += checksWhere(opts.checks);
    const rows = this.db.prepare(
      `SELECT * FROM workflow_runs WHERE ${where} ORDER BY startedAt DESC, runId DESC LIMIT ? OFFSET ?`,
    ).all(...params, listLimit(opts.limit), listOffset(opts.offset)) as Row[];
    return rows.map(toRun);
  },

  async listActiveWorkflowRuns(this: Db, opts: { ownerGhii?: string; limit?: number } = {}): Promise<WorkflowRunRow[]> {
    const marks = ACTIVE.map(() => '?').join(', ');
    const rows = (opts.ownerGhii !== undefined
      ? this.db.prepare(`SELECT * FROM workflow_runs WHERE ownerGhii = ? AND status IN (${marks}) ORDER BY startedAt, runId LIMIT ?`)
        .all(opts.ownerGhii, ...ACTIVE, listLimit(opts.limit))
      : this.db.prepare(`SELECT * FROM workflow_runs WHERE status IN (${marks}) ORDER BY startedAt, runId LIMIT ?`)
        .all(...ACTIVE, listLimit(opts.limit))) as Row[];
    return rows.map(toRun);
  },

  async listWorkflowRunsByStatus(this: Db, status: string, opts: { endedBefore?: string; limit?: number } = {}): Promise<WorkflowRunRow[]> {
    const rows = (opts.endedBefore !== undefined
      ? this.db.prepare('SELECT * FROM workflow_runs WHERE status = ? AND endedAt <= ? ORDER BY endedAt, runId LIMIT ?').all(status, opts.endedBefore, listLimit(opts.limit))
      : this.db.prepare('SELECT * FROM workflow_runs WHERE status = ? ORDER BY endedAt, runId LIMIT ?').all(status, listLimit(opts.limit))) as Row[];
    return rows.map(toRun);
  },

  async listChildWorkflowRuns(this: Db, parentRunId: string, opts: { limit?: number; offset?: number } = {}): Promise<WorkflowRunRow[]> {
    const rows = this.db.prepare('SELECT * FROM workflow_runs WHERE parentRunId = ? ORDER BY startedAt, runId LIMIT ? OFFSET ?')
      .all(parentRunId, listLimit(opts.limit), listOffset(opts.offset)) as Row[];
    return rows.map(toRun);
  },

  async deleteWorkflowRun(this: Db, ownerGhii: string, runId: string): Promise<boolean> {
    const run = this.db.transaction(() => {
      const res = this.db.prepare('DELETE FROM workflow_runs WHERE runId = ? AND ownerGhii = ?').run(runId, ownerGhii);
      if (res.changes === 0) return false;
      this.db.prepare('DELETE FROM workflow_run_events WHERE ownerGhii = ? AND runId = ?').run(ownerGhii, runId);
      return true;
    });
    return run();
  },

  async deleteWorkflowRunsByOwner(this: Db, ownerGhii: string, writtenUpTo?: string): Promise<number> {
    const run = this.db.transaction(() => {
      // Every line of the holder's logs, a run row or not (each line names its holder). With a line, only
      // what was made or last saved up to it; the times are ISO strings, so a text comparison orders them.
      if (writtenUpTo) {
        this.db.prepare('DELETE FROM workflow_run_events WHERE ownerGhii = ? AND at <= ?').run(ownerGhii, writtenUpTo);
        return this.db.prepare('DELETE FROM workflow_runs WHERE ownerGhii = ? AND updatedAt <= ?').run(ownerGhii, writtenUpTo).changes;
      }
      this.db.prepare('DELETE FROM workflow_run_events WHERE ownerGhii = ?').run(ownerGhii);
      return this.db.prepare('DELETE FROM workflow_runs WHERE ownerGhii = ?').run(ownerGhii).changes;
    });
    return run();
  },

  async appendWorkflowRunEvent(this: Db, e: WorkflowRunEventRow): Promise<boolean> {
    const res = this.db.prepare(
      `INSERT OR IGNORE INTO workflow_run_events (ownerGhii, runId, seq, at, kind, stepId, round, actor, onBehalfOf, model, provider,
         provenanceId, outputHash, prevHash, hash, detail)
       VALUES (@ownerGhii, @runId, @seq, @at, @kind, @stepId, @round, @actor, @onBehalfOf, @model, @provider,
         @provenanceId, @outputHash, @prevHash, @hash, @detail)`,
    ).run({
      ownerGhii: e.ownerGhii, runId: e.runId, seq: e.seq, at: e.at, kind: e.kind, stepId: e.stepId, round: e.round, actor: e.actor,
      onBehalfOf: e.onBehalfOf, model: e.model, provider: e.provider, provenanceId: e.provenanceId,
      outputHash: e.outputHash, prevHash: e.prevHash, hash: e.hash, detail: e.detail === null ? null : JSON.stringify(e.detail),
    });
    return res.changes === 1;
  },

  async listWorkflowRunEvents(this: Db, ownerGhii: string, runId: string, opts: { limit?: number; offset?: number } = {}): Promise<WorkflowRunEventRow[]> {
    const rows = this.db.prepare('SELECT * FROM workflow_run_events WHERE ownerGhii = ? AND runId = ? ORDER BY seq LIMIT ? OFFSET ?')
      .all(ownerGhii, runId, listLimit(opts.limit), listOffset(opts.offset)) as Row[];
    return rows.map(toEvent);
  },

  async deleteWorkflowRunEvents(this: Db, ownerGhii: string, runId: string): Promise<number> {
    return this.db.prepare('DELETE FROM workflow_run_events WHERE ownerGhii = ? AND runId = ?').run(ownerGhii, runId).changes;
  },
};
