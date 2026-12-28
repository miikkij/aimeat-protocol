/**
 * @file src/storage/providers/sqlite/methods/direct-message.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/direct-message.ts
 *   (directMessageMethods), so a fix in one provider finds its twin by file name. Bodies moved verbatim from
 *   the files named in the version history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure directMessageMethods
 * @usage Object.assign(SqliteStorage.prototype, directMessageMethods) in ../index.ts
 * @version-history
 *   2026-12-28 — A contact's origin may be written as 'claimed' (security review portion 85, D-4).
 *   2026-12-26 — deleteContact takes `asRead` (security review portion 77).
 *   2026-12-25 — eraseNamedPlaces takes the erasure's pseudonym, for the names in other people's records
 *     (security review portion 59, C3).
 *   2026-12-25 — The retry lists take `round`; changeMessageAttachments (security review portion 59).
 *   2026-12-24 — createDirectMessage and settleContactState take an account hold (account-hold.ts;
 *     security review, item 51.4a).
 *   2026-12-24 — countOutboundWaiting (Jouni, 2026-12-24).
 *   2026-12-23 — listDmsAddressedTo takes `since`, when the agent that reads came to be (security review
 *     portion 31, D6).
 *   2026-12-22 — listIdentitiesNamedInConversations (security review portion 31, round 11).
 *   2026-12-22 — settleContactState (security review portion 37, F-244f9e874c).
 *   2026-12-16 — listDmsAddressedTo passes `before` on (security review portion 20).
 *   2026-12-22 — changeConversation, conversationIdInUse, listConversationRecords,
 *     listAcceptedContacts and deleteReactionsOfMessage (security review portion 32). Parity with PostgreSQL.
 *   v1.2.0 — 2026-11-10 — listConversationsForParticipants reads every identity in one statement
 *     (repos/direct-message.ts listConversationsForParticipantsAll), as PostgreSQL does.
 *   v1.1.0 — 2026-11-09 — listConversationsForParticipants: the per-identity lookup for many identities.
 *   v1.0.0 — 2026-10-05 — 30 methods (createDirectMessage, getDirectMessage, getDirectMessagesByIds, …) moved
 *     here from messaging.ts so the file mirrors postgres-kysely/methods/direct-message.ts (secaudit 2026-10,
 *     M8).
 *   v1.1.0 — 2026-10-21 — listConversationsInvitingMailbox, and updateConversation takes ConversationUpdate
 *     (group chat invitations).
 *   v1.2.0 — 2026-10-26 — listDirectMessageCopies and the message reactions (add, remove, list).
 */
import type {
  DirectMessageRecord, ContactConsentRecord, ContactOriginWrite, ConversationRecord, MessageDeliveryLog, MessageDeliveryStats,
  MessageReactionRecord,
} from '../../../interface.js';
import type { AttachmentsChange, ConversationUpdate } from '../../../repositories/direct-message.repository.js';
import type { AccountHold } from '../../../account-hold.js';
import { erasedPartyPseudonym } from '../../../erased-party.js';
import { writeHeld } from './account-hold.js';
import type { SqliteStorage } from '../index.js';
import * as directMessageRepo from '../repos/direct-message.js';
import * as retryRepo from '../repos/direct-message-retry.js';
import { eraseNamedPlaces } from '../repos/account-records-erasure.js';

export const directMessageMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Direct Messages (human↔human) ──
  // ══════════════════════════════════════════════════════════

  async createDirectMessage(this: SqliteStorage, record: DirectMessageRecord, hold?: AccountHold<DirectMessageRecord>): Promise<DirectMessageRecord | null> {
    return writeHeld(this, record, hold, r => directMessageRepo.createDirectMessage(this.db, r));
  },

  async getDirectMessage(this: SqliteStorage, id: string, ownerGhii: string): Promise<DirectMessageRecord | null> {
    return directMessageRepo.getDirectMessage(this.db, id, ownerGhii);
  },

  async getDirectMessagesByIds(this: SqliteStorage, ids: string[], ownerGhii: string): Promise<DirectMessageRecord[]> {
    return directMessageRepo.getDirectMessagesByIds(this.db, ids, ownerGhii);
  },

  async listDirectMessageCopies(this: SqliteStorage, id: string): Promise<DirectMessageRecord[]> {
    return directMessageRepo.listDirectMessageCopies(this.db, id);
  },

  async addMessageReaction(this: SqliteStorage, record: MessageReactionRecord): Promise<boolean> {
    return directMessageRepo.addMessageReaction(this.db, record);
  },

  async removeMessageReaction(this: SqliteStorage, messageId: string, reaction: string, reactorGhii: string): Promise<boolean> {
    return directMessageRepo.removeMessageReaction(this.db, messageId, reaction, reactorGhii);
  },

  async deleteReactionsOfMessage(this: SqliteStorage, messageId: string): Promise<number> {
    return directMessageRepo.deleteReactionsOfMessage(this.db, messageId);
  },

  async listMessageReactions(this: SqliteStorage, messageIds: string[], opts?: { limit?: number }): Promise<MessageReactionRecord[]> {
    return directMessageRepo.listMessageReactions(this.db, messageIds, opts);
  },

  async listInbox(this: SqliteStorage, ownerGhii: string, opts?: { unreadOnly?: boolean; page?: number; perPage?: number }): Promise<{ messages: DirectMessageRecord[]; total: number; unread: number }> {
    return directMessageRepo.listInbox(this.db, ownerGhii, opts);
  },

  async listConversation(this: SqliteStorage, ownerGhii: string, conversationId: string, opts?: { page?: number; perPage?: number }): Promise<{ messages: DirectMessageRecord[]; total: number }> {
    return directMessageRepo.listConversation(this.db, ownerGhii, conversationId, opts);
  },

  async listDmsAddressedTo(this: SqliteStorage, recipientGhii: string, opts?: { page?: number; perPage?: number; groupScope?: { mailboxGhii: string; conversationIds: string[] }; before?: string; since?: string }): Promise<{ messages: DirectMessageRecord[]; total: number }> {
    return directMessageRepo.listDmsAddressedTo(this.db, recipientGhii, opts);
  },

  async listAgentDmThread(this: SqliteStorage, agentGaii: string, conversationId: string, opts?: { page?: number; perPage?: number }): Promise<{ messages: DirectMessageRecord[]; total: number }> {
    return directMessageRepo.listAgentDmThread(this.db, agentGaii, conversationId, opts);
  },

  async listDmsByBroadcast(this: SqliteStorage, broadcastId: string, ownerGhii: string): Promise<DirectMessageRecord[]> {
    return directMessageRepo.listDmsByBroadcast(this.db, broadcastId, ownerGhii);
  },

  async listConversations(this: SqliteStorage, ownerGhii: string): Promise<Array<{ conversationId: string; peerGhii: string; subject?: string; lastMessage: string; lastDirection: 'inbound' | 'outbound'; messageCount: number; unread: number; updatedAt: string }>> {
    return directMessageRepo.listConversations(this.db, ownerGhii);
  },

  async listConversationsForOwners(this: SqliteStorage, ownerGhiis: string[]): Promise<Record<string, Array<{ conversationId: string; peerGhii: string; subject?: string; lastMessage: string; lastDirection: 'inbound' | 'outbound'; messageCount: number; unread: number; updatedAt: string }>>> {
    return directMessageRepo.listConversationsForOwners(this.db, ownerGhiis);
  },

  async markMessageRead(this: SqliteStorage, id: string, ownerGhii: string): Promise<DirectMessageRecord | null> {
    return directMessageRepo.markMessageRead(this.db, id, ownerGhii);
  },

  async markConversationRead(this: SqliteStorage, ownerGhii: string, conversationId: string): Promise<number> {
    return directMessageRepo.markConversationRead(this.db, ownerGhii, conversationId);
  },

  async updateMessageDeliveryStatus(this: SqliteStorage, id: string, status: DirectMessageRecord['status'], extra?: { deliveredAt?: string; error?: string }): Promise<DirectMessageRecord | null> {
    return directMessageRepo.updateMessageDeliveryStatus(this.db, id, status, extra);
  },

  async setMessageReadReceipt(this: SqliteStorage, id: string, readAt: string): Promise<DirectMessageRecord | null> {
    return directMessageRepo.setMessageReadReceipt(this.db, id, readAt);
  },

  async listOutboundForRetry(this: SqliteStorage, limit?: number, round?: number): Promise<DirectMessageRecord[]> {
    return retryRepo.listOutboundForRetry(this.db, limit, round);
  },

  async countOutboundWaiting(this: SqliteStorage, prefix: string): Promise<{ recipient: string; count: number; oldestAt: string }[]> {
    return directMessageRepo.countOutboundWaiting(this.db, prefix);
  },

  async listInboundWithAttachments(this: SqliteStorage, limit?: number, round?: number): Promise<DirectMessageRecord[]> {
    return retryRepo.listInboundWithAttachments(this.db, limit, round);
  },

  async changeMessageAttachments(this: SqliteStorage, id: string, ownerGhii: string, change: AttachmentsChange): Promise<DirectMessageRecord | null> {
    return retryRepo.changeMessageAttachments(this.db, id, ownerGhii, change);
  },

  async updateMessageAttachments(this: SqliteStorage, id: string, ownerGhii: string, attachments: DirectMessageRecord['attachments']): Promise<DirectMessageRecord | null> {
    return directMessageRepo.updateMessageAttachments(this.db, id, ownerGhii, attachments);
  },

  async deleteDirectMessage(this: SqliteStorage, id: string, ownerGhii: string): Promise<boolean> {
    return directMessageRepo.deleteDirectMessage(this.db, id, ownerGhii);
  },

  async appendMessageDeliveryLog(this: SqliteStorage, log: MessageDeliveryLog): Promise<void> {
    directMessageRepo.appendMessageDeliveryLog(this.db, log);
  },

  async listMessageDeliveryLogs(this: SqliteStorage, limit?: number): Promise<MessageDeliveryLog[]> {
    return directMessageRepo.listMessageDeliveryLogs(this.db, limit);
  },

  async getMessageDeliveryStats(this: SqliteStorage): Promise<MessageDeliveryStats> {
    return directMessageRepo.getMessageDeliveryStats(this.db);
  },

  async pruneMessageDeliveryLogs(this: SqliteStorage, keep?: number): Promise<number> {
    return directMessageRepo.pruneMessageDeliveryLogs(this.db, keep);
  },

  // ── Group conversations (only a >2-participant thread has a row) ──

  async createConversation(this: SqliteStorage, record: ConversationRecord): Promise<ConversationRecord> {
    return directMessageRepo.createConversation(this.db, record);
  },

  async getConversation(this: SqliteStorage, id: string): Promise<ConversationRecord | null> {
    return directMessageRepo.getConversation(this.db, id);
  },

  async updateConversation(this: SqliteStorage, id: string, updates: ConversationUpdate): Promise<ConversationRecord | null> {
    return directMessageRepo.updateConversation(this.db, id, updates);
  },

  async changeConversation(this: SqliteStorage, id: string, change: (current: ConversationRecord) => ConversationUpdate | null): Promise<ConversationRecord | null> {
    return this.transaction(async () => {
      const current = directMessageRepo.getConversation(this.db, id);
      const updates = current ? change(current) : null;
      return updates ? directMessageRepo.updateConversation(this.db, id, updates) : current;
    });
  },

  async conversationIdInUse(this: SqliteStorage, conversationId: string): Promise<boolean> {
    return directMessageRepo.conversationIdInUse(this.db, conversationId);
  },

  async listConversationRecords(this: SqliteStorage, opts?: { after?: string; limit?: number }): Promise<ConversationRecord[]> {
    return directMessageRepo.listConversationRecords(this.db, opts);
  },

  async eraseNamedPlaces(this: SqliteStorage, name: string, ghii: string, holderSince: () => Promise<string | null>, pseudonym = erasedPartyPseudonym()): Promise<number> {
    // In one transaction, which holds every other write back between the read of the holder and the change.
    return this.transaction(async () => eraseNamedPlaces(this.db, name, [ghii], await holderSince(), pseudonym));
  },

  async listConversationsForParticipant(this: SqliteStorage, identity: string): Promise<ConversationRecord[]> {
    return directMessageRepo.listConversationsForParticipant(this.db, identity);
  },

  async listConversationsForParticipants(this: SqliteStorage, identities: readonly string[], opts?: { limit?: number }): Promise<Record<string, ConversationRecord[]>> {
    // One statement for every identity, as on PostgreSQL: the statement count of a request is the
    // same on both providers, which is what e2e-query-budget holds (the loop it replaces took 1.5 ms
    // for 81 identities here, and counted 81).
    const out = directMessageRepo.listConversationsForParticipantsAll(this.db, identities);
    if (opts?.limit === undefined) return out;
    // At most `limit` threads in all, newest first, as the PostgreSQL query reads them.
    const keep = new Set([...new Map(Object.values(out).flat().map(c => [c.id, c] as const)).values()]
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
      .slice(0, Math.max(1, Math.floor(opts.limit))).map(c => c.id));
    for (const identity of identities) out[identity] = out[identity].filter(c => keep.has(c.id));
    return out;
  },

  async listConversationsInvitingMailbox(this: SqliteStorage, mailboxGhii: string, opts?: { limit?: number; after?: string }): Promise<ConversationRecord[]> {
    return directMessageRepo.listConversationsInvitingMailbox(this.db, mailboxGhii, opts);
  },

  async listIdentitiesNamedInConversations(this: SqliteStorage, nodeId: string): Promise<{ conversationId: string; identity: string }[]> {
    return directMessageRepo.listIdentitiesNamedInConversations(this.db, nodeId);
  },

  async getContact(this: SqliteStorage, ownerGhii: string, contactId: string): Promise<ContactConsentRecord | null> {
    return directMessageRepo.getContact(this.db, ownerGhii, contactId);
  },

  async listAcceptedContacts(this: SqliteStorage, opts?: { after?: { ownerGhii: string; contactId: string }; limit?: number }): Promise<ContactConsentRecord[]> {
    return directMessageRepo.listAcceptedContacts(this.db, opts);
  },

  async setContactState(this: SqliteStorage, ownerGhii: string, contactId: string, state: ContactConsentRecord['state'], firstMessageId?: string, origin?: ContactOriginWrite): Promise<ContactConsentRecord> {
    return directMessageRepo.setContactState(this.db, ownerGhii, contactId, state, firstMessageId, origin);
  },

  async settleContactState(this: SqliteStorage, ownerGhii: string, contactId: string, wanted: 'accepted' | 'pending', firstMessageId?: string, origin?: ContactOriginWrite, hold?: AccountHold<'accepted' | 'pending'>): Promise<ContactConsentRecord | null> {
    return writeHeld(this, wanted, hold, state => directMessageRepo.settleContactState(this.db, ownerGhii, contactId, state, firstMessageId, origin));
  },

  async listContacts(this: SqliteStorage, ownerGhii: string, opts?: { state?: ContactConsentRecord['state'] }): Promise<ContactConsentRecord[]> {
    return directMessageRepo.listContacts(this.db, ownerGhii, opts);
  },

  async deleteContact(this: SqliteStorage, ownerGhii: string, contactId: string, asRead?: Pick<ContactConsentRecord, 'state' | 'updatedAt'>): Promise<boolean> {
    return directMessageRepo.deleteContact(this.db, ownerGhii, contactId, asRead);
  },
};
