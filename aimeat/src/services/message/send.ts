/**
 * @file src/services/message/send.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The core "create + deliver a direct message" path, extracted from the POST /v1/messages
 *   route so it can be called server-side (no HTTP session) — e.g. by the Tracked Response evaluator
 *   when it sends an automated federated reply. Builds the sender's outbound copy, enforces the
 *   first-contact / block gate, seeds contact consent, and either delivers locally (recipient inbound
 *   copy + notify + attachment duplication) or hands off to cross-node federation delivery. Behaviour
 *   is identical to the inline logic the route used previously; the route is now a thin caller.
 * @structure sendDirectMessage(ctx, input) → { ok, message } | { ok:false, code }
 * @usage import { sendDirectMessage } from './send.js';
 * @version-history
 *   2026-12-30 — The thread of a question is open to its asker and its helper without a contact, and a
 *     message in it accepts nobody (help-record/thread-reply.ts isQuestionThreadBetween).
 *   2026-12-28 — With the limits on, the first message to a person the sender added to an organism directly
 *     waits as a request (contact/acceptance.ts `limited`; security review portion 85, D-1).
 *   2026-12-28 — A send that fails before the message is stored leaves the place of a first message free
 *     (account-limits.ts withFirstMessage; security review portion 85, D-4).
 *   2026-12-27 — The limits toward new people are asked for the sending account (consumer accounts phase 6).
 *   2026-12-27 -- The limits of an account toward people who have not accepted it (account-limits.ts): how many it
 *     writes to in a day, and one message that waits until accepted. Refused before anything is stored; with
 *     the second one on, a block answers as a message that waits does (consumer accounts phase 5).
 *   2026-12-26 -- The recipient's copy can land in another thread than the sender's (thread-binding.ts), so a
 *     sender is not told that the recipient holds a thread under the id they named.
 *   2026-12-26 -- The question-thread check (help-record/thread-reply.ts) is a plain import; it was loaded on use to
 *     avoid an import cycle that is gone. Same behaviour.
 *   2026-12-25 -- With visibility.hide_unlisted_agents, a message to an unlisted agent the sender has no
 *     relation to answers RECIPIENT_NOT_FOUND (known/agent.ts; consumer accounts phase 1, row 7).
 *   2026-12-25 -- A copied file is noted on the message as it is then (storeAttachmentOutcome).
 *   2026-12-25 -- The sender's acceptance of the recipient is stored only while both accounts stand, so the
 *     next holder of an erased name is not accepted (security review, item 51.4a).
 *   2026-12-24 -- The copies and the contacts are stored only for the accounts the send started between: a
 *     sender or a recipient erased meanwhile leaves nothing under the name (security review, item 51.4a).
 *   2026-12-22 -- A block made while the message is on its way holds: neither contact write goes over it,
 *     and the send answers BLOCKED (security review portion 37, F-244f9e874c).
 *   2026-12-22 -- The first-contact reasons moved to contact/acceptance.ts, which a message from another
 *     node and a group ask too, and the live event names the two mailboxes (security review portion 32,
 *     C4 and F-38226a335a). Same answers.
 *   2026-12-22 -- leaveContacts: a notice of the node writes neither side's contact, so it does not make its
 *     sender an accepted contact (services/exchange/notice.ts; security review portion 36, F-0a86fbf23e).
 *   2026-12-16 -- The dm.inbound wake is built by ./dm-inbound.ts, the one builder of that delivery (security
 *     review portion 21, remark 3). Same payload.
 *   2026-12-15 -- A message to a member account of this node sends the person's home a copy (federation/member-account/forward-home.ts; federation phase 5.3, V5).
 *   2026-12-14 -- A recipient of this node who moved their home away: within 90 days the message goes to their new address, after it the sender is told it (identity-record/move-store.ts movedAddress; federation phase 4).
 *   v1.17.0 — 2026-12-12 — senderInPerson and senderScopes carry who sends to the question-thread check:
 *     only the helper in person answers there freely; an agent, an app or an automation answers only
 *     with help:answer and at the helper's AI level (F-ca19a903fa). Nothing stores them.
 *   v1.16.0 — 2026-11-21 — The recipient's copy goes to the content risk marks' shared-write point.
 *   v1.15.0 — 2026-11-15 — The block check for a local recipient also reads a block on the sender's
 *     owner GHII (contact-same-account.ts blockedSenderAccount), so a blocked person's agent or
 *     ecosystem app is refused BLOCKED like the person. It read the exact sender identity only
 *     (E2E audit M075).
 *   v1.15.0 — 2026-11-19 — A first message from a co-member of an organism nobody joins on their own
 *     (approval or invitation, not archived, the sending agent admitted) is accepted, not a request
 *     (contact/internal/shared-organism.ts). A block still wins, as for a colleague.
 *   v1.14.0 — 2026-11-14 — `kind` takes the help kinds, and a reply into a question's thread is the
 *     helper's answer (services/help-record/thread-reply.ts noteThreadReply); `helpHandled` skips that check.
 *   v1.13.0 — 2026-11-03 — An address whose node part is not a node id is refused RECIPIENT_NOT_FOUND
 *     before anything is counted, read or written (account-name/local-identity.ts nodePartRefusal). A DM to
 *     `alice@aimeat.io` was answered `queued` for a node that cannot exist; the reason now
 *     names the address on this node when the name is here. An address on a well-formed node id this
 *     node has not met is still handed to federation (e2e-agent-dm test 30).
 *   v1.12.0 — 2026-10-27 — A named conversation id is bound to the sender (message-thread-binding.ts):
 *     a message naming another pair's thread lands in the pair's own thread, so no sender places a
 *     message inside a thread between other accounts, and no agent under its owner's thread with
 *     somebody else (secaudit2026oct26). `senderReadsOwnerMailbox` keeps an agent with
 *     messages:read-as-owner answering in its owner's threads.
 *   v1.11.0 — 2026-10-26 — On a node with members see each other on, a first message from another person
 *     of the node is accepted, not a request (areColleagues, services/contact/colleagues.ts). A block still wins:
 *     the gate only decides when there is no row or the row is pending.
 *   v1.10.0 — 2026-10-22 — Each attachment of this node records the version that was sent (the held
 *     file's createdAt, DirectMessageAttachment.version), read from the same metadata the holder
 *     check already reads (secaudit 2026-10 wave 3, v82).
 *   v1.9.0 — 2026-10-17 — sentByAgent / sentByAgentName: the agent that sends in the sender's name is
 *     written on every copy, named in the recipient's bell and carried to another node
 *     (services/message-send-as-owner.ts).
 *   v1.8.0 — 2026-09-24 — SECURITY (audit A5-3): the account's send limit (services/message-send-limit.ts)
 *     is asked here, before anything is read or written. A send that carries no turn is counted here
 *     and refused RATE_LIMITED past the limit; `sendLimit` carries the turn a door took before its
 *     own writes, or 'exempt' for the node's own messages.
 *   v1.7.0 — 2026-09-15 — A message to yourself is written once, inbound, instead of twice under the
 *     same (id, owner) key. Every system-fault report (operator → operator) and a campaign send to the
 *     sender's own address threw "duplicate key value violates unique constraint DirectMessage_pkey".
 *   v1.6.0 — 2026-09-08 — An attachment names the identity that HOLDS the file, and a send whose
 *     bytes are nowhere is refused instead of reported delivered. `aimeat_dm_send_as_owner` stamped
 *     the owner on a file its AGENT had uploaded, so the recipient's copy step looked under the
 *     wrong identity, found nothing, and left the attachment as `reference` for the seven days it
 *     takes to expire — reading "attachment pending" in the inbox the whole time while the sender
 *     had been told `delivered`. Measured in a browser on 2026-09-08. The holder is resolved here,
 *     in the one service every send door calls, so no door can miss it.
 *   v1.5.0 — 2026-09-06 — A local recipient must EXIST, and be the one that was addressed. The check
 *     asked whether the owner existed; an agent's and an app's mail is delivered to their owner's
 *     inbox, so every name under a real owner passed. A DM to an agent nobody had ever registered was
 *     written, answered `delivered` with a timestamp, and read back as a thread — a failure that
 *     returned success and that the sender had no way to detect. Now services/account-name/local-identity.ts (the
 *     same check the address book has had since August) answers it, and the refusal names the part of
 *     the address that was wrong. The result also says when a delivered message is still sitting in
 *     the recipient's first-contact requests bucket.
 *   v1.0.0 — 2026-06-21 — Extracted from routes/messages.ts for reuse by Tracked Response replies.
 *   v1.1.0 — 2026-06-21 — Allow replying to an AGENT/eco identity that messaged you: the stored copy +
 *     conversation keep the agent GAII (so the thread is intact), but delivery is routed to the agent's
 *     OWNER human inbox (the owner reads + acts on their agent's DMs) — works on un-upgraded peers too.
 *   v1.2.0 — 2026-06-23 — Carry the optional `interactive` payload (federated AskUserQuestion) onto every
 *     stored copy + the dm.inbound push (as the role) so questions/answers survive send + delivery.
 *   v1.4.0 — 2026-08-01 — TARGET-058 Phase 4: `aiProvenanceId` rides onto every stored copy, so a
 *     message an agent wrote can say so in the recipient's own inbox. A DM is the case Article 50
 *     cares most about — AI-written text delivered to a named person rather than published — and it
 *     was the one write surface with nowhere to record it. Cross-node is unchanged and therefore
 *     unstated on the receiving side; see the field's doc comment.
 *   v1.3.0 — 2026-06-28 — Wake node-run system agents (Secretary/specialist) live: a DM to your OWN such
 *     agent fire-and-forget dispatches to system-agent-responder (real-time reply) instead of waiting for
 *     the tick. Dynamic import avoids the responder↔message-send cycle; the responder no-ops for non-system.
 */
import { randomUUID } from 'node:crypto';
import type { Storage, DirectMessageRecord, DirectMessageAttachment, InteractivePayload } from '../../storage/interface.js';
import type { MessageAttachmentInput } from '../../models/message-schemas.js';
import { blockedSenderAccount } from '../contact-record/same-account.js';
import { settleFirstContact } from '../contact/acceptance.js';
import { whileAccountsStand, whileAccountStands } from '../account/late-write.js';
import { accountMark } from '../account/mark.js';
import { parseGaiiLoose } from '../../utils/gaii.js';
import { conversationIdFor, messagePreviewWithAttachments, deliveryTargetFor } from '../../utils/messaging.js';
import { notify } from '../notify.js';
import { emitMailboxChange } from '../message-record/mailbox-change.js';
import { emitDmInbound } from '../message-record/dm-inbound.js';
import { deliverDirectMessage, logDelivery, type DeliveryCtx } from '../message-delivery/delivery.js';
import { contentRiskAfterWrite, contentRiskMessageText } from '../content/risk-intake.js';
import { duplicateMessageAttachments, storeAttachmentOutcome } from '../message-attachments/duplication.js';
import { isQuestionThreadBetween, noteThreadReply } from '../help-record/thread-reply.js';
import { localIdentityExists, missingIdentityReason, nodePartRefusal } from '../account-name/local-identity.js';
import { agentHiddenFrom } from '../known/agent.js';
import { checkSendLimit, type SendLimitMark } from '../message-record/send-limit.js';
import { AWAITING_ACCEPTANCE } from '../message-record/awaiting-acceptance.js';
import { awaitingAcceptanceWords, messageLimitsOn, senderIsOperator, standingWith, takeNewPeople, withFirstMessage, type FirstMessagePlace } from './account-limits.js';
import { boundConversationId } from './internal/thread-binding.js';
import { movedAddress } from '../identity-record/move-store.js';
import { logger } from '../../utils/logger.js';
import { forwardToHome, homeOfMemberAccount } from '../federation/member-account/forward-home.js';

export interface SendMessageInput {
  senderGhii: string;
  /** The sender's account as the caller read it before its own work (services/account/mark.ts). Omitted, it is read here. */
  senderAccount?: string | null;
  recipientGhii: string;
  body: string;
  replyToId?: string;
  attachments?: DirectMessageAttachment[];
  /** Override the thread id: omit → the deterministic pair thread; provide a fresh id (with `subject`)
   *  to open a new subject thread, or an existing thread's id to continue it. */
  conversationId?: string;
  /** Subject for a new thread (stored on this message; surfaced as the thread title). */
  subject?: string;
  /** Optional interactive payload — a question set (agent asks) or the human's answers (reply). */
  interactive?: InteractivePayload;
  /** Set when this is one copy of a broadcast (send-to-many) — groups copies for the results view. */
  broadcastId?: string;
  /** false = an announcement (recipient cannot reply). Omitted/true = normal. Travels with the message. */
  respondable?: boolean;
  /** What kind of message this is when it is not a person writing to a person. See DirectMessageRecord.kind. */
  kind?: DirectMessageRecord['kind'];
  /** Auto-accept the first-contact gate (operator announcements → land in inbox, not requests). */
  skipContactGate?: boolean;
  /**
   * With skipContactGate: deliver, and write neither side's contact. For a notice the node sends in an
   * account's name about something the two already do together (services/exchange/notice.ts): it is no
   * message of that account, so it decides nothing about the next one. A stored contact counts as it is.
   */
  leaveContacts?: boolean;
  /**
   * TARGET-058: the provenance record describing `body` — how much of it a model wrote and whether a
   * person read the substance first. Both mailbox copies carry the same id, because the statement is
   * about the bytes rather than about whose row it is.
   *
   * A direct message is the case Article 50 cares most about: AI-written text DELIVERED to a named
   * person, rather than published for whoever comes along. Absent means unstated, never "a human
   * wrote it".
   *
   * CROSS-NODE CAVEAT, stated rather than hidden: the id is node-local, so the sender's copy carries
   * it and a peer receiving the message over federation stores nothing. Content arriving from a peer
   * that strips provenance is therefore unstated — which is the correct reading — but carrying the
   * record itself across the boundary is a federation-payload change this phase does not make.
   */
  aiProvenanceId?: string;
  /**
   * The agent acting on the sender's behalf, when the two differ — `aimeat_dm_send_as_owner` sends AS
   * the owner while an AGENT did the work, including uploading the files. A file lives under the
   * identity that stored it, so the owner's name on the descriptor pointed at storage that never
   * held it. Naming the acting agent here lets the send find the bytes and record their real holder.
   */
  actingGaii?: string;
  /**
   * True for an agent sender that may read its owner's mailbox (messages:read-as-owner): a thread its
   * owner holds counts as one it holds when it names that thread's id (message-thread-binding.ts).
   */
  senderReadsOwnerMailbox?: boolean;
  /**
   * The agent that sends this in the sender's name, and its name as the owner sees it
   * (DirectMessageRecord.sentByAgent). Set by services/conversation/send-as-owner.ts only; written on both
   * copies and carried to the recipient's node.
   */
  sentByAgent?: string;
  sentByAgentName?: string;
  /**
   * Who sends, for the question-thread check (services/help-record/thread-reply.ts). Not written anywhere.
   * `senderInPerson`: the account holder in person (callerOf(req).inPerson); anything else that sends
   * as them (an agent, an app grant, an automation) counts as their AI. `senderScopes`: the scopes the
   * request holds; a reply that is not in person answers a question only with help:answer.
   */
  senderInPerson?: boolean;
  senderScopes?: readonly string[];
  /**
   * The account's send limit (services/message-record/send-limit.ts). Omitted, this send is counted here.
   * A turn: the door counted it before writing anything of its own. 'exempt': the node's own message,
   * one copy of a broadcast counted as a whole, or a door with a limit of its own.
   */
  sendLimit?: SendLimitMark;
  /**
   * The limits toward people who have not accepted the sender (account-limits.ts). Omitted, both are
   * asked here. 'counted': a broadcast counted its people already. 'exempt': an operator's own mail.
   * A send with skipContactGate is the node's own notice and exempt, except the opening of an app
   * feedback thread, whose words are the sender's.
   */
  newPeople?: 'counted' | 'exempt';
  /** Set by services/help/ on the answers it sends itself, so the thread-reply check does not record
   *  the same answer twice. */
  helpHandled?: boolean;
}

/**
 * Point every attachment at the identity that actually HOLDS the file, and say which files nothing
 * holds. A descriptor carries an owner and a key, and the pair is what the recipient's copy step
 * reads; get the owner wrong and the copy silently never happens, which is a failure the sender is
 * never told about and the recipient can do nothing about.
 *
 * Only this node's own files are checked, and only before duplication: a `duplicate` attachment has
 * been copied already, and one from another node is the peer's to answer for.
 */
async function resolveAttachmentHolders(
  storage: Storage,
  attachments: DirectMessageAttachment[] | undefined,
  senderGhii: string,
  actingGaii: string | undefined,
  nodeId: string,
): Promise<{ attachments?: DirectMessageAttachment[]; missing: string[] }> {
  if (!attachments?.length) return { attachments, missing: [] };

  // The sender first: on every door but the delegated one, that is where the file is. The acting
  // agent is the only other identity a send may read from, and it is server-derived rather than
  // client-supplied, so this cannot be pointed at a third party's storage.
  const holders = actingGaii && actingGaii !== senderGhii ? [senderGhii, actingGaii] : [senderGhii];
  const resolved: DirectMessageAttachment[] = [];
  const missing: string[] = [];

  for (const att of attachments) {
    if (att.mode === 'duplicate' || att.originNodeId !== nodeId) { resolved.push(att); continue; }
    let holder: string | undefined;
    let version: string | undefined;
    for (const who of holders) {
      // Metadata only: the bytes are not needed to answer "does this exist", and a 30 MB video read
      // into memory once per recipient of a broadcast is a different kind of defect.
      const meta = await storage.getStorageFileMeta(who, att.storageKey);
      if (meta) { holder = who; version = meta.createdAt; break; }
    }
    if (!holder) { missing.push(att.name || att.storageKey); continue; }
    // The version that is sent: the file's createdAt now. A copy or a storage grant later serves this
    // version or nothing, so a file written under the same key after the send never reaches the
    // recipient (secaudit 2026-10 wave 3, v82).
    resolved.push({ ...att, ownerGhii: holder, version });
  }

  return { attachments: resolved, missing };
}

/**
 * Map sender-supplied attachment descriptors (the wire/schema shape `{ storage_key, mime, … }`) to the
 * stored `DirectMessageAttachment` form. Attachments start as `reference` (point at the sender's storage
 * key); cross-node duplication promotes them to `duplicate` on accept. Shared by the REST send route and
 * the MCP `aimeat_dm_send` tool so both produce identical records.
 */
export function mapMessageAttachments(
  input: MessageAttachmentInput[],
  senderGhii: string,
  nodeId: string,
): DirectMessageAttachment[] {
  return input.map(a => ({
    id: a.id ?? randomUUID().slice(0, 8),
    inline: a.inline,
    storageKey: a.storage_key,
    ownerGhii: senderGhii,
    originNodeId: nodeId,
    mode: 'reference',
    mime: a.mime,
    size: a.size,
    name: a.name,
    kind: a.kind,
    durationSeconds: a.duration_seconds,
    // A transcript that arrives with a message is the SENDER's, whatever the client claimed: `by` is
    // provenance, and a reader deciding whether to trust the text needs it to mean something. A
    // recipient's own transcript is written to their own copy after delivery, never sent.
    transcript: a.transcript
      ? {
        text: a.transcript.text,
        by: 'sender' as const,
        model: a.transcript.model,
        lang: a.transcript.lang,
        seconds: a.transcript.seconds,
        at: a.transcript.at ?? new Date().toISOString(),
      }
      : undefined,
  }));
}

export type SendMessageResult =
  | {
    ok: true;
    message: DirectMessageRecord;
    /** Local delivery only: the message is sitting in the recipient's first-contact requests bucket
     *  rather than their inbox, and they have to accept the sender before they read it. */
    awaitingApproval?: boolean;
  }
  | {
    ok: false;
    /** AWAITING_ACCEPTANCE: a message of this account waits with the person already, or they blocked it;
     *  the answer does not say which (account-limits.ts). */
    code: 'RECIPIENT_NOT_FOUND' | 'BLOCKED' | 'ATTACHMENT_NOT_FOUND' | 'RATE_LIMITED' | typeof AWAITING_ACCEPTANCE;
    /** What was wrong with the address, in the words of whoever wrote it. Callers show this instead
     *  of their own generic line when it is present. */
    reason?: string;
    /** RATE_LIMITED only: whole seconds until the account may send again. */
    retryAfterSec?: number;
  };

/**
 * Create and deliver a direct message from `senderGhii` to `recipientGhii`. Same-node recipients are
 * delivered inline (with the first-contact gate); cross-node recipients are handed to federation
 * delivery (queued + retried if the peer is unreachable). Never throws on a blocked/unknown recipient —
 * returns a structured result the caller maps to HTTP or ignores.
 */
export function sendDirectMessage(ctx: DeliveryCtx, input: SendMessageInput): Promise<SendMessageResult> {
  return withFirstMessage(ctx, first => sendInPlace(ctx, input, first));
}

/** The send itself; `first` takes the place of a first message and stores it there (account-limits.ts). */
async function sendInPlace(ctx: DeliveryCtx, input: SendMessageInput, first: FirstMessagePlace): Promise<SendMessageResult> {
  const { config, storage } = ctx;
  const { senderGhii, recipientGhii, body, replyToId, subject, interactive, broadcastId, respondable, kind, aiProvenanceId } = input;
  // Which agent sent this in the sender's name: on every copy written below, and in the payload.
  const sentBy = input.sentByAgent ? { sentByAgent: input.sentByAgent, sentByAgentName: input.sentByAgentName } : {};
  // Whose send this is. Every row stored under the sender's name below asks for this account in its own
  // write, so an erasure meanwhile leaves nothing for the next holder of the name (account/late-write.ts).
  const senderMark = input.senderAccount !== undefined ? input.senderAccount : await accountMark(storage, senderGhii);
  const forSender = <T>() => whileAccountStands<T>(storage, senderGhii, senderMark);

  // An address no node can answer to (a web or mail host where the node id goes) is refused before it
  // takes a turn of the send limit; it used to be queued for a node called e.g. `aimeat.io`.
  const badNode = await nodePartRefusal(storage, config, recipientGhii);
  if (badNode) return { ok: false, code: 'RECIPIENT_NOT_FOUND', reason: badNode };

  // A person or agent of this node who moved their home away (federation phase 4): for the
  // forwarding time the message goes on to their new address, and after it the sender is told it.
  if (parseGaiiLoose(deliveryTargetFor(recipientGhii)).node === config.nodeId) {
    const moved = await movedAddress(storage, recipientGhii);
    if (moved && !moved.forward) return { ok: false, code: 'RECIPIENT_NOT_FOUND', reason: `${recipientGhii} moved to ${moved.to}. Write to that address.` };
    if (moved) return sendDirectMessage(ctx, { ...input, senderAccount: senderMark, recipientGhii: moved.to, conversationId: undefined });
  }

  // The account's send limit, before anything is read or written. Every door reaches delivery
  // through here, so a send nobody counted yet is counted now.
  const limited = checkSendLimit(senderGhii, input.sendLimit);
  if (limited) return { ok: false, code: 'RATE_LIMITED', reason: limited.message, retryAfterSec: limited.retryAfterSec };

  // recipientGhii is what the thread is WITH (may be an agent/eco GAII). deliveryGhii is where the
  // message physically lands (the owner's human GHII for an agent/eco recipient; itself for a human).
  const deliveryGhii = deliveryTargetFor(recipientGhii);
  const recipientNode = parseGaiiLoose(deliveryGhii).node;
  const isLocal = recipientNode === config.nodeId;
  // Sending to your OWN agent/eco: delivery resolves to you (the owner). The owner's mailbox already
  // holds the sender (outbound) copy, so the inbound copy is owned by the AGENT to avoid a primary-key
  // clash (id+ownerGhii) — the agent reads it (recipientGhii match) and you see your sent copy. No
  // first-contact gate or self-notification for your own agent.
  const ownAgent = deliveryGhii === senderGhii;
  const inboundOwner = ownAgent ? recipientGhii : deliveryGhii;
  // The account the message is delivered to, read before the recipient is looked up.
  const mailboxMark = isLocal ? await accountMark(storage, inboundOwner) : null;
  // The recipient itself, which is an agent or an app of that account when the message names one.
  const recipientMark = inboundOwner === recipientGhii && isLocal ? mailboxMark : await accountMark(storage, recipientGhii);

  // Refuse before you write, and before you promise. A message whose file cannot be found is worse
  // than a refused one: the text goes out, the recipient sees a name they cannot open, and the
  // sender is told it was delivered.
  const held = await resolveAttachmentHolders(storage, input.attachments, senderGhii, input.actingGaii, config.nodeId);
  if (held.missing.length) {
    return {
      ok: false, code: 'ATTACHMENT_NOT_FOUND',
      reason: `Not in your storage, so nothing could be sent: ${held.missing.join(', ')}. Upload the file first, then attach it by its storage key.`,
    };
  }
  const attachments = held.attachments;

  const id = randomUUID();
  const now = new Date().toISOString();
  // Default: the deterministic per-pair thread. An explicit conversationId continues a specific thread;
  // a `subject` with no id opens a NEW thread (fresh minted id). Both nodes share the id via the payload.
  // A named id lands in that thread only when the sender holds it or nobody else's thread is under it;
  // otherwise the message goes to the pair's own thread (services/message/internal/thread-binding.ts, secaudit2026oct26).
  // The recipient's copy can land in another thread than the sender's, which the sender is not told.
  const minted = subject ? randomUUID() : conversationIdFor(senderGhii, recipientGhii);
  const { sender: conversationId, recipient: recipientThread } = input.conversationId
    ? await boundConversationId(storage, {
      requested: input.conversationId, senderGhii, recipientGhii,
      recipientMailbox: isLocal ? deliveryGhii : null, senderReadsOwnerMailbox: input.senderReadsOwnerMailbox,
    })
    : { sender: minted, recipient: minted };

  // The thread of a question in Ask someone who knows is open to the asker and its helper, and to nothing
  // else of theirs: a message in it is delivered, is no message to a new person and writes no contact.
  const questionThread = isLocal && !!input.conversationId && recipientThread === input.conversationId
    && await isQuestionThreadBetween(storage, recipientThread, senderGhii, recipientGhii);

  // The limits toward people who have not accepted the sender (account-limits.ts). A notice of the node
  // is not limited. The opening of an app feedback thread is the sender's own words: it counts as a new
  // person, and it does not wait for acceptance, because the app's owner opened that channel and it has
  // a limit of its own (services/app/feedback-ops.ts).
  const limitsOn = await messageLimitsOn({ storage, config }, senderGhii);
  const feedbackOpening = kind === 'app-feedback' && limitsOn;
  const strangerLimits = limitsOn && !ownAgent && !questionThread && input.newPeople !== 'exempt' && (!input.skipContactGate || feedbackOpening)
    && !(input.senderInPerson === true && await senderIsOperator(storage, senderGhii));
  const oneUntilAccepted = strangerLimits && config.messagesOneUntilAccepted && !feedbackOpening;
  const awaiting = (): SendMessageResult => ({ ok: false, code: AWAITING_ACCEPTANCE, reason: awaitingAcceptanceWords(recipientGhii) });

  // For a local recipient, refuse before writing: the recipient has to exist, and it has to be the
  // one that was ADDRESSED. This checked the owner only, and an agent's or an app's mail is delivered
  // to its owner's inbox — so `typo#alice@node` passed, was written, was reported delivered with a
  // timestamp, and read back as a thread. Nothing downstream disagreed, because the owner was real
  // and the identity nobody had ever registered was only ever a label on the row.
  if (isLocal) {
    // An unlisted agent hidden from this sender (visibility.hide_unlisted_agents) is not found either.
    const addressed = config.hideUnlistedAgents && !input.skipContactGate ? await storage.getAgent(recipientGhii) : null;
    if (await localIdentityExists(storage, config, recipientGhii) === false
      || (addressed && await agentHiddenFrom(storage, config, addressed, { principal: senderGhii }))) {
      return { ok: false, code: 'RECIPIENT_NOT_FOUND', reason: missingIdentityReason(recipientGhii) };
    }
    // A block on the sender's person blocks their agents and apps too (contact-same-account.ts).
    if (await blockedSenderAccount(storage, deliveryGhii, senderGhii)) {
      // With one message until accepted, the sender is not told that this is a block, by a copy either.
      if (oneUntilAccepted) return awaiting();
      // Record the sender's own copy as undeliverable; do not deliver to the recipient.
      await storage.createDirectMessage({
        id, ownerGhii: senderGhii, conversationId, subject, senderGhii, recipientGhii,
        body, attachments, interactive, broadcastId, respondable, kind, status: 'undeliverable', direction: 'outbound',
        replyToId, origin: 'local', originNodeId: config.nodeId, aiProvenanceId, ...sentBy,
        error: 'blocked', createdAt: now,
      }, forSender());
      return { ok: false, code: 'BLOCKED' };
    }

    // A message to YOURSELF is one row, in your own inbox. The two copies below share (id, owner)
    // when sender and recipient are the same person, so the second insert hit the primary key and
    // threw. The route refuses a person doing this, but the node does it on purpose: every
    // system-fault report is operator → operator, and a campaign send to the sender's own address
    // arrives here too. Both failed with a 500 until 2026-09-15. No contact with yourself, and no
    // bell for a message you wrote.
    if (recipientGhii === senderGhii) {
      const note: DirectMessageRecord = {
        id, ownerGhii: senderGhii, conversationId, subject, senderGhii, recipientGhii,
        body, attachments, interactive, broadcastId, respondable, kind,
        status: 'delivered', direction: 'inbound', replyToId,
        origin: 'local', originNodeId: config.nodeId, aiProvenanceId, ...sentBy,
        createdAt: now, deliveredAt: now,
      };
      if (!await storage.createDirectMessage(note, forSender())) return { ok: false, code: 'RECIPIENT_NOT_FOUND', reason: missingIdentityReason(recipientGhii) };
      await logDelivery(ctx, { messageId: id, origin: 'local', targetNodeId: config.nodeId, status: 'delivered', latencyMs: 0 });
      emitMailboxChange([senderGhii]);
      return { ok: true, message: note };
    }
  }

  // Refused here, nothing is stored for either side. A recipient on another node is counted here, and
  // whether a message waits with them is asked by their node, which holds their contacts.
  if (strangerLimits) {
    const standing = await standingWith(ctx, { senderGhii, recipientGhii, conversationId: input.conversationId });
    if (standing === 'waiting' && oneUntilAccepted) return awaiting();
    if (standing !== 'accepted' && input.newPeople !== 'counted') {
      const full = await takeNewPeople(ctx, senderGhii, [deliveryGhii]);
      if (full) return { ok: false, code: 'RATE_LIMITED', reason: full.message, retryAfterSec: full.retryAfterSec };
    }
    if (oneUntilAccepted && isLocal && standing === 'new') {
      const place = await first.claim({ senderGhii, recipientGhii, messageId: id, marks: { mailbox: mailboxMark, sender: senderMark } });
      if (place === 'refused') return awaiting();
      if (place === 'gone') return { ok: false, code: 'RECIPIENT_NOT_FOUND', reason: missingIdentityReason(recipientGhii) };
    }
  }

  // Sender's outbound copy.
  const senderCopy: DirectMessageRecord = {
    id, ownerGhii: senderGhii, conversationId, subject, senderGhii, recipientGhii,
    body, attachments, interactive, broadcastId, respondable, kind,
    status: isLocal ? 'delivered' : 'queued',
    direction: 'outbound', replyToId,
    origin: 'local', originNodeId: config.nodeId, aiProvenanceId, ...sentBy,
    createdAt: now, deliveredAt: isLocal ? now : undefined,
  };
  await storage.createDirectMessage(senderCopy, forSender());

  // Sending implies the sender accepts this contact on their OWN side, so the recipient's replies flow
  // back freely (no spurious request gate on the initiator). Never overrides a block. A recipient erased
  // meanwhile is not accepted: the acceptance would be the next holder's of the name.
  const leaveContacts = questionThread || (!!input.skipContactGate && !!input.leaveContacts);
  if (!leaveContacts) {
    const senderContact = await storage.getContact(senderGhii, recipientGhii);
    if (senderContact?.state !== 'blocked') {
      await storage.settleContactState(senderGhii, recipientGhii, 'accepted', undefined, undefined, whileAccountsStand(storage, [
        { identity: senderGhii, mark: senderMark }, { identity: recipientGhii, mark: recipientMark },
      ]));
    }
  }

  // Local, and the recipient has not accepted this sender yet: the message is in their requests
  // bucket, not their inbox. `delivered` is still true of the row — it is in their mailbox and they
  // decide — but a sender told only "delivered" cannot tell the two apart, and that is the same
  // silence the missing existence check produced. Reported, not hidden.
  let awaitingApproval = false;

  if (isLocal) {
    // The recipient's account erased since it was looked up: nothing is stored for the name, and the
    // sender's copy says it did not arrive.
    const recipientGone = async (): Promise<SendMessageResult> => {
      await storage.updateMessageDeliveryStatus(id, 'undeliverable', { error: 'recipient_not_found' });
      return { ok: false, code: 'RECIPIENT_NOT_FOUND', reason: missingIdentityReason(recipientGhii) };
    };

    let isRequest = false;
    if (!ownAgent) {
      // Resolve / seed the recipient-side contact state (first-contact gate) under the OWNER's inbox:
      // the reasons a sender is accepted already are in contact/acceptance.ts. skipContactGate
      // (operator announcements) auto-accepts so a node/federation-wide notice lands in the inbox
      // instead of the first-contact requests bucket. A notice that leaves the contacts alone and finds
      // none stored is read in the inbox, and the first message the sender writes themselves asks as it
      // would have.
      // The opening of an app feedback thread is read in the inbox too, and with the limits on it does
      // not accept the sender: one feedback would open the way for any number of messages.
      // A question's thread is open while an earlier request of the sender still waits, too.
      const stored = leaveContacts || feedbackOpening ? await storage.getContact(deliveryGhii, senderGhii) : null;
      const unknown = (leaveContacts || feedbackOpening) && (!stored || (questionThread && stored.state === 'pending'));
      const state = unknown ? 'accepted' : await settleFirstContact(ctx, {
        mailboxGhii: deliveryGhii, senderGhii, messageId: id, callerAccepts: () => !!input.skipContactGate,
        marks: { mailbox: mailboxMark, sender: senderMark }, limited: strangerLimits,
      });
      if (state === null) return recipientGone();
      // Blocked since the check above: the answer is the one a block has always had.
      if (state === 'blocked') {
        await storage.updateMessageDeliveryStatus(id, 'undeliverable', { error: oneUntilAccepted ? 'awaiting_acceptance' : 'blocked' });
        return oneUntilAccepted ? awaiting() : { ok: false, code: 'BLOCKED' };
      }
      isRequest = state === 'pending';
      awaitingApproval = isRequest;
    }

    // Recipient's inbound copy. recipientGhii names the agent/eco the thread is with; ownerGhii is the
    // mailbox it lands in (the owner, or the agent itself for your own agent — see above).
    const arrived = await first.store(() => storage.createDirectMessage({
      id, ownerGhii: inboundOwner, conversationId: recipientThread, subject, senderGhii, recipientGhii,
      body, attachments, interactive, broadcastId, respondable, kind, status: 'delivered', direction: 'inbound',
      replyToId, origin: 'local', originNodeId: config.nodeId, aiProvenanceId, ...sentBy,
      createdAt: now, deliveredAt: now,
    }, whileAccountStands(storage, inboundOwner, mailboxMark)));
    if (!arrived) return recipientGone();
    // A shared write into another person's inbox: its content risk marks are written beside it, off
    // this call (content/risk-intake.ts; a message to one's own agent is not a shared write).
    contentRiskAfterWrite({ storage, config }, { kind: 'dm', owner: inboundOwner, id },
      { point: 'shared-write', writer: input.sentByAgent || senderGhii, text: contentRiskMessageText(subject, body) });
    // A member account of this server: the person's home gets a copy (federation phase 5.3, V5). Not of
    // what this server says to its own accounts (the welcome, an announcement, a notice of the node's
    // own), which is about this server and would read wrong at home.
    const home = !ownAgent && recipientGhii === deliveryGhii && !input.skipContactGate && !kind
      ? await homeOfMemberAccount(storage, deliveryGhii) : null;
    if (home) void forwardToHome(ctx, deliveryGhii, home, { id, senderGhii, subject, body, attachments, createdAt: now });

    // Duplicate attachments into the recipient's storage now (accepted contacts only; a pending request
    // keeps them as reference until accepted — DECISION #3). Own-agent shares the owner's storage, so the
    // reference is already readable — no duplication needed.
    if (!ownAgent && !isRequest && attachments?.length) {
      const recCopy = await storage.getDirectMessage(id, inboundOwner);
      if (recCopy) {
        const dup = await duplicateMessageAttachments(ctx, inboundOwner, recCopy);
        if (dup.changed) await storeAttachmentOutcome(storage, id, inboundOwner, dup.attachments);
      }
    }

    if (!ownAgent) {
      // The bell names the agent too when one sent this in the sender's name.
      const who = input.sentByAgent ? `${senderGhii} (${input.sentByAgentName || parseGaiiLoose(input.sentByAgent).agent})` : senderGhii;
      await notify(storage, deliveryGhii, {
        type: isRequest ? 'direct_message_request' : 'direct_message', messageId: id,
        title: isRequest ? `${who} wants to message you` : `New message from ${who}`,
        body: messagePreviewWithAttachments(body, attachments),
        i18n: { key: isRequest ? 'direct_message_request' : 'direct_message', vars: { who, preview: messagePreviewWithAttachments(body, attachments) } },
        // Request → 'req:<conversationId>': while pending it lands on the inbox requests list, but once
        // the request is accepted the same notification opens the now-existing thread (see inbox-tab
        // consumeDeepLink). A delivered DM deep-links straight to its conversation.
        link: isRequest ? `/v1/profile#inbox/req:${recipientThread}` : `/v1/profile#inbox/${recipientThread}`,
        // A delivered DM gets an inline reply box in the bell (POST /v1/messages back to the sender).
        // A pending request has no thread to reply into yet — it keeps its navigate-to-requests link.
        actions: isRequest ? undefined : [
          { id: 'reply', label: 'Reply', kind: 'reply', to: senderGhii, conversationId: recipientThread, subject: subject || undefined, replyTo: id },
        ],
      });
    }
    await logDelivery(ctx, { messageId: id, origin: 'local', targetNodeId: config.nodeId, status: 'delivered', latencyMs: 0 });
    emitMailboxChange([senderGhii, recipientGhii]);

    // Ask someone who knows: a helper who simply replies in the thread a question opened has answered
    // it. Only a reply into a named thread can be one, and the help service's own sends say so and
    // are skipped.
    if (!kind && !input.helpHandled && input.conversationId) {
      await noteThreadReply({ storage, config }, recipientThread, senderGhii, body, {
        sentByAgent: input.sentByAgent, inPerson: input.senderInPerson === true && !input.sentByAgent, scopes: input.senderScopes ?? [],
      })
        .catch((err: unknown) => logger.warn('help: a reply in a question thread was not recorded', { conversationId: recipientThread, error: String(err) }));
    }

    // Event-based push: if the actual recipient is an agent/eco (delivery routed to its owner), wake it
    // over the connect tunnel (mirrors task_assigned / workspace.record) so it acts on the DM without
    // polling. The owner keeps the mailbox copy above. (MCP-resource push is emitted by the route layer
    // to avoid a service→mcp import cycle; the tunnel deliver is what connect-serve agents drain.)
    if (recipientGhii !== deliveryGhii) {
      // The one dm.inbound builder (./dm-inbound.ts): the record's shape, a preview and the question role.
      emitDmInbound(recipientGhii, {
        id, conversationId: recipientThread, subject, senderGhii, body, attachments, createdAt: now, interactiveRole: interactive?.role ?? null,
      });
    }
  } else {
    // Cross-node: attempt federation delivery now; if the peer is unreachable it stays queued and the
    // retry job will deliver it later. Delivery targets the owner's human GHII (deliveryGhii) so the
    // peer node accepts it; the payload keeps the agent-based conversationId for threading.
    const outcome = await deliverDirectMessage(ctx, senderCopy, deliveryGhii);
    senderCopy.status = outcome;
    if (outcome === 'delivered') senderCopy.deliveredAt = new Date().toISOString();
    emitMailboxChange([senderGhii]);
  }

  return { ok: true, message: senderCopy, awaitingApproval };
}
