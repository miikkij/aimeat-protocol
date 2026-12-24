/**
 * @file src/storage/providers/postgres-kysely/methods/work-texts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres SQL for the requester's name in what this server composed from a work item: the
 *   description of the task it made for the provider's agent, and the notice that waits for a personal node
 *   (Jouni, 2026-12-24). The SQLite twin, with the reasons, is sqlite/repos/work-texts.ts. Tasks of
 *   requesters who were erased before this version are changed by migration 0183.
 * @structure renameRequesterInWorkTextsDb(db, trackingCode, from, to)
 * @usage await renameRequesterInWorkTextsDb(db, w.trackingCode, w.requesterGaii, pseudonym);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { withWorkTaskRequester } from '../../../work-task-text.js';

/**
 * Put `to` in place of the requester `from` in the texts this server composed from one work item. The
 * caller holds the transaction; a task is locked before it is read, so an edit beside it is not lost.
 */
export async function renameRequesterInWorkTextsDb(db: Kysely<DB>, trackingCode: string, from: string, to: string): Promise<void> {
  const tasks = await db.selectFrom('AgentTask').select(['id', 'description'])
    .where('workTrackingCode', '=', trackingCode).orderBy('id').forUpdate().execute();
  for (const task of tasks) {
    const description = withWorkTaskRequester(task.description, trackingCode, to);
    if (description !== null) await db.updateTable('AgentTask').set({ description }).where('id', '=', task.id).execute();
  }
  // The notice names the work in its payload. An identity alone would reach a notice of other work.
  await db.updateTable('MailboxItem').set({ fromGaii: to })
    .where('type', '=', 'work_assignment').where('fromGaii', '=', from)
    .where(sql<boolean>`strpos("payload", ${JSON.stringify(trackingCode)}) > 0`).execute();
}
