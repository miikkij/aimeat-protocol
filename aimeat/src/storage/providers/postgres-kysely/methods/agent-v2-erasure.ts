/**
 * @file src/storage/providers/postgres-kysely/methods/agent-v2-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What deleting one agent does to its Agent v2 rows, for the Postgres backend. The
 *   SQLite twin, clearDeletedAgentV2 in providers/sqlite/repos/agent-v2-erasure.ts, carries the
 *   reasoning and the rule; this applies the same rule in the same order:
 *     - the agent's push targets go, and so does every target bound to a task this deletes;
 *     - the push devices the agent registered for its owner go;
 *     - the tasks assigned to the agent go;
 *     - the turns sent to the agent go;
 *     - an open task the agent asked another principal for is cancelled, and stays;
 *     - a turn the agent sent stays.
 * @structure clearDeletedAgentV2Db()
 * @usage await clearDeletedAgentV2Db(this.db, gaii, new Date().toISOString())
 * @version-history
 *   2026-12-22 — The push devices the principal registered go too (security review portion 32).
 *   2026-12-13 — Initial (wish of 2026-12-13: deleting an agent leaves its v2 tasks open).
 */
import type { Kysely } from 'kysely';
import type { DB } from '../db-types.js';

/** A Kysely handle: the root connection or an open transaction. */
type Db = Kysely<DB>;

/** The statement a cancelled task carries, for the principal still holding it. */
const CANCEL_MESSAGE = 'The agent that asked for this was removed.';

export async function clearDeletedAgentV2Db(db: Db, gaii: string, at: string): Promise<void> {
  await db.deleteFrom('AgentV2PushConfig').where('principal', '=', gaii).execute();
  await db.deleteFrom('PushSubscription').where('registeredBy', '=', gaii).execute();
  // A subquery, not a list of ids: PostgreSQL binds at most 65,535 parameters in one statement, and
  // an agent that ran long enough has more assigned tasks than that.
  await db.deleteFrom('AgentV2PushConfig')
    .where('taskId', 'in', db.selectFrom('AgentV2Task').select('taskId').where('assignedTo', '=', gaii))
    .execute();
  await db.deleteFrom('AgentV2Task').where('assignedTo', '=', gaii).execute();
  await db.updateTable('AgentV2Task')
    .set({ status: 'cancelled', statusMessage: CANCEL_MESSAGE, completedAt: at, lastUpdatedAt: at })
    .where('createdBy', '=', gaii).where('status', 'in', ['working', 'input_required'])
    .execute();
  await db.deleteFrom('AgentV2Message').where('toPrincipal', '=', gaii).execute();
}
