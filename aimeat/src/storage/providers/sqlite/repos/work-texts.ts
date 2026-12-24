/**
 * @file src/storage/providers/sqlite/repos/work-texts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL for the requester's name in what this server composed from a work item: the
 *   description of the task it made for the provider's agent, and the notice that waits for a personal node.
 *   Both take the pseudonym the work row takes when the requester is erased, at this server
 *   (work-erasure.ts) or at another one (work-forget.ts), in the caller's transaction (Jouni, 2026-12-24).
 *   What is replaced in a description is decided by ../../../work-task-text.ts. The Postgres twin is
 *   postgres-kysely/methods/work-texts.ts.
 * @structure renameRequesterInWorkTexts(db, trackingCode, from, to) · renameErasedRequestersInTasks(db)
 * @usage renameRequesterInWorkTexts(db, w.trackingCode, w.requesterGaii, pseudonym);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import type Database from 'better-sqlite3';
import { ERASED_PARTY_PREFIX } from '../../../erased-party.js';
import { withWorkTaskRequester } from '../../../work-task-text.js';

interface TaskRow { id: string; description: string; workTrackingCode: string }

function rename(db: Database.Database, task: TaskRow, to: string): void {
  const description = withWorkTaskRequester(task.description, task.workTrackingCode, to);
  if (description !== null) db.prepare('UPDATE agent_tasks SET description = ? WHERE id = ?').run(description, task.id);
}

/** Put `to` in place of the requester `from` in the texts this server composed from one work item. */
export function renameRequesterInWorkTexts(db: Database.Database, trackingCode: string, from: string, to: string): void {
  const tasks = db.prepare('SELECT id, description, workTrackingCode FROM agent_tasks WHERE workTrackingCode = ?').all(trackingCode) as TaskRow[];
  for (const task of tasks) rename(db, task, to);
  // The notice names the work in its payload. An identity alone would reach a notice of other work.
  db.prepare(`UPDATE mailbox_items SET fromGaii = ? WHERE type = 'work_assignment' AND fromGaii = ? AND instr(payload, ?) > 0`)
    .run(to, from, JSON.stringify(trackingCode));
}

/**
 * The tasks of requesters who were erased before the erasure reached them: the work row has the
 * pseudonym, the task does not. Runs at each start and writes only such rows. Mirrors Postgres 0183.
 */
export function renameErasedRequestersInTasks(db: Database.Database): void {
  const rows = db.prepare(
    `SELECT t.id, t.description, t.workTrackingCode, w.requesterGaii FROM agent_tasks t JOIN work w ON w.trackingCode = t.workTrackingCode
     WHERE t.workTrackingCode IS NOT NULL AND substr(w.requesterGaii, 1, ${ERASED_PARTY_PREFIX.length}) = ? AND instr(t.description, w.requesterGaii) = 0`,
  ).all(ERASED_PARTY_PREFIX) as Array<TaskRow & { requesterGaii: string }>;
  for (const row of rows) rename(db, row, row.requesterGaii);
}
