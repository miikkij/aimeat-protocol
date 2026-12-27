/**
 * @file dm-messages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for the FEDERATED direct-message inbox ("Postilaatikko") — distinct from the
 *   agent-dashboard `aimeat_message_*` tools (which are an agent↔its-own-owner task channel, not
 *   federated). These let an agent send a direct message FROM its own GAII TO any person/agent across
 *   the AIMEAT federation, reusing the same signed-delivery + first-contact-gate + attachment pipeline
 *   the human inbox uses (`sendDirectMessage`). Files travel out-of-band: upload via aimeat_storage_upload
 *   (presigned), then pass the returned storage keys as `attachments` here. Phase A of the federated-inbox
 *   plan (docs/internal/2026-06-22-agent-federated-inbox-messaging-design.md); read tools land in Phase B.
 * @structure registerDmMessageTools(mcp, storage, config, getAgentGaii, peers, scopes, caller)
 * @usage import { registerDmMessageTools } from './dm-messages.js';
 * @version-history
 *   2026-12-22 — aimeat_dm_thread: a stopped agent's thread ends at its stop and says `agent_stopped`, as
 *     aimeat_dm_inbox does (security review portion 32).
 *   2026-12-23 — aimeat_dm_send and aimeat_dm_send_as_owner say that a support message waits while the
 *     support server is away (services/message/alias.ts supportWaitNote).
 *   2026-12-23 — aimeat_dm_inbox and both thread tools name the server a message came `through` when it is
 *     not the sender's own (security review portion 46, F-65537a91f3).
 *   2026-12-16 — aimeat_dm_inbox and aimeat_dm_thread read the content risk marks through
 *     services/agent/dm-risk.ts (readAgentDmInboxForReader, dmRiskFor), the read their REST twins make
 *     (security review portion 21, remark 4). Same answers.
 *   2026-12-16 — aimeat_dm_inbox: a stopped agent's own inbox ends at its stop and says `agent_stopped`, as
 *     GET /v1/messages/agent-inbox does (services/agent/dm-reads.ts; decision of 2026-12-16, security
 *     review portion 20).
 *   2026-12-15 — aimeat_dm_thread_as_owner and aimeat_dm_inbox_as_owner carry the content risk marks of an
 *     outside sender's words and the warning line, from the shared mailbox reads, as their REST twins
 *     and aimeat_dm_thread do (F-93689d5dd5). Moves with no change in behaviour (portion 15 coherence
 *     remarks 3, 4 and 7): one thread row for both thread tools, one refusal and one set of sender facts
 *     for aimeat_dm_send and aimeat_dm_ask, and ownerGhiiOf from utils/gaii.ts.
 *   2026-12-12 — aimeat_dm_send and aimeat_dm_ask tell the send who sends (senderInPerson, senderScopes),
 *     as POST /v1/messages does, for a reply in a question's thread (F-ca19a903fa).
 *   2026-12-12 — Every conversation and message these tools return carries `url`, the address that opens
 *     it on the owner's Messages page (services/message/address.ts, TARGET-098).
 *   2026-11-21 — aimeat_dm_inbox and aimeat_dm_thread carry each message's content_risk, and leave a held
 *     message's words out (services/content/risk-read.ts).
 *   2026-11-19 — aimeat_dm_broadcast_summary: the results of a broadcast the agent sent (feature audit 2026-11-19, 4.4 item 5).
 *   2026-11-15 — aimeat_dm_send, aimeat_dm_ask and aimeat_dm_send_as_owner ask the team approval gate
 *     before the send turn (services/team-record/action-gate.ts, T7).
 *   2026-10-27 — aimeat_dm_send and aimeat_dm_ask bind a named conversation_id to the sender
 *     (services/message-thread-binding.ts); aimeat_dm_thread merges the owner's rows that do not involve
 *     the agent only with messages:read-as-owner, and names the ask otherwise (secaudit2026oct26).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-17 — aimeat_dm_send_as_owner calls services/message-send-as-owner.ts, the implementation
 *     POST /v1/messages/as-owner calls too: the message names the agent that sent it, and a group
 *     address (support@operators) reaches the thread instead of being queued as a 1:1.
 *   2026-10-08 — aimeat_dm_send, aimeat_dm_send_as_owner and aimeat_dm_ask mint their record through
 *     services/message-provenance.ts: held, and stored only once the send lands, so a refused send
 *     leaves no record (aiprov D11), with the session's scopes, and with one hash rule, body plus
 *     questions (D14). aimeat_dm_broadcast hands the session's scopes and the questions to the same
 *     rule. The comment on attachment provenance says what is true (D15).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9). aimeat_dm_broadcast asks caller().operator(), which is isOperatorCaller for the session.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.12.0 -- 2026-10-05 -- aimeat_dm_broadcast asks isOperatorCaller with the session (the caller's GAII, roles ['agent'], its scopes), as POST /v1/messages/broadcast now does: the operator's agent holding operator:admin may send to a node-wide audience (secaudit 2026-10, C2). The register function takes the session's scopes.
 *   v1.11.2 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.11.1 -- 2026-09-25 -- The comment on aimeat_dm_broadcast's isOperator: false states the rule the
 *     other tools apply now: an operator's agent counts as the operator only with operator:admin.
 *   v1.11.0 -- 2026-09-24 -- SECURITY (audit A5-3): the four send tools count against the account's
 *     message limit (services/message-send-limit.ts), the one POST /v1/messages and its broadcast door
 *     count against: 30 a minute per ACCOUNT, the owner and all their agents together. aimeat_dm_send,
 *     aimeat_dm_ask and aimeat_dm_send_as_owner take the turn before the provenance record is written
 *     and hand it on; aimeat_dm_broadcast is counted by its service. Past it: RATE_LIMITED.
 *   v1.10.0 -- 2026-09-13 -- aimeat_dm_inbox_as_owner rows say where the owner's list shows them
 *     (section, heading, archived and why, how many threads a folded row stands for). Additive.
 *   v1.9.0 -- 2026-09-12 -- aimeat_dm_inbox_as_owner and aimeat_dm_thread_as_owner read the OWNER's
 *     own mailbox on the new messages:read-as-owner word, through the service the REST doors use.
 *     "Reply as me" could send in the owner's thread and could not read it: aimeat_dm_thread answered
 *     0 messages for the very conversation the prompt named, because it reads the agent's own mail.
 *   v1.8.0 -- 2026-09-08 -- aimeat_dm_send_as_owner names the agent that is acting, so the send can
 *     find the files. The tool sends AS the owner while the AGENT uploaded them, and a file lives
 *     under the identity that stored it: the descriptor pointed at storage that never held it, and
 *     the recipient got an attachment they could not open while the tool answered `delivered`.
 *   v1.7.0 -- 2026-09-06 -- A refusal now says which part of the address was wrong, and a send that
 *     is waiting behind the recipient's first-contact gate says so instead of reporting `delivered`
 *     and nothing else. Both come from the service, so the REST door and the connector carry them
 *     too. Reported from the fleet: two DMs to an agent that did not exist were answered `delivered`,
 *     with a conversation id that read back a thread, and the only way anyone found out was the
 *     other party saying a day later that nothing had arrived.
 *   v1.6.0 -- 2026-08-22 -- aimeat_dm_inbox and aimeat_dm_thread read through
 *     services/agent-dm-reads.ts rather than calling storage themselves. Both tools reached past the
 *     route into the storage predicates, so the group-thread fix would have landed on the REST door
 *     and on the connector while the node's own MCP kept answering 0 -- the one surface the agent
 *     that reported the fault was actually using.
 *   v1.5.0 -- 2026-08-01 -- TARGET-058 Phase 8b. aimeat_dm_ask joins its siblings: the intro AND the
 *     questions are hashed, because on this tool the questions are the content a person reads.
 *   v1.4.0 -- 2026-08-01 -- TARGET-058 Phase 4. aimeat_dm_send and aimeat_dm_send_as_owner accept an
 *     `ai_provenance` declaration and stamp the body through provenanceForWrite(); aimeat_dm_thread
 *     returns each message's record, batched. send_as_owner stamps the ACTING AGENT rather than the
 *     owner it sends as: the recipient sees a person's name on the message, and letting Mint-3 read
 *     the owner as the writer would manufacture exactly the false attribution this work prevents.
 *   v1.0.0 — 2026-06-22 — Initial: aimeat_dm_send (federated send + multi-attachment), gated messages:send.
 *   v1.1.0 — 2026-06-23 — aimeat_dm_ask (federated AskUserQuestion: structured option questions); inbox/thread
 *     now surface the `interactive` payload so the agent reads the human's machine-readable answers.
 *   v1.2.0 — 2026-07-12 — aimeat_dm_send_as_owner: send AS THE OWNER (consented delegation for Inbox
 *     "Reply with AI"). Gated by the explicit messages:send-as-owner scope; sender is the agent's OWN
 *     owner, derived server-side (never a client id) so an agent can only speak as its own owner. The
 *     reply lands in the owner's thread, attributed to the owner; the acting agent is logged for audit.
 *   v1.3.0 — 2026-07-26 — inbox/thread attachments carry `ref` (+ origin_ref, owner_ghii, size, mode).
 *     They used to expose only a storage_key, and a key alone cannot be opened: storage is addressed by
 *     (owner, key), so the agent looked in its own namespace and got "not found" for a file it had just
 *     been sent. `ref` feeds aimeat_storage_download directly.
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import { sendDirectMessage, mapMessageAttachments } from '../services/message/send.js';
import { takeSendTurn } from '../services/message-record/send-limit.js';
import { sendAsOwner } from '../services/conversation/send-as-owner.js';
import { toolError } from './tool-error.js';
import { resolveGroupTarget, soleParticipantNote } from '../services/message/alias.js';
import { readAgentDmThread, withheldOwnerMessagesFields } from '../services/agent/dm-reads.js';
import { readAgentDmInboxForReader, dmRiskFor, DM_CONTENT_FIELDS } from '../services/agent/dm-risk.js';
import { deleteOwnerMessage } from '../services/message/direct-message-delete.js';
import { delegateReaderFor, readOwnerOverview, readOwnerThread, riskWarningField, MESSAGES_READ_AS_OWNER_SCOPE } from '../services/owner/mailbox-reads.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { sendGroupMessage } from '../services/message-group/group.js';
import { broadcastFromPrincipal, broadcastProvenanceStamp, broadcastSummary } from '../services/message/broadcast.js';
import type { DeliveryCtx } from '../services/message-delivery/delivery.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
// ownerGhiiOf: the GHII whose mailbox holds an agent's DMs (a message to `agent#alice@node` lands under `alice@node`).
import { localAccountName, ownerGhiiOf } from '../utils/gaii.js';
import { throughServer } from '../utils/messaging.js';
import { fileRefFor } from '../services/file-refs/file-refs.js';
import type { DirectMessageAttachment, DirectMessageRecord } from '../storage/interface.js';
import type { ContentRisk } from '../services/content-risk/risk-types.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho, readProvenanceMany } from '../services/ai/provenance-result.js';
import { mintMessageProvenance } from '../services/message/provenance.js';
import { logger } from '../utils/logger.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { MandateError } from '../services/mandate/types.js';
import { mandateForMessage } from '../services/mandate/present.js';
import { teamAgentGate } from '../services/team-record/action-gate.js';
import { withRisk } from '../services/content/risk-read.js';
import { conversationAddress } from '../services/message/address.js';

/**
 * How ONE attachment is shown to the agent reading its inbox. `ref` is the point: the descriptor used
 * to carry only a storage_key, and a key alone is unopenable — storage is addressed by (owner, key),
 * so an agent that knew only the key looked in its OWN namespace and got "not found" for a file that
 * was sitting right there. `ref` is exactly what aimeat_storage_download(owner=…, key=…) wants.
 *
 * Which ref: a delivered attachment is normally DUPLICATED into the recipient mailbox owner's storage,
 * and that local copy is the one the recipient side reliably owns — so it becomes `ref` when present.
 * A `reference`-mode attachment (own-agent handoff, or still awaiting quota) has only the sender's
 * copy, whose readability depends on its visibility / a consent grant. `origin_ref` always names the
 * sender's copy so the agent can tell the two apart.
 */
function attachmentView(a: DirectMessageAttachment, mailboxOwnerGhii: string): Record<string, unknown> {
    const originRef = fileRefFor(a.ownerGhii, a.storageKey);
    const localRef = a.mode === 'duplicate' && a.localKey ? fileRefFor(mailboxOwnerGhii, a.localKey) : undefined;
    return {
        ref: localRef ?? originRef,
        origin_ref: originRef,
        owner_ghii: a.ownerGhii,
        storage_key: a.storageKey,
        mime: a.mime,
        kind: a.kind,
        name: a.name,
        size: a.size,
        mode: a.mode,
        expired: a.expired ?? false,
        note: 'Open it with aimeat_storage_download using this ref (key="<owner@node>/<key>" or owner + key). MCP never sends the bytes.',
    };
}

/** `through`: the server that brought the message when it is not the sender's own, so `from` is that server's word. */
function throughField(m: DirectMessageRecord): { through?: string } {
    const through = throughServer(m);
    return through ? { through } : {};
}

/**
 * One message of a thread as aimeat_dm_thread and aimeat_dm_thread_as_owner show it, with its content
 * risk marks; a held message's words are left out. The owner's read adds `read_at`.
 */
function threadRow(
    baseUrl: string, m: DirectMessageRecord, conversationId: string, mailboxOwnerGhii: string,
    provenance: object, risk: ContentRisk | null, withReadAt: boolean,
): Record<string, unknown> {
    return withRisk({
        id: m.id,
        url: conversationAddress(baseUrl, conversationId, m.id),
        direction: m.direction,
        from: m.senderGhii,
        // The agent that sent it in the sender's name (services/conversation/send-as-owner.ts).
        ...(m.sentByAgent ? { sent_by_agent: m.sentByAgent, sent_by_agent_name: m.sentByAgentName ?? null } : {}),
        ...throughField(m),
        to: m.recipientGhii,
        subject: m.subject ?? null,
        body: m.body,
        attachments: m.attachments?.map(a => attachmentView(a, mailboxOwnerGhii)) ?? [],
        interactive: m.interactive ?? null,
        ...(withReadAt ? { read_at: m.readAt ?? null } : {}),
        created_at: m.createdAt,
        ...provenance,
    } as Record<string, unknown>, risk, DM_CONTENT_FIELDS);
}

export function registerDmMessageTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    peers: Map<string, PeerInfo>,
    /** This session's granted scopes. Unused here: the session caller below carries them. */
    _scopes: readonly string[] = [],
    /** The session's caller (services/caller-context.ts): the broadcast's operator check asks
     *  operator:admin of its scopes. */
    caller: () => CallerContext,
): void {
    const ctx: DeliveryCtx = { config, storage, peers };

    /** The account has sent as many messages as it may this minute (services/message-record/send-limit.ts).
     *  The same limit, and the same code, as POST /v1/messages. */
    const sendLimitRefused = (wait: { message?: string }) => ({
        ...toolError('RATE_LIMITED', wait.message ?? 'This account has sent as many messages as it may this minute.'),
    });

    /** Who sends, as POST /v1/messages tells the send (F-ca19a903fa): aimeat_dm_send and aimeat_dm_ask alike. */
    const senderFacts = () => ({
        senderReadsOwnerMailbox: scopeIsCovered(caller().scopes, MESSAGES_READ_AS_OWNER_SCOPE),
        senderInPerson: caller().inPerson, senderScopes: caller().scopes,
    });

    /** A refused 1:1 send of aimeat_dm_send or aimeat_dm_ask, in the one shape both answer. */
    const sendRefused = (result: { code?: string; reason?: string }, recipientGhii: string) => {
        if (result.code === 'RATE_LIMITED') return sendLimitRefused({ message: result.reason });
        const msg = result.reason ?? (result.code === 'RECIPIENT_NOT_FOUND'
            ? `No such recipient: ${recipientGhii}`
            : 'The recipient is not accepting messages from you (blocked or pending first-contact approval).');
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg, code: result.code }) }] };
    };

    // ── aimeat_dm_send — send a federated direct message from this agent to anyone ──
    mcp.registerTool(
        'aimeat_dm_send',
        {
            description: descriptionFor('aimeat_dm_send'),
            inputSchema: zodShapeFor('aimeat_dm_send'),
            annotations: annotationsFor('aimeat_dm_send'),
        },
        async ({ to, body, reply_to, subject, conversation_id, attachments, ai_provenance, ai_provenance_id, mandate }) => {
            const senderGhii = getAgentGaii();
            // Reassigned when support here is answered on another node (see the redirect below).
            let recipientGhii = (to ?? '').trim();

            if (recipientGhii && recipientGhii === senderGhii) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Cannot send a message to yourself.' }) }] };
            }
            if (!body?.trim() && !attachments?.length) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: 'A message must have a body or at least one attachment.' }) }] };
            }
            // A mandate this agent shows (services/mandate/present.ts), as POST /v1/messages takes it:
            // refused before anything is written, its line joins the body, recorded once the send landed.
            let mandateLanded: (() => void) | null = null;
            if (mandate) {
                try {
                    const shown = await mandateForMessage({ storage, config }, caller(), mandate, recipientGhii, body ?? '');
                    body = shown.body;
                    mandateLanded = shown.landed;
                } catch (err) {
                    if (err instanceof MandateError) return toolError(err.code, err.message);
                    throw err;
                }
            }
            // A send by an agent that works for a team waits for a lead (services/team-record/action-gate.ts,
            // T7), asked as POST /v1/messages asks it: before the send turn, with the same input.
            const teamHeld = await teamAgentGate({ storage, config }, senderGhii, 'send',
                { to: recipientGhii, conversation: conversation_id ?? '', subject: subject ?? '', body: body ?? '' },
                `send a message to ${recipientGhii || `conversation ${conversation_id ?? ''}`}`);
            if (teamHeld) return toolError(teamHeld.code, teamHeld.message);
            // Counted before anything is written (the provenance record below, a new support
            // thread), and handed to the send service, which then does not count it again.
            const turn = takeSendTurn(senderGhii);
            if (!turn.ok) return sendLimitRefused(turn);

            const mapped = attachments?.length ? mapMessageAttachments(attachments, senderGhii, config.nodeId) : undefined;
            // TARGET-058. A message an agent sends is AI-written text delivered to a named person, so
            // it is stamped like any other write: declared if the agent said something, Mint-3 if it
            // said nothing. The record describes the BODY; an attached file is stored by its own
            // upload, which records its own provenance where its route takes one. The record is
            // HELD and stored once the send lands (services/message/provenance.ts, aiprov D11).
            const prov = await mintMessageProvenance({ storage, config }, {
                principal: senderGhii, scopes: caller().scopes, body,
                declaredId: ai_provenance_id, declared: toDeclaredProvenance(ai_provenance),
                pipeline: 'mcp.dm_send',
            });
            const aiProvenanceId = prov.id;
            // A named group address (support@operators) or a group conversation id goes to the group
            // path — the same resolver POST /v1/messages uses, so the two doors cannot drift.
            const group = await resolveGroupTarget(ctx, config, senderGhii, {
                to: recipientGhii, conversationId: conversation_id, subject,
            });
            if (group.kind === 'refused') {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: group.message, code: group.code }) }] };
            }
            // Support here is answered on another node: an ordinary signed 1:1 to that node's support
            // address, which it resolves into its own support thread. You wrote `support@operators`.
            let redirectedTo: string | undefined;
            const waitNote = group.kind === 'redirect' ? group.waitNote : undefined;
            if (group.kind === 'redirect') {
                recipientGhii = group.to;
                conversation_id = group.conversationId;
                subject = group.subject ?? subject;
                redirectedTo = group.to;
            }
            if (group.kind === 'group') {
                const sent = await sendGroupMessage(ctx, {
                    conversationId: group.conversation.id,
                    senderGhii, body: body ?? '', attachments: mapped, replyToId: reply_to, aiProvenanceId,
                    sendLimit: turn,
                });
                if (!sent.ok && sent.code === 'RATE_LIMITED') return sendLimitRefused(sent);
                if (!sent.ok) {
                    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: sent.code === 'CONVERSATION_NOT_FOUND' ? 'No such conversation' : 'You are not a participant in this conversation', code: sent.code }) }] };
                }
                await prov.store();
                mandateLanded?.();
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            message_id: sent.messageId,
                            conversation_id: group.conversation.id,
                            url: conversationAddress(config.baseUrl, group.conversation.id, sent.messageId),
                            addressed_to: group.conversation.alias ?? 'group',
                            participants: group.conversation.participants,
                            delivered_to: sent.delivered,
                            // A named thread can legitimately reach nobody (you are the only
                            // operator). Say so, or the 0 reads as a failure and you retry.
                            note: soleParticipantNote(group.conversation, sent.delivered),
                            reply_with: 'aimeat_dm_send with conversation_id set to the value above',
                            ...(await writeProvenanceEcho(storage, config, aiProvenanceId)),
                        }),
                    }],
                };
            }

            const result = await sendDirectMessage(ctx, {
                senderGhii, recipientGhii, body: body ?? '', replyToId: reply_to, attachments: mapped,
                conversationId: conversation_id, subject, aiProvenanceId, sendLimit: turn,
                ...senderFacts(),
            });

            if (!result.ok) return sendRefused(result, recipientGhii);

            await prov.store();
            mandateLanded?.();
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        message_id: result.message.id,
                        conversation_id: result.message.conversationId,
                        url: conversationAddress(config.baseUrl, result.message.conversationId, result.message.id),
                        recipient: result.message.recipientGhii,
                        status: result.message.status,
                        attachments: result.message.attachments?.length ?? 0,
                        created_at: result.message.createdAt,
                        // `delivered` and "they have read nothing yet" are both true of a first
                        // message to a stranger. Say which one this is, or the sender waits for an
                        // answer to something sitting behind a gate.
                        ...(result.awaitingApproval ? {
                            awaiting_approval: true,
                            delivery_note: 'This is your first message to them, so it is in their contact requests rather than their inbox. They accept you once, and this message and everything after it arrive normally.',
                        } : {}),
                        ...(redirectedTo ? {
                            addressed_to: redirectedTo,
                            note: 'Support on this node is answered by the people who run it, on another node. Pass conversation_id back to continue the same thread.',
                            reply_with: 'aimeat_dm_send with conversation_id set to the value above',
                            ...(waitNote ? { delivery_note: waitNote } : {}),
                        } : {}),
                        ...(await writeProvenanceEcho(storage, config, aiProvenanceId)),
                    }),
                }],
            };
        },
    );

    // ── aimeat_dm_broadcast — tell MANY the same thing in ONE call ──
    // The reason this exists: without it the only send-to-many an agent had was a LOOP over
    // aimeat_dm_send, which produces one untagged thread per recipient and fills a person's list with
    // twenty identical rows in one minute. A broadcast tags every copy with one shared id, and that id
    // is what the recipient's conversations list folds on.
    mcp.registerTool(
        'aimeat_dm_broadcast',
        {
            description: descriptionFor('aimeat_dm_broadcast'),
            inputSchema: zodShapeFor('aimeat_dm_broadcast'),
            annotations: annotationsFor('aimeat_dm_broadcast'),
        },
        async ({ to, group_id, audience, mode, subject, body, attachments, interactive, ai_provenance, ai_provenance_id }) => {
            const senderGhii = getAgentGaii();
            if (!body?.trim() && !attachments?.length && !interactive) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: 'A broadcast must have a body, an attachment, or questions.' }) }] };
            }
            const mapped = attachments?.length ? mapMessageAttachments(attachments, senderGhii, config.nodeId) : undefined;
            // The operator's agent holding operator:admin may send to a node-wide audience, as on REST:
            // POST /v1/messages/broadcast asks isOperatorCaller() of the same session, so both surfaces
            // give the same principal the same answer (secaudit 2026-10, C2; Jouni 2026-10-05: an
            // agent with operator:admin can maintain the whole system).
            // Any other agent is refused the audience by the service, as before.
            const isOperator = await caller().operator();
            const result = await broadcastFromPrincipal(ctx, {
                senderGhii, isOperator,
                to, groupId: group_id, audience,
                mode: mode ?? 'broadcast', body: body ?? '', subject, attachments: mapped, interactive,
                // A FUNCTION, so the service stamps it after its own refusals: stamping writes a
                // row, and this tool was writing it before the service could refuse the audience.
                stampProvenance: broadcastProvenanceStamp({ storage, config }, {
                    principal: senderGhii,
                    scopes: caller().scopes,
                    body,
                    interactive,
                    declaredId: ai_provenance_id,
                    declared: toDeclaredProvenance(ai_provenance),
                    pipeline: 'mcp.dm_broadcast',
                }),
            });
            // The service counts the broadcast as one send against the account's limit, first.
            if (!result.ok && result.code === 'RATE_LIMITED') return sendLimitRefused(result);
            if (!result.ok) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: result.message, code: result.code }) }] };
            }
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        broadcast_id: result.broadcastId,
                        recipients: result.recipients,
                        sent: result.sent,
                        failed: result.failed,
                        federation_peers: result.federationPeers,
                        // A refused recipient is named rather than counted away: this is the surface
                        // where a mistyped agent name now comes back as RECIPIENT_NOT_FOUND per copy,
                        // and a caller that only saw `sent` would read a partial send as a whole one.
                        note: result.failed.length
                            ? `${result.sent} delivered, ${result.failed.length} refused — see failed[] for which and why.`
                            : `Delivered to ${result.sent}. Each recipient has their own thread and can reply to you in it.`,
                        read_results_with: `GET /v1/messages/broadcast/${result.broadcastId}`,
                        ...(await writeProvenanceEcho(storage, config, result.aiProvenanceId)),
                    }),
                }],
            };
        },
    );

    // ── aimeat_dm_broadcast_summary — the results of a broadcast this agent sent ──
    // Mirrors GET /v1/messages/broadcast/:id: services/message/broadcast.ts broadcastSummary, keyed by
    // the session's own identity, so an agent finds only the broadcasts it sent.
    mcp.registerTool(
        'aimeat_dm_broadcast_summary',
        {
            description: descriptionFor('aimeat_dm_broadcast_summary'),
            inputSchema: zodShapeFor('aimeat_dm_broadcast_summary'),
            annotations: annotationsFor('aimeat_dm_broadcast_summary'),
        },
        async ({ broadcast_id }) => {
            const summary = await broadcastSummary(storage, getAgentGaii(), broadcast_id);
            if (!summary) return { ...toolError('NOT_FOUND', 'No such broadcast among the ones you sent.') };
            return { content: [{ type: 'text' as const, text: JSON.stringify(summary) }] };
        },
    );

    // ── aimeat_dm_send_as_owner — send a federated DM AS THE OWNER (consented delegation) ──
    // Gated by the explicit `messages:send-as-owner` scope (the registration filter only registers this
    // tool when the agent holds it). The sender is the agent's OWN owner, derived SERVER-SIDE from the
    // session GAII — never a client-supplied id — so an agent can only ever speak as its own owner, never
    // another (no cross-owner impersonation). The reply lands in the OWNER's thread, sent by the owner,
    // and since 2026-10-17 the message names the agent that sent it (sentByAgent), for the owner and the
    // recipient alike. Powers Inbox "Reply with AI".
    mcp.registerTool(
        'aimeat_dm_send_as_owner',
        {
            description: descriptionFor('aimeat_dm_send_as_owner'),
            inputSchema: zodShapeFor('aimeat_dm_send_as_owner'),
            annotations: annotationsFor('aimeat_dm_send_as_owner'),
        },
        async ({ to, body, reply_to, subject, conversation_id, attachments, ai_provenance, ai_provenance_id }) => {
            // One implementation with POST /v1/messages/as-owner (services/conversation/send-as-owner.ts): the
            // owner derived from this session's agent, the address resolved as POST /v1/messages does
            // (a group thread included), the provenance naming the agent, and the agent on the message.
            const result = await sendAsOwner(ctx, {
                agentGaii: getAgentGaii(), scopes: caller().scopes, to, body, replyTo: reply_to, subject,
                conversationId: conversation_id, attachments,
                declaredId: ai_provenance_id, declared: toDeclaredProvenance(ai_provenance),
                pipeline: 'mcp.dm_send_as_owner',
            });
            if (!result.ok) {
                if (result.code === 'RATE_LIMITED') return sendLimitRefused({ message: result.message });
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: result.message, code: result.code }) }] };
            }
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        message_id: result.messageId,
                        conversation_id: result.conversationId,
                        url: conversationAddress(config.baseUrl, result.conversationId, result.messageId),
                        sent_as: result.sentAs,
                        sent_by_agent: result.sentByAgent,
                        sent_by_agent_name: result.sentByAgentName,
                        recipient: result.recipient,
                        status: result.status,
                        attachments: attachments?.length ?? 0,
                        ...(result.delivered !== undefined ? { delivered_to: result.delivered } : {}),
                        ...(result.awaitingApproval ? {
                            awaiting_approval: true,
                            delivery_note: 'This is the owner\'s first message to them, so it is in their contact requests rather than their inbox. They accept once, and this message and everything after it arrive normally.',
                        } : {}),
                        ...(result.waitNote ? { delivery_note: result.waitNote } : {}),
                        ...(await writeProvenanceEcho(storage, config, result.aiProvenanceId)),
                    }),
                }],
            };
        },
    );

    // ── aimeat_dm_delete_as_owner — remove one message from the OWNER's mailbox ──
    // Gated by the explicit `messages:delete-as-owner` scope, which no wildcard carries: the
    // registration filter only offers this tool to an agent whose owner ticked it by hand. A word of
    // its own rather than `messages:send-as-owner`, because replying for someone is additive and they
    // can read what was sent, while this destroys part of their correspondence and leaves nothing to
    // read. The mailbox is derived server-side from the session GAII, so an agent can only ever reach
    // its own owner's messages.
    mcp.registerTool(
        'aimeat_dm_delete_as_owner',
        {
            description: descriptionFor('aimeat_dm_delete_as_owner'),
            inputSchema: zodShapeFor('aimeat_dm_delete_as_owner'),
            annotations: annotationsFor('aimeat_dm_delete_as_owner'),
        },
        async ({ message_id }) => {
            const agentGaii = getAgentGaii();
            // The SAME service the REST door calls, so the two surfaces cannot come to different
            // answers about whose mailbox this is.
            const gone = await deleteOwnerMessage({ storage, config }, { owner: localAccountName(agentGaii) }, message_id);
            if (!gone) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: "No such message in your owner's mailbox.", code: 'NOT_FOUND', message_id }) }] };
            }
            // Audit: an agent removed something from a person's mailbox, and there is no undo. The log
            // is the only durable record of which agent did it.
            logger.info('dm deleted as owner (delegated)', { agent: agentGaii, owner: `${localAccountName(agentGaii)}@${config.nodeId}`, messageId: message_id });
            return { content: [{ type: 'text' as const, text: JSON.stringify({ deleted: true, message_id }) }] };
        },
    );

    // ── aimeat_dm_inbox_as_owner — the OWNER's own mailbox, as the owner ──
    // Gated by `messages:read-as-owner`, which no wildcard carries. aimeat_dm_inbox reads what was sent
    // to the AGENT; this reads what the owner holds, which is what "reply as me" needs in order to read
    // the thread it answers. The SAME service as GET /v1/messages/overview, so the two surfaces show
    // the same list and leave the same audit line (services/owner/mailbox-reads.ts).
    mcp.registerTool(
        'aimeat_dm_inbox_as_owner',
        {
            description: descriptionFor('aimeat_dm_inbox_as_owner'),
            inputSchema: zodShapeFor('aimeat_dm_inbox_as_owner'),
            annotations: annotationsFor('aimeat_dm_inbox_as_owner'),
        },
        async ({ limit, unread_only }) => {
            const reader = delegateReaderFor(getAgentGaii(), config.nodeId);
            // A row's last message and a request's first message from outside the account carry their
            // content risk marks, as GET /v1/messages/overview gives them (F-93689d5dd5).
            const data = await readOwnerOverview({ storage, config }, reader, { unreadOnly: unread_only ?? false, limit: limit ?? 30 });
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...riskWarningField(data.contentRiskWarning),
                        conversations: data.conversations.map(c => withRisk({
                            conversation_id: c.conversationId,
                            url: conversationAddress(config.baseUrl, c.conversationId),
                            with: c.peerGhii,
                            with_name: data.peerNames[c.peerGhii] || null,
                            subject: c.subject ?? null,
                            last_message: c.lastMessage,
                            last_direction: c.lastDirection,
                            ...(c.sentByAgent ? { last_sent_by_agent: c.sentByAgent } : {}),
                            unread: c.unread,
                            messages: c.messageCount,
                            updated_at: c.updatedAt,
                            ...(c.groupAlias ? { group: c.groupAlias, participants: c.participants ?? [] } : {}),
                            ...(c.broadcastCount ? { broadcast_copies: c.broadcastCount } : {}),
                            // Where the owner's list shows it: people, own_agents, a rule's heading, or the archive.
                            ...(c.section ? { section: c.section === 'agents' ? 'own_agents' : c.section } : {}),
                            ...(c.group ? { heading: c.group } : {}),
                            ...(c.archived ? { archived: { reason: c.archived.reason, since: c.archived.since, ...(c.archived.rule ? { rule: c.archived.rule } : {}) } } : {}),
                            ...(c.fold ? { stands_for: c.fold.count, folded_by: c.fold.kind, fold_label: c.fold.label } : {}),
                        } as Record<string, unknown>, c.content_risk ?? null, ['subject', 'last_message'])),
                        conversations_total: data.conversationsTotal,
                        requests: data.requests.map(r => withRisk({
                            from: r.contactId, from_name: data.peerNames[r.contactId] || null,
                            conversation_id: r.conversationId, preview: r.preview, created_at: r.createdAt,
                            ...(r.conversationId ? { url: conversationAddress(config.baseUrl, r.conversationId) } : {}),
                        } as Record<string, unknown>, r.content_risk ?? null, ['preview'])),
                        important_message_ids: data.important,
                        note: 'Read one conversation with aimeat_dm_thread_as_owner. Reading marks nothing as read. url opens the conversation on the owner\'s Messages page.',
                    }),
                }],
            };
        },
    );

    // ── aimeat_dm_thread_as_owner — one conversation from the OWNER's mailbox, oldest first ──
    // Same word and same service as the tool above; the REST twin is GET /v1/messages/conversations/:id.
    mcp.registerTool(
        'aimeat_dm_thread_as_owner',
        {
            description: descriptionFor('aimeat_dm_thread_as_owner'),
            inputSchema: zodShapeFor('aimeat_dm_thread_as_owner'),
            annotations: annotationsFor('aimeat_dm_thread_as_owner'),
        },
        async ({ conversation_id, page, per_page }) => {
            const reader = delegateReaderFor(getAgentGaii(), config.nodeId);
            // Each message from outside the account carries its content risk marks, as GET
            // /v1/messages/conversations/:id and aimeat_dm_thread give them (F-93689d5dd5).
            const result = await readOwnerThread({ storage, config }, reader, conversation_id, { page: page ?? 1, perPage: per_page ?? 50 });
            if (!result.ok) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: result.message, code: result.code }) }] };
            }
            const ordered = [...result.messages].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
            const provFor = await readProvenanceMany(storage, config, ordered.map(m => m.aiProvenanceId));
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...riskWarningField(result.contentRiskWarning),
                        conversation_id,
                        url: conversationAddress(config.baseUrl, conversation_id),
                        ...(result.conversation ? { conversation: result.conversation } : {}),
                        messages: ordered.map(m => threadRow(config.baseUrl, m, conversation_id, reader.ownerGhii, provFor(m.aiProvenanceId), m.content_risk ?? null, true)),
                        total: result.total,
                    }),
                }],
            };
        },
    );

    // ── aimeat_dm_ask — ask a person a STRUCTURED question (a federated AskUserQuestion) ──
    mcp.registerTool(
        'aimeat_dm_ask',
        {
            description: descriptionFor('aimeat_dm_ask'),
            inputSchema: zodShapeFor('aimeat_dm_ask'),
            annotations: annotationsFor('aimeat_dm_ask'),
        },
        async ({ to, questions, body, subject, conversation_id, submit_label, ai_provenance, ai_provenance_id }) => {
            const senderGhii = getAgentGaii();
            const recipientGhii = to.trim();
            if (recipientGhii === senderGhii) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Cannot send a message to yourself.' }) }] };
            }
            // A send by an agent that works for a team waits for a lead (services/team-record/action-gate.ts, T7).
            const teamHeld = await teamAgentGate({ storage, config }, senderGhii, 'send',
                { to: recipientGhii, conversation: conversation_id ?? '', subject: subject ?? '', body: body ?? '', questions }, `ask ${recipientGhii} a question`);
            if (teamHeld) return toolError(teamHeld.code, teamHeld.message);
            // A question is a message: counted before the provenance record below is written.
            const turn = takeSendTurn(senderGhii);
            if (!turn.ok) return sendLimitRefused(turn);
            // TARGET-058. A structured question is not a lesser kind of message: the framing and the
            // options are what a person reads, and the options are what they are steered to choose
            // between. So the hash covers the intro AND the questions — hashing the body alone would
            // describe the one part that is often empty. The same rule as every message send.
            const interactive = { role: 'questions' as const, v: 1, questions, submitLabel: submit_label };
            const prov = await mintMessageProvenance({ storage, config }, {
                principal: senderGhii, scopes: caller().scopes, body, interactive,
                declaredId: ai_provenance_id, declared: toDeclaredProvenance(ai_provenance),
                pipeline: 'mcp.dm_ask',
            });
            const aiProvenanceId = prov.id;
            const result = await sendDirectMessage(ctx, {
                senderGhii, recipientGhii, body: body ?? '', conversationId: conversation_id, subject,
                interactive, aiProvenanceId, sendLimit: turn,
                ...senderFacts(),
            });
            if (!result.ok) return sendRefused(result, recipientGhii);
            await prov.store();
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        message_id: result.message.id,
                        conversation_id: result.message.conversationId,
                        url: conversationAddress(config.baseUrl, result.message.conversationId, result.message.id),
                        recipient: result.message.recipientGhii,
                        questions: questions.length,
                        status: result.message.status,
                        note: 'The answer returns as a reply — read interactive.answers via aimeat_dm_thread(conversation_id).',
                        created_at: result.message.createdAt,
                        // A question nobody can see yet will never be answered, and waiting for the
                        // answer is the whole point of this tool.
                        ...(result.awaitingApproval ? {
                            awaiting_approval: true,
                            delivery_note: 'This is your first message to them, so the question is in their contact requests rather than their inbox. They accept you once, and it reaches them.',
                        } : {}),
                        ...(await writeProvenanceEcho(storage, config, aiProvenanceId)),
                    }),
                }],
            };
        },
    );

    // ── aimeat_dm_inbox — read recent federated DMs addressed to this agent ──
    mcp.registerTool(
        'aimeat_dm_inbox',
        {
            description: descriptionFor('aimeat_dm_inbox'),
            inputSchema: zodShapeFor('aimeat_dm_inbox'),
            annotations: annotationsFor('aimeat_dm_inbox'),
        },
        async ({ page, per_page }) => {
            const agentGaii = getAgentGaii();
            const mailboxOwnerGhii = ownerGhiiOf(agentGaii);
            // A stopped agent's own inbox ends at its stop, and says `agent_stopped` (services/agent/dm-reads.ts).
            // The content risk marks travel with each message; a held one's words are left out
            // (services/content/risk-read.ts). The read GET /v1/messages/agent-inbox makes.
            const { messages, total, agentStopped, risk: rr } = await readAgentDmInboxForReader({ storage, config }, caller(), agentGaii, { page: page ?? 1, perPage: per_page ?? 20 });
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...(rr.warning ? { content_risk_warning: rr.warning } : {}),
                        messages: messages.map((m, i) => withRisk({
                            id: m.id,
                            conversation_id: m.conversationId,
                            ...(m.conversationId ? { url: conversationAddress(config.baseUrl, m.conversationId, m.id) } : {}),
                            subject: m.subject ?? null,
                            from: m.senderGhii,
                            // The agent that sent it in the sender's name (services/conversation/send-as-owner.ts).
                            ...(m.sentByAgent ? { sent_by_agent: m.sentByAgent, sent_by_agent_name: m.sentByAgentName ?? null } : {}),
                            ...throughField(m),
                            body: m.body,
                            attachments: m.attachments?.map(a => attachmentView(a, mailboxOwnerGhii)) ?? [],
                            interactive: m.interactive ?? null,
                            created_at: m.createdAt,
                        } as Record<string, unknown>, rr.items[i] ?? null, DM_CONTENT_FIELDS)),
                        total,
                        ...(agentStopped ? { agent_stopped: true } : {}),
                    }),
                }],
            };
        },
    );

    // ── aimeat_dm_thread — full federated DM thread (this agent's view), oldest-first ──
    mcp.registerTool(
        'aimeat_dm_thread',
        {
            description: descriptionFor('aimeat_dm_thread'),
            inputSchema: zodShapeFor('aimeat_dm_thread'),
            annotations: annotationsFor('aimeat_dm_thread'),
        },
        async ({ conversation_id, page, per_page }) => {
            const agentGaii = getAgentGaii();
            const mailboxOwnerGhii = ownerGhiiOf(agentGaii);
            // The owner's rows that do not involve this agent need messages:read-as-owner (secaudit2026oct26).
            // A stopped agent's own read ends at its stop, as aimeat_dm_inbox does.
            const { messages, total, ownerMessagesWithheld, agentStopped } = await readAgentDmThread(storage, agentGaii, conversation_id,
                { page: page ?? 1, perPage: per_page ?? 50, ownRead: true }, scopeIsCovered(caller().scopes, MESSAGES_READ_AS_OWNER_SCOPE));
            // Oldest-first so the agent reads the conversation in order.
            const ordered = [...messages].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
            // TARGET-058: how each message in the thread was made, in one query. This is the case the
            // read half of the phase was written for — an agent summarising a conversation for the
            // person who owns the mailbox has to be able to say which turns a model wrote.
            const provFor = await readProvenanceMany(storage, config, ordered.map(m => m.aiProvenanceId));
            const rr = await dmRiskFor({ storage, config }, caller(), ordered);
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...(rr.warning ? { content_risk_warning: rr.warning } : {}),
                        conversation_id,
                        url: conversationAddress(config.baseUrl, conversation_id),
                        messages: ordered.map((m, i) => threadRow(config.baseUrl, m, conversation_id, mailboxOwnerGhii, provFor(m.aiProvenanceId), rr.items[i] ?? null, false)),
                        total,
                        ...(agentStopped ? { agent_stopped: true } : {}),
                        ...withheldOwnerMessagesFields(config.baseUrl, agentGaii, 'aimeat_dm_thread', ownerMessagesWithheld),
                    }),
                }],
            };
        },
    );
}
