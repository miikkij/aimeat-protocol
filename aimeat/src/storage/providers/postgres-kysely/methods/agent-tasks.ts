/**
 * @file src/storage/providers/postgres-kysely/methods/agent-tasks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent-task domain for the Postgres+Kysely backend (AgentTask / AgentTaskEvent). Backs the
 *   Agent Dashboard: task CRUD, the append-only event log, the per-agent / per-owner status rollups, and
 *   stall detection. Translated 1:1 from the Prisma (mongodb) implementation — the JSON columns
 *   (scope/rules/verification/resources/todos/telemetry/rating/automation, event details) round-trip via
 *   jsonb, and the count/aggregation semantics match: countTasksByAgent groups by status, countTasksByOwner
 *   groups by agent then folds status/doneToday/lastTaskUpdateAt/lastFailedAt, findStalledTasks compares
 *   lastEventAt to a now-threshold. Delete cascades the event log and refuses an 'active' task.
 * @version-history
 *   2026-12-30 — getAgentTasksByIds: many tasks in one query (security review portion 98, V3-3).
 *   2026-12-25 — updateAgentTask writes only the fields it is given: it wrote every column from its
 *     read, so a start or a completion made in between was undone (security review portion 61a,
 *     F-a68f42a8de).
 *   2026-12-25 — every write gives the task a later updatedAt than the stored one (laterVersion): two
 *     writes in one millisecond had one version, and a writer on a version missed the first of them.
 *   2026-12-16 — updateAgentTaskIf: the named fields written only while the task is in a status its
 *     writer read, and at a version when given, in one statement (security review portion 19, C3).
 *     countTaskEventsByAgent: the events of an agent's tasks in one counted query (F-32f1824195).
 *   2026-12-16 — listAgentTasks takes excludeStatus (security review portion 19, F-b7956142c5).
 *   2026-12-13 — completeAgentTaskIfQueued: done in one statement only while the task is queued.
 *   2026-12-12 — endAgentTaskUnlessEnded: a status set in one statement only while the task has not ended.
 *   2026-10-31 — countTasksByOwner also returns done24h and done30d, done tasks of the last 24 hours
 *     and 30 days, rolling.
 *   2026-10-23 — findLiveTaskByDedupeKey reads with LIMIT 1 (check:unbounded-lists).
 *   2026-10-02 — startPolicy on insert, update and read (migration 0092).
 *   2026-10-01 — countTasksByOwner also returns doneWeek, done tasks of the last 7 days.
 *   2026-08-15 — createdBy on insert and read (migration 0037).
 *   v1.0.0 — 2026-07-15 — Phase 5: agent-task domain on Postgres+Kysely.
 */
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import type { AgentTaskRecord, AgentTaskEventRecord } from '../../../interface.js';
import { LIVE_TASK_STATUSES } from '../../../interface.js';
import type { AgentTask, AgentTaskEvent } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import type { OwnerTaskCounts } from '../../../repositories/agent-task.repository.js';
import { jsonb } from '../helpers.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();
const isoOpt = (t: Date | string | null | undefined): string | null => (t == null ? null : (t instanceof Date ? t : new Date(t)).toISOString());

/**
 * The `updatedAt` a write stores: the time given, or one millisecond after the stored time when the
 * given one is not later. updateAgentTaskIf conditions on it as the task's version.
 */
const laterVersion = (at: string | Date) => sql<Date>`greatest(${new Date(at)}, "AgentTask"."updatedAt" + interval '1 millisecond')`;

/** The writable columns of a task row, as the table takes them: the JSON fields as jsonb, an absent field null. */
function taskColumnValues(t: AgentTaskRecord): Record<string, unknown> {
  return {
    title: t.title,
    description: t.description,
    scope: jsonb(t.scope),
    rules: jsonb(t.rules),
    verification: jsonb(t.verification),
    resources: jsonb(t.resources ?? null),
    todos: jsonb(t.todos),
    status: t.status,
    startPolicy: t.startPolicy ?? null,
    parentTaskId: t.parentTaskId ?? null,
    workTrackingCode: t.workTrackingCode ?? null,
    telemetry: jsonb(t.telemetry ?? null),
    lastEventAt: t.lastEventAt ? new Date(t.lastEventAt) : null,
    updatedAt: new Date(t.updatedAt),
    completedAt: t.completedAt ? new Date(t.completedAt) : null,
    deliverableKey: t.deliverableKey ?? null,
    rating: jsonb(t.rating ?? null),
    triage: t.triage ?? null,
    automation: jsonb(t.automation ?? null),
  };
}

function toTask(r: Selectable<AgentTask>): AgentTaskRecord {
  const rec: AgentTaskRecord = {
    id: r.id,
    agentGaii: r.agentGaii,
    ownerGaii: r.ownerGaii,
    createdBy: r.createdBy ?? null,
    title: r.title,
    description: r.description,
    scope: r.scope as unknown as AgentTaskRecord['scope'],
    rules: r.rules as string[],
    verification: r.verification as AgentTaskRecord['verification'],
    todos: r.todos as unknown as AgentTaskRecord['todos'],
    status: r.status as AgentTaskRecord['status'],
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
  if (r.dedupeKey != null) rec.dedupeKey = r.dedupeKey;
  if (r.startPolicy === 'automatic' || r.startPolicy === 'confirm') rec.startPolicy = r.startPolicy;
  if (r.resources != null) rec.resources = r.resources as AgentTaskRecord['resources'];
  if (r.parentTaskId != null) rec.parentTaskId = r.parentTaskId;
  if (r.workTrackingCode != null) rec.workTrackingCode = r.workTrackingCode;
  if (r.telemetry != null) rec.telemetry = r.telemetry as AgentTaskRecord['telemetry'];
  if (r.lastEventAt != null) rec.lastEventAt = iso(r.lastEventAt);
  if (r.completedAt != null) rec.completedAt = iso(r.completedAt);
  if (r.deliverableKey != null) rec.deliverableKey = r.deliverableKey;
  if (r.rating != null) rec.rating = r.rating as unknown as AgentTaskRecord['rating'];
  if (r.triage != null) rec.triage = r.triage as AgentTaskRecord['triage'];
  if (r.automation != null) rec.automation = r.automation as AgentTaskRecord['automation'];
  return rec;
}

function toEvent(r: Selectable<AgentTaskEvent>): AgentTaskEventRecord {
  const rec: AgentTaskEventRecord = {
    id: r.id,
    taskId: r.taskId,
    type: r.type as AgentTaskEventRecord['type'],
    message: r.message,
    timestamp: iso(r.timestamp),
  };
  if (r.details != null) rec.details = r.details as Record<string, unknown>;
  return rec;
}

export const agentTaskMethods = {
  async createAgentTask(this: PostgresKyselyStorage, record: AgentTaskRecord): Promise<AgentTaskRecord> {
    await this.db.insertInto('AgentTask').values({
      id: record.id,
      agentGaii: record.agentGaii,
      ownerGaii: record.ownerGaii,
      createdBy: record.createdBy ?? null,
      title: record.title,
      description: record.description,
      scope: jsonb(record.scope),
      rules: jsonb(record.rules),
      verification: jsonb(record.verification),
      resources: jsonb(record.resources ?? null),
      todos: jsonb(record.todos),
      status: record.status,
      dedupeKey: record.dedupeKey ?? null,
      startPolicy: record.startPolicy ?? null,
      parentTaskId: record.parentTaskId ?? null,
      workTrackingCode: record.workTrackingCode ?? null,
      telemetry: jsonb(record.telemetry ?? null),
      lastEventAt: record.lastEventAt ? new Date(record.lastEventAt) : null,
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
      completedAt: record.completedAt ? new Date(record.completedAt) : null,
      deliverableKey: record.deliverableKey ?? null,
      rating: jsonb(record.rating ?? null),
      triage: record.triage ?? null,
      automation: jsonb(record.automation ?? null),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return record;
  },

  async getAgentTask(this: PostgresKyselyStorage, id: string): Promise<AgentTaskRecord | null> {
    const r = await this.db.selectFrom('AgentTask').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toTask(r) : null;
  },

  async getAgentTasksByIds(this: PostgresKyselyStorage, ids: string[]): Promise<AgentTaskRecord[]> {
    if (ids.length === 0) return [];
    // One array parameter: a list of parameters has a limit in the protocol.
    const rows = await this.db.selectFrom('AgentTask').selectAll().where(sql<boolean>`"id" = ANY(${ids}::text[])`).execute();
    return rows.map(toTask);
  },

  async findLiveTaskByDedupeKey(this: PostgresKyselyStorage, agentGaii: string, dedupeKey: string): Promise<AgentTaskRecord | null> {
    const r = await this.db.selectFrom('AgentTask').selectAll()
      .where('agentGaii', '=', agentGaii)
      .where('dedupeKey', '=', dedupeKey)
      .where('status', 'in', [...LIVE_TASK_STATUSES])
      .orderBy('createdAt', 'desc')
      .limit(1)
      .executeTakeFirst();
    return r ? toTask(r) : null;
  },

  async listAgentTasks(this: PostgresKyselyStorage, agentGaii: string, opts?: { status?: string; excludeStatus?: string; page?: number; perPage?: number }): Promise<{ tasks: AgentTaskRecord[]; total: number }> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 20;
    let base = this.db.selectFrom('AgentTask').where('agentGaii', '=', agentGaii);
    if (opts?.status) base = base.where('status', '=', opts.status);
    if (opts?.excludeStatus) base = base.where('status', '!=', opts.excludeStatus);
    const rows = await base.selectAll().orderBy('updatedAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    const totalRow = await base.select(this.db.fn.countAll<number>().as('n')).executeTakeFirst();
    return { tasks: rows.map(toTask), total: Number(totalRow?.n ?? 0) };
  },

  async listAgentTasksByOwner(this: PostgresKyselyStorage, ownerGaii: string, opts?: { status?: string; agentGaii?: string; page?: number; perPage?: number }): Promise<{ tasks: AgentTaskRecord[]; total: number }> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 20;
    let base = this.db.selectFrom('AgentTask').where('ownerGaii', '=', ownerGaii);
    if (opts?.agentGaii) base = base.where('agentGaii', '=', opts.agentGaii);
    if (opts?.status) base = base.where('status', '=', opts.status);
    const rows = await base.selectAll().orderBy('updatedAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    const totalRow = await base.select(this.db.fn.countAll<number>().as('n')).executeTakeFirst();
    return { tasks: rows.map(toTask), total: Number(totalRow?.n ?? 0) };
  },

  async updateAgentTask(this: PostgresKyselyStorage, id: string, updates: Partial<AgentTaskRecord>): Promise<AgentTaskRecord | null> {
    const existing = await this.getAgentTask(id);
    if (!existing) return null;
    // Only the named fields are written (identity and createdAt never are): a move another writer
    // made between this read and the write (a start, a completion) is kept (F-a68f42a8de).
    const all = taskColumnValues({ ...existing, ...updates });
    const set = Object.fromEntries(Object.entries(all).filter(([c]) => c in updates && c !== 'updatedAt'));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = await this.db.updateTable('AgentTask').set({ ...set, updatedAt: laterVersion(updates.updatedAt ?? existing.updatedAt) } as any).where('id', '=', id).returningAll().execute();
    return rows[0] ? toTask(rows[0]) : null;
  },

  async updateAgentTaskIf(
    this: PostgresKyselyStorage, id: string, when: { status: readonly string[]; updatedAt?: string }, updates: Partial<AgentTaskRecord>,
  ): Promise<AgentTaskRecord | null> {
    // One statement, conditioned on the status (and the version) the writer read; only the named
    // fields are written, so a field another writer set meanwhile is kept, and updatedAt moves on.
    if (when.status.length === 0) return null;
    const existing = await this.getAgentTask(id);
    if (!existing) return null;
    const all = taskColumnValues({ ...existing, ...updates });
    const set = Object.fromEntries(Object.entries(all).filter(([c]) => c in updates));
    if (Object.keys(set).length === 0) return null;
    let q = this.db.updateTable('AgentTask')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .set({ ...set, updatedAt: laterVersion(updates.updatedAt ?? existing.updatedAt) } as any)
      .where('id', '=', id)
      .where('status', 'in', [...when.status]);
    if (when.updatedAt !== undefined) q = q.where('updatedAt', '=', new Date(when.updatedAt));
    const rows = await q.returningAll().execute();
    return rows[0] ? toTask(rows[0]) : null;
  },

  async endAgentTaskUnlessEnded(this: PostgresKyselyStorage, id: string, status: 'failed' | 'declined', updatedAt: string): Promise<boolean> {
    // One statement, conditioned on the stored status: an agent that completes the task at the same
    // moment keeps its result (the read-then-write of updateAgentTask would overwrite it).
    const r = await this.db.updateTable('AgentTask')
      .set({ status, updatedAt: laterVersion(updatedAt) })
      .where('id', '=', id)
      .where('status', 'not in', ['done', 'failed', 'declined'])
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async completeAgentTaskIfQueued(this: PostgresKyselyStorage, id: string, at: string): Promise<boolean> {
    // One statement, conditioned on the stored status: a Start that lands at the same moment keeps
    // the task for its runtime.
    const when = new Date(at);
    const r = await this.db.updateTable('AgentTask')
      .set({ status: 'done', completedAt: when, lastEventAt: when, updatedAt: laterVersion(when) })
      .where('id', '=', id)
      .where('status', '=', 'queued')
      .executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async deleteAgentTask(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    // Any non-active task is deletable; an active (running) task must be cancelled/paused first so we
    // never orphan a live runner. The status guard is also a race safety-net for the route-level check.
    const r = await this.db.deleteFrom('AgentTask').where('id', '=', id).where('status', '!=', 'active').executeTakeFirst();
    if (Number(r.numDeletedRows ?? 0) > 0) {
      await this.db.deleteFrom('AgentTaskEvent').where('taskId', '=', id).execute();
      return true;
    }
    return false;
  },

  async appendTaskEvent(this: PostgresKyselyStorage, event: AgentTaskEventRecord): Promise<AgentTaskEventRecord> {
    // id is DB-generated (matches the Prisma backend, which ignores event.id and returns the created row).
    const [row] = await this.db.insertInto('AgentTaskEvent').values({
      taskId: event.taskId,
      type: event.type,
      message: event.message,
      details: jsonb(event.details ?? null),
      timestamp: new Date(event.timestamp),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).returningAll().execute();
    return toEvent(row);
  },

  async listTaskEvents(this: PostgresKyselyStorage, taskId: string, opts?: { page?: number; perPage?: number }): Promise<{ events: AgentTaskEventRecord[]; total: number }> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 20;
    const rows = await this.db.selectFrom('AgentTaskEvent').selectAll().where('taskId', '=', taskId)
      .orderBy('timestamp', 'asc').limit(perPage).offset((page - 1) * perPage).execute();
    const totalRow = await this.db.selectFrom('AgentTaskEvent').select(this.db.fn.countAll<number>().as('n')).where('taskId', '=', taskId).executeTakeFirst();
    return { events: rows.map(toEvent), total: Number(totalRow?.n ?? 0) };
  },

  async countTaskEventsByAgent(this: PostgresKyselyStorage, agentGaii: string): Promise<number> {
    const row = await this.db.selectFrom('AgentTaskEvent as e')
      .innerJoin('AgentTask as t', 't.id', 'e.taskId')
      .select(this.db.fn.countAll<number>().as('n'))
      .where('t.agentGaii', '=', agentGaii)
      .executeTakeFirst();
    return Number(row?.n ?? 0);
  },

  async countTasksByAgent(this: PostgresKyselyStorage, agentGaii: string): Promise<{ queued: number; active: number; done: number; failed: number }> {
    const rows = await this.db.selectFrom('AgentTask')
      .select(['status', sql<string>`count(*)`.as('n')])
      .where('agentGaii', '=', agentGaii).groupBy('status').execute();
    const counts = { queued: 0, active: 0, done: 0, failed: 0 };
    for (const row of rows) {
      if (row.status in counts) counts[row.status as keyof typeof counts] = Number(row.n);
    }
    return counts;
  },

  async countTasksByOwner(this: PostgresKyselyStorage, ownerGaii: string): Promise<Record<string, OwnerTaskCounts>> {
    // One grouped pass per agent: status buckets via CASE sums, doneToday = done tasks completed on the
    // current UTC day, done24h / done30d = completed in the last 24 hours / 30 days (rolling),
    // lastTaskUpdateAt = MAX(updatedAt), lastFailedAt = MAX(updatedAt) of failed tasks.
    const dayStart = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z');
    const weekStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const last30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const rows = await this.db.selectFrom('AgentTask')
      .select([
        'agentGaii',
        sql<string>`sum(case when status = 'queued' then 1 else 0 end)`.as('queued'),
        sql<string>`sum(case when status = 'active' then 1 else 0 end)`.as('active'),
        sql<string>`sum(case when status = 'done' then 1 else 0 end)`.as('done'),
        sql<string>`sum(case when status = 'failed' then 1 else 0 end)`.as('failed'),
        sql<string>`sum(case when status = 'done' and "completedAt" >= ${dayStart} then 1 else 0 end)`.as('doneToday'),
        sql<string>`sum(case when status = 'done' and "completedAt" >= ${weekStart} then 1 else 0 end)`.as('doneWeek'),
        sql<string>`sum(case when status = 'done' and "completedAt" >= ${last24h} then 1 else 0 end)`.as('done24h'),
        sql<string>`sum(case when status = 'done' and "completedAt" >= ${last30d} then 1 else 0 end)`.as('done30d'),
        sql<Date | null>`max("updatedAt")`.as('lastTaskUpdateAt'),
        sql<Date | null>`max(case when status = 'failed' then "updatedAt" end)`.as('lastFailedAt'),
      ])
      .where('ownerGaii', '=', ownerGaii).groupBy('agentGaii').execute();
    const out: Record<string, OwnerTaskCounts> = {};
    for (const r of rows) {
      out[r.agentGaii] = {
        queued: Number(r.queued ?? 0),
        active: Number(r.active ?? 0),
        done: Number(r.done ?? 0),
        failed: Number(r.failed ?? 0),
        doneToday: Number(r.doneToday ?? 0),
        doneWeek: Number(r.doneWeek ?? 0),
        done24h: Number(r.done24h ?? 0),
        done30d: Number(r.done30d ?? 0),
        lastTaskUpdateAt: isoOpt(r.lastTaskUpdateAt),
        lastFailedAt: isoOpt(r.lastFailedAt),
      };
    }
    return out;
  },

  async findStalledTasks(this: PostgresKyselyStorage, thresholdMinutes: number): Promise<AgentTaskRecord[]> {
    const threshold = new Date(Date.now() - thresholdMinutes * 60 * 1000);
    const rows = await this.db.selectFrom('AgentTask').selectAll()
      .where('status', '=', 'active')
      .where('lastEventAt', 'is not', null)
      .where('lastEventAt', '<', threshold)
      .execute();
    return rows.map(toTask);
  },
};
