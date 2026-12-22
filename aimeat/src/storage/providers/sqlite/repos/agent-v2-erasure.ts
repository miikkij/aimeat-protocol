/**
 * @file src/storage/providers/sqlite/repos/agent-v2-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What deleting one agent does to its Agent v2 rows, for the SQLite backend. The
 *   Postgres twin is clearDeletedAgentV2Db in methods/agent-v2-erasure.ts.
 *
 *   The three v2 tables (agent_v2_tasks, agent_v2_messages, agent_v2_push_configs) are fenced by the
 *   bare account name, so the per-identity cascade, which walks columns holding an identity, never
 *   reached them, and the owner's erasure clears them by account (deleteAgentV2TasksByOwner and its
 *   two siblings). Deleting one agent left all three behind. A GAII is rebuilt from a name that
 *   deletion releases for reuse, so a new agent of the same name received the old one's push
 *   targets (its tasks were posted to the old agent's URL with the old agent's token) and was
 *   announced the old agent's open tasks on its first tunnel connect.
 *
 *   THE RULE, the same one the v1 task table follows (owner-cascade.ts deletes agent_tasks by
 *   agentGaii, and work-erasure.ts keeps the other side's records):
 *     - the agent's push targets go, and so does every target bound to a task this deletes;
 *     - the push devices the agent registered for its owner go: it chose their address and keys;
 *     - the tasks assigned to the agent go: they can never be done now, and the result of a finished
 *       one was the agent's work;
 *     - the turns sent to the agent go;
 *     - a task the agent asked another principal for stays, because it is the worker's record, and an
 *       open one is cancelled, because nobody is left to read its answer;
 *     - a turn the agent sent stays, because it is the recipient's record.
 *
 *   SYNCHRONOUS, like the per-identity cascade, because deleteAgent calls it inside a better-sqlite3
 *   transaction.
 * @structure clearDeletedAgentV2()
 * @usage clearDeletedAgentV2(this.db, gaii, new Date().toISOString())
 * @version-history
 *   2026-12-22 — The push devices the principal registered go too (security review portion 32).
 *   2026-12-13 — Initial (wish of 2026-12-13: deleting an agent leaves its v2 tasks open).
 */
import type Database from 'better-sqlite3';

/** The statement a cancelled task carries, for the principal still holding it. */
const CANCEL_MESSAGE = 'The agent that asked for this was removed.';

export function clearDeletedAgentV2(db: Database.Database, gaii: string, at: string): void {
  db.prepare('DELETE FROM agent_v2_push_configs WHERE principal = ?').run(gaii);
  db.prepare('DELETE FROM push_subscriptions WHERE registeredBy = ?').run(gaii);
  // One statement with a subquery, as the Postgres twin does: a list of ids would grow with the
  // agent's tasks, and Postgres refuses more than 65,535 parameters in one statement.
  db.prepare('DELETE FROM agent_v2_push_configs WHERE taskId IN (SELECT taskId FROM agent_v2_tasks WHERE assignedTo = ?)').run(gaii);
  db.prepare('DELETE FROM agent_v2_tasks WHERE assignedTo = ?').run(gaii);
  db.prepare(
    `UPDATE agent_v2_tasks SET status = 'cancelled', statusMessage = ?, completedAt = ?, lastUpdatedAt = ?
     WHERE createdBy = ? AND status IN ('working', 'input_required')`,
  ).run(CANCEL_MESSAGE, at, at, gaii);
  db.prepare('DELETE FROM agent_v2_messages WHERE toPrincipal = ?').run(gaii);
}
