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
import { emitChange, emitDelivery } from '../event-bus.js';
import { emitResourceUpdated } from '../resource-events.js';
import { notify } from '../notify.js';
import { parseGaiiLoose, isSameOwner, localAccountName } from '../../utils/gaii.js';
import { acceptedSameAccount, blockedSenderAccount } from '../contact/same-account.js';
import { messagePreview, conversationIdFor, deliveryTargetFor } from '../../utils/messaging.js';
import { isAliasAddress, receiveRemoteSupportMessage } from './alias.js';
import { listOperatorGhiis } from '../operators.js';
import { duplicateMessageAttachments } from '../attachment-duplication.js';
import { boundInboundConversationId } from './thread-binding.js';
import { normalizeInboundAttachments } from './inbound-attachments.js';
import { movedAddress } from '../identity/move-store.js';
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
    createdAt?: string;
}

/** The answer to give the sending node: the HTTP status and the envelope. */
export interface IntakeAnswer { status: number; body: unknown }

/**
 * Run one inbound message from node `sourceNode` through the intake and answer what to tell it.
 * `sourceNode` is the node whose signature the caller verified, never a field of the message.
 */
export async function receiveFederatedMessage(
    deps: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> },
    input: { sourceNode: string; message: FederatedWireMessage; peer: Pick<PeerInfo, 'nodeId' | 'status' | 'supportUpstream'> | null },
): Promise<IntakeAnswer> {
    const { config, storage, peers } = deps;
    const { sourceNode, message, peer } = input;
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
        emitChange('messages');
        // Wake any agent among the operators, the same signal a 1:1 DM sends.
        for (const participant of received.participants) {
            if (participant === deliveryTargetFor(participant)) continue;
            emitDelivery({
                target: participant, kind: 'dm.inbound', id: message.id,
                payload: {
                    id: message.id, conversationId: received.conversationId,
                    subject: message.subject ?? null, senderGhii: message.senderGhii,
                    preview: messagePreview(message.body ?? ''),
                    attachments: message.attachments?.length ?? 0,
                    createdAt: message.createdAt ?? new Date().toISOString(), interactive: null,
                },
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
    // node is told the new address, and while `forward` holds it delivers there (message/delivery.ts).
    const moved = await movedAddress(storage, recipientGhii);
    if (moved) {
        return { status: 410, body: error(config.nodeId, 'RECIPIENT_MOVED', `${recipientGhii} moved to ${moved.to}.`, undefined, { moved_to: moved.to, forward: moved.forward }) };
    }
    const ownerRec = await storage.getOwner(localAccountName(deliveryGhii));
    if (!ownerRec) {
        return { status: 404, body: error(config.nodeId, 'RECIPIENT_NOT_FOUND', `No such recipient: ${deliveryGhii}`) };
    }

    // First-contact gate is the OWNER's (they decide who may reach them and their agents).
    // A block on the sender's person holds back their agents and apps too; the sender is on the
    // signing node (SENDER_NOT_OF_PEER above), so its owner GHII names a person of that node.
    const contact = await storage.getContact(deliveryGhii, message.senderGhii);
    if (contact?.state === 'blocked' || await blockedSenderAccount(storage, deliveryGhii, String(message.senderGhii))) {
        return { status: 403, body: error(config.nodeId, 'BLOCKED', 'Recipient is not accepting messages from this sender') };
    }
    let state = contact?.state;
    if (!state) {
        // A first contact from a stranger is held. Three things are not that.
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

        // (4) The recipient accepted another identity of the sender's account (an agent of the
        // sender, or the sender themself), and the sender is on the node that signed this
        // (services/contact/same-account.ts; checked above: SENDER_NOT_OF_PEER).
        const sameAccount = await acceptedSameAccount(storage, deliveryGhii, String(message.senderGhii));
        const autoAccept = isSameOwner(message.senderGhii, deliveryGhii) || knownThread || fromOurSupport || sameAccount;
        state = autoAccept ? 'accepted' : 'pending';
        await storage.setContactState(deliveryGhii, message.senderGhii, state, message.id);
    }
    const isRequest = state === 'pending';

    // Idempotent: a retried delivery must not create a duplicate inbox copy.
    const existingCopy = await storage.getDirectMessage(message.id, deliveryGhii);
    if (!existingCopy) {
        const now = new Date().toISOString();
        await storage.createDirectMessage({
            id: message.id,
            ownerGhii: deliveryGhii,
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
            // the pair's own thread (services/message/thread-binding.ts, secaudit2026oct26).
            conversationId: message.conversationId
                ? await boundInboundConversationId(storage, {
                    requested: message.conversationId, senderGhii: message.senderGhii, recipientGhii, recipientMailbox: deliveryGhii,
                    // The node that answers this node's support: its reply lands in the person's ticket.
                    ...(peer?.supportUpstream === true && peer.status === 'active' ? { supportNode: peer.nodeId } : {}),
                })
                : conversationIdFor(message.senderGhii, recipientGhii),
            subject: message.subject ?? undefined,
            senderGhii: message.senderGhii,
            recipientGhii,
            body: message.body ?? '',
            attachments: normalizeInboundAttachments(message.attachments, message.senderGhii, sourceNode),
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
        });
        // A message from another node is content from outside: its risk marks are written beside it.
        contentRiskAfterWrite({ storage, config }, { kind: 'dm', owner: deliveryGhii, id: message.id },
            { point: 'intake', text: contentRiskMessageText(message.subject, message.body) });
        // Accepted contact → pull the attachment bytes into the recipient's storage now; a
        // pending request leaves them as reference until accepted (DECISION #3).
        if (!isRequest && message.attachments?.length) {
            const recCopy = await storage.getDirectMessage(message.id, deliveryGhii);
            if (recCopy) {
                const dup = await duplicateMessageAttachments({ config, storage, peers }, deliveryGhii, recCopy);
                if (dup.changed) await storage.updateMessageAttachments(message.id, deliveryGhii, dup.attachments);
            }
        }

        await notify(storage, deliveryGhii, {
            type: isRequest ? 'direct_message_request' : 'direct_message',
            title: isRequest ? `${message.senderGhii} wants to message you` : `New message from ${message.senderGhii}`,
            body: messagePreview(message.body ?? ''),
            i18n: { key: isRequest ? 'direct_message_request' : 'direct_message', vars: { who: message.senderGhii, preview: messagePreview(message.body ?? '') } },
            // Request → 'req:<conversationId>': lands on the requests list while pending, opens the
            // thread once accepted (see inbox-tab consumeDeepLink). Delivered DM → its conversation.
            link: isRequest ? `/v1/profile#inbox/req:${message.conversationId}` : `/v1/profile#inbox/${message.conversationId}`,
            // Same inline reply as the local path — a delivered cross-node DM replies straight from the bell.
            actions: isRequest ? undefined : [
                { id: 'reply', label: 'Reply', kind: 'reply', to: message.senderGhii, conversationId: message.conversationId, subject: message.subject || undefined, replyTo: message.id },
            ],
        });
        emitChange('messages');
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
            emitDelivery({
                target: recipientGhii, kind: 'dm.inbound', id: message.id,
                // camelCase + GHII, matching the record / GET /v1/messages/agent-inbox shape.
                payload: {
                    id: message.id, conversationId: message.conversationId,
                    subject: message.subject ?? null, senderGhii: message.senderGhii,
                    preview: messagePreview(message.body ?? ''),
                    attachments: message.attachments?.length ?? 0, createdAt: message.createdAt ?? now,
                    interactive: message.interactive?.role ?? null,
                },
            });
            try { emitResourceUpdated(recipientGhii, 'aimeat://dm/inbox'); } catch (err) { logger.warn('federated intake: no live MCP session', { error: String(err) }); }
        }
    }

    return { status: 200, body: success(config.nodeId, { delivered: true, state }) };
}
