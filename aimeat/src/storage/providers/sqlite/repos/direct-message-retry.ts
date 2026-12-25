/**
 * @file src/storage/providers/sqlite/repos/direct-message-retry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two retry lists of direct messages in SQLite, and the change of a stored message's
 *   attachments. The PostgreSQL twin is in postgres-kysely/methods/direct-message.ts. One round of a list
 *   gives every account its share of the window (storage/retry-turns.ts).
 * @structure listOutboundForRetry · listInboundWithAttachments · changeMessageAttachments
 * @usage import * as retryRepo from '../repos/direct-message-retry.js'; (from the provider's methods)
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved out of repos/direct-message.ts at the 800-line limit. A round takes from every
 *     account (security review portion 59, F-de32764715); a file has ended only when `expired` is true
 *     (F-a0c4099268); changeMessageAttachments (coherence C5).
 */
import type Database from 'better-sqlite3';
import type { DirectMessageRecord } from '../../../interface.js';
import type { AttachmentsChange } from '../../../repositories/direct-message.repository.js';
import { retryTurn } from '../../../retry-turns.js';
import { deserializeMessage, getDirectMessage } from './direct-message.js';

/** The rows that `where` names, one round of them, oldest first (repository contract). */
function oneRound(db: Database.Database, where: string, limit: number, round: number): DirectMessageRecord[] {
  // The account is the person: a message of their agent (`helper#alice@node`) counts as theirs.
  const waiting = `SELECT id, ownerGhii, createdAt, substr(ownerGhii, instr(ownerGhii, '#') + 1) AS account FROM direct_messages WHERE ${where}`;
  const { n } = db.prepare(`SELECT COUNT(DISTINCT account) AS n FROM (${waiting})`).get() as { n: number };
  if (n === 0) return [];
  const { first, skip } = retryTurn(n, round, limit);
  const rows = db.prepare(`
    WITH numbered AS (
      SELECT id, ownerGhii,
        DENSE_RANK() OVER (ORDER BY account) - 1 AS a,
        ROW_NUMBER() OVER (PARTITION BY account ORDER BY createdAt, id, ownerGhii) - 1 AS r,
        COUNT(*) OVER (PARTITION BY account) AS n
      FROM (${waiting})
    ), taken AS (
      SELECT id, ownerGhii FROM numbered WHERE a >= ? ORDER BY ((r - ?) % n + n) % n, a LIMIT ?
    )
    SELECT m.* FROM direct_messages AS m JOIN taken ON taken.id = m.id AND taken.ownerGhii = m.ownerGhii
    ORDER BY m.createdAt ASC, m.id ASC`,
  ).all(first, skip, limit) as Record<string, unknown>[];
  return rows.map(deserializeMessage);
}

export function listOutboundForRetry(db: Database.Database, limit = 200, round = 0): DirectMessageRecord[] {
  return oneRound(db, "direction = 'outbound' AND status IN ('queued', 'failed')", limit, round);
}

/**
 * The messages the attachment sweep has work to do on: an inbound copy still holding an attachment
 * that has neither been duplicated nor expired. The predicate belongs in the query — selecting the
 * 200 oldest rows that had any attachment at all meant the window sat on finished mail from months
 * ago and never reached a recent message, so a held attachment was retried never rather than every
 * minute. A file has ended when `expired` is true and nothing else: the field of a message that came
 * from another node can hold any value.
 */
export function listInboundWithAttachments(db: Database.Database, limit = 200, round = 0): DirectMessageRecord[] {
  return oneRound(db, `direction = 'inbound' AND attachments IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM json_each(direct_messages.attachments) AS a
        WHERE CASE WHEN a.type = 'object'
          THEN json_extract(a.value, '$.mode') = 'reference' AND json_type(a.value, '$.expired') IS NOT 'true' ELSE 0 END
      )`, limit, round);
}

/** The read, the change and the write are one run of synchronous statements: no other write comes between. */
export function changeMessageAttachments(db: Database.Database, id: string, ownerGhii: string, change: AttachmentsChange): DirectMessageRecord | null {
  const existing = getDirectMessage(db, id, ownerGhii);
  if (!existing) return null;
  const next = change(existing.attachments ?? []);
  if (!next) return existing;
  db.prepare('UPDATE direct_messages SET attachments = ? WHERE id = ? AND ownerGhii = ?').run(JSON.stringify(next), id, ownerGhii);
  return getDirectMessage(db, id, ownerGhii);
}
