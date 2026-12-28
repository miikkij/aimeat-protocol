/**
 * @file src/services/message/federated-intake.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a direct message from another node goes through before it lands in a mailbox
 *   here, whichever way it came: straight from a peer (POST /v1/federation/message) or relayed by a
 *   network's hub (POST /v1/federation/relayed, federation phase 5.1). The caller has verified which
 *   node sent it (`sourceNode`) and counted it; this checks that the sender is of that node, the
 *   support alias, the recipient (here, moved, known), the block and the first-contact gate, and then
 *   stores the copy once, with its risk marks, its attachments and its notices.
 *
 *   Moved here unchanged from routes/federation-sync/messaging.ts (2026-12-15), so the two doors run
 *   one intake and cannot drift. `peer` is the direct peer when there is one: its support link opens a
 *   first contact from the node that answers this node's support, and a relayed message has none.
 * @structure receiveFederatedMessage() · FederatedWireMessage · IntakeAnswer
 * @version-history
 *   2026-12-28 — A first message whose store failed here arrives when the other node repeats it, and leaves its
 *     place free when it does not (account-limits.ts withFirstMessage; security review portion 85, D-4).
 *   2026-12-27 — With messages.one_until_accepted on, one message of an account of another node waits with a
 *     person who has not accepted it, and the next one is refused with 409 AWAITING_ACCEPTANCE, as a blocked
 *     one is (account-limits.ts; consumer accounts phase 5).
 *   2026-12-25 — A copied file is noted on the message as it is then (storeAttachmentOutcome).
 *   2026-12-24 — Nothing is stored for a recipient erased meanwhile, and the sending node is told there is no
 *     such recipient (security review, item 51.4a).
 *   2026-12-23 — A reply of the support server lands in the ticket also while this node still lists that
 *     server as down (security review portion 46).
 *   2026-12-23 — A malformed interactive payload, broadcast id, reply id or time from another node is left
 *     out instead of stored as sent (inbound-fields.ts; security review portion 48).
 *   2026-12-23 — `copyOf` on a member account's copy (member-account/forward-home.ts; security review portion 46).
 *   2026-12-22 — A block made while the first contact is settled answers BLOCKED (security review
 *     portion 37, F-244f9e874c).
 *   2026-12-22 — The notice, its reply button and the agent's wake name the conversation the row is stored in,
 *     and the notice has the words of the local path (C3); the first-contact reasons are contact/acceptance.ts,
 *     so a waiting request moves on when one holds (C4); the live event names the mailbox (F-38226a335a).
 *     Security review portion 32.
 *   2026-12-16 — The two dm.inbound wakes are built by ./dm-inbound.ts, the one builder of that delivery
 *     (security review portion 21, remark 3). Same payloads.
 *   v1.1.0 — 2026-12-15 — A message to a member account here sends the person's home a copy, and a home takes a
 *     copy from the node of the person's member account whose sender is on a third node
 *     (member-account/forward-home.ts; federation phase 5.3, V5).
 *   v1.0.0 — 2026-12-15 — Moved from routes/federation-sync/messaging.ts unchanged, the response
 *     written by the caller (federation phase 5.1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, DirectMessageAttachment } from '../../storage/interface.js';
import type { InteractivePayload } from '../../storage/types/direct-messages.js';
import type { PeerInfo } from '../federation.js';
import { success, error } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';
import { emitMailboxChange } from '../message-record/mailbox-change.js';
import { emitDmInbound } from '../message-record/dm-inbound.js';
import { emitResourceUpdated } from '../resource-events.js';
import { notify } from '../notify.js';
import { parseGaiiLoose, isSameOwner, localAccountName } from '../../utils/gaii.js';
import { blockedSenderAccount } from '../contact-record/same-account.js';
import { settleFirstContact } from '../contact/acceptance.js';
import { awaitingAcceptanceWords, withFirstMessage, type FirstMessagePlace } from './account-limits.js';
import { AWAITING_ACCEPTANCE } from '../message-record/awaiting-acceptance.js';
import { whileAccountStands } from '../account/late-write.js';
import { accountMark } from '../account/mark.js';
import { messagePreviewWithAttachments, conversationIdFor, deliveryTargetFor } from '../../utils/messaging.js';
import { isAliasAddress, receiveRemoteSupportMessage } from './alias.js';
import { listOperatorGhiis } from '../operators.js';
import { duplicateMessageAttachments, storeAttachmentOutcome } from '../message-attachments/duplication.js';
import { boundInboundConversationId } from './internal/thread-binding.js';
import { normalizeInboundAttachments } from './internal/inbound-attachments.js';
import { readInboundFields } from './inbound-fields.js';
import { LIVENESS_RECOVERABLE } from '../peer/registry.js';
import { movedAddress } from '../identity-record/move-store.js';
import { contentRiskAfterWrite, contentRiskMessageText } from '../content/risk-intake.js';
import { forwardToHome, homeOfMemberAccount, memberAccountCopyAccepted } from '../federation/member-account/forward-home.js';

/** The message as another node sends it (openapi DirectMessageWire); an optional field may come as null. */
export interface FederatedWireMessage {
    id: string;
    senderGhii: string;
    recipientGhii: string;
    deliveryGhii?: string | null;
    conversationId?: string;
    subject?: string | null;
    body?: string;
    attachments?: DirectMessageAttachment[] | null;
    interactive?: InteractivePayload | null;
    broadcastId?: string | null;
    respondable?: boolean | null;
    replyToId?: string | null;
    sentByAgent?: string | null;
    sentByAgentName?: string | null;
    /** A copy of a message to a member account, sent to the person's home (federation phase 5.3, V5). */
    memberAccount?: string | null;
    /** The id of the message such a copy was made from; a server of an older version does not send it. */
    copyOf?: string | null;
    createdAt?: string;
}

/** The answer to give the sending node: the HTTP status and the envelope. */
export interface IntakeAnswer { status: number; body: unknown }

/**
 * Run one inbound message from node `sourceNode` through the intake and answer what to tell it.
 * `sourceNode` is the node whose signature the caller verified, never a field of the message.
 */
export function receiveFederatedMessage(deps: IntakeDeps, input: IntakeInput): Promise<IntakeAnswer> {
    return withFirstMessage(deps, first => intake(deps, input, first));
}

interface IntakeDeps { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> }
interface IntakeInput { sourceNode: string; message: FederatedWireMessage; peer: Pick<PeerInfo, 'nodeId' | 'status' | 'supportUpstream'> | null }

/** The intake itself; `first` takes the place of a first message and stores it there (account-limits.ts). */
async function intake(deps: IntakeDeps, input: IntakeInput, first: FirstMessagePlace): Promise<IntakeAnswer> {
    const { config, storage, peers } = deps;
    const { sourceNode, peer } = input;
    // The optional fields in the shape a message written here has (inbound-fields.ts).
    const message: FederatedWireMessage = { ...input.message, ...readInboundFields(input.message, { sourceNode, id: String(input.message.id) }) };
    // The signature proves which node sent this, not who wrote it: `senderGhii` is the sending
    // node's word. A node speaks for its own people only, so a sender on another node is refused.
    // Until 2026-10-01 a peer could deliver a message that read as from bob@<any node>, and the
    // recipient's contact check took it as bob (incident federated-dm-a-linked-peer-can-name-any-
    // sender-also-a-user-o-muptii84).
    // A peer under this node's own id has no people of its own (secaudit2026oct26).
    // One exception: a copy of a message to this person's member account on the signing node, which
    // the person's home trusts that node for (federation phase 5.3, V5; member-account/forward-home.ts).
    const memberCopy = sourceNode !== config.nodeId && parseGaiiLoose(String(message.senderGhii)).node !== sourceNode
        && await memberAccountCopyAccepted(storage, config.nodeId, sourceNode, message);
    if (sourceNode === config.nodeId || (parseGaiiLoose(String(message.senderGhii)).node !== sourceNode && !memberCopy)) {
        return { status: 403, body: error(config.nodeId, 'SENDER_NOT_OF_PEER',
            `The sender ${String(message.senderGhii)} is not on ${String(sourceNode)}, the node that signed this message.`) };
    }

    // The agent that sent this in the sender's name. Kept only when it is an agent OF the sender, on
    // the node that signed this: the peer speaks for its own people's agents and nobody else's. A
    // value that fails is dropped, not refused: the message itself is valid, only the label is not.
    const sentByRaw = typeof message.sentByAgent === 'string' ? message.sentByAgent : '';
    const sentByParsed = parseGaiiLoose(sentByRaw);
    const sentBy = sentByParsed.agent && !sentByRaw.startsWith('eco:')
        && isSameOwner(sentByRaw, String(message.senderGhii)) && sentByParsed.node === sourceNode
        ? {
            sentByAgent: sentByRaw,
            sentByAgentName: typeof message.sentByAgentName === 'string' ? message.sentByAgentName.slice(0, 120) : undefined,
        }
        : {};

    // The ACTUAL recipient (may be an agent/eco GAII) vs the mailbox owner it's delivered to.
    // `deliveryGhii` is where the copy lands (the owner of an agent/eco recipient); the human owns +
    // gates the mailbox, while the agent can still read messages addressed to it. Older senders omit
    // `deliveryGhii`, so fall back to the recipient itself (prior behaviour).
    const recipientGhii: string = message.recipientGhii;
    const deliveryGhii: string = message.deliveryGhii ?? recipientGhii;

    // Addressed to this node's SUPPORT, not to a person on it. Resolved here, before the owner
    // lookup below, which would find no owner called `support` and answer 404 RECIPIENT_NOT_FOUND
    // — the sender would be told their provider does not exist.
    //
    // No first-contact gate on this path, matching the local support thread: someone asking for
    // help must not land in a request queue nobody opens. The control over an abusive peer is
    // revoking the link, which is the same control that created it.
    if (isAliasAddress(deliveryGhii, config.nodeId)) {
        const received = await receiveRemoteSupportMessage({ config, storage, peers }, config, {
            sourceNode: sourceNode,
            senderGhii: message.senderGhii,
            // As the route passed them before the move: the support thread checks them itself (alias.ts).
            conversationId: message.conversationId as string,
            subject: message.subject ?? undefined,
            body: message.body ?? '',
            messageId: message.id,
            attachments: normalizeInboundAttachments(message.attachments, message.senderGhii, sourceNode),
            createdAt: message.createdAt as string,
        });
        if (!received.ok) {
            return { status: received.status, body: error(config.nodeId, received.code, received.message) };
        }
        emitMailboxChange(received.participants);
        // Wake any agent among the operators, the same signal a 1:1 DM sends.
        for (const participant of received.participants) {
            if (participant === deliveryTargetFor(participant)) continue;
            emitDmInbound(participant, {
                id: message.id, conversationId: received.conversationId, subject: message.subject, senderGhii: message.senderGhii,
                body: message.body, attachments: message.attachments, createdAt: message.createdAt ?? new Date().toISOString(),
                interactiveRole: null,
            });
            try { emitResourceUpdated(participant, 'aimeat://dm/inbox'); } catch (err) { logger.warn('federated intake: no live MCP session', { error: String(err) }); }
        }
        return { status: 200, body: success(config.nodeId, { delivered: true, state: 'accepted', conversation_id: received.conversationId }) };
    }

    const parsedDelivery = parseGaiiLoose(deliveryGhii);
    if (parsedDelivery.node !== config.nodeId) {
        return { status: 404, body: error(config.nodeId, 'NOT_FOUND', 'Recipient is not hosted on this node') };
    }
    // A person or agent of this node who moved their home away (federation phase 4): the sending
    // node is told the new address, and while `forward` holds it delivers there (message-delivery/delivery.ts).
    const moved = await movedAddress(storage, recipientGhii);
    if (moved) {
        return { status: 410, body: error(config.nodeId, 'RECIPIENT_MOVED', `${recipientGhii} moved to ${moved.to}.`, undefined, { moved_to: moved.to, forward: moved.forward }) };
    }
    // The account the message is delivered to, read before it is looked up: an erasure meanwhile leaves
    // nothing under the name (services/account/late-write.ts).
    const mailboxMark = await accountMark(storage, deliveryGhii);
    const noRecipient = () => ({ status: 404, body: error(config.nodeId, 'RECIPIENT_NOT_FOUND', `No such recipient: ${deliveryGhii}`) });
    const ownerRec = await storage.getOwner(localAccountName(deliveryGhii));
    if (!ownerRec) return noRecipient();

    // First-contact gate is the OWNER's (they decide who may reach them and their agents).
    // A block on the sender's person holds back their agents and apps too; the sender is on the
    // signing node (SENDER_NOT_OF_PEER above), so its owner GHII names a person of that node.
    // With one message until accepted, a block has the answer of a message that waits. The copy of a
    // message to a member account is not asked: the node it came to first asked it there.
    const oneUntilAccepted = config.messagesOneUntilAccepted && !memberCopy;
    const blocked = (): IntakeAnswer => (oneUntilAccepted
        ? { status: 409, body: error(config.nodeId, AWAITING_ACCEPTANCE, awaitingAcceptanceWords(recipientGhii)) }
        : { status: 403, body: error(config.nodeId, 'BLOCKED', 'Recipient is not accepting messages from this sender') });
    if (await blockedSenderAccount(storage, deliveryGhii, String(message.senderGhii))) return blocked();
    const answersThisSide = async (): Promise<boolean> => {
        // A first contact from a stranger is held. Three things are not that: a reason every message
        // is asked for (1, contact/acceptance.ts: the recipient accepted an agent of the sender's
        // account), and the two below, which only this intake knows.
        //
        // (2) is the general one and it fixes a class rather than a case: an answer arrives from a
        // DIFFERENT identity than the one that was written to, and the gate reads it as a cold
        // approach. Support is where it bites hardest — you write to `support@{node}` and a named
        // person answers — but any thread whose other side has more than one identity has it.
        //
        // The test is NOT "does a message with this conversation id exist" — that id is derived
        // deterministically from two public identities (conversationIdFor), so a stranger on any
        // node can compute the id of an existing thread and paste it in to skip the queue (audit
        // AI-triage 2026-08-23, invariant 13). The test is: did THIS side already write to the
        // node this reply is coming from, in this very thread? An answer is a reply to something
        // we sent, so a message we sent, addressed to the replying node, must be on record.
        //
        // The replying node is `sourceNode` — the value the signature was verified over
        // (by the caller), NOT parseGaiiLoose(message.senderGhii).node, which is an
        // unverified body field. A linked peer could otherwise set senderGhii to claim it sits on
        // the node we wrote to and auto-accept itself (a second finding on this same fix, AI-triage
        // 2026-08-23, invariant 13). sourceNode cannot be forged: the peer signed it with the key
        // gatePeer pinned.
        const senderNode = sourceNode;
        const knownThread = message.conversationId
            ? (await Promise.all([...new Set([deliveryGhii, recipientGhii])].map(mailbox =>
                storage.listConversation(mailbox, message.conversationId!))))
                .flatMap(r => r.messages)
                .some(m => isSameOwner(m.senderGhii, deliveryGhii)
                    && parseGaiiLoose(m.recipientGhii).node === senderNode)
            : false;
        //
        // (3) covers the genuinely cold case: the people who answer support for this node writing
        // to the operator who pointed support at them. Deliberately narrow — an operator only, not
        // every human on the node, because on a fifty-person managed instance the link was agreed
        // by the operator alone and is not a licence to approach their colleagues.
        const fromOurSupport = peer?.supportUpstream === true
            && (await listOperatorGhiis(storage, config)).includes(deliveryGhii);
        return knownThread || fromOurSupport;
    };
    const marks = { mailbox: mailboxMark, sender: await accountMark(storage, String(message.senderGhii)) };
    // Refused before anything is stored. A message that arrived already is answered as before when the
    // sending node repeats it, so its copy is looked up first.
    if (oneUntilAccepted && !await storage.getDirectMessage(message.id, deliveryGhii)) {
        const place = await first.claim({
            senderGhii: String(message.senderGhii), recipientGhii, mailboxGhii: deliveryGhii, messageId: message.id, marks, alsoAccepted: answersThisSide,
        });
        if (place === 'refused') return blocked();
        if (place === 'gone') return noRecipient();
    }
    const state = await settleFirstContact({ storage, config }, {
        mailboxGhii: deliveryGhii, senderGhii: String(message.senderGhii), messageId: message.id, callerAccepts: answersThisSide, marks,
    });
    if (state === null) return noRecipient();
    // Blocked since the check above: the same answer as there.
    if (state === 'blocked') return blocked();
    const isRequest = state === 'pending';

    // Idempotent: a retried delivery must not create a duplicate inbox copy.
    const existingCopy = await storage.getDirectMessage(message.id, deliveryGhii);
    if (!existingCopy) {
        const now = new Date().toISOString();
        // The conversation this message is in here. The row, the notice's link, its reply button and the
        // agent's wake all name it, so reading the thread takes the notice away.
        const conversationId = message.conversationId
            // DERIVED WHEN THE PEER OMITS IT. `conversationId` is NOT NULL in storage but is not
            // in this route's required list, so a message that passed every check here — an
            // active peer, a valid signature, an accepted contact — died on the insert with
            // "NOT NULL constraint failed: direct_messages.conversationId" and the peer got a
            // 500. A door that accepts a payload and then cannot store it is telling the far
            // side the wrong thing about whose fault it is. The id is deterministic from the
            // two identities (conversationIdFor), which is exactly what the local send path
            // computes, so deriving it here puts the message in the same thread it would have
            // landed in had the peer sent one. Measured against a second local node 2026-09-02.
            // A named id lands in that thread only when the recipient holds no thread under it or the
            // sender is already in it; a peer naming the id of a thread between other parties gets
            // the pair's own thread (services/message/internal/thread-binding.ts, secaudit2026oct26).
            ? await boundInboundConversationId(storage, {
                requested: message.conversationId, senderGhii: message.senderGhii, recipientGhii, recipientMailbox: deliveryGhii,
                // The node that answers this node's support: its reply lands in the person's ticket.
                // It answers support also while this node still lists it as down (resolveSupportRoute).
                ...(peer?.supportUpstream === true && LIVENESS_RECOVERABLE.has(peer.status) ? { supportNode: peer.nodeId } : {}),
            })
            : conversationIdFor(message.senderGhii, recipientGhii);
        const attachments = normalizeInboundAttachments(message.attachments, message.senderGhii, sourceNode);
        const stored = await first.store(() => storage.createDirectMessage({
            id: message.id,
            ownerGhii: deliveryGhii,
            conversationId,
            subject: message.subject ?? undefined,
            senderGhii: message.senderGhii,
            recipientGhii,
            body: message.body ?? '',
            attachments,
            interactive: message.interactive ?? undefined,
            broadcastId: message.broadcastId ?? undefined,
            respondable: message.respondable ?? undefined,
            status: 'delivered',
            direction: 'inbound',
            replyToId: message.replyToId ?? undefined,
            origin: 'federation',
            originNodeId: sourceNode,
            ...sentBy,
            createdAt: message.createdAt ?? now,
            deliveredAt: now,
        }, whileAccountStands(storage, deliveryGhii, mailboxMark)));
        if (!stored) return noRecipient();
        // A message from another node is content from outside: its risk marks are written beside it.
        contentRiskAfterWrite({ storage, config }, { kind: 'dm', owner: deliveryGhii, id: message.id },
            { point: 'intake', text: contentRiskMessageText(message.subject, message.body) });
        // Accepted contact → pull the attachment bytes into the recipient's storage now; a
        // pending request leaves them as reference until accepted (DECISION #3).
        if (!isRequest && message.attachments?.length) {
            const recCopy = await storage.getDirectMessage(message.id, deliveryGhii);
            if (recCopy) {
                const dup = await duplicateMessageAttachments({ config, storage, peers }, deliveryGhii, recCopy);
                if (dup.changed) await storeAttachmentOutcome(storage, message.id, deliveryGhii, dup.attachments);
            }
        }

        // The words of the local path (send.ts): the agent that sent it in the sender's name, and the
        // files of a message without text.
        const who = sentBy.sentByAgent ? `${message.senderGhii} (${sentBy.sentByAgentName || sentByParsed.agent})` : message.senderGhii;
        const preview = messagePreviewWithAttachments(message.body ?? '', attachments);
        await notify(storage, deliveryGhii, {
            type: isRequest ? 'direct_message_request' : 'direct_message', messageId: message.id,
            title: isRequest ? `${who} wants to message you` : `New message from ${who}`,
            body: preview,
            i18n: { key: isRequest ? 'direct_message_request' : 'direct_message', vars: { who, preview } },
            // Request → 'req:<conversationId>': lands on the requests list while pending, opens the
            // thread once accepted (see inbox-tab consumeDeepLink). Delivered DM → its conversation.
            link: isRequest ? `/v1/profile#inbox/req:${conversationId}` : `/v1/profile#inbox/${conversationId}`,
            // Same inline reply as the local path — a delivered cross-node DM replies straight from the bell.
            actions: isRequest ? undefined : [
                { id: 'reply', label: 'Reply', kind: 'reply', to: message.senderGhii, conversationId, subject: message.subject || undefined, replyTo: message.id },
            ],
        });
        emitMailboxChange([deliveryGhii]);
        // A member account of this server: the person's home gets a copy (federation phase 5.3, V5).
        const home = recipientGhii === deliveryGhii ? await homeOfMemberAccount(storage, deliveryGhii) : null;
        if (home) {
            void forwardToHome({ config, storage, peers }, deliveryGhii, home, {
                id: message.id, senderGhii: message.senderGhii, subject: message.subject ?? undefined, body: message.body ?? '',
                attachments: message.attachments ?? undefined, createdAt: message.createdAt ?? now,
            });
        }

        // Event-based push: if the actual recipient is an agent/eco hosted here, wake it over the
        // connect tunnel (mirrors task_assigned / workspace.record) so it acts on the DM without
        // polling. The owner keeps the mailbox copy above.
        if (recipientGhii !== deliveryGhii) {
            emitDmInbound(recipientGhii, {
                id: message.id, conversationId, subject: message.subject, senderGhii: message.senderGhii,
                body: message.body, attachments: message.attachments, createdAt: message.createdAt ?? now,
                interactiveRole: message.interactive?.role ?? null,
            });
            try { emitResourceUpdated(recipientGhii, 'aimeat://dm/inbox'); } catch (err) { logger.warn('federated intake: no live MCP session', { error: String(err) }); }
        }
    }

    return { status: 200, body: success(config.nodeId, { delivered: true, state }) };
}
