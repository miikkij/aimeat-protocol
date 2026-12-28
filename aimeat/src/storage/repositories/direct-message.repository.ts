/**
 * @file direct-message.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for human↔human direct messages (GHII messaging + federation):
 *   message CRUD, inbox, conversations/threads, delivery + read state, and per-pair contact consent.
 * @structure DirectMessageRepository — message + contact-consent methods, mirrored across SQLite + Mongo.
 * @usage import type { DirectMessageRepository } from '../interface.js'; (composed into Storage)
 * @version-history
 *   2026-12-28 -- A contact's origin may be written as 'claimed' (security review portion 85, D-4).
 *   2026-12-26 -- deleteContact takes `asRead` (security review portion 77).
 *   2026-12-25 -- eraseNamedPlaces takes the name out of other people's records too, and the erasure's
 *     pseudonym for it (security review portion 59, C3).
 *   2026-12-25 -- The retry lists take `round`, changeMessageAttachments, and listConversationsInvitingMailbox
 *     takes `after` (security review portion 59).
 *   2026-12-24 -- createDirectMessage and settleContactState take an account hold: nothing is stored for an
 *     account erased meanwhile (../account-hold.ts; security review, item 51.4a).
 *   2026-12-24 -- countOutboundWaiting: how many messages wait for a support server (Jouni, 2026-12-24).
 *   2026-12-23 -- listDmsAddressedTo takes `since`, when the agent that reads came to be (security review
 *     portion 31, D6).
 *   2026-12-22 -- listIdentitiesNamedInConversations, for the start step that clears what removed agents had
 *     by name (security review portion 31).
 *   2026-12-22 -- settleContactState (security review portion 37, F-244f9e874c).
 *   2026-12-22 -- changeConversation, conversationIdInUse, listConversationRecords and
 *     deleteReactionsOfMessage (security review portion 32).
 *   2026-12-16 -- listDmsAddressedTo takes `before`: a stopped agent's own DM inbox ends at its stop
 *     (decision-a-stopped-agent-s-dm-inbox-holds-the-messages-that-arrived-w, security review portion 20).
 *   2026-11-09 -- listConversationsForParticipants: the mailbox's group lookup for the owner and every
 *     agent in one read (81 round trips at 79 agents on PostgreSQL).
 *   2026-11-04 -- getDirectMessagesByIds and listConversationsForOwners are required: both providers
 *     implement them (codebase analysis 2026-11-03, item D-e).
 *   v1.8.0 -- 2026-11-14 -- ConversationSummary carries openedKind, the opener's server-set kind: a
 *     thread a question from Ask someone who knows opened is marked whoever wrote last.
 *   v1.7.0 -- 2026-10-26 -- Reactions on a single message (addMessageReaction, removeMessageReaction,
 *     listMessageReactions) and listDirectMessageCopies, which a reaction from another node checks against.
 *   v1.6.0 -- 2026-10-21 -- Group chat: updateConversation takes `invited` and `createdBy` (ConversationUpdate),
 *     and listConversationsInvitingMailbox lists the threads a mailbox is invited to.
 *   v1.5.0 -- 2026-09-13 -- ConversationSummary carries lastForeignAt, unreadToOwner and the opener (openedBy /
 *     openedTo / openedAt), for the Messages list's archive and rules (services/inbox-organize/).
 *   v1.5.0 -- 2026-10-17 -- ConversationSummary carries lastSentByAgent / lastSentByAgentName, read off
 *     the newest message: the list says which agent sent it in its owner's name.
 *   v1.4.0 -- 2026-09-06 -- ConversationSummary carries broadcastId, read off the thread's NEWEST
 *     message. That one choice is the whole fold rule: copies of one announcement collapse into a
 *     single row, and a thread somebody answered lifts back out because a reply carries no id.
 *   v1.3.0 -- 2026-08-22 -- ConversationSummary carries lastSenderGhii (a copy in a mailbox is not
 *     proof the owner wrote it), and listDmsAddressedTo takes an optional groupScope so an identity
 *     can read the group threads it is a named participant of. A group thread's copies are written to the mailbox each participant resolves to, which for an agent is its OWNER's, and the message is addressed to the thread rather than to a person. So the agent was on none of its own rows: it read 0 messages in a thread it had just opened, and the answer would never have reached it either.
 *   v1.2.0 -- 2026-07-16 -- Add getDirectMessagesByIds batch (Phase 3): many messages by id under one owner.
 *   v1.1.0 -- 2026-07-16 -- Add ConversationSummary type + listConversationsForOwners batch (Phase 3 fan-out→IN).
 *   v1.0.0 -- 2026-06-16 -- Initial creation for user-to-user messaging (layer 1: storage).
 */

import type { DirectMessageRecord, ContactConsentRecord, ContactOriginWrite, ConversationRecord, MessageDeliveryLog, MessageDeliveryStats, MessageReactionRecord } from '../interface.js';
import type { AccountHold } from '../account-hold.js';

/** One row of the conversations list — the per-thread summary {@link DirectMessageRepository.listConversations}
 *  (and its batched sibling {@link DirectMessageRepository.listConversationsForOwners}) return. */
export type ConversationSummary = {
  conversationId: string;
  peerGhii: string;
  subject?: string;
  lastMessage: string;
  lastDirection: 'inbound' | 'outbound';
  /** Who actually wrote the last message. A copy in this mailbox is not proof the OWNER wrote it: an
   *  agent's copy in a group thread lands in its owner's mailbox marked `outbound`, so the list read
   *  "You: …" for something the person never sent. The sender travels with the summary so the caller
   *  can say who spoke instead of inferring it from the direction. */
  lastSenderGhii: string;
  /** The agent that sent the newest message in its owner's name, and its name (migration 0105).
   *  Absent when the sender wrote it themself. */
  lastSentByAgent?: string;
  lastSentByAgentName?: string;
  messageCount: number;
  unread: number;
  updatedAt: string;
  /**
   * The broadcast this thread's NEWEST message belongs to, when it belongs to one.
   *
   * It is read off the last message rather than the thread, and that is the whole fold rule. One
   * announcement to twenty agents is twenty separate 1:1 threads by design — each recipient can
   * answer privately — so twenty rows appeared in one list within the same minute. Rows sharing this
   * id collapse into one. The moment somebody REPLIES, the newest message in their thread is the
   * reply, which carries no broadcastId, and their row lifts back out on its own: an answer can never
   * be folded away, and nothing had to detect one.
   */
  broadcastId?: string;
  /**
   * When somebody OTHER than the account's own agents and apps last wrote in this thread: the owner
   * themself, another person, another account's agent. Absent when only the account's own agents
   * ever wrote here.
   *
   * The Messages list archives a thread and lets it come back, and "comes back" has to mean a message
   * a person should see. An own agent's ACK in an archived coordination thread is the noise the
   * archive was for, so it must not lift the thread; a person writing into it must. The account is
   * read off the mailbox itself (`owner@node`, or the part after `#` for an agent's own mailbox), so
   * one query answers it for every mailbox in the batch.
   */
  lastForeignAt?: string;
  /** Unread messages addressed to the mailbox itself. `unread` also counts the copies of the owner's
   *  agents talking to each other, which sit in the owner's mailbox; this is only what waits for them. */
  unreadToOwner?: number;
  /** The first message this mailbox holds in the thread: who wrote it, to whom, and when. Rules
   *  match on the opener, and copies of one announcement sent in a loop share opener and subject. */
  openedBy?: string;
  openedTo?: string;
  openedAt?: string;
  /** The opener's server-set kind (DirectMessageRecord.kind), when it has one: a thread that opened
   *  with a question from Ask someone who knows says so for its whole life, whoever wrote last. */
  openedKind?: DirectMessageRecord['kind'];
};

/** The fields of a group thread that change after it is opened. */
export type ConversationUpdate = Partial<Pick<ConversationRecord, 'participants' | 'invited' | 'createdBy' | 'subject' | 'alias'>>;

/** What changeMessageAttachments runs on the stored list (empty when the message has none). Synchronous:
 *  the row is held while it runs. */
export type AttachmentsChange = (current: NonNullable<DirectMessageRecord['attachments']>) => DirectMessageRecord['attachments'] | null;

export interface DirectMessageRepository {
  // ── Messages ──
  createDirectMessage(record: DirectMessageRecord): Promise<DirectMessageRecord>;
  /** The copy stored under an account hold (../account-hold.ts): null when the hold settled on nothing. */
  createDirectMessage(record: DirectMessageRecord, hold: AccountHold<DirectMessageRecord> | undefined): Promise<DirectMessageRecord | null>;
  getDirectMessage(id: string, ownerGhii: string): Promise<DirectMessageRecord | null>;
  /**
   * BULK PRIMITIVE (Phase 3) — many messages by id under ONE owner mailbox in one `IN (…)` query. Backs
   * the pending first-contact requests list (was getDirectMessage per pending contact). Returns the rows
   * that exist; the caller indexes by `record.id` (the message id).
   */
  getDirectMessagesByIds(ids: string[], ownerGhii: string): Promise<DirectMessageRecord[]>;
  /** Every mailbox copy of one message on this node, whoever's mailbox holds it. A reaction from
   *  another node names the message and the reactor, never the mailbox, so its check starts here. */
  listDirectMessageCopies(id: string): Promise<DirectMessageRecord[]>;

  // ── Reactions: one person's acknowledgement mark on one message ──
  /** Give a mark. False when this reactor already gave this symbol on this message (nothing written). */
  addMessageReaction(record: MessageReactionRecord): Promise<boolean>;
  /** Take a mark back. False when there was none to take. */
  removeMessageReaction(messageId: string, reaction: string, reactorGhii: string): Promise<boolean>;
  /** Remove every mark on a message whose last copy on this node is gone. Returns how many. */
  deleteReactionsOfMessage(messageId: string): Promise<number>;
  /** The marks on these messages, oldest first, at most `opts.limit` rows (default 5000). Empty input
   *  reads nothing. A thread page asks for at most 200 messages. */
  listMessageReactions(messageIds: string[], opts?: { limit?: number }): Promise<MessageReactionRecord[]>;

  /** List a mailbox's inbound messages, newest first; returns total + unread count. */
  listInbox(ownerGhii: string, opts?: {
    unreadOnly?: boolean;
    page?: number;
    perPage?: number;
  }): Promise<{ messages: DirectMessageRecord[]; total: number; unread: number }>;
  /** Full thread (both directions) for one conversation, newest first. */
  listConversation(ownerGhii: string, conversationId: string, opts?: {
    page?: number;
    perPage?: number;
  }): Promise<{ messages: DirectMessageRecord[]; total: number }>;
  /** Messages ADDRESSED TO an agent/eco identity (recipientGhii match), newest first. These physically
   *  live in the owner's mailbox (a reply to an agent is delivered to its owner), so they are NOT found
   *  by listInbox(agentGaii); this is how an agent reads its own federated DMs.
   *
   *  `groupScope` adds the group threads this identity is a NAMED participant of. A group message is
   *  addressed to the thread, not to a person, so its `recipientGhii` is the thread's own address and
   *  the recipient match above finds none of it: an agent that wrote to `support@operators` could not
   *  read the answer. The caller resolves membership (exact participant match) and passes the ids.
   *
   *  `before` keeps only the messages created before that instant: a stopped agent's own inbox ends at
   *  its stop (services/agent/dm-reads.ts, stop rule point 9).
   *
   *  `since` keeps, of the messages addressed to this identity itself, the ones that reached this node at
   *  or after that instant: the arrival for one another node delivered, the creation for the rest. The
   *  group threads are not cut by it (services/agent-record/dm-since.ts). */
  listDmsAddressedTo(recipientGhii: string, opts?: {
    page?: number;
    perPage?: number;
    groupScope?: { mailboxGhii: string; conversationIds: string[] };
    before?: string;
    since?: string;
  }): Promise<{ messages: DirectMessageRecord[]; total: number }>;
  /** One conversation as an AGENT sees it: its own sent copies (ownerGhii=agent, outbound) + the
   *  inbound copies addressed to it (recipientGhii=agent, inbound). De-duplicated, newest first. */
  listAgentDmThread(agentGaii: string, conversationId: string, opts?: {
    page?: number;
    perPage?: number;
  }): Promise<{ messages: DirectMessageRecord[]; total: number }>;
  /** All copies of a broadcast (send-to-many) in the sender's mailbox — outbound copies + inbound replies
   *  that inherited the broadcastId — for the results/aggregation view. */
  listDmsByBroadcast(broadcastId: string, ownerGhii: string): Promise<DirectMessageRecord[]>;
  /** One entry per conversation: peer, last message preview, unread count, updatedAt. */
  listConversations(ownerGhii: string): Promise<ConversationSummary[]>;
  /**
   * BULK PRIMITIVE (Phase 3) — the conversations list for MANY mailbox owners in ONE pass (fan-out→IN):
   * batches the owner + per-agent {@link listConversations} fan-out the conversations view runs (an owner
   * with a fleet paid one listConversations per agent). Same per-thread shape and semantics as
   * {@link listConversations}; keyed by ownerGhii (an owner with no threads is absent from the map).
   * Implemented as ONE grouped aggregate + ONE last-message + ONE subject query (window functions),
   * independent of the owner count.
   */
  listConversationsForOwners(ownerGhiis: string[]): Promise<Record<string, ConversationSummary[]>>;
  /** Mark a single message read: a received copy gets readAt and status='read'. On the caller's own sent
   *  copy only their own look is stored, because its status is the delivery's. Returns the updated row. */
  markMessageRead(id: string, ownerGhii: string): Promise<DirectMessageRecord | null>;
  /** Mark every inbound message in a conversation read. Returns count updated. */
  markConversationRead(ownerGhii: string, conversationId: string): Promise<number>;
  /** Update delivery lifecycle on a message (sender-side: queued→sent→delivered/failed/undeliverable). */
  updateMessageDeliveryStatus(id: string, status: DirectMessageRecord['status'], extra?: {
    deliveredAt?: string;
    error?: string;
  }): Promise<DirectMessageRecord | null>;
  /** Apply a federated read receipt to the sender's row (status='read' + readAt). */
  setMessageReadReceipt(id: string, readAt: string): Promise<DirectMessageRecord | null>;
  /** Outbound copies still awaiting cross-node delivery (status queued/failed), at most `limit`, oldest
   *  first. Every account gets its share of the list, and the caller's `round` (0, 1, 2 …) says where each
   *  one's share starts, so that every copy has its turn (../retry-turns.ts). */
  listOutboundForRetry(limit?: number, round?: number): Promise<DirectMessageRecord[]>;
  /** The same waiting outbound copies whose recipient starts with `prefix` (`support@`), counted per
   *  recipient address, with the time the oldest was written. */
  countOutboundWaiting(prefix: string): Promise<{ recipient: string; count: number; oldestAt: string }[]>;
  /** Inbound copies that hold an attachment neither copied nor ended (for the attachment
   *  duplication/expiry sweep), divided between the accounts by `round` as listOutboundForRetry. */
  listInboundWithAttachments(limit?: number, round?: number): Promise<DirectMessageRecord[]>;
  /** Replace the attachment descriptors of one stored message. A writer that read them first uses
   *  changeMessageAttachments. */
  updateMessageAttachments(id: string, ownerGhii: string, attachments: DirectMessageRecord['attachments']): Promise<DirectMessageRecord | null>;
  /** Change the attachment descriptors of one stored message: `change` gets them as they are stored, with
   *  every other write held back, and answers the new list, or null for no change. Returns the row after. */
  changeMessageAttachments(id: string, ownerGhii: string, change: AttachmentsChange): Promise<DirectMessageRecord | null>;
  deleteDirectMessage(id: string, ownerGhii: string): Promise<boolean>;

  // ── Group conversations (a thread with more than two participants) ──
  // A PAIR thread has no record: its id is derived from the two identities. So `getConversation`
  // returning null means "this is an ordinary two-party thread", never "not found".
  createConversation(record: ConversationRecord): Promise<ConversationRecord>;
  getConversation(id: string): Promise<ConversationRecord | null>;
  /** Replace the membership, the invitations, the manager and/or subject. Bumps updatedAt. Returns
   *  null when there is no row. */
  updateConversation(id: string, updates: ConversationUpdate): Promise<ConversationRecord | null>;
  /** Change a group thread from its current state, with the row held for the whole change: `change`
   *  is given the stored record and answers the fields to write, or null to write nothing. It is
   *  synchronous and reads nothing else, so two changes of one member list follow each other instead
   *  of the later one writing back what the earlier one took out. Returns the record as it stands
   *  after, or null when there is no row. */
  changeConversation(id: string, change: (current: ConversationRecord) => ConversationUpdate | null): Promise<ConversationRecord | null>;
  /** True when any mailbox on this node holds a message under this conversation id. Asked before an id
   *  another node chose becomes a group thread's id. */
  conversationIdInUse(conversationId: string): Promise<boolean>;
  /** Group threads in id order, at most `limit` (default 200, at most 1000), after the id `after`. */
  listConversationRecords(opts?: { after?: string; limit?: number }): Promise<ConversationRecord[]>;
  /**
   * Take an erased account, its agents and its apps out of the members and invitations of the group
   * threads, delete the acceptances of them, and take the name out of other people's marks, contact links,
   * labels and approvals. The erasure does this in its transaction; this call after the commit takes what
   * was written beside it. `holderSince` answers when the account that has the name now was made, or null
   * when nobody has it. It is asked once the rows are held, and a row changed after that time stays as it
   * is, because it may name the new holder; so does a mark on a post, which holds no time. `pseudonym` is
   * the erasure's, for what stays; a new one is drawn without it.
   */
  eraseNamedPlaces(name: string, ghii: string, holderSince: () => Promise<string | null>, pseudonym?: string): Promise<number>;
  /** Every group thread `identity` is a participant of, newest first. */
  listConversationsForParticipant(identity: string): Promise<ConversationRecord[]>;
  /** listConversationsForParticipant for many identities: keyed by identity (every input present,
   *  empty when none), each list newest first. The owner's mailbox asked once per agent. `limit`
   *  reads at most that many threads in all, newest first; without it every thread is read, as the
   *  single lookup does. */
  listConversationsForParticipants(identities: readonly string[], opts?: { limit?: number }): Promise<Record<string, ConversationRecord[]>>;
  /** The group threads with an open invitation for `mailboxGhii` or one of its agents, newest first,
   *  at most `limit` (default 100, at most 500). A caller that needs all of them pages by id: with `after`
   *  (the last id of the previous page, '' for the first) the list is in id order. */
  listConversationsInvitingMailbox(mailboxGhii: string, opts?: { limit?: number; after?: string }): Promise<ConversationRecord[]>;
  /** Every identity of the node `nodeId` (a person, an agent, an outside app) that a group thread names as a
   *  participant, as invited or as the one who opened it, with the thread's id: each pair once, sorted by
   *  the identity, whether or not the identity still exists. */
  listIdentitiesNamedInConversations(nodeId: string): Promise<{ conversationId: string; identity: string }[]>;

  // ── Delivery telemetry (operator dashboard; no content/identities) ──
  appendMessageDeliveryLog(log: MessageDeliveryLog): Promise<void>;
  listMessageDeliveryLogs(limit?: number): Promise<MessageDeliveryLog[]>;
  getMessageDeliveryStats(): Promise<MessageDeliveryStats>;
  pruneMessageDeliveryLogs(keep?: number): Promise<number>;

  // ── Contact consent (first-contact gate + the owner's address book) ──
  getContact(ownerGhii: string, contactId: string): Promise<ContactConsentRecord | null>;
  /** Upsert a contact's state. `origin` marks an explicit address-book save ('saved'); when
   *  omitted an EXISTING row keeps its origin (the DM gate must never downgrade a saved contact)
   *  and a new row defaults to 'message'. */
  setContactState(ownerGhii: string, contactId: string, state: ContactConsentRecord['state'], firstMessageId?: string, origin?: ContactOriginWrite): Promise<ContactConsentRecord>;
  /**
   * setContactState for a write that follows from a message or a save rather than from the owner's
   * decision about a block: a blocked contact stays blocked and an accepted one is not set back to
   * pending, decided on the stored row in the write itself. Answers the row as it is afterwards.
   */
  settleContactState(ownerGhii: string, contactId: string, state: 'accepted' | 'pending', firstMessageId?: string, origin?: ContactOriginWrite): Promise<ContactConsentRecord>;
  /** The same under an account hold, which settles the state: null when it settled on nothing. */
  settleContactState(ownerGhii: string, contactId: string, state: 'accepted' | 'pending', firstMessageId: string | undefined, origin: ContactOriginWrite | undefined, hold: AccountHold<'accepted' | 'pending'> | undefined): Promise<ContactConsentRecord | null>;
  listContacts(ownerGhii: string, opts?: { state?: ContactConsentRecord['state'] }): Promise<ContactConsentRecord[]>;
  /** The accepted contacts of every account, at most `limit` (default 200, at most 1000), in a fixed
   *  order after the row `after` names. For work over the whole node at start, never for a caller's read. */
  listAcceptedContacts(opts?: { after?: { ownerGhii: string; contactId: string }; limit?: number }): Promise<ContactConsentRecord[]>;
  /** Remove a contact row (address-book delete). Returns false when no row existed. With `asRead` only while
   *  the row is still as it was read: false too when it was written since. */
  deleteContact(ownerGhii: string, contactId: string, asRead?: Pick<ContactConsentRecord, 'state' | 'updatedAt'>): Promise<boolean>;
}
