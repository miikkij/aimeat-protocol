/**
 * @file src/storage/providers/postgres-kysely/methods/workflow-runs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description WorkflowRunRepository on PostgreSQL (tables "WorkflowRun", "WorkflowRunEvent"; migration
 *   0152). Mirrors the SQLite methods of the same file name.
 *
 *   A run row is inserted with ON CONFLICT DO NOTHING (expectedVersion 0) or replaced by ONE UPDATE
 *   conditional on its version, so under READ COMMITTED a second writer re-reads the row the first one
 *   changed and its version test fails. A log line is inserted with ON CONFLICT DO NOTHING, so a taken
 *   ("runId", "seq") answers false and the line stays as it was; there is no UPDATE of a log line.
 *   JSON is TEXT, read and written whole, so both backends store the same bytes. Times are ISO strings
 *   and compare as TEXT; the run id that breaks a tie is ordered by bytes (COLLATE "C"), the order
 *   SQLite gives TEXT, so both twins list the same sequence.
 * @structure workflowRunMethods · toRun · toEvent · runColumns · listLimit · ACTIVE
 * @usage Object.assign(PostgresKyselyStorage.prototype, workflowRunMethods) in ../index.ts
 * @version-history
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   v1.2.0 — 2026-12-21 — deleteWorkflowRunsByOwner takes writtenUpTo (the erasure's sweep after the commit).
 *   v1.1.0 — 2026-12-08 — Run log lines are their holder's: every append, read and delete names ownerGhii
 *     (migration 0155; security review of L2, F1). getWorkflowRunHolder and listWorkflowRunsByStatus.
 *   v1.0.1 — 2026-12-08 — listChildWorkflowRuns takes a limit and an offset (check:unbounded-lists).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1).
 */
import { jsonText } from '../json-text.js';
import { sql, type Kysely } from 'kysely';
import { logger } from '../../../../utils/logger.js';
import type { DB } from '../db-types.js';
import type { WorkflowRunRow, WorkflowRunEventRow, WorkflowRunListOpts } from '../../../types/workflow-runs.js';

/**
 * Only `db` and `transaction` are used here, so the `this` type names those rather than the whole
 * storage class. Importing PostgresKyselyStorage from ../index.js would be an import cycle, because
 * index.ts binds this module onto the prototype.
 */
type Db = { db: Kysely<DB>; transaction<T>(fn: () => Promise<T>): Promise<T> };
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

/** The columns a write sets, without the run id, the holder, the workflow and the creation time. */
function runColumns(w: WorkflowRunRow) {
  return {
    defVersion: w.defVersion, organismId: w.organismId, ws: w.ws, parentRunId: w.parentRunId, parentStep: w.parentStep,
    mode: w.mode, status: w.status, startedAt: w.startedAt, endedAt: w.endedAt, version: w.version,
    value: jsonText(w.value ?? {}), updatedAt: w.updatedAt,
  };
}

const listLimit = (n: number | undefined): number => Math.min(Math.max(Math.trunc(n ?? 500), 1), 5000);
const listOffset = (n: number | undefined): number => Math.max(Math.trunc(n ?? 0), 0);

export const workflowRunMethods = {
  async getWorkflowRun(this: Db, ownerGhii: string, runId: string, workflowId?: string): Promise<WorkflowRunRow | null> {
    const r = await this.db.selectFrom('WorkflowRun').selectAll()
      .where('runId', '=', runId).where('ownerGhii', '=', ownerGhii).executeTakeFirst();
    if (!r) return null;
    const row = toRun(r as unknown as Row);
    return workflowId !== undefined && row.workflowId !== workflowId ? null : row;
  },

  async putWorkflowRun(this: Db, row: WorkflowRunRow, expectedVersion: number): Promise<boolean> {
    if (expectedVersion === 0) {
      const res = await this.db.insertInto('WorkflowRun')
        .values({ runId: row.runId, ownerGhii: row.ownerGhii, workflowId: row.workflowId, ...runColumns(row), createdAt: row.createdAt })
        .onConflict(oc => oc.column('runId').doNothing())
        .executeTakeFirst();
      return Number(res.numInsertedOrUpdatedRows ?? 0) === 1;
    }
    const res = await this.db.updateTable('WorkflowRun').set(runColumns(row))
      .where('runId', '=', row.runId).where('ownerGhii', '=', row.ownerGhii).where('version', '=', expectedVersion)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  },

  async getWorkflowRunHolder(this: Db, runId: string): Promise<string | null> {
    const r = await this.db.selectFrom('WorkflowRun').select('ownerGhii').where('runId', '=', runId).executeTakeFirst();
    return r ? r.ownerGhii : null;
  },

  async listWorkflowRuns(this: Db, opts: WorkflowRunListOpts): Promise<WorkflowRunRow[]> {
    let q = this.db.selectFrom('WorkflowRun').selectAll().where('ownerGhii', '=', opts.ownerGhii);
    if (opts.workflowId !== undefined) q = q.where('workflowId', '=', opts.workflowId);
    if (opts.checks !== 'include') q = q.where('mode', opts.checks === 'only' ? '=' : '<>', 'signals-only');
    const rows = await q.orderBy('startedAt', 'desc').orderBy(sql`"runId" COLLATE "C"`, 'desc')
      .limit(listLimit(opts.limit)).offset(listOffset(opts.offset)).execute();
    return rows.map(r => toRun(r as unknown as Row));
  },

  async listActiveWorkflowRuns(this: Db, opts: { ownerGhii?: string; limit?: number } = {}): Promise<WorkflowRunRow[]> {
    let q = this.db.selectFrom('WorkflowRun').selectAll().where('status', 'in', ACTIVE);
    if (opts.ownerGhii !== undefined) q = q.where('ownerGhii', '=', opts.ownerGhii);
    const rows = await q.orderBy('startedAt').orderBy(sql`"runId" COLLATE "C"`).limit(listLimit(opts.limit)).execute();
    return rows.map(r => toRun(r as unknown as Row));
  },

  async listWorkflowRunsByStatus(this: Db, status: string, opts: { endedBefore?: string; limit?: number } = {}): Promise<WorkflowRunRow[]> {
    let q = this.db.selectFrom('WorkflowRun').selectAll().where('status', '=', status);
    if (opts.endedBefore !== undefined) q = q.where('endedAt', '<=', opts.endedBefore);
    const rows = await q.orderBy('endedAt').orderBy(sql`"runId" COLLATE "C"`).limit(listLimit(opts.limit)).execute();
    return rows.map(r => toRun(r as unknown as Row));
  },

  async listChildWorkflowRuns(this: Db, parentRunId: string, opts: { limit?: number; offset?: number } = {}): Promise<WorkflowRunRow[]> {
    const rows = await this.db.selectFrom('WorkflowRun').selectAll().where('parentRunId', '=', parentRunId)
      .orderBy('startedAt').orderBy(sql`"runId" COLLATE "C"`).limit(listLimit(opts.limit)).offset(listOffset(opts.offset)).execute();
    return rows.map(r => toRun(r as unknown as Row));
  },

  async deleteWorkflowRun(this: Db, ownerGhii: string, runId: string): Promise<boolean> {
    return this.transaction(async () => {
      const res = await this.db.deleteFrom('WorkflowRun').where('runId', '=', runId).where('ownerGhii', '=', ownerGhii).executeTakeFirst();
      if (Number(res.numDeletedRows) === 0) return false;
      await this.db.deleteFrom('WorkflowRunEvent').where('ownerGhii', '=', ownerGhii).where('runId', '=', runId).execute();
      return true;
    });
  },

  async deleteWorkflowRunsByOwner(this: Db, ownerGhii: string, writtenUpTo?: string): Promise<number> {
    return this.transaction(async () => {
      // Every line of the holder's logs, a run row or not (migration 0155 binds each line to its holder).
      // With a line, only what was made or last saved up to it; the times are ISO text, ordered as text.
      let events = this.db.deleteFrom('WorkflowRunEvent').where('ownerGhii', '=', ownerGhii);
      if (writtenUpTo) events = events.where('at', '<=', writtenUpTo);
      await events.execute();
      let runs = this.db.deleteFrom('WorkflowRun').where('ownerGhii', '=', ownerGhii);
      if (writtenUpTo) runs = runs.where('updatedAt', '<=', writtenUpTo);
      const res = await runs.executeTakeFirst();
      return Number(res.numDeletedRows);
    });
  },

  async appendWorkflowRunEvent(this: Db, e: WorkflowRunEventRow): Promise<boolean> {
    const res = await this.db.insertInto('WorkflowRunEvent').values({
      ownerGhii: e.ownerGhii, runId: e.runId, seq: e.seq, at: e.at, kind: e.kind, stepId: e.stepId, round: e.round, actor: e.actor,
      onBehalfOf: e.onBehalfOf, model: e.model, provider: e.provider, provenanceId: e.provenanceId,
      outputHash: e.outputHash, prevHash: e.prevHash, hash: e.hash, detail: e.detail === null ? null : jsonText(e.detail),
    }).onConflict(oc => oc.columns(['ownerGhii', 'runId', 'seq']).doNothing()).executeTakeFirst();
    return Number(res.numInsertedOrUpdatedRows ?? 0) === 1;
  },

  async listWorkflowRunEvents(this: Db, ownerGhii: string, runId: string, opts: { limit?: number; offset?: number } = {}): Promise<WorkflowRunEventRow[]> {
    const rows = await this.db.selectFrom('WorkflowRunEvent').selectAll().where('ownerGhii', '=', ownerGhii).where('runId', '=', runId)
      .orderBy('seq').limit(listLimit(opts.limit)).offset(listOffset(opts.offset)).execute();
    return rows.map(r => toEvent(r as unknown as Row));
  },

  async deleteWorkflowRunEvents(this: Db, ownerGhii: string, runId: string): Promise<number> {
    const res = await this.db.deleteFrom('WorkflowRunEvent').where('ownerGhii', '=', ownerGhii).where('runId', '=', runId).executeTakeFirst();
    return Number(res.numDeletedRows);
  },
};
