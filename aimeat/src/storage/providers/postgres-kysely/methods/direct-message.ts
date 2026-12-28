/**
 * @file src/storage/providers/postgres-kysely/methods/direct-message.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Direct-message domain for the Postgres+Kysely backend (DirectMessage / ContactConsent /
 *   MessageDeliveryLog). Backs human↔human (GHII) messaging + federation: the classic mailbox model
 *   (each side stores its own copy sharing mid/conversationId), inbox/conversation/thread listing,
 *   delivery + read lifecycle, per-pair contact consent (first-contact gate), and operator delivery
 *   telemetry. Translated 1:1 from the Prisma implementation (providers/mongodb/methods/messaging.ts):
 *   `id` is the composite mailbox-copy key `${mid}::${ownerGhii}`, `mid` the message uuid.
 * @version-history
 *   2026-12-28 — The contact origin 'claimed' reads as firstMessageUnstored (security review portion 85, D-4).
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-26 — deleteContact takes `asRead` (security review portion 77).
 *   2026-12-25 — eraseNamedPlaces takes the erasure's pseudonym, for the names in other people's records
 *     (security review portion 59, C3).
 *   2026-12-25 — The retry lists give every account its share (retry-turns.ts, F-de32764715) and read any
 *     value of `expired` (F-a0c4099268); changeMessageAttachments; markMessageRead leaves the delivery
 *     state of the sender's own copy (F-a8093bfd30); listConversationsInvitingMailbox pages by id
 *     (F-735a81df22) (security review portion 59).
 *   2026-12-24 — createDirectMessage and settleContactState take an account hold (account-hold.ts;
 *     security review, item 51.4a).
 *   2026-12-24 — countOutboundWaiting (Jouni, 2026-12-24).
 *   2026-12-23 — listDmsAddressedTo takes `since`, when the agent that reads came to be (security review
 *     portion 31, D6).
 *   2026-12-22 — listIdentitiesNamedInConversations (security review portion 31, round 11).
 *   2026-12-22 — settleContactState (security review portion 37, F-244f9e874c).
 *   2026-12-22 — changeConversation (the row is locked for the change), conversationIdInUse,
 *     listConversationRecords, listAcceptedContacts and deleteReactionsOfMessage (security review portion 32). Parity with SQLite.
 *   2026-12-16 — listDmsAddressedTo takes `before`: a stopped agent's own DM inbox ends at its stop
 *     (security review portion 20). Parity with the SQLite repo.
 *   v1.10.0 — 2026-11-09 — listConversationsForParticipants: many identities' group threads in one query.
 *   v1.9.0 — 2026-10-26 — Reactions on a single message ("DirectMessageReaction", migration 0118) and
 *     listDirectMessageCopies (every copy by "mid"). Parity with the SQLite repo.
 *   v1.8.0 — 2026-10-21 — Group chat: a conversation's open invitations (`invited`, migration 0111),
 *     updateConversation writes them and the manager (`createdBy`), listConversationsInvitingMailbox
 *     reads them. Parity with the SQLite repo.
 *   v1.7.0 — 2026-10-17 — sentByAgent / sentByAgentName on the message, and lastSentByAgent on both
 *     conversation-list reads (migration 0105).
 *   v1.6.0 — 2026-09-13 — Both conversation-list reads carry lastForeignAt (the newest message not
 *     written by the account's own agents) and the thread's opener, for the Messages list's archive
 *     and rules. Parity with the SQLite repo.
 *   v1.5.0 — 2026-09-06 — Both conversation-list reads select the last message's broadcastId, so the
 *     owner's list can fold the copies of one broadcast into one row.
 *   v1.4.0 — 2026-08-22 — Unread is ownerReadAt-based: `senderGhii <> ownerGhii AND ownerReadAt IS
 *     NULL` in all three counts, and markConversationRead stamps it in a SECOND statement so the
 *     read receipt stays inbound-only. `readAt` on that row is the RECIPIENT's read receipt, so the badge was cleared by somebody else's reading and could not be cleared by the owner's without faking one.
 *   v1.3.0 — 2026-08-22 — lastSenderGhii on both conversation summaries; listDmsAddressedTo honours
 *     groupScope (the thread's rows in this identity's mailbox, minus what it sent itself).
 *   v1.2.0 — 2026-07-16 — Add getDirectMessagesByIds batch (Phase 3): many messages by id under one owner.
 *   v1.1.0 — 2026-07-16 — Add listConversationsForOwners batch (Phase 3): conversations list for many owners
 *     in 3 window-function queries, collapsing the route's owner + per-agent fan-out.
 *   v1.0.0 — 2026-07-15 — Phase 5: direct messages on Postgres+Kysely.
 */
import { sql } from 'kysely';
import type { Kysely, RawBuilder, Selectable } from 'kysely';
import type { DirectMessageRecord, ContactConsentRecord, ContactOriginWrite, ConversationRecord, MessageDeliveryLog, MessageDeliveryStats, MessageReactionRecord } from '../../../interface.js';
import type { AttachmentsChange, ConversationSummary, ConversationUpdate } from '../../../repositories/direct-message.repository.js';
import { retryTurn } from '../../../retry-turns.js';
import { erasedPartyPseudonym } from '../../../erased-party.js';
import type { DB, DirectMessage, ContactConsent, Conversation as ConversationRow, JsonValue, MessageDeliveryLog as MessageDeliveryLogRow } from '../db-types.js';
import type { AccountHold } from '../../../account-hold.js';
import { writeHeld } from './account-hold.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';
import { eraseNamedPlacesDb } from './account-records-erasure.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

/**
 * The newest message in a thread NOT written by the account's own agents or apps, as an aggregate
 * over one ("ownerGhii", "conversationId") group. The account is the mailbox itself for a person
 * (`alice@node`) and the part after `#` for an agent's own mailbox (`bot#alice@node`); a sender is one
 * of its own when it ends in `#` + that account. RIGHT() rather than LIKE, because an account name may
 * hold `_`, which LIKE reads as a wildcard. Mirrors LAST_FOREIGN_AT_SQL in the SQLite repo.
 */
const ACCOUNT_OF_MAILBOX_SQL = sql.raw(`COALESCE(NULLIF(SPLIT_PART("ownerGhii", '#', 2), ''), "ownerGhii")`);
const LAST_FOREIGN_AT_SQL = sql`MAX(CASE WHEN RIGHT("senderGhii", LENGTH(${ACCOUNT_OF_MAILBOX_SQL}) + 1) = '#' || ${ACCOUNT_OF_MAILBOX_SQL} THEN NULL ELSE "createdAt" END)`;
/** Unread messages addressed to the mailbox itself, not to one of its agents. In a person's mailbox
 *  the copies of their agents' traffic with each other count as unread too, and that is not a
 *  message waiting for the person. Mirrors UNREAD_TO_OWNER_SQL in the SQLite repo. */
const UNREAD_TO_OWNER_SQL = sql`SUM(CASE WHEN "senderGhii" <> "ownerGhii" AND "ownerReadAt" IS NULL AND "recipientGhii" = "ownerGhii" THEN 1 ELSE 0 END)`;

/** Composite _id for one mailbox copy of a message (sender + recipient each store their own row). */
const dmDocId = (mid: string, ownerGhii: string): string => `${mid}::${ownerGhii}`;
/** Composite _id for a per-pair contact-consent record. */
const contactDocId = (ownerGhii: string, contactId: string): string => `${ownerGhii}::${contactId}`;

function toDirectMessageRecord(r: Selectable<DirectMessage>): DirectMessageRecord {
  const record: DirectMessageRecord = {
    id: r.mid,
    ownerGhii: r.ownerGhii,
    conversationId: r.conversationId,
    senderGhii: r.senderGhii,
    recipientGhii: r.recipientGhii,
    body: r.body ?? '',
    status: r.status as DirectMessageRecord['status'],
    direction: r.direction as DirectMessageRecord['direction'],
    origin: r.origin as DirectMessageRecord['origin'],
    originNodeId: r.originNodeId,
    createdAt: iso(r.createdAt),
  };
  if (r.subject) record.subject = r.subject;
  if (r.attachments) record.attachments = r.attachments as unknown as DirectMessageRecord['attachments'];
  if (r.interactive) record.interactive = r.interactive as unknown as DirectMessageRecord['interactive'];
  if (r.broadcastId) record.broadcastId = r.broadcastId;
  if (r.respondable != null) record.respondable = r.respondable;
  if (r.kind) record.kind = r.kind as DirectMessageRecord['kind'];
  if (r.replyToId) record.replyToId = r.replyToId;
  if (r.error) record.error = r.error;
  if (r.aiProvenanceId) record.aiProvenanceId = r.aiProvenanceId;
  if (r.sentByAgent) record.sentByAgent = r.sentByAgent;
  if (r.sentByAgentName) record.sentByAgentName = r.sentByAgentName;
  if (r.deliveredAt) record.deliveredAt = iso(r.deliveredAt);
  if (r.readAt) record.readAt = iso(r.readAt);
  if (r.ownerReadAt) record.ownerReadAt = iso(r.ownerReadAt);
  return record;
}

function toConversationRecord(r: Selectable<ConversationRow>): ConversationRecord {
  const record: ConversationRecord = {
    id: r.id,
    kind: 'group',
    participants: (r.participants ?? []) as unknown as string[],
    createdBy: r.createdBy,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
  if (r.subject) record.subject = r.subject;
  if (r.alias) record.alias = r.alias;
  if (r.remote) record.remote = r.remote as unknown as ConversationRecord['remote'];
  const invited = (r.invited ?? []) as unknown as string[];
  if (invited.length) record.invited = invited;
  return record;
}

function toContactRecord(r: Selectable<ContactConsent>): ContactConsentRecord {
  const record: ContactConsentRecord = {
    ownerGhii: r.ownerGhii,
    contactId: r.contactId,
    state: r.state as ContactConsentRecord['state'],
    origin: r.origin === 'saved' ? 'saved' : 'message',
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
  if (r.firstMessageId) record.firstMessageId = r.firstMessageId;
  if (r.origin === 'claimed') record.firstMessageUnstored = true;
  return record;
}

function toMessageDeliveryLog(r: Selectable<MessageDeliveryLogRow>): MessageDeliveryLog {
  const rec: MessageDeliveryLog = {
    id: r.id, messageId: r.messageId, origin: r.origin as MessageDeliveryLog['origin'], targetNodeId: r.targetNodeId,
    status: r.status as MessageDeliveryLog['status'], latencyMs: r.latencyMs ?? 0, createdAt: iso(r.createdAt),
  };
  if (r.httpStatus != null) rec.httpStatus = r.httpStatus;
  if (r.errorMessage) rec.errorMessage = r.errorMessage;
  return rec;
}

/**
 * The rows that `where` names, one round of them, oldest first: every account, a person with their
 * agents, gets its share of the window (retry-turns.ts). Mirrors oneRound in the SQLite repo.
 */
async function oneRound(db: Kysely<DB>, where: RawBuilder<boolean>, limit: number, round: number): Promise<DirectMessageRecord[]> {
  const counted = await db.selectFrom('DirectMessage')
    .select(sql<string>`count(DISTINCT ${ACCOUNT_OF_MAILBOX_SQL})`.as('n')).where(where).executeTakeFirst();
  const accounts = Number(counted?.n ?? 0);
  if (accounts === 0) return [];
  const { first, skip } = retryTurn(accounts, round, limit);
  const taken = sql<string>`(
    SELECT "id" FROM (
      SELECT "id",
        DENSE_RANK() OVER (ORDER BY ${ACCOUNT_OF_MAILBOX_SQL}) - 1 AS a,
        ROW_NUMBER() OVER (PARTITION BY ${ACCOUNT_OF_MAILBOX_SQL} ORDER BY "createdAt", "id") - 1 AS r,
        COUNT(*) OVER (PARTITION BY ${ACCOUNT_OF_MAILBOX_SQL}) AS n
      FROM "DirectMessage" WHERE ${where}
    ) AS numbered
    WHERE a >= ${first}::bigint ORDER BY MOD(MOD(r - ${skip}::bigint, n) + n, n), a LIMIT ${limit}::bigint
  )`;
  const rows = await db.selectFrom('DirectMessage').selectAll().where('id', 'in', taken)
    .orderBy('createdAt', 'asc').orderBy('id', 'asc').execute();
  return rows.map(toDirectMessageRecord);
}

export const directMessageMethods = {
  // ── Messages ──
  async createDirectMessage(this: PostgresKyselyStorage, message: DirectMessageRecord, hold?: AccountHold<DirectMessageRecord>): Promise<DirectMessageRecord | null> {
    return writeHeld(this, message, hold, async record => {
      await this.db.insertInto('DirectMessage').values({
        id: dmDocId(record.id, record.ownerGhii), mid: record.id, ownerGhii: record.ownerGhii, conversationId: record.conversationId,
        subject: record.subject ?? null, senderGhii: record.senderGhii, recipientGhii: record.recipientGhii, body: record.body,
        attachments: jsonb(record.attachments ?? null), interactive: jsonb(record.interactive ?? null), broadcastId: record.broadcastId ?? null,
        respondable: record.respondable ?? null, kind: record.kind ?? null, status: record.status, direction: record.direction, replyToId: record.replyToId ?? null,
        origin: record.origin, originNodeId: record.originNodeId, error: record.error ?? null,
        aiProvenanceId: record.aiProvenanceId ?? null,
        sentByAgent: record.sentByAgent ?? null, sentByAgentName: record.sentByAgentName ?? null,
        createdAt: new Date(record.createdAt),
        deliveredAt: record.deliveredAt ? new Date(record.deliveredAt) : null, readAt: record.readAt ? new Date(record.readAt) : null,
        ownerReadAt: record.ownerReadAt ? new Date(record.ownerReadAt) : null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any).execute();
      return record;
    });
  },

  async getDirectMessage(this: PostgresKyselyStorage, id: string, ownerGhii: string): Promise<DirectMessageRecord | null> {
    const r = await this.db.selectFrom('DirectMessage').selectAll().where('id', '=', dmDocId(id, ownerGhii)).executeTakeFirst();
    return r ? toDirectMessageRecord(r) : null;
  },

  // BULK (Phase 3) — many messages by id under one owner mailbox in ONE `id IN (…)` query (PG `id` = mid::owner).
  async getDirectMessagesByIds(this: PostgresKyselyStorage, ids: string[], ownerGhii: string): Promise<DirectMessageRecord[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.selectFrom('DirectMessage').selectAll().where('id', 'in', ids.map(id => dmDocId(id, ownerGhii))).execute();
    return rows.map(toDirectMessageRecord);
  },

  async listDirectMessageCopies(this: PostgresKyselyStorage, id: string): Promise<DirectMessageRecord[]> {
    const rows = await this.db.selectFrom('DirectMessage').selectAll().where('mid', '=', id).orderBy('createdAt').orderBy('id').execute();
    return rows.map(toDirectMessageRecord);
  },

  // ── Reactions (migration 0118) ──

  async addMessageReaction(this: PostgresKyselyStorage, r: MessageReactionRecord): Promise<boolean> {
    const out = await this.db.insertInto('DirectMessageReaction')
      .values({ messageId: r.messageId, reaction: r.reaction, reactorGhii: r.reactorGhii, byAgent: r.byAgent ?? null, createdAt: new Date(r.createdAt) })
      .onConflict(oc => oc.columns(['messageId', 'reaction', 'reactorGhii']).doNothing())
      .executeTakeFirst();
    return Number(out.numInsertedOrUpdatedRows ?? 0) > 0;
  },

  async removeMessageReaction(this: PostgresKyselyStorage, messageId: string, reaction: string, reactorGhii: string): Promise<boolean> {
    const out = await this.db.deleteFrom('DirectMessageReaction')
      .where('messageId', '=', messageId).where('reaction', '=', reaction).where('reactorGhii', '=', reactorGhii)
      .executeTakeFirst();
    return Number(out.numDeletedRows ?? 0) > 0;
  },

  async deleteReactionsOfMessage(this: PostgresKyselyStorage, messageId: string): Promise<number> {
    const out = await this.db.deleteFrom('DirectMessageReaction').where('messageId', '=', messageId).executeTakeFirst();
    return Number(out.numDeletedRows ?? 0);
  },

  async listMessageReactions(this: PostgresKyselyStorage, messageIds: string[], opts?: { limit?: number }): Promise<MessageReactionRecord[]> {
    if (messageIds.length === 0) return [];
    const rows = await this.db.selectFrom('DirectMessageReaction').selectAll()
      .where('messageId', 'in', messageIds).orderBy('createdAt', 'asc').orderBy('reactorGhii', 'asc')
      .limit(opts?.limit ?? 5000).execute();
    return rows.map(r => ({
      messageId: r.messageId, reaction: r.reaction, reactorGhii: r.reactorGhii,
      ...(r.byAgent ? { byAgent: r.byAgent } : {}),
      createdAt: iso(r.createdAt),
    }));
  },

  async listInbox(this: PostgresKyselyStorage, ownerGhii: string, opts?: { unreadOnly?: boolean; page?: number; perPage?: number }): Promise<{ messages: DirectMessageRecord[]; total: number; unread: number }> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 20;
    let base = this.db.selectFrom('DirectMessage').where('ownerGhii', '=', ownerGhii).where('direction', '=', 'inbound');
    if (opts?.unreadOnly) base = base.where('readAt', 'is', null);
    const rows = await base.selectAll().orderBy('createdAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    const totalRow = await base.select(this.db.fn.countAll<number>().as('n')).executeTakeFirst();
    const unreadRow = await this.db.selectFrom('DirectMessage').select(this.db.fn.countAll<number>().as('n'))
      .where('ownerGhii', '=', ownerGhii).whereRef('senderGhii', '<>', 'ownerGhii').where('ownerReadAt', 'is', null).executeTakeFirst();
    return { messages: rows.map(toDirectMessageRecord), total: Number(totalRow?.n ?? 0), unread: Number(unreadRow?.n ?? 0) };
  },

  async listConversation(this: PostgresKyselyStorage, ownerGhii: string, conversationId: string, opts?: { page?: number; perPage?: number }): Promise<{ messages: DirectMessageRecord[]; total: number }> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 50;
    const base = this.db.selectFrom('DirectMessage').where('ownerGhii', '=', ownerGhii).where('conversationId', '=', conversationId);
    const rows = await base.selectAll().orderBy('createdAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    const totalRow = await base.select(this.db.fn.countAll<number>().as('n')).executeTakeFirst();
    return { messages: rows.map(toDirectMessageRecord), total: Number(totalRow?.n ?? 0) };
  },

  async listDmsAddressedTo(this: PostgresKyselyStorage, recipientGhii: string, opts?: { page?: number; perPage?: number; groupScope?: { mailboxGhii: string; conversationIds: string[] }; before?: string; since?: string }): Promise<{ messages: DirectMessageRecord[]; total: number }> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 20;
    const group = opts?.groupScope;
    // A group message is addressed to the THREAD, so the recipient match below never finds one. When the
    // caller has established membership, the thread's rows in this identity's mailbox count as addressed
    // to it — minus what it sent itself, which belongs in a sent view and not in an inbox.
    const addressed = this.db.selectFrom('DirectMessage').where(eb => {
      const direct = eb.and([
        eb('recipientGhii', '=', recipientGhii), eb('direction', '=', 'inbound'),
        // `since`: when the agent came to be (services/agent-record/dm-since.ts). The group part below is not cut by it.
        ...(opts?.since ? [sql<boolean>`(CASE WHEN "origin" = 'federation' THEN COALESCE("deliveredAt", "createdAt") ELSE "createdAt" END) >= ${new Date(opts.since)}`] : []),
      ]);
      if (!group?.conversationIds.length) return direct;
      return eb.or([direct, eb.and([
        eb('ownerGhii', '=', group.mailboxGhii),
        eb('conversationId', 'in', group.conversationIds),
        eb('senderGhii', '<>', recipientGhii),
      ])]);
    });
    // `before`: a stopped agent's own inbox ends at its stop (services/agent/dm-reads.ts).
    const base = opts?.before ? addressed.where('createdAt', '<', new Date(opts.before)) : addressed;
    const rows = await base.selectAll().orderBy('createdAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    const totalRow = await base.select(this.db.fn.countAll<number>().as('n')).executeTakeFirst();
    return { messages: rows.map(toDirectMessageRecord), total: Number(totalRow?.n ?? 0) };
  },

  async listAgentDmThread(this: PostgresKyselyStorage, agentGaii: string, conversationId: string, opts?: { page?: number; perPage?: number }): Promise<{ messages: DirectMessageRecord[]; total: number }> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 50;
    // Agent's own sent copies (ownerGhii=agent, outbound) + inbound copies addressed to it. No overlap.
    const base = this.db.selectFrom('DirectMessage').where('conversationId', '=', conversationId).where(eb => eb.or([
      eb.and([eb('ownerGhii', '=', agentGaii), eb('direction', '=', 'outbound')]),
      eb.and([eb('recipientGhii', '=', agentGaii), eb('direction', '=', 'inbound')]),
    ]));
    const rows = await base.selectAll().orderBy('createdAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    const totalRow = await base.select(this.db.fn.countAll<number>().as('n')).executeTakeFirst();
    return { messages: rows.map(toDirectMessageRecord), total: Number(totalRow?.n ?? 0) };
  },

  async listDmsByBroadcast(this: PostgresKyselyStorage, broadcastId: string, ownerGhii: string): Promise<DirectMessageRecord[]> {
    const rows = await this.db.selectFrom('DirectMessage').selectAll()
      .where('broadcastId', '=', broadcastId).where('ownerGhii', '=', ownerGhii).orderBy('createdAt', 'asc').execute();
    return rows.map(toDirectMessageRecord);
  },

  async listConversations(this: PostgresKyselyStorage, ownerGhii: string): Promise<ConversationSummary[]> {
    const groups = await this.db.selectFrom('DirectMessage')
      .select(['conversationId', this.db.fn.countAll<number>().as('messageCount'), sql<Date | null>`max("createdAt")`.as('updatedAt'),
        sql<Date | null>`${LAST_FOREIGN_AT_SQL}`.as('lastForeignAt'), sql<string | number | null>`${UNREAD_TO_OWNER_SQL}`.as('unreadToOwner')])
      .where('ownerGhii', '=', ownerGhii).groupBy('conversationId').execute();

    const results: ConversationSummary[] = [];
    for (const g of groups) {
      const last = await this.db.selectFrom('DirectMessage').select(['body', 'direction', 'senderGhii', 'recipientGhii', 'broadcastId', 'sentByAgent', 'sentByAgentName'])
        .where('ownerGhii', '=', ownerGhii).where('conversationId', '=', g.conversationId).orderBy('createdAt', 'desc').limit(1).executeTakeFirst();
      const unreadRow = await this.db.selectFrom('DirectMessage').select(this.db.fn.countAll<number>().as('n'))
        .where('ownerGhii', '=', ownerGhii).where('conversationId', '=', g.conversationId).whereRef('senderGhii', '<>', 'ownerGhii').where('ownerReadAt', 'is', null).executeTakeFirst();
      // Thread subject = the one set on the message that opened it (earliest non-null subject).
      const subj = await this.db.selectFrom('DirectMessage').select('subject')
        .where('ownerGhii', '=', ownerGhii).where('conversationId', '=', g.conversationId).where('subject', 'is not', null).orderBy('createdAt', 'asc').limit(1).executeTakeFirst();
      const open = await this.db.selectFrom('DirectMessage').select(['senderGhii', 'recipientGhii', 'createdAt', 'kind'])
        .where('ownerGhii', '=', ownerGhii).where('conversationId', '=', g.conversationId).orderBy('createdAt', 'asc').orderBy('id', 'asc').limit(1).executeTakeFirst();
      const lastDirection = (last?.direction ?? 'inbound') as 'inbound' | 'outbound';
      results.push({
        conversationId: g.conversationId,
        peerGhii: last ? (lastDirection === 'inbound' ? last.senderGhii : last.recipientGhii) : '',
        subject: subj?.subject ?? undefined,
        lastMessage: last?.body ?? '',
        lastDirection,
        lastSenderGhii: last?.senderGhii ?? '',
        ...(last?.sentByAgent ? { lastSentByAgent: last.sentByAgent, lastSentByAgentName: last.sentByAgentName ?? undefined } : {}),
        messageCount: Number(g.messageCount ?? 0),
        unread: Number(unreadRow?.n ?? 0),
        updatedAt: g.updatedAt ? iso(g.updatedAt) : '',
        broadcastId: last?.broadcastId ?? undefined,
        lastForeignAt: g.lastForeignAt ? iso(g.lastForeignAt) : undefined,
        unreadToOwner: Number(g.unreadToOwner ?? 0),
        openedBy: open?.senderGhii,
        openedTo: open?.recipientGhii,
        openedAt: open?.createdAt ? iso(open.createdAt) : undefined,
        ...(open?.kind ? { openedKind: open.kind as ConversationSummary['openedKind'] } : {}),
      });
    }
    results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return results;
  },

  // BULK (Phase 3) — the conversations list for MANY owners in ONE grouped aggregate + ONE last-message +
  // ONE subject query (window functions), independent of owner count. Same per-thread rules as
  // listConversations (peer from the newest row's direction, earliest non-null subject, inbound-unread
  // count), keyed by ownerGhii so the route's owner + per-agent fan-out collapses to this one call.
  async listConversationsForOwners(this: PostgresKyselyStorage, ownerGhiis: string[]): Promise<Record<string, ConversationSummary[]>> {
    if (ownerGhiis.length === 0) return {};
    const owners = sql.join(ownerGhiis);
    const groups = await sql<{ ownerGhii: string; conversationId: string; messageCount: string | number; updatedAt: Date | string | null; unread: string | number; lastForeignAt: Date | string | null; unreadToOwner: string | number | null }>`
      SELECT "ownerGhii", "conversationId", COUNT(*) AS "messageCount", MAX("createdAt") AS "updatedAt",
             SUM(CASE WHEN "senderGhii" <> "ownerGhii" AND "ownerReadAt" IS NULL THEN 1 ELSE 0 END) AS "unread",
             ${LAST_FOREIGN_AT_SQL} AS "lastForeignAt", ${UNREAD_TO_OWNER_SQL} AS "unreadToOwner"
      FROM "DirectMessage" WHERE "ownerGhii" IN (${owners})
      GROUP BY "ownerGhii", "conversationId"
    `.execute(this.db);
    if (groups.rows.length === 0) return {};

    const lasts = await sql<{ ownerGhii: string; conversationId: string; body: string; direction: 'inbound' | 'outbound'; senderGhii: string; recipientGhii: string; broadcastId: string | null; sentByAgent: string | null; sentByAgentName: string | null }>`
      SELECT "ownerGhii", "conversationId", "body", "direction", "senderGhii", "recipientGhii", "broadcastId", "sentByAgent", "sentByAgentName" FROM (
        SELECT "ownerGhii", "conversationId", "body", "direction", "senderGhii", "recipientGhii", "broadcastId", "sentByAgent", "sentByAgentName",
               ROW_NUMBER() OVER (PARTITION BY "ownerGhii", "conversationId" ORDER BY "createdAt" DESC, "id" DESC) AS rn
        FROM "DirectMessage" WHERE "ownerGhii" IN (${owners})
      ) t WHERE rn = 1
    `.execute(this.db);
    const subjects = await sql<{ ownerGhii: string; conversationId: string; subject: string }>`
      SELECT "ownerGhii", "conversationId", "subject" FROM (
        SELECT "ownerGhii", "conversationId", "subject",
               ROW_NUMBER() OVER (PARTITION BY "ownerGhii", "conversationId" ORDER BY "createdAt" ASC, "id" ASC) AS rn
        FROM "DirectMessage" WHERE "ownerGhii" IN (${owners}) AND "subject" IS NOT NULL
      ) t WHERE rn = 1
    `.execute(this.db);
    // The opener: the first row this mailbox holds in the thread.
    const opens = await sql<{ ownerGhii: string; conversationId: string; senderGhii: string; recipientGhii: string; createdAt: Date | string; kind: string | null }>`
      SELECT "ownerGhii", "conversationId", "senderGhii", "recipientGhii", "createdAt", "kind" FROM (
        SELECT "ownerGhii", "conversationId", "senderGhii", "recipientGhii", "createdAt", "kind",
               ROW_NUMBER() OVER (PARTITION BY "ownerGhii", "conversationId" ORDER BY "createdAt" ASC, "id" ASC) AS rn
        FROM "DirectMessage" WHERE "ownerGhii" IN (${owners})
      ) t WHERE rn = 1
    `.execute(this.db);

    const ck = (o: string, c: string) => `${o} ${c}`;
    const lastBy = new Map(lasts.rows.map(l => [ck(l.ownerGhii, l.conversationId), l]));
    const subjBy = new Map(subjects.rows.map(s => [ck(s.ownerGhii, s.conversationId), s.subject]));
    const openBy = new Map(opens.rows.map(o => [ck(o.ownerGhii, o.conversationId), o]));

    const out: Record<string, ConversationSummary[]> = {};
    for (const g of groups.rows) {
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
        messageCount: Number(g.messageCount ?? 0),
        unread: Number(g.unread ?? 0),
        updatedAt: g.updatedAt ? iso(g.updatedAt) : '',
        broadcastId: last?.broadcastId ?? undefined,
        lastForeignAt: g.lastForeignAt ? iso(g.lastForeignAt) : undefined,
        unreadToOwner: Number(g.unreadToOwner ?? 0),
        openedBy: open?.senderGhii,
        openedTo: open?.recipientGhii,
        openedAt: open?.createdAt ? iso(open.createdAt) : undefined,
        ...(open?.kind ? { openedKind: open.kind as ConversationSummary['openedKind'] } : {}),
      });
    }
    for (const arr of Object.values(out)) arr.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return out;
  },

  async markMessageRead(this: PostgresKyselyStorage, id: string, ownerGhii: string): Promise<DirectMessageRecord | null> {
    const now = new Date();
    // status and readAt say that the RECIPIENT read the message, so they are written on a received copy
    // only (markConversationRead below). On the sender's own copy they took a waiting message out of
    // the delivery retry.
    const rows = await this.db.updateTable('DirectMessage').set({
      status: sql`CASE WHEN "direction" = 'inbound' THEN 'read' ELSE "status" END`,
      readAt: sql`CASE WHEN "direction" = 'inbound' THEN ${now} ELSE "readAt" END`,
      ownerReadAt: now,
    }).where('id', '=', dmDocId(id, ownerGhii)).returningAll().execute();
    return rows[0] ? toDirectMessageRecord(rows[0]) : null;
  },

  async markConversationRead(this: PostgresKyselyStorage, ownerGhii: string, conversationId: string): Promise<number> {
    const now = new Date();
    // Two statements because they say two different things. The first is the read RECEIPT the sender
    // is owed, and it belongs to inbound rows only: writing `status: 'read'` on an outbound row means
    // "the recipient read it", which nobody did.
    await this.db.updateTable('DirectMessage').set({ status: 'read', readAt: now })
      .where('ownerGhii', '=', ownerGhii).where('conversationId', '=', conversationId).where('direction', '=', 'inbound').where('readAt', 'is', null).executeTakeFirst();
    // The second is this owner having looked at the thread, which covers every row they did not write
    // themselves — including their own agent's copy in a group thread, the row the badge was blind to.
    const seen = await this.db.updateTable('DirectMessage').set({ ownerReadAt: now })
      .where('ownerGhii', '=', ownerGhii).where('conversationId', '=', conversationId).whereRef('senderGhii', '<>', 'ownerGhii').where('ownerReadAt', 'is', null).executeTakeFirst();
    return Number(seen.numUpdatedRows ?? 0);
  },

  async updateMessageDeliveryStatus(this: PostgresKyselyStorage, id: string, status: DirectMessageRecord['status'], extra?: { deliveredAt?: string; error?: string }): Promise<DirectMessageRecord | null> {
    // Delivery status lives on the sender's (outbound) copy.
    const outbound = await this.db.selectFrom('DirectMessage').select('id').where('mid', '=', id).where('direction', '=', 'outbound').executeTakeFirst();
    if (!outbound) return null;
    const data: Record<string, unknown> = { status };
    if (extra?.deliveredAt) data.deliveredAt = new Date(extra.deliveredAt);
    if (extra?.error !== undefined) data.error = extra.error;
    const rows = await this.db.updateTable('DirectMessage').set(data as never).where('id', '=', outbound.id).returningAll().execute();
    return rows[0] ? toDirectMessageRecord(rows[0]) : null;
  },

  async setMessageReadReceipt(this: PostgresKyselyStorage, id: string, readAt: string): Promise<DirectMessageRecord | null> {
    const outbound = await this.db.selectFrom('DirectMessage').select('id').where('mid', '=', id).where('direction', '=', 'outbound').executeTakeFirst();
    if (!outbound) return null;
    const rows = await this.db.updateTable('DirectMessage').set({ status: 'read', readAt: new Date(readAt) }).where('id', '=', outbound.id).returningAll().execute();
    return rows[0] ? toDirectMessageRecord(rows[0]) : null;
  },

  async listOutboundForRetry(this: PostgresKyselyStorage, limit = 200, round = 0): Promise<DirectMessageRecord[]> {
    return oneRound(this.db, sql<boolean>`"direction" = 'outbound' AND "status" IN ('queued', 'failed')`, limit, round);
  },

  async countOutboundWaiting(this: PostgresKyselyStorage, prefix: string): Promise<{ recipient: string; count: number; oldestAt: string }[]> {
    const rows = await this.db.selectFrom('DirectMessage')
      .select(['recipientGhii', sql<string>`count(*)`.as('n'), sql<Date>`min("createdAt")`.as('oldest')])
      .where('direction', '=', 'outbound').where('status', 'in', ['queued', 'failed'])
      .where(sql<boolean>`starts_with("recipientGhii", ${prefix})`)
      .groupBy('recipientGhii').orderBy('recipientGhii').execute();
    return rows.map(r => ({ recipient: r.recipientGhii, count: Number(r.n), oldestAt: new Date(r.oldest).toISOString() }));
  },

  /**
   * The messages the attachment sweep has work to do on: an inbound copy still holding an attachment
   * that has neither been duplicated nor expired.
   *
   * The predicate is in the QUERY, not in the caller. It used to select the 200 oldest inbound rows
   * that had any attachments at all — nearly all of them long since duplicated — so on a node with
   * real traffic the window sat permanently on ancient finished mail and the sweep never once looked
   * at a message from this week. A held attachment on aimeat.io was therefore retried never, not
   * every minute, and the retry that this whole job exists for was dead on the only node that
   * matters.
   *
   * A file has ended when `expired` is true and nothing else. The value is compared as JSON and never
   * cast: the field of a message that came from another node can hold any value, and one that is no
   * boolean made the cast fail, which stopped the sweep for every message of the node.
   */
  async listInboundWithAttachments(this: PostgresKyselyStorage, limit = 200, round = 0): Promise<DirectMessageRecord[]> {
    return oneRound(this.db, sql<boolean>`"direction" = 'inbound' AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof("attachments") = 'array' THEN "attachments" ELSE '[]'::jsonb END) AS a
        WHERE a->>'mode' = 'reference' AND a->'expired' IS DISTINCT FROM 'true'::jsonb
      )`, limit, round);
  },

  async changeMessageAttachments(this: PostgresKyselyStorage, id: string, ownerGhii: string, change: AttachmentsChange): Promise<DirectMessageRecord | null> {
    return this.transaction(async () => {
      const row = await this.db.selectFrom('DirectMessage').selectAll().where('id', '=', dmDocId(id, ownerGhii)).forUpdate().executeTakeFirst();
      if (!row) return null;
      const current = toDirectMessageRecord(row);
      const next = change(current.attachments ?? []);
      return next ? this.updateMessageAttachments(id, ownerGhii, next) : current;
    });
  },

  async updateMessageAttachments(this: PostgresKyselyStorage, id: string, ownerGhii: string, attachments: DirectMessageRecord['attachments']): Promise<DirectMessageRecord | null> {
    const rows = await this.db.updateTable('DirectMessage').set({ attachments: jsonb(attachments ?? null) as never })
      .where('id', '=', dmDocId(id, ownerGhii)).returningAll().execute();
    return rows[0] ? toDirectMessageRecord(rows[0]) : null;
  },

  async deleteDirectMessage(this: PostgresKyselyStorage, id: string, ownerGhii: string): Promise<boolean> {
    const r = await this.db.deleteFrom('DirectMessage').where('id', '=', dmDocId(id, ownerGhii)).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  // ── Delivery telemetry (operator dashboard; no content/identities) ──
  async appendMessageDeliveryLog(this: PostgresKyselyStorage, log: MessageDeliveryLog): Promise<void> {
    await this.db.insertInto('MessageDeliveryLog').values({
      id: log.id, messageId: log.messageId, origin: log.origin, targetNodeId: log.targetNodeId, status: log.status,
      httpStatus: log.httpStatus ?? null, errorMessage: log.errorMessage ?? null, latencyMs: log.latencyMs, createdAt: new Date(log.createdAt),
    }).execute();
  },

  async listMessageDeliveryLogs(this: PostgresKyselyStorage, limit = 100): Promise<MessageDeliveryLog[]> {
    const rows = await this.db.selectFrom('MessageDeliveryLog').selectAll().orderBy('createdAt', 'desc').limit(limit).execute();
    return rows.map(toMessageDeliveryLog);
  },

  async getMessageDeliveryStats(this: PostgresKyselyStorage): Promise<MessageDeliveryStats> {
    const since = new Date(Date.now() - 24 * 3600_000);
    const [all, recent] = await Promise.all([
      this.db.selectFrom('MessageDeliveryLog').select(['status', this.db.fn.countAll<number>().as('n')]).groupBy('status').execute(),
      this.db.selectFrom('MessageDeliveryLog').select(['status', this.db.fn.countAll<number>().as('n')]).where('createdAt', '>=', since).groupBy('status').execute(),
    ]);
    const byStatus: Record<string, number> = {};
    const byStatus24h: Record<string, number> = {};
    let total = 0, total24h = 0;
    for (const r of all) { byStatus[r.status] = Number(r.n); total += Number(r.n); }
    for (const r of recent) { byStatus24h[r.status] = Number(r.n); total24h += Number(r.n); }
    const nodes = await this.db.selectFrom('MessageDeliveryLog')
      .select([
        'targetNodeId',
        this.db.fn.countAll<number>().as('total'),
        sql<string>`sum(case when status in ('failed','undeliverable') then 1 else 0 end)`.as('failed'),
      ])
      .groupBy('targetNodeId').orderBy('total', 'desc').limit(10).execute();
    const topTargetNodes = nodes.map(n => ({ nodeId: n.targetNodeId, total: Number(n.total), failed: Number(n.failed ?? 0) }));
    return { total, total24h, byStatus, byStatus24h, topTargetNodes };
  },

  async pruneMessageDeliveryLogs(this: PostgresKyselyStorage, keep = 10000): Promise<number> {
    const cutoff = await this.db.selectFrom('MessageDeliveryLog').select('createdAt')
      .orderBy('createdAt', 'desc').offset(keep).limit(1).executeTakeFirst();
    if (!cutoff) return 0;
    const r = await this.db.deleteFrom('MessageDeliveryLog').where('createdAt', '<', cutoff.createdAt).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },

  // ── Group conversations (only a >2-participant thread has a row) ──
  async createConversation(this: PostgresKyselyStorage, record: ConversationRecord): Promise<ConversationRecord> {
    await this.db.insertInto('Conversation').values({
      id: record.id,
      kind: record.kind,
      subject: record.subject ?? null,
      // jsonb() is a `::jsonb` sql fragment; Kysely types the column as the parsed JSON value, so the
      // cast is the parameter-vs-value distinction rather than a type being dodged.
      participants: jsonb(record.participants) as unknown as JsonValue,
      createdBy: record.createdBy,
      alias: record.alias ?? null,
      remote: record.remote ? jsonb(record.remote) as unknown as JsonValue : null,
      invited: record.invited?.length ? jsonb(record.invited) as unknown as JsonValue : null,
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
    }).execute();
    return record;
  },

  async getConversation(this: PostgresKyselyStorage, id: string): Promise<ConversationRecord | null> {
    const r = await this.db.selectFrom('Conversation').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toConversationRecord(r) : null;
  },

  async updateConversation(
    this: PostgresKyselyStorage,
    id: string,
    updates: ConversationUpdate,
  ): Promise<ConversationRecord | null> {
    const rows = await this.db.updateTable('Conversation').set({
      ...(updates.participants ? { participants: jsonb(updates.participants) as unknown as JsonValue } : {}),
      ...(updates.invited ? { invited: jsonb(updates.invited) as unknown as JsonValue } : {}),
      ...(updates.createdBy ? { createdBy: updates.createdBy } : {}),
      ...(updates.subject !== undefined ? { subject: updates.subject } : {}),
      ...(updates.alias !== undefined ? { alias: updates.alias } : {}),
      updatedAt: new Date(),
    }).where('id', '=', id).returningAll().execute();
    return rows[0] ? toConversationRecord(rows[0]) : null;
  },

  async changeConversation(
    this: PostgresKyselyStorage, id: string, change: (current: ConversationRecord) => ConversationUpdate | null,
  ): Promise<ConversationRecord | null> {
    return this.transaction(async () => {
      const row = await this.db.selectFrom('Conversation').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!row) return null;
      const current = toConversationRecord(row);
      const updates = change(current);
      return updates ? this.updateConversation(id, updates) : current;
    });
  },

  async conversationIdInUse(this: PostgresKyselyStorage, conversationId: string): Promise<boolean> {
    return !!(await this.db.selectFrom('DirectMessage').select('id').where('conversationId', '=', conversationId).limit(1).executeTakeFirst());
  },

  async listConversationRecords(this: PostgresKyselyStorage, opts: { after?: string; limit?: number } = {}): Promise<ConversationRecord[]> {
    let q = this.db.selectFrom('Conversation').selectAll();
    if (opts.after) q = q.where('id', '>', opts.after);
    return (await q.orderBy('id', 'asc').limit(Math.min(Math.max(1, opts.limit ?? 200), 1000)).execute()).map(toConversationRecord);
  },

  async eraseNamedPlaces(this: PostgresKyselyStorage, name: string, ghii: string, holderSince: () => Promise<string | null>, pseudonym = erasedPartyPseudonym()): Promise<number> {
    return this.transaction(() => eraseNamedPlacesDb(this.db, name, [ghii], holderSince, pseudonym), { againOnDeadlock: true });
  },
  async listConversationsForParticipant(this: PostgresKyselyStorage, identity: string): Promise<ConversationRecord[]> {
    // Membership is a JSONB array, so this is a containment test rather than a string match: it
    // cannot confuse `alice@node` with `alice@node-2` the way a LIKE would.
    const rows = await this.db.selectFrom('Conversation').selectAll()
      .where(sql<boolean>`"participants" @> ${jsonb([identity])}`)
      .orderBy('updatedAt', 'desc').execute();
    return rows.map(toConversationRecord);
  },

  async listConversationsForParticipants(this: PostgresKyselyStorage, identities: readonly string[], opts?: { limit?: number }): Promise<Record<string, ConversationRecord[]>> {
    const out: Record<string, ConversationRecord[]> = {};
    for (const identity of identities) out[identity] = [];
    if (identities.length === 0) return out;
    // One query: a row matches when its membership array contains any of the identities, each
    // tested by containment as the single lookup does, so `alice@node` never matches `alice@node-2`.
    let q = this.db.selectFrom('Conversation').selectAll()
      .where(eb => eb.or(identities.map(id => sql<boolean>`"participants" @> ${jsonb([id])}`)))
      .orderBy('updatedAt', 'desc');
    if (opts?.limit !== undefined) q = q.limit(Math.max(1, Math.floor(opts.limit)));
    const rows = await q.execute();
    for (const row of rows) {
      const record = toConversationRecord(row);
      for (const id of identities) if (record.participants.includes(id)) out[id].push(record);
    }
    return out;
  },

  async listConversationsInvitingMailbox(this: PostgresKyselyStorage, mailboxGhii: string, opts: { limit?: number; after?: string } = {}): Promise<ConversationRecord[]> {
    const limit = Math.min(Math.max(1, opts.limit ?? 100), 500);
    // The mailbox itself, or one of its agents (`bot#alice@node`). The suffix is compared with
    // right(), not LIKE, so an underscore or a percent sign in an identity is not a wildcard.
    const suffix = `#${mailboxGhii}`;
    let q = this.db.selectFrom('Conversation').selectAll()
      .where('invited', 'is not', null)
      .where(sql<boolean>`EXISTS (SELECT 1 FROM jsonb_array_elements_text("invited") AS e(v)
        WHERE e.v = ${mailboxGhii} OR right(e.v, ${suffix.length}) = ${suffix})`);
    q = opts.after !== undefined ? q.where('id', '>', opts.after).orderBy('id', 'asc') : q.orderBy('updatedAt', 'desc');
    return (await q.limit(limit).execute()).map(toConversationRecord);
  },

  async listIdentitiesNamedInConversations(this: PostgresKyselyStorage, nodeId: string): Promise<{ conversationId: string; identity: string }[]> {
    const { rows } = await sql<{ conversationId: string; identity: string }>`
      SELECT "Conversation"."id" AS "conversationId", p.v AS "identity" FROM "Conversation", jsonb_array_elements_text("participants") AS p(v)
      UNION SELECT "Conversation"."id", i.v FROM "Conversation", jsonb_array_elements_text(CASE WHEN jsonb_typeof("invited") = 'array' THEN "invited" ELSE '[]'::jsonb END) AS i(v)
      UNION SELECT "Conversation"."id", "createdBy" FROM "Conversation"`.execute(this.db);
    // Sorted here: the database's collation differs from SQLite's byte order.
    const key = (r: { conversationId: string; identity: string }) => `${r.identity} ${r.conversationId}`;
    return rows.filter(r => r.identity.endsWith(`@${nodeId}`)).sort((a, b) => (key(a) < key(b) ? -1 : 1));
  },

  // ── Contact consent (first-contact gate) ──
  async getContact(this: PostgresKyselyStorage, ownerGhii: string, contactId: string): Promise<ContactConsentRecord | null> {
    const r = await this.db.selectFrom('ContactConsent').selectAll().where('id', '=', contactDocId(ownerGhii, contactId)).executeTakeFirst();
    return r ? toContactRecord(r) : null;
  },

  async listAcceptedContacts(this: PostgresKyselyStorage, opts: { after?: { ownerGhii: string; contactId: string }; limit?: number } = {}): Promise<ContactConsentRecord[]> {
    let q = this.db.selectFrom('ContactConsent').selectAll().where('state', '=', 'accepted');
    if (opts.after) q = q.where('id', '>', contactDocId(opts.after.ownerGhii, opts.after.contactId));
    return (await q.orderBy('id', 'asc').limit(Math.min(Math.max(1, opts.limit ?? 200), 1000)).execute()).map(toContactRecord);
  },

  async setContactState(this: PostgresKyselyStorage, ownerGhii: string, contactId: string, state: ContactConsentRecord['state'], firstMessageId?: string, origin?: ContactOriginWrite): Promise<ContactConsentRecord> {
    const now = new Date();
    const id = contactDocId(ownerGhii, contactId);
    // Omitted origin keeps an existing row's origin — the DM gate must never downgrade a saved contact.
    const rows = await this.db.insertInto('ContactConsent').values({
      id, ownerGhii, contactId, state, firstMessageId: firstMessageId ?? null, origin: origin ?? 'message', createdAt: now, updatedAt: now,
    }).onConflict(oc => oc.column('id').doUpdateSet({
      state, updatedAt: now, ...(firstMessageId ? { firstMessageId } : {}), ...(origin ? { origin } : {}),
    })).returningAll().execute();
    return toContactRecord(rows[0]);
  },

  async settleContactState(this: PostgresKyselyStorage, ownerGhii: string, contactId: string, wanted: 'accepted' | 'pending', firstMessageId?: string, origin?: ContactOriginWrite, hold?: AccountHold<'accepted' | 'pending'>): Promise<ContactConsentRecord | null> {
    return writeHeld(this, wanted, hold, async state => {
      const now = new Date();
      const id = contactDocId(ownerGhii, contactId);
      // One statement decides on the row as it is: a block is never written over, and an accepted
      // contact is not set back to pending. No row comes back when the stored one stays.
      const written = await this.db.insertInto('ContactConsent').values({
        id, ownerGhii, contactId, state, firstMessageId: firstMessageId ?? null, origin: origin ?? 'message', createdAt: now, updatedAt: now,
      }).onConflict(oc => oc.column('id').doUpdateSet({
        state, updatedAt: now, ...(firstMessageId ? { firstMessageId } : {}), ...(origin ? { origin } : {}),
      }).where('ContactConsent.state', 'in', state === 'accepted' ? ['pending', 'accepted'] : ['pending']))
        .returningAll().executeTakeFirst();
      if (written) return toContactRecord(written);
      // Gone between the two statements: the contact was removed meanwhile, and the arrival makes it again.
      return (await this.getContact(ownerGhii, contactId)) ?? this.setContactState(ownerGhii, contactId, state, firstMessageId, origin);
    });
  },

  async listContacts(this: PostgresKyselyStorage, ownerGhii: string, opts?: { state?: ContactConsentRecord['state'] }): Promise<ContactConsentRecord[]> {
    let q = this.db.selectFrom('ContactConsent').selectAll().where('ownerGhii', '=', ownerGhii);
    if (opts?.state) q = q.where('state', '=', opts.state);
    return (await q.orderBy('updatedAt', 'desc').execute()).map(toContactRecord);
  },

  async deleteContact(this: PostgresKyselyStorage, ownerGhii: string, contactId: string, asRead?: Pick<ContactConsentRecord, 'state' | 'updatedAt'>): Promise<boolean> {
    let q = this.db.deleteFrom('ContactConsent').where('id', '=', contactDocId(ownerGhii, contactId));
    if (asRead) q = q.where('state', '=', asRead.state).where('updatedAt', '=', new Date(asRead.updatedAt));
    const r = await q.executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
};
