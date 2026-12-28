/**
 * @file messages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for human↔human direct messaging (GHII↔GHII). Send (owner / agent /
 *   ecosystem sender → human recipient), inbox, conversation threads, read receipts, delete, plus
 *   the first-contact consent gate (requests / accept / block). This layer handles SAME-NODE (local)
 *   delivery; cross-node federation delivery is added in a later layer. Recipients are always humans.
 * @structure
 *   - POST   /v1/messages                                  -- send a message
 *   - GET    /v1/messages/inbox                            -- inbound messages from accepted contacts
 *   - GET    /v1/messages/conversations                    -- thread list (accepted)
 *   - GET    /v1/messages/conversations/:conversationId    -- full thread
 *   - POST   /v1/messages/conversations/:conversationId/read -- mark thread read (+ local receipt)
 *   - PATCH  /v1/messages/:id/read                         -- mark one message read (+ local receipt)
 *   - POST   /v1/messages/:id/attachments/:attId/transcribe -- transcribe a voice attachment
 *   - DELETE /v1/messages/:id                              -- delete the caller's copy
 *   - GET    /v1/messages/requests                         -- pending first-contact requests
 *   - POST   /v1/messages/requests/:contactId/accept       -- accept a contact
 *   - POST   /v1/messages/contacts/:contactId/block        -- block a contact (or proactive hard block)
 *   - GET    /v1/messages/contacts                         -- list contacts + states
 * @usage import { messagesRouter } from '../routes/messages.js'; app.use(messagesRouter(config, storage));
 * @version-history
 *   2026-12-28 — A voice attachment is read for the models that will transcribe it (services/ai/call-models.ts;
 *     security review portion 89).
 *   2026-12-27 — A send refused because a message waits with the person already answers 409
 *     AWAITING_ACCEPTANCE (services/message/account-limits.ts; consumer accounts phase 5).
 *   2026-12-26 — An answer to a question asked in a group is checked as in a one-to-one thread
 *     (services/message/interactive-answers.ts answersRefusal; security review portion 83).
 *   2026-12-26 — A query parameter given twice, or a number that is none, answers 400 with its name
 *     (security review, decision U3-9).
 *   2026-12-25 — A transcript is stored on the message as it is then (coherence review portion 59, C5).
 *   2026-12-25 — The accept of a contact is services/contact/accept.ts: a name whose account is gone is
 *     not accepted (security review, item E2).
 *   2026-12-23 — An agent answers only a question newer than itself (services/agent-record/dm-since.ts; security
 *     review portion 31, D6).
 *   2026-12-22 — A voice message's transcription checks the recording's stored size and counts the AI call
 *     before it reads the bytes (security review portion 31, F-6e0370d5a2).
 *   2026-12-22 — Security review portion 32: a received attachment that is not copied here yet is not
 *     transcribed (F-8ba736d6ee); a block takes an address or a bare account name and refuses any other
 *     text (F-0b28f73b62, services/contact/block.ts); a thread's read receipts go together and a slow node
 *     holds the reader at most one timeout (F-6de19a768c); live events name their mailbox (F-38226a335a);
 *     a stopped agent's own thread read ends at its stop.
 *   2026-12-23 — A support message whose support server is away says it waits, in delivery_note
 *     (services/message/alias.ts supportWaitNote).
 *   2026-12-16 — GET /v1/messages/agent-inbox and /agent-thread read the content risk marks through
 *     services/agent/dm-risk.ts (readAgentDmInboxForReader, dmRiskFor), the read aimeat_dm_inbox and
 *     aimeat_dm_thread make (security review portion 21, remark 4). Same answers.
 *   2026-12-16 — GET /v1/messages/agent-inbox: a stopped agent's own inbox ends at its stop and says
 *     `agent_stopped` (decision-a-stopped-agent-s-dm-inbox-holds-the-messages-that-arrived-w, security
 *     review portion 20).
 *   2026-12-15 — GET /v1/messages/inbox, /conversations, /conversations/:id and /overview give an app or
 *     an agent reading in the owner's name the content risk marks of an outside sender's words and the
 *     `content_risk_warning` line, as /agent-inbox and /agent-thread do (F-93689d5dd5).
 *   2026-12-12 — POST /v1/messages tells the send whether the person sends in person, so an app's or an
 *     agent's reply in a question's thread answers it only as the helper's AI level allows (F-ca19a903fa).
 *   2026-12-12 — POST /v1/messages, GET /v1/messages/overview (without compact), /conversations/:id,
 *     /agent-inbox and /agent-thread give each conversation and message its `url`, the address that opens it on the
 *     owner's Messages page (services/message/address.ts, TARGET-098). The compact overview the page
 *     mounts leaves it out: the page opens a row itself.
 *   2026-11-21 — GET /v1/messages/agent-inbox and /agent-thread carry each message's content_risk, and
 *     leave a held message's words out (services/content/risk-read.ts).
 *   2026-11-19 — GET /v1/messages/broadcast/:id also answers an agent holding messages:read about a
 *     broadcast it sent itself, through broadcastSummary (services/message/broadcast.ts), which
 *     aimeat_dm_broadcast_summary reads too (feature audit 2026-11-19, 4.4 item 5).
 *   2026-11-15 — POST /v1/messages asks the team approval gate before the send turn (services/team-record/action-gate.ts, T7).
 *   2026-11-10 — GET /v1/messages/conversations takes waiting, since, limit and preview (additive), with
 *     `total`: the Home's waiting band reads the five threads it shows, not the whole list.
 *   2026-11-08 — An attachment's transcription read asks the labels a data package version keeps of a package file (services/ai-inputs/inputs.ts readAiFile; secaudit2026nov08b round 15b).
 *   2026-11-08 — GET /requests answers from MessagesInboxService.pendingRequests, the read the overview
 *     already made, and each request carries `body`, its first message with line breaks.
 *   2026-11-04 — No per-id read for a storage without getDirectMessagesByIds: it is required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   2026-10-27 -- A named 1:1 conversation_id is bound to the sender; agent-thread merges the owner's other rows only with messages:read-as-owner (secaudit2026oct26).
 *   2026-10-26 -- /v1/messages/:id/reactions is registered here (./message-reactions.ts); a thread carries each message's reactions.
 *   2026-10-25 -- GET /v1/messages/overview takes `?compact=true`: previews and agent names only, for a list.
 *   2026-10-21 -- Group chat: /v1/messages/groups/* is registered here (./message-groups.ts).
 *   2026-10-17 -- POST /v1/messages/as-owner is registered here (./messages-as-owner.ts).
 *   2026-10-15 -- POST /v1/messages checks interactive answers against the question they reply to
 *     (services/message/interactive-answers.ts): an unknown question or option, two answers to a
 *     single-choice question, a free-text answer where none is allowed and an unanswered required
 *     question are refused with 400 INVALID_INPUT and `details.problems` (feature-list audit #123).
 *   v1.18.0 -- 2026-10-08 -- POST /v1/messages and POST /v1/messages/broadcast take ai_provenance and
 *     ai_provenance_id, as the aimeat_dm_* tools do, refuse a declaration the caller may not make
 *     with 403 SCOPE_DENIED before the send turn is taken, and name the record in the answer
 *     (aiprov D5). The 1:1 send mints its record held and stores it only when the send lands, so a
 *     refused send leaves no record (D11), and hashes the body with the questions, the rule
 *     aimeat_dm_ask uses (D14): services/message-provenance.ts. The owner's inbox and thread and the
 *     agent's inbox and thread embed each message's record (D6).
 *   v1.18.0 -- 2026-10-08 -- The transcribe route answers the provider's refusal with its details and
 *     Retry-After, and a failure that is not the provider's as 500 INTERNAL_ERROR, not 502 (aiprov
 *     plan, A8). The transcript leaves `seconds` out when the provider did not measure the audio.
 *   v1.17.0 -- 2026-10-05 -- POST /v1/messages/broadcast asks isOperatorCaller for the node-wide audience, as aimeat_dm_broadcast does: the operator's agent holding operator:admin passes as the operator in person (secaudit 2026-10, C2).
 *   v1.16.0 -- 2026-09-30 -- The transcribe route answers `classification_warnings` when the audio is
 *     warning-classified (TARGET-082 review, item 2).
 *   v1.15.0 -- 2026-09-29 -- TARGET-082 V4: the transcribe route reads the audio bytes through
 *     readAiFile with the caller's ContentReader (useForAi, capability 'transcription'); a classified
 *     file answers with the refusal's status and code (CLASSIFIED, 403) before any model is called.
 *   v1.14.0 -- 2026-09-24 -- SECURITY (audit A5-3): the send limit moved into the send services and
 *     counts per ACCOUNT (services/message-send-limit.ts), so the aimeat_dm_* tools count too and an
 *     owner's agents share the owner's allowance. POST /v1/messages takes the turn before it writes
 *     anything of its own (the provenance record, a new support thread) and hands it on; the
 *     broadcast service counts its own. Both answer 429 RATE_LIMITED with Retry-After.
 *   v1.13.0 -- 2026-09-24 -- SECURITY (audit A5-3): POST /v1/messages and POST /v1/messages/broadcast
 *     share one per-principal limiter, 30 a minute, the same shape the outbound send door has. They
 *     had only the node-wide limiter, so one principal could send a 500-recipient broadcast again and
 *     again inside it.
 *   v1.12.0 -- 2026-09-13 -- Every door here takes requireLocalSession(). A session signed in from
 *     another node carries roles:['owner'] and the LOCAL PART of its home GHII as `owner`, so the
 *     mailbox each door derived was whichever local account shares that name: a visitor read its
 *     contact requests and address book, accepted and blocked contacts, and marked its messages read
 *     (test/e2e-federated-namesake.ts, red against the previous source). A visitor has no mailbox on
 *     this node; their messages are addressed to their home GHII.
 *   v1.11.0 -- 2026-09-12 -- The four mailbox reads (inbox, conversations, one thread, overview) take
 *     requireOwnerMailboxRead instead of requireRole('owner'): an app holding messages:read and an
 *     agent holding the new messages:read-as-owner read the owner's own mailbox, through the same
 *     service the MCP tools call (services/owner-mailbox-reads.ts). A federated session is refused.
 *   v1.10.0 -- 2026-09-08 -- A send naming a file that is in nobody's storage is 400
 *     ATTACHMENT_NOT_FOUND, not 201 with an attachment the recipient can never open.
 *   v1.9.0 -- 2026-09-06 -- A 404 here names the part of the address that was wrong (the account is
 *     real, the agent under it is not), and a 201 says when the message is waiting in the
 *     recipient's contact requests rather than their inbox. Both come from the service.
 *   v1.8.0 -- 2026-08-22 -- agent-inbox and agent-thread go through services/agent-dm-reads.ts, so a
 *     GROUP thread the agent belongs to is readable by it. A group thread's copies are written to the mailbox each participant resolves to, which for an agent is its OWNER's, and the message is addressed to the thread rather than to a person. So the agent was on none of its own rows: it read 0 messages in a thread it had just opened, and the answer would never have reached it either.
 *     GET /conversations/:id?agent= gets the same resolution: the list had begun advertising rows
 *     whose thread that door then returned empty.
 *   v1.3.0 -- 2026-08-15 -- The `conversation` block on GET conversations/:id is served to a
 *     PARTICIPANT only. The message rows were always fenced by the reading identity, so an outsider
 *     saw an empty page — but the block rode along unconditionally, handing anyone who holds the id
 *     the subject, the creator and every participant. In a support thread that list is every
 *     operator GHII on the node, and every former participant keeps the id. E2E test-quality audit
 *     finding A5.
 *   v1.0.0 -- 2026-06-16 -- Initial creation: local (same-node) direct messaging + first-contact gate.
 *   v1.1.0 -- 2026-06-21 -- Extract the send/deliver core into services/message-send.ts (shared with
 *     Tracked Response replies); the route is now a thin caller. Behaviour unchanged.
 *   v1.2.0 -- 2026-07-12 -- Owner-aggregation in the conversation list: an owner also sees conversations
 *     their OWN agents had with external people (an agent DM'd a user from its own inbox), tagged
 *     `viaAgent`. GET conversations/:id accepts `?agent=<gaii>` to read such a thread read-only under the
 *     (ownership-verified) agent. Only this owner's agents — server-derived, no cross-owner leak.
 *   v1.3.0 -- 2026-07-16 -- GET /conversations moved onto MessagingDbService: the owner + per-agent
 *     conversations fan-out is now ONE batched read (listConversationsForOwners), behaviour unchanged.
 *   v1.4.0 -- 2026-07-16 -- GET /requests fetches every pending contact's first message in ONE batched
 *     read (getDirectMessagesByIds) instead of getDirectMessage per pending contact.
 *   v1.5.0 -- 2026-07-16 -- GET /messages/overview: the inbox mount's 6-request fan-out folded into one
 *     composite (MessagesInboxService, Phase 4). Individual list endpoints stay for interactive re-fetch.
 *   v1.7.0 -- 2026-08-01 -- Voice messages: POST /:id/attachments/:attId/transcribe turns a spoken
 *     attachment into text with the caller's own key. The result is written to the CALLER's copy of
 *     the message only (updateMessageAttachments is owner-keyed), so a reader's transcript never
 *     travels back to the sender. Idempotent unless `force`.
 *   v1.6.0 -- 2026-07-21 -- Reading a thread (POST /conversations/:id/read) now also dismisses that
 *     conversation's header-bell notifications (dismissConversationNotifications), so a message you've
 *     opened stops lingering in the bell; owner-scoped 'notifications' emit refreshes the bell live.
 */

import { Router, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { requireAuth, requireRole, requireRoleOrScope, requireScope, requireExternalPrincipal, requireLocalSession } from '../auth/middleware.js';
import { callerOf } from '../middleware/caller.js';
import { MandateError } from '../services/mandate/types.js';
import { mandateForMessage } from '../services/mandate/present.js';
import { success, error } from '../middleware/envelope.js';
import { numberQuery, singleQuery, wholeQuery } from '../middleware/single-query.js';
import { resolveIdentity } from '../utils/gaii.js';
import { conversationIdFor, deliveryTargetFor, isAddressableRecipient } from '../utils/messaging.js';
import { emitChange } from '../services/event-bus.js';
import { deleteOwnerMessage } from '../services/message/direct-message-delete.js';
import { dismissConversationNotifications } from '../services/notify.js';
import { MessageSendSchema, BroadcastSendSchema } from '../models/message-schemas.js';
import { sendReadReceipts } from '../services/message-delivery/delivery.js';
import { acceptContact } from '../services/contact/accept.js';
import { blockContact } from '../services/contact/block.js';
import { sendDirectMessage, mapMessageAttachments } from '../services/message/send.js';
import { takeSendTurn } from '../services/message-record/send-limit.js';
import { resolveGroupTarget, soleParticipantNote } from '../services/message/alias.js';
import { sendGroupMessage } from '../services/message-group/group.js';
import { isParticipant } from '../services/message-record/participant.js';
import { registerSendAsOwnerRoute } from './messages-as-owner.js';
import { registerGroupRoutes } from './message-groups.js';
import { registerMessageReactionRoutes } from './message-reactions.js';
import { readAgentDmThread, withheldOwnerMessagesFields } from '../services/agent/dm-reads.js';
import { agentHolds } from '../services/agent-record/dm-since.js';
import { readAgentDmInboxForReader, dmRiskFor, DM_CONTENT_FIELDS } from '../services/agent/dm-risk.js';
import { provenanceDeclarationRefusal } from '../services/ai-provenance/provenance.js';
import { loadServedProvenance, provenanceItemBlock } from '../services/ai/provenance-marks.js';
import { mintMessageProvenance, withMessageProvenance } from '../services/message/provenance.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { broadcastFromPrincipal, broadcastProvenanceStamp, broadcastSummary } from '../services/message/broadcast.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { duplicateMessageAttachments, storeAttachmentOutcome } from '../services/message-attachments/duplication.js';
import { mailboxReaderOf, readOwnerInbox, readOwnerConversations, readOwnerThread, readOwnerOverview, riskWarningField } from '../services/owner/mailbox-reads.js';
import { createMessagesInboxService } from '../services/db/messages-inbox-db-service.js';
import { requireOwnerMailboxRead } from '../auth/owner-mailbox-gate.js';
import { modelsOfAiCall } from '../services/ai/call-models.js';
import { transcribeForOwner } from '../services/ai/transcription.js';
import { AiCompletionError, nodeFailureOf } from '../services/ai-record/errors.js';
import { retryAfterOf, type AiCallLimitMark } from '../services/account/limits.js';
import { readAiFile } from '../services/ai-inputs/inputs.js';
import { assertStoredAudioSize, countCallBeforeFiles } from '../services/ai-inputs/call-files.js';
import { readerFor, warningsNote } from '../services/classification/reader.js';
import { ClassificationError } from '../services/classification/labels.js';
import { aiCallerOf } from './ai-policy.js';
import { answersRefusal, type AnswersRefusal } from '../services/message/interactive-answers.js';
import { teamAgentGate } from '../services/team-record/action-gate.js';
import { withRisk } from '../services/content/risk-read.js';
import { conversationAddress, withConversationAddress, withMessageAddresses } from '../services/message/address.js';

export function messagesRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Router {
  const router = Router();
  const deliveryCtx = { config, storage, peers };
  // POST /v1/messages/as-owner: an agent sends in its owner's name (./messages-as-owner.ts). Before
  // POST /v1/messages so the literal path is matched first.
  registerSendAsOwnerRoute(router, config, storage, peers);
  // Group chat: /v1/messages/groups/* (./message-groups.ts), before the /v1/messages/:id routes.
  registerGroupRoutes(router, config, storage, peers);
  // Acknowledgement marks: /v1/messages/:id/reactions (./message-reactions.ts).
  registerMessageReactionRoutes(router, config, storage, peers);

  /** Resolve the caller's effective identity (owner→GHII, agent/eco→sub). */
  const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);

  // The account's message limit lives in the send services (services/message-record/send-limit.ts), which
  // the aimeat_dm_* tools call too: one allowance per account, whichever door and whichever of the
  // owner's agents sends. This is the answer both doors here give when it is used up.
  const refuseSendLimit = (res: Response, wait: { retryAfterSec?: number; message?: string }): void => {
    res.setHeader('Retry-After', wait.retryAfterSec ?? 60);
    res.status(429).json(error(config.nodeId, 'RATE_LIMITED', wait.message ?? 'This account has sent as many messages as it may this minute.'));
  };

  /** An answer to a structured question that is not stored, with what does not fit when the question was found. */
  const refuseAnswers = (res: Response, refused: AnswersRefusal): void => {
    res.status(400).json(error(config.nodeId, 'INVALID_INPUT', refused.message, 400, refused.problems ? { problems: refused.problems } : undefined));
  };

  /** The record a send carries, named in its answer: the id and the record itself, the writer's own. */
  const sentProvenance = async (id: string | undefined) => (id
    ? { ai_provenance_id: id, ...provenanceItemBlock(await loadServedProvenance(storage, config, id, { full: true })) }
    : {});

  /* ── POST /v1/messages — send ── */
  router.post('/v1/messages', requireAuth(), requireLocalSession(), requireExternalPrincipal(), requireScope('messages:send'), async (req, res) => {
    const parsed = MessageSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
      return;
    }
    const input = parsed.data;
    const senderGhii = resolve(req);
    // A mandate the sending agent shows (services/mandate/present.ts): refused before anything is
    // written; its line joins the body, and the showing is recorded once the message was sent.
    if (input.mandate) {
      try {
        const shown = await mandateForMessage({ storage, config }, callerOf(req, config.nodeId, storage), input.mandate, input.to.trim(), input.body);
        input.body = shown.body;
        res.on('finish', () => { if (res.statusCode === 201) shown.landed(); });
      } catch (err) {
        if (!(err instanceof MandateError)) throw err;
        res.status(err.status).json(error(config.nodeId, err.code, err.message, undefined, err.extra));
        return;
      }
    }
    // How the body was made, as aimeat_dm_send takes it. A declaration the caller may not make is
    // refused before the send turn is taken and before anything is written (aiprov D5).
    const declared = toDeclaredProvenance(input.ai_provenance);
    const scopes = req.auth!.scopes ?? [];
    const provenanceRefused = await provenanceDeclarationRefusal(storage, {
      principal: senderGhii, declaredId: input.ai_provenance_id, declared, enabled: config.aiProvenance, scopes,
    });
    if (provenanceRefused) {
      res.status(403).json(error(config.nodeId, provenanceRefused.code, provenanceRefused.message));
      return;
    }
    // A send by an agent that works for a team waits for a lead (services/team-record/action-gate.ts, T7);
    // asked before the send turn, so a held message takes none of the account's allowance.
    const teamHeld = await teamAgentGate({ storage, config }, senderGhii, 'send',
      { to: input.to.trim(), conversation: input.conversation_id ?? '', subject: input.subject ?? '', body: input.body },
      `send a message to ${input.to.trim() || `conversation ${input.conversation_id ?? ''}`}`);
    if (teamHeld) {
      res.status(teamHeld.status).json(error(config.nodeId, teamHeld.code, teamHeld.message, teamHeld.status, teamHeld.details));
      return;
    }
    // Counted before this door writes anything of its own (a new support thread), and handed to the
    // send service, which then does not count it again.
    const turn = takeSendTurn(senderGhii);
    if (!turn.ok) {
      refuseSendLimit(res, turn);
      return;
    }
    let recipientGhii = input.to.trim();
    // Overridden below when support here is answered by another node: the ordinary 1:1 path carries it.
    let threadId = input.conversation_id;
    let threadSubject = input.subject;

    // TARGET-058. An agent or app sending through REST is doing exactly what it does through
    // aimeat_dm_send: writing AI-authored text delivered to a named person, so it is stamped the same
    // way, from the same service: declared when the caller said something, Mint-3 when an agent said
    // nothing, and nothing for a person's own words. The record is HELD, and stored only once the
    // send lands, so a send refused below leaves no record behind (aiprov D11). The hash covers the
    // body and any questions, the rule aimeat_dm_ask has always used (aiprov D14).
    const prov = await mintMessageProvenance({ storage, config }, {
      principal: senderGhii, scopes, body: input.body, interactive: input.interactive,
      declaredId: input.ai_provenance_id, declared, pipeline: 'rest.messages_send',
    });
    const aiProvenanceId = prov.id;

    // A GROUP thread is addressed by its conversation, not by a person: continuing one is the same
    // door as starting one, so an agent that can send a DM can answer in a group without learning a
    // second tool. `support@operators` (a named group address) opens or continues such a thread.
    const group = await resolveGroupTarget(deliveryCtx, config, senderGhii, {
      to: recipientGhii, conversationId: input.conversation_id, subject: input.subject, answers: input.interactive?.role === 'answers',
    });
    if (group.kind === 'refused') {
      res.status(group.status).json(error(config.nodeId, group.code, group.message));
      return;
    }
    // Support on this node is answered somewhere else. It is not a group HERE: it is an ordinary,
    // signed 1:1 to that node's support address, which the receiving node resolves into its own
    // support thread. The sender wrote `support@operators` and never learns any of this.
    if (group.kind === 'redirect') {
      recipientGhii = group.to;
      threadId = group.conversationId;
      threadSubject = group.subject ?? threadSubject;
    }
    if (group.kind === 'group') {
      // An answer in a group is held to a question of this thread that the sender has. Somebody outside
      // the thread is refused by the send below, which says so.
      const groupAnswersRefused = isParticipant(group.conversation, senderGhii)
        ? await answersRefusal(storage, senderGhii, input.interactive, q => q.conversationId === group.conversation.id) : null;
      if (groupAnswersRefused) {
        refuseAnswers(res, groupAnswersRefused);
        return;
      }
      const attachmentsForGroup = input.attachments ? mapMessageAttachments(input.attachments, senderGhii, config.nodeId) : undefined;
      const sent = await sendGroupMessage(deliveryCtx, {
        conversationId: group.conversation.id,
        senderGhii,
        body: input.body,
        attachments: attachmentsForGroup,
        interactive: input.interactive,
        replyToId: input.reply_to,
        aiProvenanceId,
        sendLimit: turn,
      });
      if (!sent.ok && sent.code === 'RATE_LIMITED') {
        refuseSendLimit(res, sent);
        return;
      }
      if (!sent.ok) {
        const status = sent.code === 'CONVERSATION_NOT_FOUND' ? 404 : 403;
        res.status(status).json(error(config.nodeId, sent.code, sent.code === 'CONVERSATION_NOT_FOUND'
          ? 'No such conversation'
          : 'You are not a participant in this conversation'));
        return;
      }
      await prov.store();
      res.status(201).json(success(config.nodeId, {
        message_id: sent.messageId,
        conversation_id: group.conversation.id,
        url: conversationAddress(config.baseUrl, group.conversation.id, sent.messageId),
        ...(await sentProvenance(aiProvenanceId)),
        participants: group.conversation.participants,
        delivered_to: sent.delivered,
        // A named thread can legitimately reach nobody (you are the only operator). Say so, or the
        // 0 reads as a failure and the caller retries something that worked.
        note: soleParticipantNote(group.conversation, sent.delivered),
        // The id is the handle for everything after the first message. Saying so here is what stops
        // a second question opening a second thread nobody connects to the first.
        reply_with: 'POST /v1/messages with conversation_id set to the value above',
      }, [
        { description: 'View conversation', method: 'GET', url: `/v1/messages/conversations/${group.conversation.id}` },
      ]));
      return;
    }

    if (!isAddressableRecipient(recipientGhii)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Recipient must be a GHII (owner@node), an agent (agent#owner@node) or an app (eco:app#owner@node)'));
      return;
    }
    // Block only a LITERAL self-message (you → you). Messaging your OWN agent/app IS allowed: the inbox
    // is the uniform channel for DMing any agent — yours or someone else's — and the message is delivered
    // to the agent (which reads it), with your mailbox holding the copy so you see + can intervene.
    if (recipientGhii === senderGhii) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Cannot send a message to yourself'));
      return;
    }

    const attachments = input.attachments ? mapMessageAttachments(input.attachments, senderGhii, config.nodeId) : undefined;

    // Interactive answers must point at a real question the sender actually received (prevents orphan
    // answers). The copy lives in the sender's mailbox: for a human that is their own GHII; for an agent
    // the question landed in its OWNER's mailbox with recipientGhii = the agent. So resolve the mailbox via
    // deliveryTargetFor and require the question be addressed to (or owned by) the sender. The question spec
    // itself (role:'questions') is validated structurally by Zod.
    // The answers must also fit the question (services/message/interactive-answers.ts, feature-list audit #123).
    const answersRefused = await answersRefusal(storage, senderGhii, input.interactive, async q =>
      (q.recipientGhii === senderGhii || q.ownerGhii === senderGhii)
      // A question a removed agent of the same name received is not this agent's (services/agent-record/dm-since.ts).
      && await agentHolds(storage, senderGhii, q));
    if (answersRefused) {
      refuseAnswers(res, answersRefused);
      return;
    }

    // Announcements are read-only: reject a reply to a non-respondable broadcast message. The flag travels
    // with the message (incl. cross-node), so the check is local — look it up in the sender's mailbox.
    if (input.reply_to) {
      const parent = await storage.getDirectMessage(input.reply_to, deliveryTargetFor(senderGhii));
      if (parent && parent.respondable === false) {
        res.status(403).json(error(config.nodeId, 'NOT_RESPONDABLE', 'This is an announcement — replies are disabled'));
        return;
      }
    }

    // Core create + deliver (local inline / cross-node federation + first-contact gate). Shared with
    // the Tracked Response evaluator, which sends automated replies server-side via the same helper.
    const result = await sendDirectMessage(deliveryCtx, {
      senderGhii, recipientGhii, body: input.body, replyToId: input.reply_to, attachments,
      conversationId: threadId, subject: threadSubject, interactive: input.interactive,
      aiProvenanceId, sendLimit: turn,
      // An agent that may read its owner's mailbox answers in its owner's threads (message-thread-binding.ts).
      senderReadsOwnerMailbox: mailboxReaderOf(req.auth!, config.nodeId)?.kind === 'delegate',
      // Who sends, for a reply in a question's thread: only the person in person answers it freely.
      senderInPerson: callerOf(req, config.nodeId, storage).inPerson,
      senderScopes: callerOf(req, config.nodeId, storage).scopes,
    });
    if (!result.ok) {
      if (result.code === 'RATE_LIMITED') {
        refuseSendLimit(res, { retryAfterSec: result.retryAfterSec, message: result.reason });
        return;
      }
      if (result.code === 'RECIPIENT_NOT_FOUND') {
        res.status(404).json(error(config.nodeId, 'RECIPIENT_NOT_FOUND',
          result.reason ?? `No such recipient: ${recipientGhii}`));
        return;
      }
      // One message until accepted: nothing was stored, and the answer does not say whether the person
      // blocked the sender or has not answered (services/message/account-limits.ts).
      if (result.code === 'AWAITING_ACCEPTANCE') {
        res.status(409).json(error(config.nodeId, result.code, result.reason ?? 'A message of this account waits with this person already.'));
        return;
      }
      // The named file is not in the sender's storage, so there would be nothing for the recipient to
      // open. Refused whole rather than sent with a name that leads nowhere.
      if (result.code === 'ATTACHMENT_NOT_FOUND') {
        res.status(400).json(error(config.nodeId, 'ATTACHMENT_NOT_FOUND',
          result.reason ?? 'One of the attached files is not in your storage.'));
        return;
      }
      res.status(403).json(error(config.nodeId, 'BLOCKED', 'This person is not taking messages from you. Ask them to add you as a contact.'));
      return;
    }

    await prov.store();
    res.status(201).json(success(config.nodeId, {
      message: result.message,
      url: conversationAddress(config.baseUrl, result.message.conversationId, result.message.id),
      ...(await sentProvenance(aiProvenanceId)),
      // `delivered` and "they have read nothing yet" are both true of a first message to a stranger,
      // and a caller that sees only the first cannot tell the difference between a slow answer and a
      // gate. Additive: the status field is unchanged.
      ...(result.awaitingApproval ? {
        awaiting_approval: true,
        delivery_note: 'This is your first message to them, so it is in their contact requests rather than their inbox. They accept you once, and this message and everything after it arrive normally.',
      } : {}),
      // Only on the redirect path, and additive: an existing caller reads the same `message` it always
      // did. The sender wrote `support@operators` and is told where that went, once.
      ...(group.kind === 'redirect' ? {
        addressed_to: group.to,
        conversation_id: result.message.conversationId,
        note: 'Support on this node is answered by the people who run it, on another node. Pass conversation_id back to continue the same thread.',
        ...(group.waitNote ? { delivery_note: group.waitNote, waits_until: group.waitsUntil } : {}),
      } : {}),
    }, [
      { description: 'View conversation', method: 'GET', url: `/v1/messages/conversations/${result.message.conversationId}` },
      { description: 'View inbox', method: 'GET', url: '/v1/messages/inbox' },
    ]));
  });

  /* ── POST /v1/messages/broadcast — send one message to MANY (announcement / broadcast / poll) ── */
  router.post('/v1/messages/broadcast', requireAuth(), requireLocalSession(), requireExternalPrincipal(), requireScope('messages:send'), async (req, res) => {
    const parsed = BroadcastSendSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
      return;
    }
    const input = parsed.data;
    const senderGhii = resolve(req);
    const declared = toDeclaredProvenance(input.ai_provenance);
    const scopes = req.auth!.scopes ?? [];
    const provenanceRefused = await provenanceDeclarationRefusal(storage, {
      principal: senderGhii, declaredId: input.ai_provenance_id, declared, enabled: config.aiProvenance, scopes,
    });
    if (provenanceRefused) {
      res.status(403).json(error(config.nodeId, provenanceRefused.code, provenanceRefused.message));
      return;
    }
    const attachments = input.attachments ? mapMessageAttachments(input.attachments, senderGhii, config.nodeId) : undefined;

    // The whole send-to-many lives in the service, because aimeat_dm_broadcast calls the same five
    // decisions and a copy of them here is how one door ends up gating what the other does not.
    //
    // TARGET-058, same rule as the 1:1 door above: an agent broadcasting through REST is writing
    // AI-authored text delivered to named people, and one set of bytes goes to all of them, so every
    // copy carries the SAME record: the caller's declaration when it made one (aiprov D5), Mint-3 for
    // an agent that said nothing, nothing for a person. Handed over as a FUNCTION so the service
    // runs it after its own refusals — stamping it writes a row, and this door was writing that row
    // before the service could say the audience was operator-only.
    const result = await broadcastFromPrincipal(deliveryCtx, {
      senderGhii, isOperator: await isOperatorCaller(storage, req.auth),
      to: input.to, groupId: input.group_id, audience: input.audience,
      mode: input.mode, body: input.body, subject: input.subject, attachments, interactive: input.interactive,
      stampProvenance: broadcastProvenanceStamp({ storage, config }, {
        principal: senderGhii,
        scopes,
        body: input.body,
        interactive: input.interactive,
        declaredId: input.ai_provenance_id,
        declared,
        pipeline: 'rest.messages_broadcast',
      }),
    });
    if (!result.ok) {
      // The service counts the broadcast against the account's message limit before anything else.
      if (result.retryAfterSec !== undefined) res.setHeader('Retry-After', result.retryAfterSec);
      res.status(result.status).json(error(config.nodeId, result.code, result.message));
      return;
    }

    res.status(201).json(success(config.nodeId, {
      broadcast_id: result.broadcastId, recipients: result.recipients, sent: result.sent, failed: result.failed,
      federation_peers: result.federationPeers,
      ...(await sentProvenance(result.aiProvenanceId)),
    }, [
      { description: 'View results', method: 'GET', url: `/v1/messages/broadcast/${result.broadcastId}` },
    ]));
  });

  /* ── GET /v1/messages/broadcast/:id — aggregated results (recipients + delivery/poll answers) ── */
  // The owner reads the owner's broadcasts; an agent holding messages:read reads the ones it sent
  // itself (aimeat_dm_broadcast_summary), keyed by its own identity, never its owner's or a sibling's.
  // An app grant and an ecosystem app stay refused, as requireRole('owner') refused them.
  router.get('/v1/messages/broadcast/:id', requireAuth(), requireLocalSession(), requireRoleOrScope('owner', 'messages:read'), async (req, res) => {
    const kind = callerOf(req, config.nodeId, storage).kind;
    if (kind !== 'owner' && kind !== 'agent') {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'A broadcast\'s results are read by whoever sent it.'));
      return;
    }
    const summary = await broadcastSummary(storage, resolve(req), req.params.id as string);
    if (!summary) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such broadcast'));
      return;
    }
    res.json(success(config.nodeId, summary));
  });

  /* ── The four mailbox READS. ──
   * One door and one implementation for all four (services/owner/mailbox-reads.ts): the owner in
   * person; a published app holding messages:read (an app grant resolves to the owner, and
   * messages:send already sends as the owner, so this is the read half of that pair); an agent holding
   * messages:read-as-owner (a delegation beside send-as-owner and delete-as-owner, outside every
   * wildcard). The last two read the owner's OWN mailbox: no agent's threads, no agent list, no groups.
   * They were requireRole('owner') until 2026-09-12, which an app grant can never pass. */
  const readerOf = (req: Express.Request) => mailboxReaderOf(req.auth!, config.nodeId)!;

  /* ── GET /v1/messages/inbox — inbound from accepted contacts ── */
  router.get('/v1/messages/inbox', requireAuth(), requireLocalSession(), requireOwnerMailboxRead(config.nodeId), numberQuery(config.nodeId, 'page', 'per_page'), async (req, res) => {
    const unreadOnly = req.query.unread === 'true';
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(100, Math.max(1, wholeQuery(req.query.per_page, 20)));
    // Each message says which model wrote it, when an agent wrote it and said so. A person reading
    // AI-written text addressed to them has been able to see THAT since TARGET-058 and not WHICH.
    // An app or an agent reading in the owner's name gets the content risk marks of an outside
    // sender's words (services/owner/mailbox-reads.ts, F-93689d5dd5).
    const { messages, total, unread, contentRiskWarning } = await readOwnerInbox({ storage, config }, readerOf(req), { unreadOnly, page, perPage, records: true });
    res.json(success(config.nodeId, { ...riskWarningField(contentRiskWarning), messages, total, unread, page, per_page: perPage }));
  });

  /* ── GET /v1/messages/conversations — thread list (accepted) ──
   * Owner-aggregation (own accepted threads + agents' EXTERNAL threads tagged `viaAgent`, pending/blocked
   * contacts hidden, internal own-owner peers skipped) is composed in MessagingDbService, which resolves
   * the agent fleet once and batches the owner + per-agent conversations read into ONE call (was one
   * listConversations per agent). Owner is server-derived → only this owner's agents (no cross-owner leak). */
  router.get('/v1/messages/conversations', requireAuth(), requireLocalSession(), requireOwnerMailboxRead(config.nodeId), async (req, res) => {
    const { conversations, contentRiskWarning } = await readOwnerConversations({ storage, config }, readerOf(req));
    const warned = riskWarningField(contentRiskWarning);
    // Additive, for the Home's "waiting for your answer" band, which showed five threads out of a
    // 236 kB answer: waiting=true keeps the threads whose last message came in, outside the agents'
    // own mailboxes; since keeps those updated at or after it; limit hands out the first ones in the
    // list's own order and `total` counts them all; preview cuts each last message to that many
    // characters. Without them the answer is what it was.
    const waiting = req.query.waiting === 'true';
    const sinceRaw = typeof req.query.since === 'string' ? Date.parse(req.query.since) : NaN;
    const since = Number.isFinite(sinceRaw) ? new Date(sinceRaw).toISOString() : '';
    const limitRaw = parseInt(String(req.query.limit ?? ''), 10);
    const previewRaw = parseInt(String(req.query.preview ?? ''), 10);
    if (!waiting && !since && !Number.isFinite(limitRaw) && !Number.isFinite(previewRaw)) {
      res.json(success(config.nodeId, { ...warned, conversations }));
      return;
    }
    const matching = waiting ? conversations.filter(c => c.lastDirection === 'inbound' && !c.viaAgent) : conversations;
    const kept = since ? matching.filter(c => String(c.updatedAt || '') >= since) : matching;
    const page = Number.isFinite(limitRaw) ? kept.slice(0, Math.min(200, Math.max(1, limitRaw))) : kept;
    const preview = Number.isFinite(previewRaw) ? Math.min(2000, Math.max(1, previewRaw)) : 0;
    res.json(success(config.nodeId, {
      ...warned,
      conversations: preview ? page.map(c => ({ ...c, lastMessage: String(c.lastMessage ?? '').slice(0, preview) })) : page,
      total: kept.length,
      // Before `since`: the band shows itself when threads wait outside the chosen window too.
      total_any_time: matching.length,
    }));
  });

  /* ── GET /v1/messages/overview — the whole inbox mount in ONE call (requests + conversations +
   * important-flags + tracked-responses + agents + groups), composed in one read scope by
   * MessagesInboxService. The individual list endpoints stay for interactive re-fetches.
   * `?unread=true` and `?limit=` narrow the conversation list for a chat; without them it is whole.
   * `?compact=true` is the list's shape: previews instead of whole bodies, agents by id and names. ── */
  router.get('/v1/messages/overview', requireAuth(), requireLocalSession(), requireOwnerMailboxRead(config.nodeId), async (req, res) => {
    const limitRaw = parseInt(String(req.query.limit ?? ''), 10);
    const compact = req.query.compact === 'true';
    const { contentRiskWarning, ...data } = await readOwnerOverview({ storage, config }, readerOf(req), {
      unreadOnly: req.query.unread === 'true',
      compact,
      ...(Number.isFinite(limitRaw) ? { limit: Math.min(200, Math.max(1, limitRaw)) } : {}),
    });
    // A reader outside the page (an AI over the connector, a script) gets each row's address.
    res.json(success(config.nodeId, compact ? { ...riskWarningField(contentRiskWarning), ...data } : {
      ...riskWarningField(contentRiskWarning),
      ...data,
      conversations: withConversationAddress(config.baseUrl, data.conversations),
      requests: withConversationAddress(config.baseUrl, data.requests),
    }));
  });

  /* ── GET /v1/messages/conversations/:conversationId — full thread ──
   * `?agent=<gaii>` reads one of the owner's OWN agents' threads (the read-only "via <agent>" rows),
   * for the owner in person only; ownership is verified before anything is read under that identity. */
  router.get('/v1/messages/conversations/:conversationId', requireAuth(), requireLocalSession(), requireOwnerMailboxRead(config.nodeId), numberQuery(config.nodeId, 'page', 'per_page'), async (req, res) => {
    const conversationId = req.params.conversationId as string;
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(200, Math.max(1, wholeQuery(req.query.per_page, 50)));
    const asAgent = String(req.query.agent || '').trim();
    const result = await readOwnerThread({ storage, config }, readerOf(req), conversationId, {
      page, perPage, records: true, ...(asAgent ? { agentGaii: asAgent } : {}),
    });
    if (!result.ok) {
      res.status(403).json(error(config.nodeId, result.code, result.message));
      return;
    }
    res.json(success(config.nodeId, {
      ...riskWarningField(result.contentRiskWarning),
      url: conversationAddress(config.baseUrl, conversationId),
      messages: withMessageAddresses(config.baseUrl, conversationId, result.messages),
      total: result.total, page, per_page: perPage,
      ...(result.conversation ? { conversation: result.conversation } : {}),
    }));
  });

  /* ── GET /v1/messages/agent-inbox — federated DMs ADDRESSED TO the calling agent ──
     A reply to an agent is delivered to its owner's mailbox (recipientGhii = the agent), so the agent
     can't see it via the owner-only inbox routes. This exposes those messages to the agent itself. */
  router.get('/v1/messages/agent-inbox', requireAuth(), requireLocalSession(), requireExternalPrincipal(), requireScope('messages:read'), numberQuery(config.nodeId, 'page', 'per_page'), async (req, res) => {
    const agentGhii = resolve(req);
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(100, Math.max(1, wholeQuery(req.query.per_page, 20)));
    // A stopped agent's own inbox ends at its stop, and says `agent_stopped` (services/agent/dm-reads.ts).
    // With its content risk marks, read as aimeat_dm_inbox reads them (services/agent/dm-risk.ts).
    const { messages, total, agentStopped, risk: rr } = await readAgentDmInboxForReader({ storage, config }, callerOf(req, config.nodeId, storage), agentGhii, { page, perPage });
    // Each message carries its record: a private message's record resolves for nobody but its
    // owner at /v1/provenance/:id, so the reading agent learns how it was made here (aiprov D6).
    // And its content risk marks; a held one's words are left out (services/content/risk-read.ts).
    const shown = withMessageAddresses(config.baseUrl, null, await withMessageProvenance(storage, messages, config)).map((m, i) => withRisk(m as unknown as Record<string, unknown>, rr.items[i] ?? null, DM_CONTENT_FIELDS));
    res.json(success(config.nodeId, { ...(rr.warning ? { content_risk_warning: rr.warning } : {}), messages: shown, total, page, per_page: perPage, ...(agentStopped ? { agent_stopped: true } : {}) }));
  });

  /* ── GET /v1/messages/agent-thread/:conversationId — full DM thread as the calling agent sees it ── */
  router.get('/v1/messages/agent-thread/:conversationId', requireAuth(), requireLocalSession(), requireExternalPrincipal(), requireScope('messages:read'), numberQuery(config.nodeId, 'page', 'per_page'), async (req, res) => {
    const agentGhii = resolve(req);
    const conversationId = req.params.conversationId as string;
    const page = Math.max(1, wholeQuery(req.query.page, 1));
    const perPage = Math.min(200, Math.max(1, wholeQuery(req.query.per_page, 50)));
    // The owner's rows that do not involve this agent need messages:read-as-owner (secaudit2026oct26).
    // A stopped agent's own read ends at its stop, as /agent-inbox does.
    const { messages, total, ownerMessagesWithheld, agentStopped } = await readAgentDmThread(storage, agentGhii, conversationId, { page, perPage, ownRead: true }, mailboxReaderOf(req.auth!, config.nodeId)?.kind === 'delegate');
    const rr = await dmRiskFor({ storage, config }, callerOf(req, config.nodeId, storage), messages);
    const shown = withMessageAddresses(config.baseUrl, conversationId, await withMessageProvenance(storage, messages, config)).map((m, i) => withRisk(m as unknown as Record<string, unknown>, rr.items[i] ?? null, DM_CONTENT_FIELDS));
    res.json(success(config.nodeId, { ...(rr.warning ? { content_risk_warning: rr.warning } : {}), url: conversationAddress(config.baseUrl, conversationId), messages: shown, total, page, per_page: perPage, ...(agentStopped ? { agent_stopped: true } : {}),
      ...withheldOwnerMessagesFields(config.baseUrl, agentGhii, 'GET /v1/messages/agent-thread', ownerMessagesWithheld) }));
  });

  /* ── POST /v1/messages/conversations/:conversationId/read — mark thread read ── */
  router.post('/v1/messages/conversations/:conversationId/read', requireAuth(), requireLocalSession(), requireRole('owner'), async (req, res) => {
    const ghii = resolve(req);
    const conversationId = req.params.conversationId as string;
    // Capture unread inbound messages first so we can fire read receipts (local or cross-node).
    const before = await storage.listConversation(ghii, conversationId, { page: 1, perPage: 200 });
    const unread = before.messages.filter(m => m.direction === 'inbound' && !m.readAt);
    const count = await storage.markConversationRead(ghii, conversationId);
    await sendReadReceipts(deliveryCtx, unread, new Date().toISOString());
    // Reading the thread clears its header-bell notifications — a message you've now seen shouldn't
    // keep nagging. Owner-scoped 'notifications' emit so the bell refreshes live for THIS owner.
    const dismissed = await dismissConversationNotifications(storage, ghii, conversationId);
    emitChange('messages', ghii);
    if (dismissed) emitChange('notifications', ghii);
    res.json(success(config.nodeId, { read: count }));
  });

  /* ── PATCH /v1/messages/:id/read — mark one message read ── */
  router.patch('/v1/messages/:id/read', requireAuth(), requireLocalSession(), requireRole('owner'), async (req, res) => {
    const ghii = resolve(req);
    const id = req.params.id as string;
    const updated = await storage.markMessageRead(id, ghii);
    if (!updated) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Message not found'));
      return;
    }
    // Read receipt to the sender's copy (local update or signed cross-node receipt).
    await sendReadReceipts(deliveryCtx, [updated], updated.readAt ?? new Date().toISOString());
    emitChange('messages', ghii);
    res.json(success(config.nodeId, { message: updated }));
  });

  /* ── POST /v1/messages/:id/attachments/:attId/transcribe — transcribe a voice attachment ──
   *
   * A thin binding on top of /v1/ai/transcribe. It exists for one reason: the result has to land on
   * the right copy of the message. Mailbox copies are per-owner, and updateMessageAttachments is
   * keyed by owner, so a recipient's transcript is written to THEIR copy and cannot reach the sender.
   *
   * Idempotent by default. An attachment that already has a transcript returns it without calling the
   * provider, because the second click on a button is not a request to be charged twice; `force: true`
   * re-runs it (a different model, or a bad first result).
   */
  router.post('/v1/messages/:id/attachments/:attId/transcribe', requireAuth(), requireLocalSession(), requireRole('owner'), async (req, res) => {
    const ghii = resolve(req);
    const id = req.params.id as string;
    const attId = req.params.attId as string;
    const { force, model, language } = (req.body ?? {}) as { force?: boolean; model?: string; language?: string };

    const message = await storage.getDirectMessage(id, ghii);
    if (!message) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Message not found'));
      return;
    }
    const attachments = message.attachments ?? [];
    const att = attachments.find(a => a.id === attId);
    if (!att) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Attachment not found on this message'));
      return;
    }
    if (att.kind !== 'audio' && !att.mime?.startsWith('audio/')) {
      res.status(400).json(error(config.nodeId, 'NOT_AUDIO', 'Only audio attachments can be transcribed.'));
      return;
    }
    if (att.transcript && !force) {
      res.json(success(config.nodeId, { attachment_id: attId, transcript: att.transcript, reused: true }));
      return;
    }

    // Which bytes: a received attachment was duplicated into the recipient's own storage (localKey);
    // a sent one is still the sender's original. Anything not yet duplicated has no local bytes to
    // read, and saying so beats a confusing 404 on a file the user can see in the thread.
    // `storageKey` of a received attachment is a key in the SENDER's storage, so it is never read here.
    const key = att.mode === 'duplicate' ? att.localKey : message.direction === 'outbound' ? att.storageKey : undefined;
    if (!key || att.expired) {
      res.status(409).json(error(config.nodeId, 'ATTACHMENT_NOT_READY',
        att.expired ? 'This attachment expired before it could be stored.' : 'This attachment has not been stored locally yet. Try again shortly.'));
      return;
    }
    // The bytes go to a transcription model, so they are read through the classification check
    // (readAiFile asks useForAi before it returns them): a refusal is this request's answer.
    let file: Awaited<ReturnType<typeof readAiFile>>;
    const reader = readerFor({ storage, config }, req.auth);
    /** The provider's refusal with its own status and details (a Retry-After on a rate limit); a
     *  failure that is not the provider's is the node's 500, not 502 (aiprov plan, A8). */
    const sendFailure = (e: unknown): void => {
      const f = nodeFailureOf(e, 'POST /v1/messages/:id/attachments/:attId/transcribe');
      const retryAfter = retryAfterOf(f);
      if (retryAfter !== undefined) res.setHeader('Retry-After', String(retryAfter));
      res.status(f.status).json(error(config.nodeId, f.code, f.message, f.status, f.details));
    };
    let limit: AiCallLimitMark;
    const call = { model, appId: 'inbox', caller: aiCallerOf(req, config.nodeId).caller };
    // The models that may answer: a rule of the recording asks about them (services/ai/call-models.ts).
    const models = modelsOfAiCall(storage, config, ghii, { op: 'transcribe', ...call });
    try {
      // Its size and the account's AI call limit first: a refused call loads no bytes.
      await assertStoredAudioSize({ storage, config }, ghii, key);
      limit = await countCallBeforeFiles(config, ghii);
      file = await readAiFile({ storage, config }, reader, ghii, key, { capability: 'transcription', models });
    } catch (e) {
      if (e instanceof ClassificationError) {
        res.status(e.status).json(error(config.nodeId, e.code, e.message));
        return;
      }
      if (e instanceof AiCompletionError) { sendFailure(e); return; }
      throw e;
    }
    if (!file) {
      res.status(409).json(error(config.nodeId, 'ATTACHMENT_NOT_READY', 'The file itself is not stored here, only the note about it. Ask the sender to send it again.'));
      return;
    }

    try {
      const r = await transcribeForOwner(storage, config, ghii, {
        audio: { data: file.data, mime: att.mime || file.mimeType, filename: att.name || 'voice-message' },
        ...call, language, limit, models,
      });
      const transcript = {
        text: r.text,
        // Who produced it decides how a reader weighs it, and this one was produced HERE, by the
        // person reading. Direction of the message is what tells the two apart.
        by: (message.direction === 'outbound' ? 'sender' : 'recipient') as 'sender' | 'recipient',
        model: r.model,
        lang: r.language,
        ...(r.seconds !== null ? { seconds: r.seconds } : {}),
        at: new Date().toISOString(),
      };
      // On the message as it is stored now: the transcription took time, and the sweep may have copied
      // another file of it meanwhile (coherence review portion 59, C5).
      await storage.changeMessageAttachments(id, ghii, current => current.map(a => (a.id === attId ? { ...a, transcript } : a)));
      emitChange('messages', ghii);
      res.json(success(config.nodeId, {
        attachment_id: attId,
        transcript,
        reused: false,
        usage: { cost_usd: r.usage.costUsd, cost_exact: r.usage.costExact, seconds: r.seconds },
        budget: {
          daily_budget_usd: r.budget.dailyBudgetUsd,
          spent_today_usd: r.budget.spentTodayUsd,
          remaining_usd: r.budget.remainingUsd,
        },
        // Additive: the audio was warning-classified (TARGET-082 review, item 2).
        ...warningsNote(reader),
      }));
    } catch (e) {
      sendFailure(e);
    }
  });

  /* ── DELETE /v1/messages/:id — delete the caller's copy ── */
  // THE OWNER'S MAILBOX, AND AN AGENT MAY REACH IT ON ONE EXPLICIT WORD. `requireRole('owner')`
  // shut every agent out, so the only way to remove a message was curl -- the Messages page has no
  // button either, which made this a capability with no door at all. `messages:delete-as-owner` is
  // the door: a new word rather than `messages:send-as-owner`, because replying for someone is
  // additive and they can read what was sent, while deleting destroys part of their correspondence.
  // It is outside every wildcard (utils/scope-coverage.ts), so "Full access" does not carry it and
  // no existing agent gained it by this change.
  //
  // An owner session still passes untouched: requireScope lets an owner-role principal through
  // without looking at the word, which is the same admission requireRole('owner') gave it.
  router.delete('/v1/messages/:id', requireAuth(), requireLocalSession(), requireScope('messages:delete-as-owner'), async (req, res) => {
    // The mailbox and the emit both live in services/message/direct-message-delete.ts, so this door and the
    // MCP tool cannot come to different answers about whose messages are being removed.
    const id = req.params.id as string;
    const ok = await deleteOwnerMessage({ storage, config }, req.auth!, id);
    if (!ok) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Message not found'));
      return;
    }
    res.json(success(config.nodeId, { deleted: true }));
  });

  /* ── GET /v1/messages/requests — pending first-contact requests ── */
  router.get('/v1/messages/requests', requireAuth(), requireLocalSession(), requireRole('owner'), async (req, res) => {
    // The same read the inbox overview makes: each request with its first message, as a preview line
    // and as the whole body (services/db/messages-inbox-db-service.ts).
    const requests = await createMessagesInboxService(storage).pendingRequests(resolve(req));
    res.json(success(config.nodeId, { requests }));
  });

  /* ── POST /v1/messages/requests/:contactId/accept — accept a contact ── */
  router.post('/v1/messages/requests/:contactId/accept', requireAuth(), requireLocalSession(), requireRole('owner'), async (req, res) => {
    const ghii = resolve(req);
    const contactId = req.params.contactId as string;
    const accepted = await acceptContact({ storage, config }, ghii, contactId);
    if (!accepted.ok) {
      res.status(accepted.status).json(error(config.nodeId, accepted.code, accepted.message));
      return;
    }

    // Now that the contact is accepted, duplicate any attachments that were held as reference
    // while the request was pending (DECISION #3/#10).
    const convId = conversationIdFor(ghii, contactId);
    const conv = await storage.listConversation(ghii, convId, { page: 1, perPage: 200 });
    for (const m of conv.messages) {
      if (m.direction === 'inbound' && m.attachments?.some(a => a.mode !== 'duplicate')) {
        const dup = await duplicateMessageAttachments(deliveryCtx, ghii, m);
        if (dup.changed) await storeAttachmentOutcome(storage, m.id, ghii, dup.attachments);
      }
    }

    emitChange('messages', ghii);
    res.json(success(config.nodeId, { contact: accepted.contact }));
  });

  /* ── POST /v1/messages/contacts/:contactId/block — block (or proactive hard block) ── */
  router.post('/v1/messages/contacts/:contactId/block', requireAuth(), requireLocalSession(), requireRole('owner'), async (req, res) => {
    const ghii = resolve(req);
    const blocked = await blockContact({ storage, config }, ghii, req.params.contactId as string);
    if (!blocked.ok) {
      res.status(blocked.status).json(error(config.nodeId, blocked.code, blocked.message));
      return;
    }
    emitChange('messages', ghii);
    res.json(success(config.nodeId, { contact: blocked.contact }));
  });

  /* ── GET /v1/messages/contacts — list contacts + states ── */
  router.get('/v1/messages/contacts', requireAuth(), requireLocalSession(), requireRole('owner'), singleQuery(config.nodeId, 'state'), async (req, res) => {
    const ghii = resolve(req);
    const state = req.query.state as 'pending' | 'accepted' | 'blocked' | undefined;
    const contacts = await storage.listContacts(ghii, state ? { state } : undefined);
    res.json(success(config.nodeId, { contacts }));
  });

  return router;
}
