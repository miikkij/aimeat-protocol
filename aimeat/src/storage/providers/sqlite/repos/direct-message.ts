/**
 * @file direct-message.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite implementation of the DirectMessageRepository — human↔human direct messages
 *   (mailbox-model rows), inbox/conversation listing, delivery + read state, and per-pair contact
 *   consent (the first-contact gate).
 * @structure deserialize helpers + message CRUD/list + contact-consent CRUD; all keyed by ownerGhii.
 * @usage import * as directMessageRepo from './repos/direct-message.js'; (wired in sqlite/index.ts)
 * @version-history
 *   2026-12-24 -- countOutboundWaiting (Jouni, 2026-12-24).
 *   2026-12-23 -- listDmsAddressedTo takes `since`, when the agent that reads came to be (security review
 *     portion 31, D6).
 *   2026-12-22 -- listIdentitiesNamedInConversations (security review portion 31, round 11).
 *   2026-12-22 -- settleContactState: a block is never written over (security review portion 37, F-244f9e874c).
 *   2026-12-22 -- conversationIdInUse, listConversationRecords, listAcceptedContacts and
 *     deleteReactionsOfMessage (security review portion 32). Parity with PostgreSQL.
 *   2026-12-16 -- listDmsAddressedTo takes `before`: a stopped agent's own DM inbox ends at its stop
 *     (security review portion 20). Parity with PostgreSQL.
 *   v1.10.0 -- 2026-11-10 -- listConversationsForParticipantsAll: many identities' group threads in one
 *     statement.
 *   v1.9.0 -- 2026-10-26 -- Reactions on a single message (direct_message_reactions, Postgres 0118) and
 *     listDirectMessageCopies.
 *   v1.8.0 -- 2026-10-21 -- Group chat: a conversation's open invitations (`invited`), updateConversation
 *     writes them and the manager (`createdBy`), listConversationsInvitingMailbox reads them.
 *   v1.7.0 -- 2026-10-17 -- sentByAgent / sentByAgentName on the message, and lastSentByAgent on both
 *     conversation summaries (migration 0105 in Postgres).
 *   v1.6.0 -- 2026-09-13 -- Both conversation summaries carry lastForeignAt (the newest message not
 *     written by the account's own agents) and the thread's opener, for the Messages list's archive
 *     and rules. One aggregate column and one window query more; nothing existing changes.
 *   v1.5.0 -- 2026-08-22 -- Unread is ownerReadAt-based in all three counts, and markConversationRead
 *     stamps it in a SECOND statement so the read receipt stays inbound-only. `readAt` on that row is the RECIPIENT's read receipt, so the badge was cleared by somebody else's reading and could not be cleared by the owner's without faking one.
 *   v1.4.0 -- 2026-08-22 -- lastSenderGhii on both conversation summaries; listDmsAddressedTo honours
 *     groupScope (the thread's rows in this identity's mailbox, minus what it sent itself).
 *   v1.3.0 -- 2026-08-11 -- Group conversations: a thread with more than two participants gets a row
 *     (createConversation / getConversation / updateConversation / listConversationsForParticipant).
 *     A pair thread still stores nothing, so no existing conversation changed.
 *   v1.2.0 -- 2026-07-16 -- Add getDirectMessagesByIds batch (Phase 3): many messages by id under one owner.
 *   v1.1.0 -- 2026-07-16 -- Add listConversationsForOwners batch (Phase 3): the conversations list for many
 *     owners in 3 window-function queries, collapsing the route's owner + per-agent fan-out.
 *   v1.0.0 -- 2026-06-16 -- Initial creation for user-to-user messaging (layer 1: storage).
 */

import type Database from 'better-sqlite3';
import type { DirectMessageRecord, ContactConsentRecord, ConversationRecord, MessageDeliveryLog, MessageDeliveryStats, MessageReactionRecord } from '../../../interface.js';
import type { ConversationSummary, ConversationUpdate } from '../../../repositories/direct-message.repository.js';

// ── Helpers ──

/**
 * The newest message in a thread NOT written by the account's own agents or apps, as an aggregate
 * over one (ownerGhii, conversationId) group. The account is the mailbox itself for a person
 * (`alice@node`) and the part after `#` for an agent's own mailbox (`bot#alice@node`), and a sender
 * is one of its own when the sender ends in `#` + that account. Compared with substr rather than
 * LIKE, because an account name may hold `_`, which LIKE reads as a wildcard.
 */
const ACCOUNT_OF_MAILBOX_SQL = `(CASE WHEN instr(ownerGhii, '#') > 0 THEN substr(ownerGhii, instr(ownerGhii, '#') + 1) ELSE ownerGhii END)`;
const LAST_FOREIGN_AT_SQL = `MAX(CASE WHEN substr(senderGhii, -(length(${ACCOUNT_OF_MAILBOX_SQL}) + 1)) = '#' || ${ACCOUNT_OF_MAILBOX_SQL} THEN NULL ELSE createdAt END)`;
/** Unread messages addressed to the mailbox itself, not to one of its agents. In a person's mailbox
 *  the copies of their agents' traffic with each other count as unread too, and that is not a
 *  message waiting for the person. */
const UNREAD_TO_OWNER_SQL = 'SUM(CASE WHEN senderGhii <> ownerGhii AND ownerReadAt IS NULL AND recipientGhii = ownerGhii THEN 1 ELSE 0 END)';

function deserializeMessage(row: Record<string, unknown>): DirectMessageRecord {
  const record: DirectMessageRecord = {
    id: row.id as string,
    ownerGhii: row.ownerGhii as string,
    conversationId: row.conversationId as string,
    senderGhii: row.senderGhii as string,
    recipientGhii: row.recipientGhii as string,
    body: row.body as string,
    status: row.status as DirectMessageRecord['status'],
    direction: row.direction as DirectMessageRecord['direction'],
    origin: row.origin as DirectMessageRecord['origin'],
    originNodeId: row.originNodeId as string,
    createdAt: row.createdAt as string,
  };
  if (row.subject) record.subject = row.subject as string;
  if (row.attachments) record.attachments = JSON.parse(row.attachments as string);
  if (row.interactive) record.interactive = JSON.parse(row.interactive as string);
  if (row.broadcastId) record.broadcastId = row.broadcastId as string;
  if (row.respondable != null) record.respondable = (row.respondable as number) === 1;
  if (row.kind) record.kind = row.kind as DirectMessageRecord['kind'];
  if (row.replyToId) record.replyToId = row.replyToId as string;
  if (row.error) record.error = row.error as string;
  if (row.aiProvenanceId) record.aiProvenanceId = row.aiProvenanceId as string;
  if (row.sentByAgent) record.sentByAgent = row.sentByAgent as string;
  if (row.sentByAgentName) record.sentByAgentName = row.sentByAgentName as string;
  if (row.deliveredAt) record.deliveredAt = row.deliveredAt as string;
  if (row.readAt) record.readAt = row.readAt as string;
  if (row.ownerReadAt) record.ownerReadAt = row.ownerReadAt as string;
  return record;
}

function deserializeContact(row: Record<string, unknown>): ContactConsentRecord {
  const record: ContactConsentRecord = {
    ownerGhii: row.ownerGhii as string,
    contactId: row.contactId as string,
    state: row.state as ContactConsentRecord['state'],
    createdAt: row.createdAt as string,
    updatedAt: row.updatedAt as string,
  };
  if (row.firstMessageId) record.firstMessageId = row.firstMessageId as string;
  record.origin = (row.origin === 'saved' ? 'saved' : 'message');
  return record;
}

// ── Direct Messages ──

export function createDirectMessage(db: Database.Database, record: DirectMessageRecord): DirectMessageRecord {
  db.prepare(
    `INSERT INTO direct_messages
     (id, ownerGhii, conversationId, subject, senderGhii, recipientGhii, body, attachments, interactive,
      broadcastId, respondable, kind, status,
      direction, replyToId, origin, originNodeId, error, aiProvenanceId, sentByAgent, sentByAgentName, createdAt, deliveredAt, readAt, ownerReadAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    record.id,
    record.ownerGhii,
    record.conversationId,
    record.subject ?? null,
    record.senderGhii,
    record.recipientGhii,
    record.body,
    record.attachments ? JSON.stringify(record.attachments) : null,
    record.interactive ? JSON.stringify(record.interactive) : null,
    record.broadcastId ?? null,
    record.respondable == null ? null : (record.respondable ? 1 : 0),
    record.kind ?? null,
    record.status,
    record.direction,
    record.replyToId ?? null,
    record.origin,
    record.originNodeId,
    record.error ?? null,
    record.aiProvenanceId ?? null,
    record.sentByAgent ?? null,
    record.sentByAgentName ?? null,
    record.createdAt,
    record.deliveredAt ?? null,
    record.readAt ?? null,
    record.ownerReadAt ?? null,
  );
  return record;
}

export function getDirectMessage(db: Database.Database, id: string, ownerGhii: string): DirectMessageRecord | null {
  const row = db.prepare('SELECT * FROM direct_messages WHERE id = ? AND ownerGhii = ?').get(id, ownerGhii) as Record<string, unknown> | undefined;
  return row ? deserializeMessage(row) : null;
}

/** BULK (Phase 3) — many messages by id under one owner mailbox in ONE `IN (…)` query (sqlite `id` = mid). */
export function getDirectMessagesByIds(db: Database.Database, ids: string[], ownerGhii: string): DirectMessageRecord[] {
  if (ids.length === 0) return [];
  const ph = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM direct_messages WHERE ownerGhii = ? AND id IN (${ph})`).all(ownerGhii, ...ids) as Record<string, unknown>[];
  return rows.map(deserializeMessage);
}

/** Every mailbox copy of one message on this node. */
export function listDirectMessageCopies(db: Database.Database, id: string): DirectMessageRecord[] {
  const rows = db.prepare('SELECT * FROM direct_messages WHERE id = ?').all(id) as Record<string, unknown>[];
  return rows.map(deserializeMessage);
}

// ── Reactions (table direct_message_reactions) ──

export function addMessageReaction(db: Database.Database, r: MessageReactionRecord): boolean {
  const out = db.prepare(`INSERT OR IGNORE INTO direct_message_reactions (messageId, reaction, reactorGhii, byAgent, createdAt)
    VALUES (?, ?, ?, ?, ?)`).run(r.messageId, r.reaction, r.reactorGhii, r.byAgent ?? null, r.createdAt);
  return out.changes > 0;
}

export function removeMessageReaction(db: Database.Database, messageId: string, reaction: string, reactorGhii: string): boolean {
  const out = db.prepare('DELETE FROM direct_message_reactions WHERE messageId = ? AND reaction = ? AND reactorGhii = ?')
    .run(messageId, reaction, reactorGhii);
  return out.changes > 0;
}

export function deleteReactionsOfMessage(db: Database.Database, messageId: string): number {
  return db.prepare('DELETE FROM direct_message_reactions WHERE messageId = ?').run(messageId).changes;
}

export function listMessageReactions(db: Database.Database, messageIds: string[], opts?: { limit?: number }): MessageReactionRecord[] {
  if (messageIds.length === 0) return [];
  const ph = messageIds.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM direct_message_reactions WHERE messageId IN (${ph}) ORDER BY createdAt ASC, rowid ASC LIMIT ?`)
    .all(...messageIds, opts?.limit ?? 5000) as Array<Record<string, unknown>>;
  return rows.map(row => ({
    messageId: row.messageId as string,
    reaction: row.reaction as string,
    reactorGhii: row.reactorGhii as string,
    ...(row.byAgent ? { byAgent: row.byAgent as string } : {}),
    createdAt: row.createdAt as string,
  }));
}

export function listInbox(
  db: Database.Database,
  ownerGhii: string,
  opts?: { unreadOnly?: boolean; page?: number; perPage?: number },
): { messages: DirectMessageRecord[]; total: number; unread: number } {
  const page = opts?.page ?? 1;
  const perPage = opts?.perPage ?? 20;
  const offset = (page - 1) * perPage;

  let whereSql = "WHERE ownerGhii = ? AND direction = 'inbound'";
  const params: unknown[] = [ownerGhii];
  if (opts?.unreadOnly) whereSql += ' AND readAt IS NULL';

  const total = (db.prepare(`SELECT COUNT(*) as cnt FROM direct_messages ${whereSql}`).get(...params) as { cnt: number }).cnt;
  const unread = (db.prepare(
    'SELECT COUNT(*) as cnt FROM direct_messages WHERE ownerGhii = ? AND senderGhii <> ownerGhii AND ownerReadAt IS NULL',
  ).get(ownerGhii) as { cnt: number }).cnt;

  const rows = db.prepare(
    `SELECT * FROM direct_messages ${whereSql} ORDER BY createdAt DESC LIMIT ? OFFSET ?`
  ).all(...params, perPage, offset) as Record<string, unknown>[];

  return { messages: rows.map(deserializeMessage), total, unread };
}

export function listConversation(
  db: Database.Database,
  ownerGhii: string,
  conversationId: string,
  opts?: { page?: number; perPage?: number },
): { messages: DirectMessageRecord[]; total: number } {
  const page = opts?.page ?? 1;
  const perPage = opts?.perPage ?? 50;
  const offset = (page - 1) * perPage;

  const total = (db.prepare(
    'SELECT COUNT(*) as cnt FROM direct_messages WHERE ownerGhii = ? AND conversationId = ?',
  ).get(ownerGhii, conversationId) as { cnt: number }).cnt;

  const rows = db.prepare(
    'SELECT * FROM direct_messages WHERE ownerGhii = ? AND conversationId = ? ORDER BY createdAt DESC LIMIT ? OFFSET ?',
  ).all(ownerGhii, conversationId, perPage, offset) as Record<string, unknown>[];

  return { messages: rows.map(deserializeMessage), total };
}

export function listDmsAddressedTo(
  db: Database.Database,
  recipientGhii: string,
  opts?: { page?: number; perPage?: number; groupScope?: { mailboxGhii: string; conversationIds: string[] }; before?: string; since?: string },
): { messages: DirectMessageRecord[]; total: number } {
  const page = opts?.page ?? 1;
  const perPage = opts?.perPage ?? 20;
  const offset = (page - 1) * perPage;
  // A group message is addressed to the THREAD, so the recipient match finds none of it. Where the caller
  // has established membership, the thread's rows in this identity's mailbox count as addressed to it —
  // minus what it sent itself, which belongs in a sent view and not in an inbox.
  const ids = opts?.groupScope?.conversationIds ?? [];
  const params: unknown[] = [recipientGhii];
  let where = "(recipientGhii = ? AND direction = 'inbound')";
  // `since`: when the agent came to be (services/agent/dm-since.ts). The group part below is not cut by it.
  if (opts?.since) {
    where = `(${where} AND (CASE WHEN origin = 'federation' THEN COALESCE(deliveredAt, createdAt) ELSE createdAt END) >= ?)`;
    params.push(opts.since);
  }
  if (ids.length) {
    where += ` OR (ownerGhii = ? AND conversationId IN (${ids.map(() => '?').join(',')}) AND senderGhii <> ?)`;
    params.push(opts!.groupScope!.mailboxGhii, ...ids, recipientGhii);
  }
  // `before`: a stopped agent's own inbox ends at its stop (services/agent/dm-reads.ts).
  if (opts?.before) {
    where = `(${where}) AND createdAt < ?`;
    params.push(opts.before);
  }
  const total = (db.prepare(
    `SELECT COUNT(*) as cnt FROM direct_messages WHERE ${where}`,
  ).get(...params) as { cnt: number }).cnt;
  const rows = db.prepare(
    `SELECT * FROM direct_messages WHERE ${where} ORDER BY createdAt DESC LIMIT ? OFFSET ?`,
  ).all(...params, perPage, offset) as Record<string, unknown>[];
  return { messages: rows.map(deserializeMessage), total };
}

export function listAgentDmThread(
  db: Database.Database,
  agentGaii: string,
  conversationId: string,
  opts?: { page?: number; perPage?: number },
): { messages: DirectMessageRecord[]; total: number } {
  const page = opts?.page ?? 1;
  const perPage = opts?.perPage ?? 50;
  const offset = (page - 1) * perPage;
  // The agent's own sent copies (ownerGhii=agent, outbound) + inbound copies addressed to it
  // (recipientGhii=agent, inbound). These two sets never overlap, so no dedup is needed.
  const where = "conversationId = ? AND ((ownerGhii = ? AND direction = 'outbound') OR (recipientGhii = ? AND direction = 'inbound'))";
  const total = (db.prepare(`SELECT COUNT(*) as cnt FROM direct_messages WHERE ${where}`)
    .get(conversationId, agentGaii, agentGaii) as { cnt: number }).cnt;
  const rows = db.prepare(`SELECT * FROM direct_messages WHERE ${where} ORDER BY createdAt DESC LIMIT ? OFFSET ?`)
    .all(conversationId, agentGaii, agentGaii, perPage, offset) as Record<string, unknown>[];
  return { messages: rows.map(deserializeMessage), total };
}

/** All copies of a broadcast in the sender's mailbox (outbound questions/messages + inbound replies that
 *  inherited the broadcastId), for the results/aggregation view. */
export function listDmsByBroadcast(db: Database.Database, broadcastId: string, ownerGhii: string): DirectMessageRecord[] {
  const rows = db.prepare(
    'SELECT * FROM direct_messages WHERE broadcastId = ? AND ownerGhii = ? ORDER BY createdAt ASC',
  ).all(broadcastId, ownerGhii) as Record<string, unknown>[];
  return rows.map(deserializeMessage);
}

export function listConversations(
  db: Database.Database,
  ownerGhii: string,
): ConversationSummary[] {
  const rows = db.prepare(
    `SELECT conversationId, COUNT(*) as messageCount, MAX(createdAt) as updatedAt,
       ${LAST_FOREIGN_AT_SQL} as lastForeignAt, ${UNREAD_TO_OWNER_SQL} as unreadToOwner
     FROM direct_messages WHERE ownerGhii = ?
     GROUP BY conversationId ORDER BY updatedAt DESC`,
  ).all(ownerGhii) as Array<{ conversationId: string; messageCount: number; updatedAt: string; lastForeignAt: string | null; unreadToOwner: number }>;

  return rows.map(row => {
    const last = db.prepare(
      'SELECT body, direction, senderGhii, recipientGhii, broadcastId, sentByAgent, sentByAgentName FROM direct_messages WHERE ownerGhii = ? AND conversationId = ? ORDER BY createdAt DESC LIMIT 1',
    ).get(ownerGhii, row.conversationId) as { body: string; direction: 'inbound' | 'outbound'; senderGhii: string; recipientGhii: string; broadcastId: string | null; sentByAgent: string | null; sentByAgentName: string | null } | undefined;
    const unread = (db.prepare(
      'SELECT COUNT(*) as cnt FROM direct_messages WHERE ownerGhii = ? AND conversationId = ? AND senderGhii <> ownerGhii AND ownerReadAt IS NULL',
    ).get(ownerGhii, row.conversationId) as { cnt: number }).cnt;
    // The thread subject is the one set on the message that opened it (earliest non-null subject).
    const subj = db.prepare(
      'SELECT subject FROM direct_messages WHERE ownerGhii = ? AND conversationId = ? AND subject IS NOT NULL ORDER BY createdAt ASC LIMIT 1',
    ).get(ownerGhii, row.conversationId) as { subject: string } | undefined;
    const open = db.prepare(
      'SELECT senderGhii, recipientGhii, createdAt, kind FROM direct_messages WHERE ownerGhii = ? AND conversationId = ? ORDER BY createdAt ASC, id ASC LIMIT 1',
    ).get(ownerGhii, row.conversationId) as { senderGhii: string; recipientGhii: string; createdAt: string; kind: string | null } | undefined;

    // The peer is the other party relative to this mailbox owner.
    const peerGhii = last
      ? (last.direction === 'inbound' ? last.senderGhii : last.recipientGhii)
      : '';

    return {
      conversationId: row.conversationId,
      peerGhii,
      subject: subj?.subject,
      lastMessage: last?.body ?? '',
      lastDirection: last?.direction ?? 'inbound',
      lastSenderGhii: last?.senderGhii ?? '',
      ...(last?.sentByAgent ? { lastSentByAgent: last.sentByAgent, lastSentByAgentName: last.sentByAgentName ?? undefined } : {}),
      messageCount: row.messageCount,
      unread,
      updatedAt: row.updatedAt,
      broadcastId: last?.broadcastId ?? undefined,
      lastForeignAt: row.lastForeignAt ?? undefined,
      unreadToOwner: row.unreadToOwner ?? 0,
      openedBy: open?.senderGhii,
      openedTo: open?.recipientGhii,
      openedAt: open?.createdAt,
      ...(open?.kind ? { openedKind: open.kind as ConversationSummary['openedKind'] } : {}),
    };
  });
}

/** BULK (Phase 3) — the conversations list for MANY owners in ONE grouped aggregate + ONE last-message +
 *  ONE subject query (window functions), regardless of owner count. Byte-for-byte the per-thread shape of
 *  {@link listConversations} — the same peer/subject/unread/last rules — but keyed by ownerGhii so the
 *  route's owner + per-agent fan-out collapses to this one call. */
export function listConversationsForOwners(
  db: Database.Database,
  ownerGhiis: string[],
): Record<string, ConversationSummary[]> {
  if (ownerGhiis.length === 0) return {};
  const ph = ownerGhiis.map(() => '?').join(',');
  const groups = db.prepare(
    `SELECT ownerGhii, conversationId, COUNT(*) as messageCount, MAX(createdAt) as updatedAt,
       SUM(CASE WHEN senderGhii <> ownerGhii AND ownerReadAt IS NULL THEN 1 ELSE 0 END) as unread,
       ${LAST_FOREIGN_AT_SQL} as lastForeignAt, ${UNREAD_TO_OWNER_SQL} as unreadToOwner
     FROM direct_messages WHERE ownerGhii IN (${ph})
     GROUP BY ownerGhii, conversationId`,
  ).all(...ownerGhiis) as Array<{ ownerGhii: string; conversationId: string; messageCount: number; updatedAt: string; unread: number; lastForeignAt: string | null; unreadToOwner: number }>;
  if (groups.length === 0) return {};

  // Last message per (owner, conversation): newest row — the row that fixes peer + lastMessage + direction.
  const lasts = db.prepare(
    `SELECT ownerGhii, conversationId, body, direction, senderGhii, recipientGhii, broadcastId, sentByAgent, sentByAgentName FROM (
        SELECT ownerGhii, conversationId, body, direction, senderGhii, recipientGhii, broadcastId, sentByAgent, sentByAgentName,
               ROW_NUMBER() OVER (PARTITION BY ownerGhii, conversationId ORDER BY createdAt DESC, id DESC) rn
        FROM direct_messages WHERE ownerGhii IN (${ph})
     ) WHERE rn = 1`,
  ).all(...ownerGhiis) as Array<{ ownerGhii: string; conversationId: string; body: string; direction: 'inbound' | 'outbound'; senderGhii: string; recipientGhii: string; broadcastId: string | null; sentByAgent: string | null; sentByAgentName: string | null }>;
  // Thread subject: the earliest non-null subject (the message that opened it).
  const subjects = db.prepare(
    `SELECT ownerGhii, conversationId, subject FROM (
        SELECT ownerGhii, conversationId, subject,
               ROW_NUMBER() OVER (PARTITION BY ownerGhii, conversationId ORDER BY createdAt ASC, id ASC) rn
        FROM direct_messages WHERE ownerGhii IN (${ph}) AND subject IS NOT NULL
     ) WHERE rn = 1`,
  ).all(...ownerGhiis) as Array<{ ownerGhii: string; conversationId: string; subject: string }>;
  // The opener: the first row this mailbox holds in the thread.
  const opens = db.prepare(
    `SELECT ownerGhii, conversationId, senderGhii, recipientGhii, createdAt, kind FROM (
        SELECT ownerGhii, conversationId, senderGhii, recipientGhii, createdAt, kind,
               ROW_NUMBER() OVER (PARTITION BY ownerGhii, conversationId ORDER BY createdAt ASC, id ASC) rn
        FROM direct_messages WHERE ownerGhii IN (${ph})
     ) WHERE rn = 1`,
  ).all(...ownerGhiis) as Array<{ ownerGhii: string; conversationId: string; senderGhii: string; recipientGhii: string; createdAt: string; kind: string | null }>;

  const ck = (o: string, c: string) => `${o}\0${c}`;
  const lastBy = new Map(lasts.map(l => [ck(l.ownerGhii, l.conversationId), l]));
  const subjBy = new Map(subjects.map(s => [ck(s.ownerGhii, s.conversationId), s.subject]));
  const openBy = new Map(opens.map(o => [ck(o.ownerGhii, o.conversationId), o]));

  const out: Record<string, ConversationSummary[]> = {};
  for (const g of groups) {
    const last = lastBy.get(ck(g.ownerGhii, g.conversationId));
    const open = openBy.get(ck(g.ownerGhii, g.conversationId));
    const lastDirection = (last?.direction ?? 'inbound') as 'inbound' | 'outbound';
    (out[g.ownerGhii] ??= []).push({
      conversationId: g.conversationId,
      peerGhii: last ? (lastDirection === 'inbound' ? last.senderGhii : last.recipientGhii) : '',
      subject: subjBy.get(ck(g.ownerGhii, g.conversationId)),
      lastMessage: last?.body ?? '',
      lastDirection,
      lastSenderGhii: last?.senderGhii ?? '',
      ...(last?.sentByAgent ? { lastSentByAgent: last.sentByAgent, lastSentByAgentName: last.sentByAgentName ?? undefined } : {}),
      messageCount: g.messageCount,
      unread: g.unread,
      updatedAt: g.updatedAt,
      broadcastId: last?.broadcastId ?? undefined,
      lastForeignAt: g.lastForeignAt ?? undefined,
      unreadToOwner: g.unreadToOwner ?? 0,
      openedBy: open?.senderGhii,
      openedTo: open?.recipientGhii,
      openedAt: open?.createdAt,
      ...(open?.kind ? { openedKind: open.kind as ConversationSummary['openedKind'] } : {}),
    });
  }
  for (const arr of Object.values(out)) arr.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function markMessageRead(db: Database.Database, id: string, ownerGhii: string): DirectMessageRecord | null {
  const existing = getDirectMessage(db, id, ownerGhii);
  if (!existing) return null;
  const now = new Date().toISOString();
  db.prepare("UPDATE direct_messages SET status = 'read', readAt = ?, ownerReadAt = ? WHERE id = ? AND ownerGhii = ?").run(now, now, id, ownerGhii);
  return getDirectMessage(db, id, ownerGhii);
}

export function markConversationRead(db: Database.Database, ownerGhii: string, conversationId: string): number {
  const now = new Date().toISOString();
  // Two statements because they say two different things. The first is the read RECEIPT the sender is
  // owed, and it belongs to inbound rows only: writing status='read' on an outbound row means "the
  // recipient read it", which nobody did.
  db.prepare(
    "UPDATE direct_messages SET status = 'read', readAt = ? WHERE ownerGhii = ? AND conversationId = ? AND direction = 'inbound' AND readAt IS NULL",
  ).run(now, ownerGhii, conversationId);
  // The second is this owner having looked at the thread, which covers every row they did not write
  // themselves — including their own agent's copy in a group thread, the row the badge was blind to.
  const seen = db.prepare(
    'UPDATE direct_messages SET ownerReadAt = ? WHERE ownerGhii = ? AND conversationId = ? AND senderGhii <> ownerGhii AND ownerReadAt IS NULL',
  ).run(now, ownerGhii, conversationId);
  return seen.changes;
}

export function updateMessageDeliveryStatus(
  db: Database.Database,
  id: string,
  status: DirectMessageRecord['status'],
  extra?: { deliveredAt?: string; error?: string },
): DirectMessageRecord | null {
  // Delivery status lives on the sender's (outbound) copy; update wherever the id exists.
  const row = db.prepare('SELECT ownerGhii FROM direct_messages WHERE id = ? AND direction = ?').get(id, 'outbound') as { ownerGhii: string } | undefined;
  if (!row) return null;
  db.prepare('UPDATE direct_messages SET status = ?, deliveredAt = COALESCE(?, deliveredAt), error = ? WHERE id = ? AND ownerGhii = ?')
    .run(status, extra?.deliveredAt ?? null, extra?.error ?? null, id, row.ownerGhii);
  return getDirectMessage(db, id, row.ownerGhii);
}

export function listOutboundForRetry(db: Database.Database, limit = 200): DirectMessageRecord[] {
  const rows = db.prepare(
    "SELECT * FROM direct_messages WHERE direction = 'outbound' AND status IN ('queued', 'failed') ORDER BY createdAt ASC LIMIT ?",
  ).all(limit) as Record<string, unknown>[];
  return rows.map(deserializeMessage);
}

/** The waiting outbound copies to an address that starts with `prefix`, counted per address (repository contract). */
export function countOutboundWaiting(db: Database.Database, prefix: string): { recipient: string; count: number; oldestAt: string }[] {
  return db.prepare(
    `SELECT recipientGhii AS recipient, COUNT(*) AS count, MIN(createdAt) AS oldestAt FROM direct_messages
      WHERE direction = 'outbound' AND status IN ('queued', 'failed') AND substr(recipientGhii, 1, ?) = ?
      GROUP BY recipientGhii ORDER BY recipientGhii`,
  ).all(prefix.length, prefix) as { recipient: string; count: number; oldestAt: string }[];
}

/**
 * The messages the attachment sweep has work to do on: an inbound copy still holding an attachment
 * that has neither been duplicated nor expired. The predicate belongs in the query — selecting the
 * 200 oldest rows that had any attachment at all meant the window sat on finished mail from months
 * ago and never reached a recent message, so a held attachment was retried never rather than every
 * minute. Oldest first is right once the filter is: those are the ones closest to expiry.
 */
export function listInboundWithAttachments(db: Database.Database, limit = 200): DirectMessageRecord[] {
  const rows = db.prepare(`
    SELECT * FROM direct_messages
    WHERE direction = 'inbound' AND attachments IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM json_each(direct_messages.attachments) AS a
        WHERE json_extract(a.value, '$.mode') = 'reference'
          AND COALESCE(json_extract(a.value, '$.expired'), 0) = 0
      )
    ORDER BY createdAt ASC LIMIT ?`,
  ).all(limit) as Record<string, unknown>[];
  return rows.map(deserializeMessage);
}

export function setMessageReadReceipt(db: Database.Database, id: string, readAt: string): DirectMessageRecord | null {
  const row = db.prepare('SELECT ownerGhii FROM direct_messages WHERE id = ? AND direction = ?').get(id, 'outbound') as { ownerGhii: string } | undefined;
  if (!row) return null;
  db.prepare("UPDATE direct_messages SET status = 'read', readAt = ? WHERE id = ? AND ownerGhii = ?").run(readAt, id, row.ownerGhii);
  return getDirectMessage(db, id, row.ownerGhii);
}

export function updateMessageAttachments(
  db: Database.Database,
  id: string,
  ownerGhii: string,
  attachments: DirectMessageRecord['attachments'],
): DirectMessageRecord | null {
  const existing = getDirectMessage(db, id, ownerGhii);
  if (!existing) return null;
  db.prepare('UPDATE direct_messages SET attachments = ? WHERE id = ? AND ownerGhii = ?')
    .run(attachments ? JSON.stringify(attachments) : null, id, ownerGhii);
  return getDirectMessage(db, id, ownerGhii);
}

export function deleteDirectMessage(db: Database.Database, id: string, ownerGhii: string): boolean {
  const info = db.prepare('DELETE FROM direct_messages WHERE id = ? AND ownerGhii = ?').run(id, ownerGhii);
  return info.changes > 0;
}

// ── Delivery telemetry ──

function deserializeLog(row: Record<string, unknown>): MessageDeliveryLog {
  const rec: MessageDeliveryLog = {
    id: row.id as string,
    messageId: row.messageId as string,
    origin: row.origin as MessageDeliveryLog['origin'],
    targetNodeId: row.targetNodeId as string,
    status: row.status as MessageDeliveryLog['status'],
    latencyMs: (row.latencyMs as number) ?? 0,
    createdAt: row.createdAt as string,
  };
  if (row.httpStatus != null) rec.httpStatus = row.httpStatus as number;
  if (row.errorMessage) rec.errorMessage = row.errorMessage as string;
  return rec;
}

export function appendMessageDeliveryLog(db: Database.Database, log: MessageDeliveryLog): void {
  db.prepare(
    `INSERT INTO message_delivery_log (id, messageId, origin, targetNodeId, status, httpStatus, errorMessage, latencyMs, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    log.id, log.messageId, log.origin, log.targetNodeId, log.status,
    log.httpStatus ?? null, log.errorMessage ?? null, log.latencyMs, log.createdAt,
  );
}

export function listMessageDeliveryLogs(db: Database.Database, limit = 100): MessageDeliveryLog[] {
  const rows = db.prepare('SELECT * FROM message_delivery_log ORDER BY createdAt DESC LIMIT ?').all(limit) as Record<string, unknown>[];
  return rows.map(deserializeLog);
}

export function getMessageDeliveryStats(db: Database.Database): MessageDeliveryStats {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const byStatus: Record<string, number> = {};
  const byStatus24h: Record<string, number> = {};
  for (const r of db.prepare('SELECT status, COUNT(*) c FROM message_delivery_log GROUP BY status').all() as Array<{ status: string; c: number }>) {
    byStatus[r.status] = r.c;
  }
  for (const r of db.prepare('SELECT status, COUNT(*) c FROM message_delivery_log WHERE createdAt >= ? GROUP BY status').all(since) as Array<{ status: string; c: number }>) {
    byStatus24h[r.status] = r.c;
  }
  const total = (db.prepare('SELECT COUNT(*) c FROM message_delivery_log').get() as { c: number }).c;
  const total24h = (db.prepare('SELECT COUNT(*) c FROM message_delivery_log WHERE createdAt >= ?').get(since) as { c: number }).c;
  const topTargetNodes = (db.prepare(
    `SELECT targetNodeId nodeId, COUNT(*) total,
            SUM(CASE WHEN status IN ('failed','undeliverable') THEN 1 ELSE 0 END) failed
     FROM message_delivery_log GROUP BY targetNodeId ORDER BY total DESC LIMIT 10`,
  ).all() as Array<{ nodeId: string; total: number; failed: number }>).map(r => ({ nodeId: r.nodeId, total: r.total, failed: r.failed ?? 0 }));
  return { total, total24h, byStatus, byStatus24h, topTargetNodes };
}

export function pruneMessageDeliveryLogs(db: Database.Database, keep = 10000): number {
  const info = db.prepare(
    `DELETE FROM message_delivery_log WHERE id NOT IN (
       SELECT id FROM message_delivery_log ORDER BY createdAt DESC LIMIT ?
     )`,
  ).run(keep);
  return info.changes;
}

// ── Group conversations ──
// Only a thread with more than two participants has a row. A pair thread derives its id from the
// two identities and stores nothing, so `getConversation` returning null means "ordinary pair".

function deserializeConversation(row: Record<string, unknown>): ConversationRecord {
  const record: ConversationRecord = {
    id: row.id as string,
    kind: 'group',
    participants: JSON.parse(row.participants as string) as string[],
    createdBy: row.createdBy as string,
    createdAt: row.createdAt as string,
    updatedAt: row.updatedAt as string,
  };
  if (row.subject) record.subject = row.subject as string;
  if (row.alias) record.alias = row.alias as string;
  if (row.remote) record.remote = JSON.parse(row.remote as string) as ConversationRecord['remote'];
  if (row.invited) {
    const invited = JSON.parse(row.invited as string) as string[];
    if (invited.length) record.invited = invited;
  }
  return record;
}

export function createConversation(db: Database.Database, record: ConversationRecord): ConversationRecord {
  db.prepare(
    `INSERT INTO conversations (id, kind, subject, participants, createdBy, alias, remote, invited, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.kind,
    record.subject ?? null,
    JSON.stringify(record.participants),
    record.createdBy,
    record.alias ?? null,
    record.remote ? JSON.stringify(record.remote) : null,
    record.invited?.length ? JSON.stringify(record.invited) : null,
    record.createdAt,
    record.updatedAt,
  );
  return record;
}

export function getConversation(db: Database.Database, id: string): ConversationRecord | null {
  const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? deserializeConversation(row) : null;
}

export function updateConversation(
  db: Database.Database,
  id: string,
  updates: ConversationUpdate,
): ConversationRecord | null {
  const existing = getConversation(db, id);
  if (!existing) return null;
  db.prepare(
    `UPDATE conversations
     SET participants = COALESCE(?, participants), invited = COALESCE(?, invited),
         createdBy = COALESCE(?, createdBy), subject = COALESCE(?, subject),
         alias = COALESCE(?, alias), updatedAt = ?
     WHERE id = ?`,
  ).run(
    updates.participants ? JSON.stringify(updates.participants) : null,
    // An empty list is written as '[]', not NULL, because NULL means "leave it" in this statement.
    updates.invited ? JSON.stringify(updates.invited) : null,
    updates.createdBy ?? null,
    updates.subject ?? null,
    updates.alias ?? null,
    new Date().toISOString(),
    id,
  );
  return getConversation(db, id);
}

/** Whether any mailbox holds a message under this conversation id. */
export function conversationIdInUse(db: Database.Database, conversationId: string): boolean {
  return !!db.prepare('SELECT 1 FROM direct_messages WHERE conversationId = ? LIMIT 1').get(conversationId);
}

/** Group threads in id order, after the id `after`. */
export function listConversationRecords(db: Database.Database, opts: { after?: string; limit?: number } = {}): ConversationRecord[] {
  const rows = db.prepare('SELECT * FROM conversations WHERE id > ? ORDER BY id ASC LIMIT ?')
    .all(opts.after ?? '', Math.min(Math.max(1, opts.limit ?? 200), 1000)) as Record<string, unknown>[];
  return rows.map(deserializeConversation);
}

/**
 * Every group thread `identity` participates in, newest first.
 *
 * Membership is a JSON array, so the match is a LIKE on the serialised form with the quotes
 * included: `"alice@node"` cannot match `"alice@node-2"` the way a bare substring would.
 */
export function listConversationsForParticipant(db: Database.Database, identity: string): ConversationRecord[] {
  const needle = `%${JSON.stringify(identity)}%`;
  const rows = db.prepare(
    'SELECT * FROM conversations WHERE participants LIKE ? ORDER BY updatedAt DESC',
  ).all(needle) as Record<string, unknown>[];
  return rows.map(deserializeConversation);
}

/**
 * The same lookup for many identities in one statement per 400 of them (one per identity was 81
 * statements at 80 agents; e2e-query-budget). A row is given to each identity its parsed membership
 * names exactly, newest first, as the single lookup gives it.
 */
export function listConversationsForParticipantsAll(db: Database.Database, identities: readonly string[]): Record<string, ConversationRecord[]> {
  const out: Record<string, ConversationRecord[]> = {};
  for (const identity of identities) out[identity] = [];
  const wanted = new Set(identities);
  const seen = new Set<string>();
  const found: ConversationRecord[] = [];
  for (let i = 0; i < identities.length; i += 400) {
    const chunk = identities.slice(i, i + 400);
    const rows = db.prepare(
      `SELECT * FROM conversations WHERE ${chunk.map(() => 'participants LIKE ?').join(' OR ')} ORDER BY updatedAt DESC`,
    ).all(...chunk.map(id => `%${JSON.stringify(id)}%`)) as Record<string, unknown>[];
    for (const row of rows) {
      const c = deserializeConversation(row);
      if (!seen.has(c.id)) { seen.add(c.id); found.push(c); }
    }
  }
  found.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  for (const c of found) for (const p of c.participants ?? []) if (wanted.has(p)) out[p].push(c);
  return out;
}

/**
 * Every group thread with an open invitation for `mailboxGhii` itself or for one of its agents
 * (`bot#alice@node`), newest first. The LIKE narrows the rows; the exact test on the parsed list is
 * what decides, so `alice@node` never matches `malice@node` or `alice@node-2`.
 */
export function listConversationsInvitingMailbox(db: Database.Database, mailboxGhii: string, opts: { limit?: number } = {}): ConversationRecord[] {
  const limit = Math.min(Math.max(1, opts.limit ?? 100), 500);
  // The LIKE can admit a near namesake, which the exact test below drops, so the SQL reads a margin
  // over the limit rather than exactly it.
  const rows = db.prepare(
    'SELECT * FROM conversations WHERE invited LIKE ? ORDER BY updatedAt DESC LIMIT ?',
  ).all(`%${mailboxGhii}"%`, limit * 2) as Record<string, unknown>[];
  return rows.map(deserializeConversation)
    .filter(c => (c.invited ?? []).some(i => i === mailboxGhii || i.endsWith(`#${mailboxGhii}`)))
    .slice(0, limit);
}

/** @see DirectMessageRepository.listIdentitiesNamedInConversations */
export function listIdentitiesNamedInConversations(db: Database.Database, nodeId: string): { conversationId: string; identity: string }[] {
  const rows = db.prepare(`
    SELECT conversations.id AS conversationId, p.value AS identity FROM conversations, json_each(conversations.participants) AS p
    UNION SELECT conversations.id, i.value FROM conversations, json_each(conversations.invited) AS i WHERE conversations.invited IS NOT NULL
    UNION SELECT conversations.id, createdBy FROM conversations`).all() as { conversationId: string; identity: string }[];
  const key = (r: { conversationId: string; identity: string }) => `${r.identity} ${r.conversationId}`;
  return rows.filter(r => r.identity.endsWith(`@${nodeId}`)).sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

// ── Contact consent ──

export function getContact(db: Database.Database, ownerGhii: string, contactId: string): ContactConsentRecord | null {
  const row = db.prepare('SELECT * FROM contact_consents WHERE ownerGhii = ? AND contactId = ?').get(ownerGhii, contactId) as Record<string, unknown> | undefined;
  return row ? deserializeContact(row) : null;
}

export function setContactState(
  db: Database.Database,
  ownerGhii: string,
  contactId: string,
  state: ContactConsentRecord['state'],
  firstMessageId?: string,
  origin?: ContactConsentRecord['origin'],
): ContactConsentRecord {
  const now = new Date().toISOString();
  const existing = getContact(db, ownerGhii, contactId);
  if (existing) {
    // Omitted origin keeps the row's origin — the DM gate must never downgrade a saved contact.
    db.prepare('UPDATE contact_consents SET state = ?, firstMessageId = COALESCE(?, firstMessageId), origin = COALESCE(?, origin), updatedAt = ? WHERE ownerGhii = ? AND contactId = ?')
      .run(state, firstMessageId ?? null, origin ?? null, now, ownerGhii, contactId);
  } else {
    db.prepare('INSERT INTO contact_consents (ownerGhii, contactId, state, firstMessageId, origin, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(ownerGhii, contactId, state, firstMessageId ?? null, origin ?? 'message', now, now);
  }
  return getContact(db, ownerGhii, contactId)!;
}

/** setContactState, only while the stored row allows it: a block stays, and an accepted contact is not
 *  set back to pending. Answers the row as it is after the call. */
export function settleContactState(
  db: Database.Database,
  ownerGhii: string,
  contactId: string,
  state: 'accepted' | 'pending',
  firstMessageId?: string,
  origin?: ContactConsentRecord['origin'],
): ContactConsentRecord {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO contact_consents (ownerGhii, contactId, state, firstMessageId, origin, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (ownerGhii, contactId) DO UPDATE SET state = excluded.state,
      firstMessageId = COALESCE(excluded.firstMessageId, firstMessageId), origin = COALESCE(?, origin), updatedAt = excluded.updatedAt
    WHERE state = 'pending' OR (state = 'accepted' AND excluded.state = 'accepted')`)
    .run(ownerGhii, contactId, state, firstMessageId ?? null, origin ?? 'message', now, now, origin ?? null);
  return getContact(db, ownerGhii, contactId)!;
}

/** The accepted contacts of every account, by owner and contact, after the row `after` names. */
export function listAcceptedContacts(
  db: Database.Database, opts: { after?: { ownerGhii: string; contactId: string }; limit?: number } = {},
): ContactConsentRecord[] {
  const rows = db.prepare(`SELECT * FROM contact_consents WHERE state = 'accepted' AND (ownerGhii, contactId) > (?, ?)
    ORDER BY ownerGhii ASC, contactId ASC LIMIT ?`)
    .all(opts.after?.ownerGhii ?? '', opts.after?.contactId ?? '', Math.min(Math.max(1, opts.limit ?? 200), 1000)) as Record<string, unknown>[];
  return rows.map(deserializeContact);
}

export function deleteContact(db: Database.Database, ownerGhii: string, contactId: string): boolean {
  const result = db.prepare('DELETE FROM contact_consents WHERE ownerGhii = ? AND contactId = ?').run(ownerGhii, contactId);
  return result.changes > 0;
}

export function listContacts(
  db: Database.Database,
  ownerGhii: string,
  opts?: { state?: ContactConsentRecord['state'] },
): ContactConsentRecord[] {
  let whereSql = 'WHERE ownerGhii = ?';
  const params: unknown[] = [ownerGhii];
  if (opts?.state) {
    whereSql += ' AND state = ?';
    params.push(opts.state);
  }
  const rows = db.prepare(`SELECT * FROM contact_consents ${whereSql} ORDER BY updatedAt DESC`).all(...params) as Record<string, unknown>[];
  return rows.map(deserializeContact);
}
