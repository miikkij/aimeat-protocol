/**
 * @file src/services/conversation/group.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A conversation with more than two participants: people and AIs in one thread, each
 *   holding their own mailbox copy of every message.
 *
 *   Direct messaging was built for a pair. The thread id is a hash of the two sorted identities
 *   (utils/messaging.ts conversationIdFor), which is elegant for two and cannot express three. This
 *   file adds the n-party case WITHOUT touching the pair case: a group thread stores a
 *   ConversationRecord, a pair thread stores nothing and still derives its id, and the absence of a
 *   record is what says which one you are looking at.
 *
 *   What is deliberately unchanged: delivery stays per person. Every participant gets their own row,
 *   so read state, deletion and the inbox query are the ones already written and tested — a group is
 *   n mailboxes, not a new kind of mailbox.
 *
 *   What is deliberately different: `recipientGhii` on every copy is the THREAD's address (the alias
 *   it was opened through, or `group:<id>`), the same value in each copy. In a pair, recipientGhii
 *   answers "who is the other one", and in a group there is no such person. Naming the thread keeps
 *   the field meaningful ("this was addressed to support") and makes every participant's list agree,
 *   at the cost of the conversations list showing the thread rather than a peer — which is what a
 *   group is.
 * @structure
 *   - createGroupConversation() — open a thread with a membership
 *   - sendGroupMessage() — one message, one copy per participant mailbox
 *   - stampSentVersions() — each attachment of this node records the version that is sent
 *   - fanOutToParticipants() — the shared write: one copy per mailbox, notify, wake the agents
 *   - setParticipants() — replace the membership (a support thread re-resolves its operators)
 *   - emitGroupChange() — the live `messages` event, to the thread's own mailboxes only
 *   - threadAddressFor() — the address a group's copies carry
 *   - isParticipant() / readsGroupThread() — who writes in a thread, and who reads it
 *   A person's own groups (create, members, leave, invitations) are in conversation-group-manage.ts.
 * @usage
 *   const convo = await createGroupConversation(ctx, { createdBy, participants, subject });
 *   await sendGroupMessage(ctx, { conversationId: convo.id, senderGhii, body });
 * @version-history
 *   2026-12-26 — knowsGroup: who may learn that a group exists (consumer accounts phase 3).
 *   2026-12-25 — A copied file is noted on the message as it is then (storeAttachmentOutcome).
 *   2026-12-24 — A copy is stored only for the account that was in the thread when the message was sent: a
 *     member erased meanwhile gets none, and nobody is told for them (security review, item 51.4a).
 *   2026-12-22 — A member who blocked the writer keeps the copy and gets no notice, push or agent wake of it
 *     (security review portion 32, F-c53e4459bd). Threads of a named address are unchanged.
 *   2026-12-16 — The dm.inbound wake of an agent member is built by services/message/dm-inbound.ts, the
 *     one builder of that delivery (security review portion 21, remark 3). Same payload.
 *   2026-12-16 — A message to a group reaches a member account's person at home as a copy (federation phase B.3).
 *   2026-12-16 -- readsGroupThread: who reads a thread's members and copies. An agent that reaches a thread
 *     only through its owner reads it with messages:read-as-owner (decision of 2026-12-16, security review
 *     portion 20, F-e1ef85b283).
 *   v1.7.0 -- 2026-11-21 -- Each other participant's copy goes to the content risk marks (a shared write,
 *     or intake for a message from another node).
 *   v1.6.1 -- 2026-11-14 -- notify() passes i18n so the notification is written in its recipient's
 *     language (notiftext.group_message, direct_message).
 *   v1.6.0 -- 2026-10-22 -- sendGroupMessage stamps each of this node's attachments with the version
 *     that is sent (stampSentVersions), as a direct send does, so a participant's copy is made of that
 *     version or of nothing (secaudit 2026-10 wave 3, v82).
 *   v1.5.0 — 2026-10-21 — Group chat. createGroupConversation takes `invited` (people who have not
 *     answered yet), and they count towards the floor and the ceiling. The live `messages` event goes
 *     to the mailboxes of the thread's participants and invitees (emitGroupChange), where it had gone
 *     to every stream on the node.
 *   v1.4.0 — 2026-10-17 — sentByAgent / sentByAgentName: a message an agent sends in its owner's name
 *     says so on every participant's copy (services/message-send-as-owner.ts).
 *   v1.3.0 — 2026-09-24 — SECURITY (audit A5-3): sendGroupMessage asks the account's send limit
 *     (services/message-send-limit.ts) before it reads or writes anything, and answers RATE_LIMITED
 *     past it. A door that took the turn before its own writes hands it on in `sendLimit`.
 *   v1.2.0 — 2026-09-08 — A file sent into a group thread is duplicated into each recipient's own
 *     storage, as it always has been in a 1:1 DM. It never was here: every mailbox got the sender's
 *     descriptor, so nobody but the sender could open the file, and the retry sweep had nothing to
 *     pick up. support@operators runs on this path, which is where an agent reports a fault with the
 *     evidence attached.
 *   v1.0.0 — 2026-08-11 — Initial: group threads, built for support@operators and for any thread
 *     with several people and AIs in it.
 *   v1.1.0 — 2026-08-23 — Two refusals that hit the one-owner node hardest. A mailbox shared by
 *     several participants now tells the ones who did not write it: an owner whose OWN agent posted
 *     to support@operators was skipped as "the sender" and got no row worth reading, no bell and
 *     delivered:0. And a NAMED thread may have a single participant, because a role with one holder
 *     is still the role. Fan-out extracted so the next caller (an inbound support frame from a peer)
 *     writes copies the same way rather than a second time.
 */
import { randomUUID } from 'node:crypto';
import type { ConversationRecord, DirectMessageAttachment, InteractivePayload, Storage } from '../../storage/interface.js';
import { deliverDirectMessage, type DeliveryCtx } from '../message/delivery.js';
import { duplicateMessageAttachments, storeAttachmentOutcome } from '../attachment-duplication.js';
import { isSameOwner, localAccountName, parseGaiiLoose } from '../../utils/gaii.js';
import { deliveryTargetFor, messagePreviewWithAttachments } from '../../utils/messaging.js';
import { notify } from '../notify.js';
import { whileAccountStands } from '../account/late-write.js';
import { accountMark } from '../account/mark.js';
import { blockedSenderAccount } from '../contact/same-account.js';
import { emitMailboxChange } from '../message/mailbox-change.js';
import { emitDmInbound } from '../message/dm-inbound.js';
import { checkSendLimit, type SendLimitMark } from '../message/send-limit.js';
import { contentRiskAfterWrite, contentRiskMessageText } from '../content/risk-intake.js';
import { homeOfMemberAccount, forwardToHome } from '../federation/member-account/forward-home.js';
import { actsForOperatorAccount } from '../operator/override.js';

/** The maximum number of identities in one group thread. High enough for a team plus its AIs, low
 *  enough that a single send stays one bounded write rather than an unbounded fan-out. */
export const MAX_GROUP_PARTICIPANTS = 64;

/**
 * The address every copy of a group message carries as its recipient.
 *
 * An aliased thread keeps the alias, because that is what the sender actually wrote and it stays
 * true after the membership behind it changes. An ad-hoc group has no such name, so it carries its
 * own id — never a participant, which would make one member look like the addressee.
 */
export function threadAddressFor(convo: Pick<ConversationRecord, 'id' | 'alias'>): string {
  return convo.alias ?? `group:${convo.id}`;
}

/**
 * May `identity` read and write in this thread?
 *
 * An owner's agent counts as the owner: a participant listed as `alice@node` is joined by
 * `bot#alice@node`, because an agent acts for the person who owns it and the two share a mailbox
 * anyway (delivery resolves an agent to its owner). The reverse holds too — a thread that named an
 * agent admits the human behind it, who can already read the mailbox the copy landed in.
 */
export function isParticipant(convo: ConversationRecord, identity: string): boolean {
  return convo.participants.some(p => p === identity || isSameOwner(p, identity));
}

/**
 * May `reader` READ this thread: its members and its copies? A reader named in the thread by its own
 * identity may, and so may the account itself (a person reads their own mailbox, where every copy of
 * their agents lands). An agent or an ecosystem app that reaches the thread only through its owner
 * (isParticipant) reads the owner's copies only with messages:read-as-owner (`readsOwnerMailbox`), as
 * the 1:1 read asks (services/agent/dm-reads.ts). Writing into the thread is isParticipant, unchanged
 * (Lifecycle Central decision decision-an-agent-reads-its-owner-s-group-dm-copies-with-messages-rea).
 */
export function readsGroupThread(convo: ConversationRecord, reader: string, readsOwnerMailbox: boolean): boolean {
  if (convo.participants.includes(reader)) return true;
  if (!isParticipant(convo, reader)) return false;
  return deliveryTargetFor(reader) === reader || readsOwnerMailbox;
}

/**
 * May `identity` (a GHII, a GAII or a GEAI) know that the group exists? To everybody else its id answers
 * exactly as an id that names no group: a change of its members and leaving it say "No such group.", and a
 * message that names it is an ordinary message between two people (Jouni, 2026-12-25).
 *
 * Known means any relation, never a right: the caller's account is in the group, manages it, is invited to
 * it, holds a message of it from the time it was in it, or is the node operator's. A known caller meets the
 * group's own refusals.
 */
export async function knowsGroup(storage: Storage, convo: ConversationRecord, identity: string): Promise<boolean> {
  if (isParticipant(convo, identity) || isSameOwner(convo.createdBy, identity)) return true;
  if ((convo.invited ?? []).some(p => isSameOwner(p, identity))) return true;
  // A former member keeps the copies written while they were in it. A copy of the group is addressed to the
  // group; a message between two people under the same id is not, and says nothing about the group.
  const { messages } = await storage.listConversation(deliveryTargetFor(identity), convo.id, { page: 1, perPage: 200 });
  if (messages.some(m => m.recipientGhii === threadAddressFor(convo))) return true;
  return actsForOperatorAccount(storage, undefined, { principal: identity, owner: localAccountName(identity) });
}

export type GroupSendResult =
  | { ok: true; messageId: string; delivered: number }
  | { ok: false; code: 'CONVERSATION_NOT_FOUND' | 'NOT_A_PARTICIPANT' }
  | { ok: false; code: 'RATE_LIMITED'; retryAfterSec: number; message: string };

export interface CreateGroupInput {
  createdBy: string;
  participants: string[];
  subject?: string;
  /** The named address this thread was opened through (`support@operators`), when there was one. */
  alias?: string;
  /** Use this id instead of a fresh one, so both nodes know a cross-node ticket by the same name. */
  id?: string;
  /** The one party on another node. NOT a participant — see ConversationRecord.remote. */
  remote?: ConversationRecord['remote'];
  /** People invited who have not answered yet. NOT participants — see ConversationRecord.invited. */
  invited?: string[];
}

export type CreateGroupResult =
  | { ok: true; conversation: ConversationRecord }
  | { ok: false; code: 'TOO_FEW_PARTICIPANTS' | 'TOO_MANY_PARTICIPANTS' | 'CROSS_NODE_UNSUPPORTED'; message: string };

/**
 * Open a group thread.
 *
 * The creator is always a member, whether or not the caller listed them: a thread you cannot read is
 * not a thread you opened. Duplicates collapse, because membership is a set.
 *
 * LIMIT, stated rather than discovered: every participant must live on THIS node. A group is n
 * mailbox copies written in one pass, and a copy on a peer node is a federation frame with its own
 * delivery, retry and membership-agreement problem. That is a separate piece of work; refusing it
 * here is better than half-delivering a thread and calling it sent.
 *
 * A NAMED thread may have one participant. `support@operators` on a node with a single operator
 * resolves to that one person, and the creator IS that person, so the membership collapses to one
 * and the old floor of two refused it with 503 NO_OPERATORS: the only operator of a node could not
 * write to their own support address. A name is addressed to a ROLE, and a role with one holder is
 * still the role. An UNNAMED ad-hoc group of one is a mistake and still refuses.
 */
export async function createGroupConversation(ctx: DeliveryCtx, input: CreateGroupInput): Promise<CreateGroupResult> {
  const { config, storage } = ctx;
  const participants = [...new Set([input.createdBy, ...input.participants].map(p => p.trim()).filter(Boolean))];
  const invited = [...new Set((input.invited ?? []).map(p => p.trim()).filter(p => p && !participants.includes(p)))];

  // An invitee counts towards the floor: a group of its creator and two invitations is a group
  // waiting for its answers, not a mistake.
  const floor = input.alias ? 1 : 2;
  if (participants.length + invited.length < floor) {
    return {
      ok: false, code: 'TOO_FEW_PARTICIPANTS',
      message: floor === 1
        ? 'A conversation needs at least one participant'
        : 'A conversation needs at least two participants',
    };
  }
  if (participants.length + invited.length > MAX_GROUP_PARTICIPANTS) {
    return { ok: false, code: 'TOO_MANY_PARTICIPANTS', message: `A conversation holds at most ${MAX_GROUP_PARTICIPANTS} participants` };
  }
  const foreign = [...participants, ...invited].filter(p => parseGaiiLoose(p).node !== config.nodeId);
  if (foreign.length) {
    return {
      ok: false, code: 'CROSS_NODE_UNSUPPORTED',
      message: `A group conversation is currently node-local; these participants are on another node: ${foreign.join(', ')}`,
    };
  }

  const now = new Date().toISOString();
  const conversation = await storage.createConversation({
    // A caller may name the thread when both sides have to know it by the same id. Nobody else does,
    // and a collision is the caller's to detect: receiveRemoteSupportMessage checks before it asks.
    id: input.id ?? randomUUID(),
    kind: 'group',
    subject: input.subject,
    participants,
    createdBy: input.createdBy,
    alias: input.alias,
    remote: input.remote,
    ...(invited.length ? { invited } : {}),
    createdAt: now,
    updatedAt: now,
  });
  emitGroupChange(conversation);
  return { ok: true, conversation };
}

/**
 * Tell the open Messages pages of everyone this thread concerns that it changed: each participant's
 * and each invitee's mailbox, once (message/mailbox-change.ts).
 */
export function emitGroupChange(convo: Pick<ConversationRecord, 'participants' | 'invited'>, extra: string[] = []): void {
  emitMailboxChange([...convo.participants, ...(convo.invited ?? []), ...extra]);
}

export interface GroupSendInput {
  conversationId: string;
  senderGhii: string;
  body: string;
  attachments?: DirectMessageAttachment[];
  interactive?: InteractivePayload;
  replyToId?: string;
  aiProvenanceId?: string;
  /** The agent that sends this in the sender's name, and its name (DirectMessageRecord.sentByAgent). */
  sentByAgent?: string;
  sentByAgentName?: string;
  /** The account's send limit (services/message/send-limit.ts). Omitted, this send is counted here;
   *  a turn means the door counted it before writing anything of its own. */
  sendLimit?: SendLimitMark;
}

/**
 * Post one message into a group thread: one mailbox copy per participant, one shared message id.
 *
 * Mailboxes are DE-DUPLICATED before writing. A thread can name both `alice@node` and
 * `bot#alice@node`, and both resolve to Alice's mailbox — two rows would collide on the (id,
 * ownerGhii) primary key and the second write would throw halfway through a delivered send.
 *
 * There is no first-contact gate here, and that is the point rather than an omission: the gate asks
 * "do you accept mail from this stranger", and joining a thread has already answered it. A support
 * thread is the clearest case — someone asking for help must not land in a request queue nobody
 * opens, which is exactly how the feedback channel accumulated seven unanswered reports.
 */
export async function sendGroupMessage(ctx: DeliveryCtx, input: GroupSendInput): Promise<GroupSendResult> {
  const { config, storage } = ctx;
  // The account's send limit, before anything is read or written: one message into a thread is one
  // send, however many mailboxes it reaches.
  const limited = checkSendLimit(input.senderGhii, input.sendLimit);
  if (limited) return { ok: false, code: 'RATE_LIMITED', retryAfterSec: limited.retryAfterSec, message: limited.message };

  const convo = await storage.getConversation(input.conversationId);
  if (!convo) return { ok: false, code: 'CONVERSATION_NOT_FOUND' };
  if (!isParticipant(convo, input.senderGhii)) return { ok: false, code: 'NOT_A_PARTICIPANT' };

  const id = randomUUID();
  const now = new Date().toISOString();
  const attachments = await stampSentVersions(ctx, input.attachments, input.sentByAgent);

  const { delivered } = await fanOutToParticipants(ctx, convo, {
    id,
    senderGhii: input.senderGhii,
    recipientGhii: threadAddressFor(convo),
    body: input.body,
    attachments,
    interactive: input.interactive,
    replyToId: input.replyToId,
    aiProvenanceId: input.aiProvenanceId,
    sentByAgent: input.sentByAgent,
    sentByAgentName: input.sentByAgentName,
    origin: 'local',
    originNodeId: config.nodeId,
    createdAt: now,
    deliveredAt: now,
    // A thread with a party on another node: the sender's own row is the one that has to travel, so
    // it names that party and starts queued. The other participants' copies are local and delivered.
    senderCopy: convo.remote ? { recipientGhii: convo.remote.ghii, status: 'queued' } : undefined,
  });

  // The answer leaves. deliverDirectMessage routes on the address it is GIVEN, so this works whatever
  // the row says; the row matters for the retry sweep, which re-reads it and routes on recipientGhii.
  if (convo.remote) {
    const senderCopy = await storage.getDirectMessage(id, deliveryTargetFor(input.senderGhii));
    if (senderCopy) await deliverDirectMessage(ctx, senderCopy, deliveryTargetFor(convo.remote.ghii));
  }

  await storage.updateConversation(convo.id, {});
  emitGroupChange(convo);
  return { ok: true, messageId: id, delivered };
}

/**
 * Each of this node's own attachments records the version that is sent: the held file's createdAt
 * now (DirectMessageAttachment.version), as a direct send records it (message-send.ts
 * resolveAttachmentHolders). A copy or a storage grant later serves this version or nothing
 * (attachment-duplication.ts isSentVersion), so a file written under the same key after the send, or
 * another file of the account under that key, never reaches a participant (secaudit 2026-10 wave 3,
 * v82). The holder is looked for where the copy step looks: the descriptor's owner, then the agent
 * that sends in the owner's name. Nothing else changes: an attachment no holder has keeps no stamp and
 * the send-time bound, as before, and an attachment from another node is the peer's to answer for.
 */
async function stampSentVersions(
  ctx: DeliveryCtx, attachments: DirectMessageAttachment[] | undefined, sentByAgent: string | undefined,
): Promise<DirectMessageAttachment[] | undefined> {
  if (!attachments?.length) return attachments;
  const out: DirectMessageAttachment[] = [];
  for (const att of attachments) {
    if (att.version || att.mode === 'duplicate' || att.originNodeId !== ctx.config.nodeId) { out.push(att); continue; }
    let version: string | undefined;
    for (const who of sentByAgent && sentByAgent !== att.ownerGhii ? [att.ownerGhii, sentByAgent] : [att.ownerGhii]) {
      // Metadata only, as the direct send reads it: no bytes are needed for the version.
      const meta = await ctx.storage.getStorageFileMeta(who, att.storageKey);
      if (meta) { version = meta.createdAt; break; }
    }
    out.push(version ? { ...att, version } : att);
  }
  return out;
}

export interface FanOutMessage {
  id: string;
  senderGhii: string;
  /** What every copy names as its recipient: the thread's address, the same value in each copy. */
  recipientGhii: string;
  body: string;
  attachments?: DirectMessageAttachment[];
  interactive?: InteractivePayload;
  replyToId?: string;
  aiProvenanceId?: string;
  sentByAgent?: string;
  sentByAgentName?: string;
  /** 'local' when this node produced the message, 'federation' when it arrived signed from a peer. */
  origin: 'local' | 'federation';
  originNodeId: string;
  createdAt: string;
  deliveredAt: string;
  /**
   * What the SENDER's own copy names as its recipient, and its status, when the thread has a party
   * on another node.
   *
   * The sender's row is the one the retry job re-reads, and it computes the target node from
   * `recipientGhii`. A group copy normally carries the thread's address, which parses to the node
   * `operators` — no peer, so a queued reply would be retried forever against nothing. Naming the
   * remote party makes the row routable, which is the whole reason the field exists.
   */
  senderCopy?: { recipientGhii: string; status: 'queued' };
}

/**
 * Write one message into every participant's mailbox, tell the people who did not write it, and wake
 * the AIs among them. The single write path for a group thread, whoever produced the message.
 *
 * MAILBOXES ARE SHARED, and that is where this went wrong. A thread can name both `alice@node` and
 * `bot#alice@node`, and both resolve to Alice's mailbox; two rows would collide on the (id, ownerGhii)
 * primary key, so there is exactly one copy per MAILBOX. The old code therefore kept the first
 * participant it saw per mailbox and skipped the mailbox entirely when it was the sender's own. On a
 * one-owner node that is the common case rather than an edge: the owner's agent writes to
 * `support@operators`, agent and owner collapse into one mailbox, the mailbox reads as "the sender",
 * and the human was told nothing while the agent was told `delivered: 0`.
 *
 * So a mailbox now maps to EVERY identity behind it, and the three decisions are made per identity:
 *   - the copy is written once per mailbox, `outbound` when the sender lives there (the message did
 *     leave this account) and `inbound` otherwise;
 *   - the mailbox OWNER is notified unless the owner is literally the sender, so an agent writing in
 *     your name rings your bell and your own message does not;
 *   - every agent identity in the mailbox other than the sender is woken over its connect tunnel.
 *
 * A mailbox holding nobody but the sender is skipped and uncounted: there is no one there to tell.
 */
export async function fanOutToParticipants(
  ctx: DeliveryCtx,
  convo: ConversationRecord,
  msg: FanOutMessage,
): Promise<{ delivered: number }> {
  const { storage } = ctx;
  const senderMailbox = deliveryTargetFor(msg.senderGhii);

  // Mailbox → every participant identity that resolves to it. An agent in the thread is woken by
  // name even though its copy lives in its owner's mailbox.
  const mailboxes = new Map<string, string[]>();
  for (const participant of convo.participants) {
    const mailbox = deliveryTargetFor(participant);
    const members = mailboxes.get(mailbox);
    if (members) { if (!members.includes(participant)) members.push(participant); } else mailboxes.set(mailbox, [participant]);
  }

  // The account behind each mailbox, and then the thread once more: an erasure takes the person out of
  // the thread, so a member who is still in it after the marks were read is the account that was marked.
  // Each copy asks for that account in its own write (account/late-write.ts).
  const marks = new Map<string, string | null>();
  for (const mailbox of mailboxes.keys()) marks.set(mailbox, await accountMark(storage, mailbox));
  const still = new Set((await storage.getConversation(convo.id))?.participants ?? convo.participants);

  let delivered = 0;
  for (const [mailbox, members] of mailboxes) {
    if (!members.some(m => still.has(m))) continue;
    const isSenderMailbox = mailbox === senderMailbox;
    const stored = await storage.createDirectMessage({
      id: msg.id,
      ownerGhii: mailbox,
      conversationId: convo.id,
      subject: convo.subject,
      senderGhii: msg.senderGhii,
      recipientGhii: isSenderMailbox && msg.senderCopy ? msg.senderCopy.recipientGhii : msg.recipientGhii,
      body: msg.body,
      attachments: msg.attachments,
      interactive: msg.interactive,
      respondable: true,
      status: isSenderMailbox && msg.senderCopy ? msg.senderCopy.status : 'delivered',
      direction: isSenderMailbox ? 'outbound' : 'inbound',
      replyToId: msg.replyToId,
      origin: msg.origin,
      originNodeId: msg.originNodeId,
      aiProvenanceId: msg.aiProvenanceId,
      sentByAgent: msg.sentByAgent,
      sentByAgentName: msg.sentByAgentName,
      createdAt: msg.createdAt,
      deliveredAt: msg.deliveredAt,
    }, whileAccountStands(storage, mailbox, marks.get(mailbox) ?? null));
    if (!stored) continue;
    // Another participant's copy is a shared write into their inbox: its content risk marks are
    // written beside it (content/risk-intake.ts). A message from another node is intake.
    if (!isSenderMailbox) {
      contentRiskAfterWrite(ctx, { kind: 'dm', owner: mailbox, id: msg.id }, msg.originNodeId && msg.originNodeId !== ctx.config.nodeId
        ? { point: 'intake', text: contentRiskMessageText(convo.subject, msg.body) }
        : { point: 'shared-write', writer: msg.sentByAgent || msg.senderGhii, text: contentRiskMessageText(convo.subject, msg.body) });
    }

    // The recipient co-owns their copy of a file here too. A group thread wrote the sender's
    // descriptor into every mailbox and called that delivery: nobody but the sender could open the
    // file, on the channel support@operators runs on, and no sweep ever picked it up because the
    // retry job reads inbound copies and these were never given anything to retry. Same rule as a
    // 1:1 DM, same service, so quota, refusal and provenance behave identically.
    if (!isSenderMailbox && msg.attachments?.length) {
      const copy = await storage.getDirectMessage(msg.id, mailbox);
      if (copy) {
        const dup = await duplicateMessageAttachments(ctx, mailbox, copy);
        if (dup.changed) await storeAttachmentOutcome(storage, msg.id, mailbox, dup.attachments);
      }
    }

    // Everyone in this mailbox who is not the author. Empty means the sender lives here alone.
    const others = members.filter(m => m !== msg.senderGhii);
    if (!others.length) continue;
    delivered++;

    // A member who blocked the writer keeps the copy, so the thread they share reads whole, and is not
    // told of it: no notice, no push, and their agents are not woken. A thread opened through a named
    // address is a role's work (support), and whoever holds the role is told whoever wrote.
    if (!isSenderMailbox && !convo.alias && await blockedSenderAccount(storage, mailbox, msg.senderGhii)) continue;

    // A member account of a person of another server: the person's home gets the message as a copy,
    // with the group's name, so they read it at home and answer the group through their home with
    // `node` (federation phase B.3, member-account/forward-home.ts).
    if (!isSenderMailbox && msg.senderGhii !== mailbox) {
      const home = await homeOfMemberAccount(storage, mailbox);
      if (home) {
        void forwardToHome(ctx, mailbox, home, {
          id: msg.id, senderGhii: msg.senderGhii,
          subject: `${convo.subject ?? 'Group conversation'} (group ${convo.id} on ${ctx.config.nodeId})`,
          body: msg.body, createdAt: msg.createdAt,
        });
      }
    }

    // The human is told unless the human IS the author. `senderMailbox === mailbox` is not that test:
    // an agent's copy lands in its owner's mailbox, and the owner did not write it.
    if (msg.senderGhii !== mailbox) {
      await notify(storage, mailbox, {
        type: 'direct_message', messageId: msg.id,
        title: convo.subject ? `${convo.subject} — ${msg.senderGhii}` : `New message from ${msg.senderGhii}`,
        body: messagePreviewWithAttachments(msg.body, msg.attachments),
        link: `/v1/profile#inbox/${convo.id}`,
        actions: [{ id: 'reply', label: 'Reply', kind: 'reply', to: msg.recipientGhii, conversationId: convo.id, subject: convo.subject, replyTo: msg.id }],
        i18n: {
          key: convo.subject ? 'group_message' : 'direct_message',
          vars: { who: msg.senderGhii, subject: convo.subject ?? '', preview: messagePreviewWithAttachments(msg.body, msg.attachments) },
        },
      });
    }

    // An agent participant is woken over its connect tunnel, the same signal a 1:1 DM sends, so a
    // thread with an AI in it does not wait for that AI to poll.
    for (const member of others) {
      if (member === mailbox) continue;
      emitDmInbound(member, {
        id: msg.id, conversationId: convo.id, subject: convo.subject, senderGhii: msg.senderGhii, body: msg.body,
        attachments: msg.attachments, createdAt: msg.createdAt, interactiveRole: msg.interactive?.role ?? null,
      });
    }
  }

  return { delivered };
}

/**
 * Replace a thread's membership.
 *
 * Used when a named address re-resolves: `support@operators` means whoever holds the operator role
 * NOW, so a thread opened when there were two operators reaches three once a third is appointed.
 * Existing copies are untouched — a participant added today does not retroactively receive
 * yesterday's messages, because a mailbox copy is the thing that was delivered, not a view over a
 * thread. They see everything from their first message onward.
 */
export async function setParticipants(
  ctx: DeliveryCtx,
  conversationId: string,
  participants: (current: ConversationRecord) => string[],
): Promise<ConversationRecord | null> {
  return ctx.storage.changeConversation(conversationId, current => {
    const merged = [...new Set(participants(current).map(p => p.trim()).filter(Boolean))].slice(0, MAX_GROUP_PARTICIPANTS);
    return merged.length ? { participants: merged } : null;
  });
}
