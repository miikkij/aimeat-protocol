/**
 * @file src/services/owner/mailbox-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading an owner's mailbox: WHO may, and WHAT each of them is shown. The one
 *   implementation behind the four REST read doors (inbox, conversations, one thread, overview) and
 *   the two `*_as_owner` MCP tools, so a surface cannot come to its own answer about either.
 *
 *   THREE READERS, and the difference between them is the whole design.
 *
 *   - The owner in person. An owner session, as before: everything the Messages page shows,
 *     including the threads their own agents had with other people, the agent list and the groups.
 *   - A published app acting in the owner's name, holding `messages:read`. An app grant already
 *     resolves to the owner, and `messages:send` already sends as the owner, so this is the read half
 *     of a pair that existed with one half missing. The consent screen has promised it all along:
 *     "Read direct messages addressed to you".
 *   - An agent (or an ecosystem app) holding `messages:read-as-owner`. An agent acts under its own
 *     identity, so reaching the owner's mailbox is a delegation of its own, beside
 *     `messages:send-as-owner` and `messages:delete-as-owner`, and outside every wildcard.
 *
 *   The last two see the owner's OWN mailbox and nothing next to it: no agent's threads, no agent
 *   list, no groups, no tracked-response rules. Those are other things with other permissions, and a
 *   word about messages does not reach them.
 *
 *   `messages:read` on an AGENT still means that agent's own messages (agent-inbox, agent-thread),
 *   and nothing here changes it. An agent holding only that word is refused at these doors, because
 *   the handlers below read the owner's mailbox by the owner's name, and an owner name is not a
 *   principal (security-development-dna invariant 11): letting it through would have handed every
 *   agent with the commonest messaging word its siblings' conversations.
 *
 *   A FEDERATED session is refused as well. Its `owner` is the local part of a name that belongs to
 *   another node, so the mailbox it resolves to is whichever local account happens to share that
 *   name.
 *
 *   CONTENT RISK. An app or an agent reading in the owner's name is an AI reader: every message,
 *   conversation row and first-contact request whose words came from someone outside the account
 *   carries `content_risk` (services/content/risk-read.ts), and each read answers the warning line as
 *   `contentRiskWarning`. The owner in person gets no field. A row's last message and a request's
 *   first message are read as outside items (subject kind 'external'), because the row does not carry
 *   the message id the stored marks are kept under; the thread read gives the message's own marks.
 * @structure MESSAGES_READ_AS_OWNER_SCOPE · mailboxReaderOf · delegateReaderFor · readOwnerInbox ·
 *   readOwnerConversations · readOwnerThread · readOwnerOverview · noteDelegatedRead
 * @usage
 *   const reader = mailboxReaderOf(req.auth!, config.nodeId);
 *   if (!reader) → 403
 *   const { conversations, contentRiskWarning } = await readOwnerConversations({ storage, config }, reader);
 * @version-history
 *   v1.5.0 — 2026-12-15 — The four reads take { storage, config } and mark an outside sender's words for an
 *     app or an agent reading in the owner's name, as aimeat_dm_thread and the agent's own reads do; the
 *     records of a message's provenance come with `records: true` (F-93689d5dd5).
 *   v1.4.1 — 2026-10-27 — readOwnerThread of an agent's thread asks readAgentDmThread for the owner's
 *     whole merge, which an agent of its own now gets only with messages:read-as-owner (secaudit2026oct26).
 *   v1.4.0 — 2026-10-26 — readOwnerThread: each message carries its reactions (services/message-reactions.ts).
 *   v1.3.0 — 2026-10-25 — readOwnerOverview takes `compact`: each row's last message is cut to a
 *     preview and each agent is its id and names. The Messages page renders nothing more, and on
 *     aimeat.io the whole answer was 557 kB, 300 kB of it full message bodies and 218 kB agent records.
 *   v1.2.0 — 2026-10-21 — A group thread's `conversation` carries `invited` and `you_manage` (group chat).
 *   v1.1.0 — 2026-10-08 — readOwnerInbox and readOwnerThread take the config, and each message then
 *     carries its provenance record, not only the summary: a private message's record answers 404
 *     at /v1/provenance/:id for its recipient (aiprov D6).
 *   v1.0.2 — 2026-09-26 — delegateReaderFor takes the owner's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.0.1 — 2026-09-24 — The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.0.0 — 2026-09-12 — Initial: messages:read-as-owner for agents, and the messages:read door for
 *     apps, on the four mailbox reads that were owner-session only.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, DirectMessageRecord, ConversationRecord } from '../../storage/interface.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { isForeignPrincipal, isSameOwner, localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { createMessagingDbService, type OwnerConversation } from '../db/messaging-db-service.js';
import { createMessagesInboxService, type InboxOverview } from '../db/messages-inbox-db-service.js';
import type { AgentRecordView } from '../agent/record-view.js';
import { withMessageProvenance } from '../message/provenance.js';
import { readAgentDmThread } from '../agent/dm-reads.js';
import { withReactions } from '../message/reactions.js';
import { isParticipant } from '../conversation/group.js';
import { riskForRead, messageRiskItems, withRisk, type ReadItem, type RiskReader } from '../content/risk-read.js';
import type { ContentRisk } from '../content/risk-types.js';
import type { InboxRequest } from '../db/messages-inbox-db-service.js';
import { logger } from '../../utils/logger.js';

type MailboxDeps = { storage: Storage; config: AimeatConfig };

/** A message, row or request as the reads answer it: with `content_risk` for an AI reader. */
export type WithContentRisk<T> = T & { content_risk?: ContentRisk };

/** The answer's warning line under the field name every read answers it with, or nothing. */
export function riskWarningField(warning: string | null): { content_risk_warning?: string } {
  return warning ? { content_risk_warning: warning } : {};
}

/** The reader the content risk read asks: anyone but the owner in person is an AI reader. */
function riskReaderOfMailbox(reader: MailboxReader): RiskReader {
  return { principal: reader.actor, ownerGhii: reader.ownerGhii, inPerson: reader.kind === 'owner' };
}

const MESSAGE_WORDS = ['subject', 'body', 'attachments', 'interactive'] as const;

/** The messages of one answer with their marks, and the answer's warning line. */
async function markMessages<T extends DirectMessageRecord>(
  deps: MailboxDeps, reader: MailboxReader, messages: T[],
): Promise<{ messages: Array<WithContentRisk<T>>; contentRiskWarning: string | null }> {
  const rr = await riskForRead(deps, riskReaderOfMailbox(reader), messageRiskItems(messages));
  return {
    messages: messages.map((m, i) => withRisk(m as unknown as Record<string, unknown>, rr.items[i] ?? null, MESSAGE_WORDS) as unknown as WithContentRisk<T>),
    contentRiskWarning: rr.warning,
  };
}

/** Whether words written by `who` came from outside the reader's account (an unknown writer does not). */
function fromOutside(who: string | undefined, reader: MailboxReader): boolean {
  return !!who && ownerGhiiOf(who) !== reader.ownerGhii;
}

/**
 * Conversation rows (and the rows folded into them) and first-contact requests with their marks: a
 * row whose last message, and a request whose first message, someone outside the account wrote.
 */
async function markRowsAndRequests<R extends OwnerConversation>(
  deps: MailboxDeps, reader: MailboxReader, rows: R[], requests: InboxRequest[] = [],
): Promise<{ rows: Array<WithContentRisk<R>>; requests: Array<WithContentRisk<InboxRequest>>; contentRiskWarning: string | null }> {
  const flat: OwnerConversation[] = [];
  const walk = (list: readonly OwnerConversation[]) => { for (const c of list) { flat.push(c); if (c.folded) walk(c.folded); } };
  walk(rows);
  const items: ReadItem[] = [];
  const at = new Map<object, number>();
  for (const c of flat) {
    if (!fromOutside(c.lastSenderGhii, reader)) continue;
    at.set(c, items.length);
    items.push({
      subject: { kind: 'external', owner: reader.ownerGhii, ref: `conversation:${c.conversationId}:last` },
      text: [c.subject ?? '', c.lastMessage ?? ''].filter(s => s.trim()).join('\n\n'),
    });
  }
  for (const r of requests) {
    if (!fromOutside(r.contactId, reader)) continue;
    at.set(r, items.length);
    items.push({ subject: { kind: 'external', owner: reader.ownerGhii, ref: `request:${r.conversationId}` }, text: r.body });
  }
  if (!items.length) return { rows, requests, contentRiskWarning: null };
  const rr = await riskForRead(deps, riskReaderOfMailbox(reader), items);
  const riskOf = (o: object): ContentRisk | null => (at.has(o) ? rr.items[at.get(o)!] ?? null : null);
  const markRow = <C extends OwnerConversation>(c: C): C => {
    const marked = withRisk(c as unknown as Record<string, unknown>, riskOf(c), ['subject', 'lastMessage']) as unknown as C;
    return c.folded ? { ...marked, folded: c.folded.map(markRow) } : marked;
  };
  return {
    rows: rows.map(markRow),
    requests: requests.map(r => withRisk(r as unknown as Record<string, unknown>, riskOf(r), ['preview', 'body']) as unknown as InboxRequest),
    contentRiskWarning: rr.warning,
  };
}

/**
 * Read the owner's mailbox as the owner. Outside every wildcard (utils/scope-coverage.ts): "Full
 * access" is one click, and nobody clicking it is deciding that an agent may read every conversation
 * they have.
 */
export const MESSAGES_READ_AS_OWNER_SCOPE = 'messages:read-as-owner';

/** What a principal's session says, and only the fields this decision reads. */
export interface MailboxPrincipal {
  sub: string;
  owner: string;
  roles: string[];
  scopes?: string[];
  federated?: boolean;
}

export type MailboxReaderKind = 'owner' | 'app' | 'delegate';

/** Somebody the mailbox doors serve, and the mailbox they reach. */
export interface MailboxReader {
  kind: MailboxReaderKind;
  /** The mailbox: always the principal's OWN owner, derived from the session. */
  ownerGhii: string;
  ownerName: string;
  /** Who is actually reading, for the audit line. */
  actor: string;
}

/**
 * Who is reading, or null when the principal is none of the three readers.
 *
 * The mailbox is `${owner}@${nodeId}` in every case. `owner` names the account, never the principal,
 * so it decides WHERE the door leads and nothing about whether it opens; the roles and the word do
 * that.
 */
export function mailboxReaderOf(auth: MailboxPrincipal, nodeId: string): MailboxReader | null {
  const roles = auth.roles ?? [];
  const scopes = auth.scopes ?? [];
  const at = (kind: MailboxReaderKind): MailboxReader => ({
    kind, ownerGhii: `${auth.owner}@${nodeId}`, ownerName: auth.owner, actor: auth.sub,
  });
  if (isForeignPrincipal(auth)) return null;
  const isApp = roles.includes('app');
  const actsForSomeone = isApp || roles.includes('agent') || roles.includes('ecosystem');
  if (!actsForSomeone && (roles.includes('owner') || roles.includes('operator'))) return at('owner');
  if (isApp) return scopeIsCovered(scopes, 'messages:read') ? at('app') : null;
  if (scopeIsCovered(scopes, MESSAGES_READ_AS_OWNER_SCOPE)) return at('delegate');
  return null;
}

/**
 * The reader for an MCP session. The tool is registered only for a principal holding the word, so
 * the session GAII is enough: the mailbox is that GAII's own owner's.
 */
export function delegateReaderFor(agentGaii: string, nodeId: string): MailboxReader {
  const owner = localAccountName(agentGaii);
  return { kind: 'delegate', ownerGhii: `${owner}@${nodeId}`, ownerName: owner, actor: agentGaii };
}

/**
 * The audit line for a delegated read. An agent that reads a person's correspondence leaves no trace
 * in the mailbox itself, so this line is the only record of which agent read what — the same record
 * aimeat_dm_send_as_owner and aimeat_dm_delete_as_owner keep for theirs.
 */
export function noteDelegatedRead(reader: MailboxReader, what: string, detail: Record<string, unknown> = {}): void {
  if (reader.kind !== 'delegate') return;
  logger.info('mailbox read as owner (delegated)', { agent: reader.actor, owner: reader.ownerGhii, what, ...detail });
}

/** Inbound messages from accepted contacts, newest first. Pending first-contact senders stay out. */
export async function readOwnerInbox(
  deps: MailboxDeps,
  reader: MailboxReader,
  /** `records`: each message then carries its record ({ id, record, record_url }), not only the summary. */
  opts: { unreadOnly?: boolean; page: number; perPage: number; records?: boolean },
): Promise<{ messages: Array<WithContentRisk<DirectMessageRecord>>; total: number; unread: number; contentRiskWarning: string | null }> {
  const { storage } = deps;
  const { messages, total, unread } = await storage.listInbox(reader.ownerGhii, {
    unreadOnly: opts.unreadOnly ?? false, page: opts.page, perPage: opts.perPage,
  });
  const pending = new Set((await storage.listContacts(reader.ownerGhii, { state: 'pending' })).map(c => c.contactId));
  const visible = messages.filter(m => !pending.has(m.senderGhii));
  noteDelegatedRead(reader, 'inbox', { page: opts.page });
  const marked = await markMessages(deps, reader, await withMessageProvenance(storage, visible, opts.records ? deps.config : undefined));
  return { messages: marked.messages, total, unread, contentRiskWarning: marked.contentRiskWarning };
}

/** The conversation list. The owner in person also sees their agents' threads with other people. */
export async function readOwnerConversations(
  deps: MailboxDeps,
  reader: MailboxReader,
): Promise<{ conversations: Array<WithContentRisk<OwnerConversation>>; contentRiskWarning: string | null }> {
  const result = await createMessagingDbService(deps.storage).ownerConversations(reader.ownerGhii, reader.ownerName, {
    agentThreads: reader.kind === 'owner',
  });
  noteDelegatedRead(reader, 'conversations', { count: result.conversations.length });
  const marked = await markRowsAndRequests(deps, reader, result.conversations);
  return { conversations: marked.rows, contentRiskWarning: marked.contentRiskWarning };
}

export type OwnerThreadResult =
  | { ok: true; messages: Array<WithContentRisk<DirectMessageRecord>>; total: number; contentRiskWarning: string | null;
      conversation: { id: string; kind: ConversationRecord['kind']; subject?: string; participants: string[]; alias?: string; created_by: string; invited: string[]; you_manage: boolean } | null }
  | { ok: false; code: 'FORBIDDEN'; message: string };

/**
 * One thread from the owner's mailbox.
 *
 * `agentGaii` reads one of the owner's agents' own threads (the "via <agent>" rows of the list). Only
 * the owner in person may, because only the owner in person is shown those rows; and only for their
 * OWN agent, verified before anything is read under that identity.
 */
export async function readOwnerThread(
  deps: MailboxDeps,
  reader: MailboxReader,
  conversationId: string,
  /** `records`: each message then carries its record ({ id, record, record_url }), not only the summary. */
  opts: { page: number; perPage: number; agentGaii?: string; records?: boolean },
): Promise<OwnerThreadResult> {
  const { storage } = deps;
  let readAs = reader.ownerGhii;
  if (opts.agentGaii) {
    if (reader.kind !== 'owner') {
      return { ok: false, code: 'FORBIDDEN', message: "An agent's own threads are shown to the owner in person only" };
    }
    const agents = await storage.getAgentsByOwner(reader.ownerName).catch(err => {
      logger.warn('readOwnerThread: continuing after a suppressed failure', { error: String(err) });
      return [];
    });
    if (!agents.some(a => a.gaii === opts.agentGaii)) {
      return { ok: false, code: 'FORBIDDEN', message: 'Not one of your agents' };
    }
    readAs = opts.agentGaii;
  }
  // `agentGaii` reads under the agent, and a GROUP thread's copies live in the owner's mailbox rather
  // than the agent's, so the plain owner-keyed read returned an empty thread for exactly the rows the
  // list had just advertised. readAgentDmThread resolves that the way the agent's own door does.
  // Each message's reactions come with it (readAgentDmThread attaches its own).
  const result = opts.agentGaii
    // The owner in person reads their own mailbox's rows of the thread too, as before (secaudit2026oct26).
    ? await readAgentDmThread(storage, opts.agentGaii, conversationId, { page: opts.page, perPage: opts.perPage }, true)
    : await storage.listConversation(readAs, conversationId, { page: opts.page, perPage: opts.perPage })
      .then(async page => ({ ...page, messages: await withReactions(storage, page.messages) }));
  // A group thread carries its membership, which is part of reading it for a PARTICIPANT and for
  // nobody else: anyone holding the id would otherwise get the subject, the creator and every
  // participant back with the empty page.
  const found = await storage.getConversation(conversationId);
  const conversation = found && isParticipant(found, readAs) ? found : null;
  noteDelegatedRead(reader, 'thread', { conversationId, page: opts.page });
  const marked = await markMessages(deps, reader, await withMessageProvenance(storage, result.messages, opts.records ? deps.config : undefined));
  return {
    ok: true,
    messages: marked.messages,
    total: result.total,
    contentRiskWarning: marked.contentRiskWarning,
    conversation: conversation ? {
      id: conversation.id, kind: conversation.kind, subject: conversation.subject,
      participants: conversation.participants, alias: conversation.alias, created_by: conversation.createdBy,
      // Group chat: who is still to answer, and whether this reader manages the members (the rule of
      // conversation-group-manage.ts groupView, written here because importing that file closes an
      // import cycle through contacts.ts).
      invited: conversation.invited ?? [],
      you_manage: !conversation.alias && isSameOwner(conversation.createdBy, readAs),
    } : null,
  };
}

/**
 * The whole inbox in one call. The owner in person gets every part the Messages page mounts; anyone
 * reading in their name gets the messages part (requests, conversations, flags, names) with the other
 * parts present and empty, so a client written against the owner's shape keeps working.
 *
 * `unreadOnly` and `limit` narrow the conversation list after it is composed, newest first, and
 * `conversationsTotal` says how many matched before the limit. Without either, the list is whole,
 * which is what the Messages page mounts. They exist for a chat: a busy mailbox is a hundred and
 * fifty threads, and an AI asked "what is waiting for me" needs the first few.
 *
 * `compact` is the shape a list renders: `lastMessage` cut to {@link OVERVIEW_PREVIEW_CHARS} and each
 * agent reduced to its id and names. A reader that answers from the text itself (the MCP tool) leaves
 * it off and gets the whole body.
 */
export async function readOwnerOverview(
  deps: MailboxDeps,
  reader: MailboxReader,
  opts: { unreadOnly?: boolean; limit?: number; compact?: boolean } = {},
): Promise<Omit<InboxOverview, 'agents' | 'conversations' | 'requests'> & {
  conversations: Array<WithContentRisk<OwnerConversation>>; requests: Array<WithContentRisk<InboxRequest>>;
  agents: Array<AgentRecordView | AgentNames>; conversationsTotal: number; contentRiskWarning: string | null;
}> {
  const data = await createMessagesInboxService(deps.storage).overview(reader.ownerGhii, reader.ownerName, {
    inPerson: reader.kind === 'owner',
  });
  const matching = opts.unreadOnly ? data.conversations.filter(c => c.unread > 0) : data.conversations;
  const shown = opts.limit ? matching.slice(0, opts.limit) : matching;
  noteDelegatedRead(reader, 'overview', { conversations: shown.length });
  // The marks read the whole words, before a compact row cuts them to a preview.
  const marked = await markRowsAndRequests(deps, reader, shown, data.requests);
  const conversations = marked.rows;
  const risk = { requests: marked.requests, contentRiskWarning: marked.contentRiskWarning };
  if (!opts.compact) return { ...data, conversations, ...risk, conversationsTotal: matching.length };
  return {
    ...data,
    conversations: conversations.map(previewRow),
    ...risk,
    agents: data.agents.map((a): AgentNames => ({ gaii: a.gaii, name: a.name, displayName: a.displayName })),
    conversationsTotal: matching.length,
  };
}

/** An agent in a compact overview: what a recipient suggestion and a row label read. */
export type AgentNames = Pick<AgentRecordView, 'gaii' | 'name' | 'displayName'>;

/** How much of a conversation's last message a compact overview carries: more than a list row shows. */
export const OVERVIEW_PREVIEW_CHARS = 200;

function previewRow(c: OwnerConversation): OwnerConversation {
  const chars = Array.from(c.lastMessage ?? '');
  const lastMessage = chars.length > OVERVIEW_PREVIEW_CHARS ? `${chars.slice(0, OVERVIEW_PREVIEW_CHARS).join('')}…` : c.lastMessage;
  return { ...c, lastMessage, ...(c.folded ? { folded: c.folded.map(previewRow) } : {}) };
}
