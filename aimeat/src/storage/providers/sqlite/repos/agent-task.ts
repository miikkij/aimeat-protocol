/**
 * @file agent-task.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite implementation for agent task CRUD, events, and stall detection
 * @version-history
 *   2026-12-30 — getAgentTasksByIds: many tasks in one query (security review portion 98, V3-3).
 *   2026-12-25 — updateAgentTask writes only the fields it is given, as updateAgentTaskIf does
 *     (security review portion 61a, F-a68f42a8de).
 *   2026-12-25 — every write gives the task a later updatedAt than the stored one (LATER_VERSION): two
 *     writes in one millisecond had one version, and a writer on a version missed the first of them.
 *   2026-12-16 — updateAgentTaskIf: the named fields written only while the task is in a status its
 *     writer read, and at a version when given, in one statement (security review portion 19, C3).
 *     countTaskEventsByAgent: the events of an agent's tasks in one counted query (F-32f1824195).
 *   2026-12-16 — listAgentTasks takes excludeStatus (security review portion 19, F-b7956142c5).
 *   2026-12-13 — completeAgentTaskIfQueued: done in one statement only while the task is queued.
 *   2026-12-12 — endAgentTaskUnlessEnded: a status set in one statement only while the task has not ended.
 *   2026-10-31 — countTasksByOwner also returns done24h and done30d, done tasks of the last 24 hours
 *     and 30 days, rolling.
 *   2026-10-01 — countTasksByOwner also returns doneWeek, done tasks of the last 7 days.
 *   2026-10-02 — startPolicy on insert, update and read (migration 0092).
 *   2026-08-15 — createdBy on insert and read (migration 0037).
 *   v1.3.0 -- 2026-07-31 -- Persist dedupeKey + findLiveTaskByDedupeKey (one live commission per agent+fingerprint)
 *   v1.2.0 -- 2026-06-15 -- Persist the `automation` field (ecosystem-app recipe provenance/routing, B5/B6)
 *   v1.1.0 -- 2026-06-05 -- deleteAgentTask now removes any non-active task (was draft/queued only)
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 */

import type Database from 'better-sqlite3';
import type { AgentTaskRecord, AgentTaskEventRecord } from '../../../interface.js';
import { LIVE_TASK_STATUSES } from '../../../interface.js';
import type { OwnerTaskCounts } from '../../../repositories/agent-task.repository.js';

// ── Helpers ──

/**
 * The `updatedAt` a write stores, one parameter: the time given, or one millisecond after the stored
 * time when the given one is not later. updateAgentTaskIf conditions on it as the task's version.
 */
const LATER_VERSION = `updatedAt = MAX(?, COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', updatedAt, '+0.001 seconds'), ''))`;

function deserializeTask(row: Record<string, unknown>): AgentTaskRecord {
  const record: AgentTaskRecord = {
    id: row.id as string,
    agentGaii: row.agentGaii as string,
    ownerGaii: row.ownerGaii as string,
    createdBy: (row.createdBy as string) ?? null,
    title: row.title as string,
    description: row.description as string,
    scope: JSON.parse(row.scope as string),
    rules: JSON.parse(row.rules as string),
    verification: JSON.parse(row.verification as string),
    todos: JSON.parse(row.todos as string),
    status: row.status as AgentTaskRecord['status'],
    createdAt: row.createdAt as string,
    updatedAt: row.updatedAt as string,
  };
  if (row.dedupeKey) record.dedupeKey = row.dedupeKey as string;
  if (row.startPolicy === 'automatic' || row.startPolicy === 'confirm') record.startPolicy = row.startPolicy;
  if (row.resources) record.resources = JSON.parse(row.resources as string);
  if (row.parentTaskId) record.parentTaskId = row.parentTaskId as string;
  if (row.workTrackingCode) record.workTrackingCode = row.workTrackingCode as string;
  if (row.telemetry) record.telemetry = JSON.parse(row.telemetry as string);
  if (row.lastEventAt) record.lastEventAt = row.lastEventAt as string;
  if (row.completedAt) record.completedAt = row.completedAt as string;
  if (row.deliverableKey) record.deliverableKey = row.deliverableKey as string;
  if (row.rating) record.rating = JSON.parse(row.rating as string);
  if (row.triage) record.triage = row.triage as AgentTaskRecord['triage'];
  if (row.automation) record.automation = JSON.parse(row.automation as string);
  return record;
}

function deserializeEvent(row: Record<string, unknown>): AgentTaskEventRecord {
  const record: AgentTaskEventRecord = {
    id: row.id as string,
    taskId: row.taskId as string,
    type: row.type as AgentTaskEventRecord['type'],
    message: row.message as string,
    timestamp: row.timestamp as string,
  };
  if (row.details) record.details = JSON.parse(row.details as string);
  return record;
}

// ── Agent Tasks ──

export function createAgentTask(db: Database.Database, record: AgentTaskRecord): AgentTaskRecord {
  db.prepare(
    `INSERT INTO agent_tasks
     (id, agentGaii, ownerGaii, title, description, scope, rules, verification,
      resources, todos, status, dedupeKey, parentTaskId, workTrackingCode, telemetry,
      lastEventAt, createdAt, updatedAt, completedAt, deliverableKey, rating, triage, automation, createdBy, startPolicy)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    record.id,
    record.agentGaii,
    record.ownerGaii,
    record.title,
    record.description,
    JSON.stringify(record.scope),
    JSON.stringify(record.rules),
    JSON.stringify(record.verification),
    record.resources ? JSON.stringify(record.resources) : null,
    JSON.stringify(record.todos),
    record.status,
    record.dedupeKey ?? null,
    record.parentTaskId ?? null,
    record.workTrackingCode ?? null,
    record.telemetry ? JSON.stringify(record.telemetry) : null,
    record.lastEventAt ?? null,
    record.createdAt,
    record.updatedAt,
    record.completedAt ?? null,
    record.deliverableKey ?? null,
    record.rating ? JSON.stringify(record.rating) : null,
    record.triage ?? null,
    record.automation ? JSON.stringify(record.automation) : null,
    record.createdBy ?? null,
    record.startPolicy ?? null,
  );
  return record;
}

export function getAgentTask(db: Database.Database, id: string): AgentTaskRecord | null {
  const row = db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? deserializeTask(row) : null;
}

/** The tasks of these ids, in one query. The ids go in as one JSON parameter, so their number has no SQL limit. */
export function getAgentTasksByIds(db: Database.Database, ids: string[]): AgentTaskRecord[] {
  if (ids.length === 0) return [];
  const rows = db.prepare('SELECT * FROM agent_tasks WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(ids)) as Record<string, unknown>[];
  return rows.map(deserializeTask);
}

/** The open commission carrying this fingerprint, if the owner already has one running. */
export function findLiveTaskByDedupeKey(
  db: Database.Database, agentGaii: string, dedupeKey: string,
): AgentTaskRecord | null {
  const placeholders = LIVE_TASK_STATUSES.map(() => '?').join(',');
  const row = db.prepare(
    `SELECT * FROM agent_tasks WHERE agentGaii = ? AND dedupeKey = ? AND status IN (${placeholders})
     ORDER BY createdAt DESC LIMIT 1`,
  ).get(agentGaii, dedupeKey, ...LIVE_TASK_STATUSES) as Record<string, unknown> | undefined;
  return row ? deserializeTask(row) : null;
}

export function listAgentTasks(
  db: Database.Database,
  agentGaii: string,
  opts?: { status?: string; excludeStatus?: string; page?: number; perPage?: number },
): { tasks: AgentTaskRecord[]; total: number } {
  const page = opts?.page ?? 1;
  const perPage = opts?.perPage ?? 20;
  const offset = (page - 1) * perPage;

  let whereSql = 'WHERE agentGaii = ?';
  const params: unknown[] = [agentGaii];

  if (opts?.status) {
    whereSql += ' AND status = ?';
    params.push(opts.status);
  }
  if (opts?.excludeStatus) {
    whereSql += ' AND status != ?';
    params.push(opts.excludeStatus);
  }

  const total = (db.prepare(`SELECT COUNT(*) as cnt FROM agent_tasks ${whereSql}`).get(...params) as { cnt: number }).cnt;

  const rows = db.prepare(
    `SELECT * FROM agent_tasks ${whereSql} ORDER BY updatedAt DESC LIMIT ? OFFSET ?`
  ).all(...params, perPage, offset) as Record<string, unknown>[];

  return { tasks: rows.map(deserializeTask), total };
}

export function listAgentTasksByOwner(
  db: Database.Database,
  ownerGaii: string,
  opts?: { status?: string; agentGaii?: string; page?: number; perPage?: number },
): { tasks: AgentTaskRecord[]; total: number } {
  const page = opts?.page ?? 1;
  const perPage = opts?.perPage ?? 20;
  const offset = (page - 1) * perPage;

  let whereSql = 'WHERE ownerGaii = ?';
  const params: unknown[] = [ownerGaii];

  if (opts?.agentGaii) {
    whereSql += ' AND agentGaii = ?';
    params.push(opts.agentGaii);
  }
  if (opts?.status) {
    whereSql += ' AND status = ?';
    params.push(opts.status);
  }

  const total = (db.prepare(`SELECT COUNT(*) as cnt FROM agent_tasks ${whereSql}`).get(...params) as { cnt: number }).cnt;

  const rows = db.prepare(
    `SELECT * FROM agent_tasks ${whereSql} ORDER BY updatedAt DESC LIMIT ? OFFSET ?`
  ).all(...params, perPage, offset) as Record<string, unknown>[];

  return { tasks: rows.map(deserializeTask), total };
}

export function updateAgentTask(
  db: Database.Database,
  id: string,
  updates: Partial<AgentTaskRecord>,
): AgentTaskRecord | null {
  const existing = getAgentTask(db, id);
  if (!existing) return null;

  // Only the named fields are written (identity and createdAt never are), as on PostgreSQL, where a
  // move another writer made between the read and the write must stay (F-a68f42a8de).
  const { updatedAt, ...all } = taskColumnValues({ ...existing, ...updates });
  const cols = Object.keys(all).filter(c => c in updates);
  db.prepare(
    `UPDATE agent_tasks SET ${[...cols.map(c => `${c} = ?`), LATER_VERSION].join(', ')} WHERE id = ?`
  ).run(...cols.map(c => all[c]), updatedAt, id);

  return getAgentTask(db, id);
}

/** The writable columns of a task row, as stored: the JSON fields serialised, an absent field null. */
function taskColumnValues(t: AgentTaskRecord): Record<string, unknown> {
  return {
    title: t.title,
    description: t.description,
    scope: JSON.stringify(t.scope),
    rules: JSON.stringify(t.rules),
    verification: JSON.stringify(t.verification),
    resources: t.resources ? JSON.stringify(t.resources) : null,
    todos: JSON.stringify(t.todos),
    status: t.status,
    parentTaskId: t.parentTaskId ?? null,
    workTrackingCode: t.workTrackingCode ?? null,
    telemetry: t.telemetry ? JSON.stringify(t.telemetry) : null,
    lastEventAt: t.lastEventAt ?? null,
    updatedAt: t.updatedAt,
    completedAt: t.completedAt ?? null,
    deliverableKey: t.deliverableKey ?? null,
    rating: t.rating ? JSON.stringify(t.rating) : null,
    triage: t.triage ?? null,
    automation: t.automation ? JSON.stringify(t.automation) : null,
    startPolicy: t.startPolicy ?? null,
  };
}

/**
 * Write `updates` only while the stored task is in one of `when.status` (and, when given, still
 * carries `when.updatedAt`, the version its writer read), in one statement. Only the named fields are
 * written, and `updatedAt`, which every write moves on. The task as stored after the write, or null
 * when the condition no longer held.
 */
export function updateAgentTaskIf(
  db: Database.Database,
  id: string,
  when: { status: readonly string[]; updatedAt?: string },
  updates: Partial<AgentTaskRecord>,
): AgentTaskRecord | null {
  const existing = getAgentTask(db, id);
  if (!existing || when.status.length === 0) return null;
  const { updatedAt, ...all } = taskColumnValues({ ...existing, ...updates });
  const cols = Object.keys(all).filter(c => c in updates);
  if (cols.length === 0 && updates.updatedAt === undefined) return null;
  const where = [`id = ?`, `status IN (${when.status.map(() => '?').join(', ')})`];
  const params: unknown[] = [id, ...when.status];
  if (when.updatedAt !== undefined) { where.push('updatedAt = ?'); params.push(when.updatedAt); }
  const result = db.prepare(
    `UPDATE agent_tasks SET ${[...cols.map(c => `${c} = ?`), LATER_VERSION].join(', ')} WHERE ${where.join(' AND ')}`
  ).run(...cols.map(c => all[c]), updatedAt, ...params);
  return result.changes > 0 ? getAgentTask(db, id) : null;
}

/**
 * Set a task's status only while it has not ended (done, failed, declined), in one statement: an
 * agent that finishes the task at the same moment keeps its result. True when the row changed.
 */
export function endAgentTaskUnlessEnded(db: Database.Database, id: string, status: string, updatedAt: string): boolean {
  const result = db.prepare(
    `UPDATE agent_tasks SET status = ?, ${LATER_VERSION} WHERE id = ? AND status NOT IN ('done', 'failed', 'declined')`
  ).run(status, updatedAt, id);
  return result.changes > 0;
}

/**
 * Mark a task done only while it is still queued, in one statement: a Start that lands at the same
 * moment keeps the task for its runtime. True when the row changed.
 */
export function completeAgentTaskIfQueued(db: Database.Database, id: string, at: string): boolean {
  const result = db.prepare(
    `UPDATE agent_tasks SET status = 'done', completedAt = ?, lastEventAt = ?, ${LATER_VERSION} WHERE id = ? AND status = 'queued'`
  ).run(at, at, at, id);
  return result.changes > 0;
}

export function deleteAgentTask(db: Database.Database, id: string): boolean {
  // Any non-active task is deletable; an active (running) task must be cancelled
  // or paused first so we never orphan a live runner mid-execution. The status
  // guard is also a race safety-net for the route-level check.
  const result = db.prepare(
    "DELETE FROM agent_tasks WHERE id = ? AND status != 'active'"
  ).run(id);
  if (result.changes > 0) {
    db.prepare('DELETE FROM agent_task_events WHERE taskId = ?').run(id);
    return true;
  }
  return false;
}

// ── Task Events ──

export function appendTaskEvent(db: Database.Database, event: AgentTaskEventRecord): AgentTaskEventRecord {
  db.prepare(
    `INSERT INTO agent_task_events (id, taskId, type, message, details, timestamp)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    event.id,
    event.taskId,
    event.type,
    event.message,
    event.details ? JSON.stringify(event.details) : null,
    event.timestamp,
  );
  return event;
}

export function listTaskEvents(
  db: Database.Database,
  taskId: string,
  opts?: { page?: number; perPage?: number },
): { events: AgentTaskEventRecord[]; total: number } {
  const page = opts?.page ?? 1;
  const perPage = opts?.perPage ?? 20;
  const offset = (page - 1) * perPage;

  const total = (db.prepare('SELECT COUNT(*) as cnt FROM agent_task_events WHERE taskId = ?').get(taskId) as { cnt: number }).cnt;

  const rows = db.prepare(
    'SELECT * FROM agent_task_events WHERE taskId = ? ORDER BY timestamp ASC LIMIT ? OFFSET ?'
  ).all(taskId, perPage, offset) as Record<string, unknown>[];

  return { events: rows.map(deserializeEvent), total };
}

// ── Aggregation ──

/** How many events the tasks of one agent hold, in one counted query. */
export function countTaskEventsByAgent(db: Database.Database, agentGaii: string): number {
  return (db.prepare(
    'SELECT COUNT(*) as cnt FROM agent_task_events e JOIN agent_tasks t ON e.taskId = t.id WHERE t.agentGaii = ?'
  ).get(agentGaii) as { cnt: number }).cnt;
}

export function countTasksByAgent(
  db: Database.Database,
  agentGaii: string,
): { queued: number; active: number; done: number; failed: number } {
  const rows = db.prepare(
    'SELECT status, COUNT(*) as cnt FROM agent_tasks WHERE agentGaii = ? GROUP BY status'
  ).all(agentGaii) as Array<{ status: string; cnt: number }>;

  const counts = { queued: 0, active: 0, done: 0, failed: 0 };
  for (const row of rows) {
    if (row.status in counts) {
      counts[row.status as keyof typeof counts] = row.cnt;
    }
  }
  return counts;
}

export function countTasksByOwner(
  db: Database.Database,
  ownerGaii: string,
): Record<string, OwnerTaskCounts> {
  const dayStart = new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z';
  const weekStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const last30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const rows = db.prepare(
    `SELECT agentGaii,
       SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) AS queued,
       SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS active,
       SUM(CASE WHEN status='done'   THEN 1 ELSE 0 END) AS done,
       SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
       SUM(CASE WHEN status='done' AND completedAt >= ? THEN 1 ELSE 0 END) AS doneToday,
       SUM(CASE WHEN status='done' AND completedAt >= ? THEN 1 ELSE 0 END) AS doneWeek,
       SUM(CASE WHEN status='done' AND completedAt >= ? THEN 1 ELSE 0 END) AS done24h,
       SUM(CASE WHEN status='done' AND completedAt >= ? THEN 1 ELSE 0 END) AS done30d,
       MAX(updatedAt) AS lastTaskUpdateAt,
       MAX(CASE WHEN status='failed' THEN updatedAt END) AS lastFailedAt
     FROM agent_tasks WHERE ownerGaii = ? GROUP BY agentGaii`
  ).all(dayStart, weekStart, last24h, last30d, ownerGaii) as Array<Record<string, unknown>>;

  const out: Record<string, OwnerTaskCounts> = {};
  for (const r of rows) {
    out[r.agentGaii as string] = {
      queued: (r.queued as number) ?? 0,
      active: (r.active as number) ?? 0,
      done: (r.done as number) ?? 0,
      failed: (r.failed as number) ?? 0,
      doneToday: (r.doneToday as number) ?? 0,
      doneWeek: (r.doneWeek as number) ?? 0,
      done24h: (r.done24h as number) ?? 0,
      done30d: (r.done30d as number) ?? 0,
      lastTaskUpdateAt: (r.lastTaskUpdateAt as string) ?? null,
      lastFailedAt: (r.lastFailedAt as string) ?? null,
    };
  }
  return out;
}

export function findStalledTasks(
  db: Database.Database,
  thresholdMinutes: number,
): AgentTaskRecord[] {
  const threshold = new Date(Date.now() - thresholdMinutes * 60 * 1000).toISOString();
  const rows = db.prepare(
    `SELECT * FROM agent_tasks
     WHERE status = 'active'
       AND lastEventAt IS NOT NULL
       AND lastEventAt < ?`
  ).all(threshold) as Record<string, unknown>[];

  return rows.map(deserializeTask);
}
