/**
 * @file src/routes/federation-sync/messaging.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation messaging + memory-replication routes — signed peer replicate, human↔human
 *   direct message, operator broadcast, delivery/read receipt, and attachment download grant. Extracted from federation-sync.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-14 — A message from a peer meets the local send limits (body, subject, attachments) and
 *     a count of 600 a minute per signing node (services/message/inbound-limits.ts; federation phase 5, M1).
 *   2026-12-14 -- A message for a person or agent who moved their home away is answered 410 RECIPIENT_MOVED with the new address and whether to forward (federation phase 4).
 *   2026-12-11 — A message names the thread binding's supportNode when the sending peer answers this
 *     node's support, so its reply lands in the person's ticket (services/message/thread-binding.ts).
 *   2026-11-24 — The replicate's refusal names its cause through peerActRefusal: the operator's
 *     permission for the peer (Core FED-16), the person's consent, or a deactivated account.
 *   2026-11-21 — An inbound message from another node gets its content risk marks at the intake point.
 *   2026-11-15 — The broadcast opens a new contact as accepted only for a sender the peer names as
 *     its operator on its node card (federation-book.ts readPeerOperators), or an agent of one; any
 *     other sender of the peer lands as a contact request with the request bell (E2E audit M181).
 *     The message and the broadcast also refuse a sender whose person the recipient blocked
 *     (contact-same-account.ts blockedSenderAccount; E2E audit M075).
 *   2026-11-14 — notify() passes i18n so the notification is written in its recipient's language
 *     (notiftext.direct_message, direct_message_request, direct_message_announcement).
 *   2026-11-05 — The replicate, message, broadcast, receipt and storage grant doors declare the
 *     'federation-peer' credential strategy (peerDoor): the body's fields, the peer and its signature
 *     are verified in the auth layer in the same order with the same refusals (codebase analysis
 *     2026-11-03, decision 2 of 2026-11-05).
 *   2026-11-04 — The single use of a signed message is spent in the node's storage (signedMessageRefusalOnNode), so another process refuses a replay too (codebase analysis 2026-11-03, HA stage 2).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-27 — normalizeInboundAttachments moved to ./inbound-attachments.ts unchanged (max-file-lines).
 *   2026-10-27 — Replicate stores a record time more than five minutes ahead of this node's clock as
 *     the time the replica arrived, so the retention sweep ages it on this node's clock; a person
 *     whose account is deactivated is written to by no peer (403 ACCOUNT_DISABLED, after the consent);
 *     a peer under this node's own id speaks for nobody here: replicate, message, broadcast and the
 *     storage grant treat it as no node's own people (secaudit2026oct26).
 *   2026-10-27 — A peer's message lands in the conversation it names only when the recipient holds no
 *     thread under that id or the sender is in it; otherwise in the pair's own thread (secaudit2026oct26).
 *   2026-10-22 — The replicate consent check names the local person with localAccountOf()
 *     (check:identity-shortening).
 *   2026-10-22 — Replicate stores under a person of this node only while that person holds the
 *     sign-in consent for the signing node (services/federation-auth-consent.ts), the consent
 *     push-home's visitor session already needed; without it the answer is 403 CONSENT_REQUIRED and
 *     nothing is written (secaudit 2026-10 wave 3, v71). An agent of this node follows its owner's
 *     consent (the developer's ruling of 2026-10-22). The signing node's own principals are admitted
 *     as before.
 *   2026-10-22 — The storage grant is bound to the sender's own outbound copy of the message on this
 *     node (direction outbound, origin local, sender in owner_ghii's account), to a recipient on the
 *     requesting node, and to an attachment this node's sender account holds; an inbound copy, which
 *     a peer could plant naming a local person's own key, is 403 (secaudit 2026-10 wave 3, v81). The
 *     file is read from the holder the send recorded, so an attachment held by the sending agent is
 *     served instead of 404. Only the version that was sent is granted: a changed or removed file is
 *     409 FILE_CHANGED (v82).
 *   2026-10-20 — The attachment download token names the stored file's version (createdAt), as every
 *     download token now must (services/download-token.ts).
 *   2026-10-18 — Replicate compares the timestamps against the stored record and writes the replica on
 *     the version it compared (createMemoryIfAbsent / setMemoryIfVersion), reading again on a conflict;
 *     the conflict copy and its notice follow the stored write.
 *   2026-10-17 — A first message from a sender whose account the recipient already accepted (one of its
 *     agents, or the person) is accepted, not held (services/contact-same-account.ts).
 *   2026-10-17 — A received message keeps sentByAgent / sentByAgentName, the agent that sent it in the
 *     sender's name, only when that agent belongs to the sender on the signing node.
 *   2026-10-16 — Replicate stores only under a principal of the signing node or an existing person or
 *     agent of this node (403 NAMESPACE_NOT_ALLOWED), and keeps the conflict copy under the replica
 *     prefix (QA audit S6-02). The broadcast refuses a sender that is not on the signing node, as the
 *     message route does (403 SENDER_NOT_OF_PEER; QA audit S6-03).
 *   v1.9.0 — 2026-10-10 — A peer that has once sent a verified audience or delivery proof is held to
 *     it: replicate, the receipt, the message, the broadcast and the storage grant without the proof
 *     are refused from it whatever AIMEAT_FEDERATION_AUDIENCE_REQUIRED says (pinnedRefusal; secaudit
 *     2026-10-10 I21). Stripping the proof had let a captured replicate be sent again.
 *   v1.8.0 — 2026-10-06 — Replicate and the receipt check a delivery proof: the node they are for and
 *     a send time, heard once inside five minutes (deliveryRefusal; secaudit 2026-10 last items, D3).
 *   v1.7.0 — 2026-10-06 — The message, the broadcast and the storage grant name this node as their
 *     audience with a second signature (audienceRefusal); one that names another node is refused, and
 *     one that names none is refused when AIMEAT_FEDERATION_AUDIENCE_REQUIRED is on (secaudit 2026-10
 *     follow-up, A7).
 *   v1.6.0 — 2026-10-06 — The message, the broadcast and the storage grant pass only inside the
 *     five-minute window of their signed time and only once (signedMessageRefusal; secaudit 2026-10
 *     follow-up, A7). None checked the time: a captured broadcast reached every person on the node
 *     again each time it was sent, and a captured grant returned a fresh download link each time.
 *     Replication keeps no window, because its timestamp is the record's own time; the read
 *     receipt sets a flag that is already set.
 *   v1.5.1 — 2026-10-05 — An attachment's workspace binding goes to fileTarget, so a workspace file
 *     leaves by federation under its organism's classification (secaudit 2026-10, DATA-4).
 *   v1.5.0 — 2026-10-01 — POST /v1/federation/message refuses a sender who is not on the signing node
 *     (403 SENDER_NOT_OF_PEER): a linked peer could name any sender, also a user of another node, and
 *     pass the recipient's contact check as that person.
 *   v1.4.0 — 2026-09-29 — POST /v1/federation/storage/grant passes the attachment through the
 *     classification leave() (destination federation) before a download token is minted; a file
 *     that may not leave its organism is 403 CLASSIFIED (TARGET-082 V4).
 *   v1.3.1 — 2026-09-26 — The recipient's account comes from localAccountName (utils/gaii.ts), which
 *     keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.3.0 — 2026-09-06 — A federated announcement carries its title: the peer's `subject` is bounded
 *     and stored, and a titled one opens a thread of its own rather than being buried in the pair
 *     thread under whatever that was already called.
 *   v1.2.0 — 2026-08-23 — SECURITY (audit AI-triage, invariant 13): the first-contact auto-accept no
 *     longer trusts a bare conversation-id match. The id is derived deterministically from two public
 *     identities, so a stranger on any node could compute an existing thread's id and paste it in to
 *     skip the request queue. Auto-accept now requires that THIS side already sent a message in the
 *     thread addressed to the node the reply comes from. The support-answer case is preserved; a
 *     computed-id cold approach falls to pending.
 *   v1.1.0 — 2026-08-15 — An inbound message's attachment descriptors are normalized instead of
 *     stored as the peer sent them. `ownerGhii` and `originNodeId` decide WHOSE storage the
 *     duplicator reads, so a peer that named this node and a local owner had this node open that
 *     owner's private file and copy it to the recipient. The send side has always stamped both
 *     fields itself (services/message-send.ts:88-89); only the receiving side took the sender's
 *     word. E2E test-quality audit finding A27.
 *   v1.0.0 — 2026-07-13 — Extracted from federation-sync.ts (max-file-lines)
 */

import type { Router, Response } from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';
import type { PeerInfo } from '../../services/federation.js';
import type { PeerCapability } from '../../services/federation/peer-gate.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { badInput, bodyOf, signedJson, type FederationPeerOptions } from '../../auth/credential-strategies-node.js';
import {
    signedMessageRefusalOnNode, audienceRefusal, deliveryRefusal, pinnedRefusal, federationPeerProofPin,
} from '../../services/signed-node-request.js';
import { emitChange, emitDelivery } from '../../services/event-bus.js';
import { emitResourceUpdated } from '../../services/resource-events.js';
import { notify } from '../../services/notify.js';
import { parseGaiiLoose, isSameOwner, localAccountName, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { acceptedSameAccount, blockedSenderAccount } from '../../services/contact/same-account.js';
import { readPeerOperators } from '../../services/federation/book.js';
import { messagePreview, conversationIdFor, deliveryTargetFor } from '../../utils/messaging.js';
import { isAliasAddress, receiveRemoteSupportMessage } from '../../services/message/alias.js';
import { listOperatorGhiis } from '../../services/operators.js';
import { generateDownloadToken } from '../../services/download-token.js';
import { duplicateMessageAttachments, sameAccount, isSentVersion, FILE_CHANGED_REASON } from '../../services/attachment-duplication.js';
import { systemReader } from '../../services/classification/reader.js';
import { fileTarget } from '../../services/classification/labels.js';
import { CAS_ATTEMPTS } from '../../services/record-cas.js';
import { peerActRefusal } from '../../services/federation/auth-consent.js';
import { NONCE_WINDOW_MS } from '../../services/request/nonce.js';
import { boundInboundConversationId } from '../../services/message/thread-binding.js';
import { normalizeInboundAttachments } from './inbound-attachments.js';
import { movedAddress } from '../../services/identity/move-store.js';
import { contentRiskAfterWrite, contentRiskMessageText } from '../../services/content/risk-intake.js';
import { inboundMessageTooLarge, takeInboundMessage } from '../../services/message/inbound-limits.js';

export function registerMessagingRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    /**
     * The peer credential of one door, verified in the auth layer ('federation-peer',
     * src/auth/credential-strategies-node.ts): the body's fields (400), an active peer entitled to
     * `capability` with its key on file, a signature (401), and the signature over the door's text.
     */
    const peerDoor = (capability: PeerCapability, o: Pick<FederationPeerOptions, 'before' | 'unsigned' | 'signed' | 'forged'>): FederationPeerOptions =>
        ({ config, peers, storage, capability, node: req => bodyOf(req).source_node, ...o });

    /**
     * After the signature: a message names this node as its audience (or, from a peer on an older
     * version, none while the node allows that), passes inside the five-minute window, and passes
     * once (signed-node-request.ts). True when refused.
     */
    const refuseOldOrReplayed = async (
        res: Response, sourceNode: string, timestamp: unknown, signature: string,
        audience: { signed: string; body: Record<string, unknown>; peer: PeerInfo },
    ): Promise<boolean> => {
        // A peer that has once sent the proof is held to it (pinnedRefusal; secaudit 2026-10-10 I21).
        const refusal = await pinnedRefusal(await federationPeerProofPin(storage, audience.peer), audience.body, provenSince => audienceRefusal({
            signed: audience.signed, audience: audience.body.audience, audienceSignature: audience.body.audience_signature,
            publicKey: audience.peer.publicKey, thisNodeId: config.nodeId, required: config.federationAudienceRequired, provenSince,
        })) ?? await signedMessageRefusalOnNode(sourceNode, timestamp, signature);
        if (refusal) res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message));
        return !!refusal;
    };

    /**
     * After the signature, for the two messages here that sign no send time of their own (replicate,
     * receipt): the delivery proof names this node and a send time inside five minutes, once
     * (deliveryRefusal, signed-node-request.ts; secaudit 2026-10 last items, D3), and a peer that has
     * once sent it is held to it (secaudit 2026-10-10 I21). True when refused.
     */
    const refuseUndelivered = async (
        res: Response, sourceNode: string, signed: string, body: Record<string, unknown>, peer: PeerInfo,
    ): Promise<boolean> => {
        const refusal = await pinnedRefusal(await federationPeerProofPin(storage, peer), body, provenSince => deliveryRefusal({
            sourceNode, signed, body, publicKey: peer.publicKey, thisNodeId: config.nodeId, required: config.federationAudienceRequired, provenSince,
        }));
        if (refusal) res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message));
        return !!refusal;
    };

    /**
     * The namespaces a replicate may write into, or the sentence that refuses it (QA audit S6-02).
     * Two senders exist: memory-replication.ts and genesis-sync.ts send the signing node's own
     * principals (`agent#owner@<source>`), and push-home (routes/memory/federation.ts) sends a
     * visitor's record to their home account on this node. So the namespace is a principal of the
     * signing node, or a person or agent that exists on this node. Anything else, a system namespace
     * such as package-entitlements or a third node's principal, is refused. A person of this node
     * passes only while they hold the sign-in consent for the signing node that push-home's visitor
     * session needed in the first place (services/federation/auth-consent.ts), and an agent of this
     * node only while its owner holds it: existence alone let a linked peer publish records under
     * any local person or agent (secaudit 2026-10 wave 3, v71).
     */
    const replicaNamespaceRefusal = async (gaii: string, peer: PeerInfo): Promise<{ code: string; message: string } | null> => {
        const sourceNode = peer.nodeId;
        const parsed = parseGaiiLoose(gaii);
        const refuse = (message: string) => ({ code: 'NAMESPACE_NOT_ALLOWED', message });
        const notAnIdentity = refuse(`A replicate is stored under a person or agent of the node that signed it or of this node, and "${gaii}" is neither. Send the record under its owner's identity.`);
        if (!parsed.owner || !parsed.node) return notAnIdentity;
        // A peer speaks for its own node's people. A peer under this node's own id has no people of
        // its own here, so it takes the this-node branch below like any other peer (secaudit2026oct26).
        if (parsed.node === sourceNode && sourceNode !== config.nodeId) return null;
        if (parsed.node !== config.nodeId) {
            return refuse(`A node replicates its own people's records only, and ${gaii} is on ${parsed.node}, not on ${sourceNode}, the node that signed this replicate.`);
        }
        if (gaii.startsWith('eco:')) return notAnIdentity;
        const exists = parsed.agent
            ? !!(await storage.getAgent(gaii))
            : !!(await storage.getOwner(localAccountName(gaii)));
        if (!exists) return refuse(`${gaii} is not a person or agent on this node, so no replica is stored for it.`);
        // An agent of this node follows its owner's consent (the developer's ruling of 2026-10-22):
        // the person who let the peer sign them in may save their agent's records home too.
        const account = localAccountOf(gaii);
        if (!account) return notAnIdentity;
        const person = `${account.toLowerCase()}@${config.nodeId}`;
        // A deactivated account is acted for by nobody, as the sign-in verify refuses it; asked after
        // the consent, so a peer without one learns nothing about the account (secaudit2026oct26).
        return peerActRefusal(storage, { ...peer, nodeId: sourceNode }, person, config.nodeId);
    };

    // POST /v1/federation/replicate — Receive replicated memory from a peer node
    // Active peer, entitled to this door, key on file, refused before anything is read or written;
    // P1-11: signed replication, the peer's signature verified.
    router.post('/v1/federation/replicate', acceptCredential('federation-peer', peerDoor('replicateMemory', {
        before: (req) => {
            const { source_node, gaii, key, value, version } = bodyOf(req);
            return !source_node || !gaii || !key || value === undefined || !version ? badInput('source_node, gaii, key, value, and version are required') : null;
        },
        unsigned: { when: 'absent', message: 'Missing signature on replication request' },
        signed: signedJson('source_node', 'gaii', 'key', 'value', 'visibility', 'version', 'timestamp'),
        forged: 'Invalid signature on replication request',
    })), async (req, res) => {
        const { source_node, gaii, key, value, visibility, version, timestamp } = req.body ?? {};
        const { peer, signed: replicatePayload } = credentialOf(req, 'federation-peer');
        // The signed timestamp is the record's own update time, so the send time comes in the proof.
        if (await refuseUndelivered(res, source_node, replicatePayload, req.body, peer)) return;

        // The namespace the replica lands in. Refused before anything is read or written: a body
        // field that only had to be non-empty let a member peer write into a system namespace
        // (package-entitlements, app-member) or any other string (QA audit S6-02).
        const namespaceRefusal = await replicaNamespaceRefusal(String(gaii), { ...peer, nodeId: String(source_node) });
        if (namespaceRefusal) {
            res.status(403).json(error(config.nodeId, namespaceRefusal.code, namespaceRefusal.message, 403, { gaii: String(gaii), source_node }));
            return;
        }

        // Store replicated memory with cross-node prefix
        const replicaKey = `replica:${source_node}:${key}`;
        // The record time is the peer's word, and the retention sweep (cache-cleanup.ts) ages a
        // replica by it. A time further ahead of this node's clock than the signed-message window is
        // stored as the time the replica arrived, so a replica dated in the future still ages out
        // (secaudit2026oct26). A sender signs the record's real update time, which is never ahead.
        const receivedAt = Date.now();
        const aheadOfClock = typeof timestamp === 'string' && new Date(timestamp).getTime() > receivedAt + NONCE_WINDOW_MS;
        const recordTime: string | undefined = aheadOfClock ? new Date(receivedAt).toISOString() : timestamp;
        const incomingUpdatedAt = recordTime ?? new Date().toISOString();

        // C.2: LWW (Last-Writer-Wins) conflict resolution. The comparison is made against the record
        // as stored and the replica is written on the version that was compared (createMemoryIfAbsent
        // / setMemoryIfVersion); when another write landed in between, the record is read and
        // compared again.
        const incomingTime = new Date(incomingUpdatedAt).getTime();
        let existing: Awaited<ReturnType<typeof storage.getMemory>> = null;
        let stored = false;
        for (let attempt = 0; attempt < CAS_ATTEMPTS && !stored; attempt++) {
            existing = await storage.getMemory(gaii, replicaKey);
            if (existing && incomingTime <= new Date(existing.updatedAt).getTime()) {
                // Incoming is older or equal — reject silently
                res.json(success(config.nodeId, {
                    replicated: true,
                    key: replicaKey,
                    source_node,
                    version,
                    conflict: true,
                    conflict_resolution: 'incoming_older',
                }));
                emitChange('federation');
                return;
            }
            const replica = {
                key: replicaKey,
                ownerGaii: gaii,
                value,
                visibility: visibility ?? 'public',
                tags: [`replica:${source_node}`],
                ttlHours: null,
                version,
                createdAt: recordTime ?? new Date().toISOString(),
                updatedAt: incomingUpdatedAt,
            };
            if (!existing) {
                stored = !!await storage.createMemoryIfAbsent(replica);
            } else {
                stored = !!await storage.setMemoryIfVersion(replica, existing.version);
            }
        }
        if (!stored) {
            res.status(409).json(error(config.nodeId, 'CONFLICT', 'This record changed under every attempt to store the replica. Send it again.'));
            return;
        }

        if (existing) {
            // Incoming is newer and is stored — preserve losing version as conflict backup. The copy stays under
            // the replica prefix: `<key>._conflict_<ms>` put a value the peer chose under any key
            // family of the namespace, where a prefix scan (tracked-response., appmember.) read it
            // as this node's own record (QA audit S6-02).
            const conflictKey = `${replicaKey}._conflict_${Date.now()}`;
            await storage.setMemory({
                ...existing,
                key: conflictKey,
                visibility: 'private',
                tags: [...existing.tags, `conflict:${source_node}`],
                ttlHours: 168, // 7 days
                updatedAt: new Date().toISOString(),
            });

            // Send mailbox notification about the conflict
            await storage.createMailboxItem({
                id: `conflict-${randomBytes(8).toString('hex')}`,
                personalNodeId: '',
                type: 'federation_sync',
                fromGaii: `system@${config.nodeId}`,
                toGaii: gaii,
                payload: JSON.stringify({ type: 'conflict_resolved', key, winner: 'incoming', loser_key: conflictKey }),
                sizeBytes: 0,
                retentionDays: 7,
                expiresAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString(),
                createdAt: new Date().toISOString(),
            });
        }

        res.json(success(config.nodeId, {
            replicated: true,
            key: replicaKey,
            source_node,
            version,
            conflict: !!existing,
        }));
        emitChange('federation');
    });

    // POST /v1/federation/message — Receive a human↔human direct message from a peer node.
    // Mirrors /v1/federation/replicate's signed-peer verification. Recipient must be a local human.
    router.post('/v1/federation/message', acceptCredential('federation-peer', peerDoor('allowMessaging', {
        before: (req) => {
            const { source_node, message } = bodyOf(req) as { source_node?: unknown; message?: { id?: unknown; senderGhii?: unknown; recipientGhii?: unknown; body?: unknown; subject?: unknown; attachments?: unknown } };
            if (!source_node || !message || !message.id || !message.senderGhii || !message.recipientGhii) {
                return badInput('source_node and message{id,senderGhii,recipientGhii} are required');
            }
            const tooLarge = inboundMessageTooLarge(message);
            return tooLarge ? badInput(tooLarge) : null;
        },
        unsigned: { when: 'absent', message: 'Missing signature on message' },
        signed: signedJson('source_node', 'message', 'timestamp'),
        forged: 'Invalid signature on message',
    })), async (req, res) => {
        const { source_node, message, timestamp } = req.body ?? {};
        const { peer, signed: messagePayload, signature } = credentialOf(req, 'federation-peer');
        if (await refuseOldOrReplayed(res, source_node, timestamp, signature, { signed: messagePayload, body: req.body ?? {}, peer })) return;
        // Counted per signing node, after the signature, so another node cannot spend this node's count.
        const counted = takeInboundMessage(String(source_node));
        if (!counted.ok) {
            res.setHeader('Retry-After', counted.retryAfterSec);
            res.status(429).json(error(config.nodeId, 'RATE_LIMITED', `${String(source_node)} may deliver ${counted.limit} messages a minute here. Try again in ${counted.retryAfterSec} s.`));
            return;
        }
        // The signature proves which node sent this, not who wrote it: `senderGhii` is the sending
        // node's word. A node speaks for its own people only, so a sender on another node is refused.
        // Until 2026-10-01 a peer could deliver a message that read as from bob@<any node>, and the
        // recipient's contact check took it as bob (incident federated-dm-a-linked-peer-can-name-any-
        // sender-also-a-user-o-muptii84).
        // A peer under this node's own id has no people of its own (secaudit2026oct26).
        if (source_node === config.nodeId || parseGaiiLoose(String(message.senderGhii)).node !== source_node) {
            res.status(403).json(error(config.nodeId, 'SENDER_NOT_OF_PEER',
                `The sender ${String(message.senderGhii)} is not on ${String(source_node)}, the node that signed this message.`));
            return;
        }

        // The agent that sent this in the sender's name. Kept only when it is an agent OF the sender, on
        // the node that signed this: the peer speaks for its own people's agents and nobody else's. A
        // value that fails is dropped, not refused: the message itself is valid, only the label is not.
        const sentByRaw = typeof message.sentByAgent === 'string' ? message.sentByAgent : '';
        const sentByParsed = parseGaiiLoose(sentByRaw);
        const sentBy = sentByParsed.agent && !sentByRaw.startsWith('eco:')
            && isSameOwner(sentByRaw, String(message.senderGhii)) && sentByParsed.node === source_node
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
                sourceNode: source_node,
                senderGhii: message.senderGhii,
                conversationId: message.conversationId,
                subject: message.subject ?? undefined,
                body: message.body ?? '',
                messageId: message.id,
                attachments: normalizeInboundAttachments(message.attachments, message.senderGhii, source_node),
                createdAt: message.createdAt,
            });
            if (!received.ok) {
                res.status(received.status).json(error(config.nodeId, received.code, received.message));
                return;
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
                try { emitResourceUpdated(participant, 'aimeat://dm/inbox'); } catch (err) { logger.warn('POST /v1/federation/message: no live MCP session', { error: String(err) }); }
            }
            res.json(success(config.nodeId, { delivered: true, state: 'accepted', conversation_id: received.conversationId }));
            return;
        }

        const parsedDelivery = parseGaiiLoose(deliveryGhii);
        if (parsedDelivery.node !== config.nodeId) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Recipient is not hosted on this node'));
            return;
        }
        // A person or agent of this node who moved their home away (federation phase 4): the sending
        // node is told the new address, and while `forward` holds it delivers there (message/delivery.ts).
        const moved = await movedAddress(storage, recipientGhii);
        if (moved) {
            res.status(410).json(error(config.nodeId, 'RECIPIENT_MOVED', `${recipientGhii} moved to ${moved.to}.`, undefined, { moved_to: moved.to, forward: moved.forward }));
            return;
        }
        const ownerRec = await storage.getOwner(localAccountName(deliveryGhii));
        if (!ownerRec) {
            res.status(404).json(error(config.nodeId, 'RECIPIENT_NOT_FOUND', `No such recipient: ${deliveryGhii}`));
            return;
        }

        // First-contact gate is the OWNER's (they decide who may reach them and their agents).
        // A block on the sender's person holds back their agents and apps too; the sender is on the
        // signing node (SENDER_NOT_OF_PEER above), so its owner GHII names a person of that node.
        const contact = await storage.getContact(deliveryGhii, message.senderGhii);
        if (contact?.state === 'blocked' || await blockedSenderAccount(storage, deliveryGhii, String(message.senderGhii))) {
            res.status(403).json(error(config.nodeId, 'BLOCKED', 'Recipient is not accepting messages from this sender'));
            return;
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
            // The replying node is `source_node` — the value the signature was verified over
            // (messagePayload above), NOT parseGaiiLoose(message.senderGhii).node, which is an
            // unverified body field. A linked peer could otherwise set senderGhii to claim it sits on
            // the node we wrote to and auto-accept itself (a second finding on this same fix, AI-triage
            // 2026-08-23, invariant 13). source_node cannot be forged: the peer signed it with the key
            // gatePeer pinned.
            const senderNode = source_node;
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
            const fromOurSupport = peer.supportUpstream === true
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
                        ...(peer.supportUpstream === true && peer.status === 'active' ? { supportNode: peer.nodeId } : {}),
                    })
                    : conversationIdFor(message.senderGhii, recipientGhii),
                subject: message.subject ?? undefined,
                senderGhii: message.senderGhii,
                recipientGhii,
                body: message.body ?? '',
                attachments: normalizeInboundAttachments(message.attachments, message.senderGhii, source_node),
                interactive: message.interactive ?? undefined,
                broadcastId: message.broadcastId ?? undefined,
                respondable: message.respondable ?? undefined,
                status: 'delivered',
                direction: 'inbound',
                replyToId: message.replyToId ?? undefined,
                origin: 'federation',
                originNodeId: source_node,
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
                try { emitResourceUpdated(recipientGhii, 'aimeat://dm/inbox'); } catch (err) { logger.warn('POST /v1/federation/message: no live MCP session', { error: String(err) }); }
            }
        }

        res.json(success(config.nodeId, { delivered: true, state }));
    });

    // POST /v1/federation/broadcast — Receive a federation-wide announcement from a peer operator and
    // deliver it to THIS node's own owners (the delegated federation broadcast: one frame per peer, the
    // peer fans out locally). Accepted only from active peers; the first-contact gate is auto-accepted so
    // the announcement lands in each owner's inbox.
    // A broadcast reaches EVERY human on this node and auto-accepts the contact for each of them,
    // on a link only the operator agreed to. Its own word, refused at the floor.
    router.post('/v1/federation/broadcast', acceptCredential('federation-peer', peerDoor('allowBroadcast', {
        before: (req) => {
            const { source_node, broadcast } = bodyOf(req) as { source_node?: unknown; broadcast?: { senderGhii?: unknown } };
            return !source_node || !broadcast || typeof broadcast.senderGhii !== 'string' ? badInput('source_node and broadcast{senderGhii} are required') : null;
        },
        unsigned: { when: 'absent', message: 'Missing signature or peer key' },
        signed: signedJson('source_node', 'broadcast', 'timestamp'),
        forged: 'Invalid signature on broadcast',
    })), async (req, res) => {
        const { source_node, broadcast, timestamp } = req.body ?? {};
        const { peer, signed: payload, signature } = credentialOf(req, 'federation-peer');
        if (await refuseOldOrReplayed(res, source_node, timestamp, signature, { signed: payload, body: req.body ?? {}, peer })) return;

        const senderGhii: string = broadcast.senderGhii;
        // The same rule as the message route above: a node speaks for its own people only. The
        // signature proves which node sent the broadcast, and the sender name is that node's word, so
        // a name on another node (this node's operator, a person on a third node) is refused before
        // any contact row or inbox copy is written (QA audit S6-03).
        if (source_node === config.nodeId || parseGaiiLoose(senderGhii).node !== source_node) {
            res.status(403).json(error(config.nodeId, 'SENDER_NOT_OF_PEER',
                `The sender ${senderGhii} is not on ${String(source_node)}, the node that signed this broadcast.`, 403, { sender: senderGhii, source_node }));
            return;
        }
        // The title a peer sent, bounded here rather than trusted. Everything else on this frame is
        // already shaped by the fields we read; a subject is new, it is a principal-supplied string on
        // the other side of a trust boundary, and it lands in a row every human on this node sees.
        const rawSubject = typeof broadcast.subject === 'string' ? broadcast.subject.trim() : '';
        const peerSubject = rawSubject ? rawSubject.slice(0, 200) : undefined;
        // An operator announcement opens a new contact as accepted, so it lands in the inbox. That is
        // granted only to a sender the peer names as its operator on its own node card, read from the
        // address this node pinned for the peer; an agent of such an operator counts, as on the sending
        // side (an operator's agent with operator:admin may broadcast). Any other sender of the peer
        // lands like an ordinary first message: a contact request (E2E audit M181).
        const card = await readPeerOperators(peer, config.federationTimeoutMs ?? 5_000);
        if (!card.ok) logger.info('POST /v1/federation/broadcast: the peer operator could not be read; new contacts land as requests', { peer: source_node, detail: card.detail });
        const fromPeerOperator = card.ok && card.operators.includes(ownerGhiiOf(senderGhii));
        const now = new Date().toISOString();
        const ghiis = await storage.listGHIIs();
        let delivered = 0;
        for (const g of ghiis) {
            try {
                if (g.ghii === senderGhii) continue; // don't deliver back to the sender if they're local
                // Respect a block: a recipient who blocked the sender, or the sender's person, does NOT
                // get the announcement (contact-same-account.ts blockedSenderAccount).
                const existing = await storage.getContact(g.ghii, senderGhii).catch(err => { logger.warn('POST /v1/federation/broadcast: continuing after a suppressed failure', { error: String(err) }); return null; });
                if (existing?.state === 'blocked') continue;
                if (await blockedSenderAccount(storage, g.ghii, senderGhii)) continue;
                // A TITLED announcement opens a thread of its own, the same rule sendDirectMessage
                // applies locally. Dropping it into the deterministic pair thread instead would bury
                // it under whatever that thread was already called: the list takes the EARLIEST
                // non-null subject, so the announcement's own title would never be the one shown.
                // A reply travels back by conversationId, which the DM payload carries, so the fresh
                // thread survives the crossing.
                const conversationId = peerSubject ? randomUUID() : conversationIdFor(senderGhii, g.ghii);
                const id = randomUUID();
                // Operator announcement: auto-accept a NEW contact so it lands in the inbox, not requests.
                // Another sender of the peer is accepted only where the recipient already accepted an
                // agent of the sender's account, the rule an ordinary first message follows.
                let state = existing?.state;
                if (!existing) {
                    state = fromPeerOperator || await acceptedSameAccount(storage, g.ghii, senderGhii) ? 'accepted' : 'pending';
                    await storage.setContactState(g.ghii, senderGhii, state, id).catch(err => { logger.warn('POST /v1/federation/broadcast: best-effort', { error: String(err) }); });
                }
                const isRequest = state === 'pending';
                await storage.createDirectMessage({
                    id, ownerGhii: g.ghii, conversationId, senderGhii, recipientGhii: g.ghii,
                    subject: peerSubject,
                    body: broadcast.body ?? '', interactive: broadcast.interactive ?? undefined,
                    broadcastId: broadcast.broadcastId, respondable: broadcast.respondable,
                    status: 'delivered', direction: 'inbound', origin: 'federation', originNodeId: source_node,
                    createdAt: broadcast.createdAt ?? now, deliveredAt: now,
                });
                await notify(storage, g.ghii, isRequest ? {
                    // A held first contact: the same bell an ordinary first message rings.
                    type: 'direct_message_request',
                    title: `${senderGhii} wants to message you`,
                    body: messagePreview(broadcast.body ?? ''),
                    link: `/v1/profile#inbox/req:${conversationId}`,
                    i18n: { key: 'direct_message_request', vars: { who: senderGhii, preview: messagePreview(broadcast.body ?? '') } },
                } : {
                    type: 'direct_message',
                    title: `Announcement from ${senderGhii}`,
                    body: messagePreview(broadcast.body ?? ''),
                    link: `/v1/profile#inbox/${conversationId}`,
                    i18n: { key: 'direct_message_announcement', vars: { who: senderGhii, preview: messagePreview(broadcast.body ?? '') } },
                });
                delivered++;
            } catch (err) {
                logger.warn('Federation broadcast: failed to deliver to a local owner', { error: (err as Error).message });
            }
        }
        emitChange('messages');
        res.json(success(config.nodeId, { delivered }));
    });

    // POST /v1/federation/message/receipt — Receive a delivery/read receipt from the recipient node.
    // A receipt is part of the message conversation, so it rides the same word.
    router.post('/v1/federation/message/receipt', acceptCredential('federation-peer', peerDoor('allowMessaging', {
        before: (req) => {
            const { source_node, message_id, kind } = bodyOf(req);
            return !source_node || !message_id || !kind ? badInput('source_node, message_id, and kind are required') : null;
        },
        unsigned: { when: 'absent', message: 'Missing signature or peer public key' },
        signed: signedJson('source_node', 'message_id', 'kind', 'timestamp'),
        forged: 'Invalid signature on receipt',
    })), async (req, res) => {
        const { source_node, message_id, kind, timestamp } = req.body ?? {};
        const { peer, signed: receiptPayload } = credentialOf(req, 'federation-peer');
        // The signed timestamp is when the message was read, so the send time comes in the proof.
        if (await refuseUndelivered(res, source_node, receiptPayload, req.body, peer)) return;

        if (kind === 'read') {
            await storage.setMessageReadReceipt(message_id, timestamp ?? new Date().toISOString());
            emitChange('messages');
        }
        res.json(success(config.nodeId, { ok: true }));
    });

    // POST /v1/federation/storage/grant — Mint a presigned download for a direct-message attachment.
    // The origin node is the authority over its own storage: it verifies the peer signature AND that
    // the message relationship is real (a message with this id was sent to recipient_ghii and lists
    // this storage_key) before issuing a short-lived, single-file download capability (DECISION #5).
    // The peer is refused BEFORE the relationship check below, which reads a stored message and tells
    // the caller whether it exists. A peer with no message rights must not learn that either.
    router.post('/v1/federation/storage/grant', acceptCredential('federation-peer', peerDoor('allowMessaging', {
        before: (req) => {
            const { source_node, message_id, storage_key, owner_ghii, recipient_ghii } = bodyOf(req);
            return !source_node || !message_id || !storage_key || !owner_ghii || !recipient_ghii
                ? badInput('source_node, message_id, storage_key, owner_ghii, recipient_ghii are required') : null;
        },
        unsigned: { when: 'absent', message: 'Missing signature or peer public key' },
        signed: signedJson('source_node', 'message_id', 'conversation_id', 'storage_key', 'owner_ghii', 'recipient_ghii', 'timestamp'),
        forged: 'Invalid signature on storage grant',
    })), async (req, res) => {
        const { source_node, message_id, storage_key, owner_ghii, recipient_ghii, timestamp } = req.body ?? {};
        const { peer, signed: grantPayload, signature } = credentialOf(req, 'federation-peer');
        // Each grant hands out a fresh download link, so a grant passes once, inside the window.
        if (await refuseOldOrReplayed(res, source_node, timestamp, signature, { signed: grantPayload, body: req.body ?? {}, peer })) return;

        // Authority check: this node must hold the SENDER's own outbound copy of that message,
        // addressed to a recipient on the requesting node, and that copy must attach this storage key
        // as a file of this node held by the sender's account. Any copy found under owner_ghii was
        // taken as proof until 2026-10-22, so a peer that had delivered an inbound message naming a
        // local person's own key was granted that person's private file (secaudit 2026-10 wave 3,
        // v81). The inbound copy is the recipient's mailbox row and proves nothing about what was sent.
        const sender = String(owner_ghii);
        let msg: Awaited<ReturnType<typeof storage.getDirectMessage>> = null;
        // A 1:1 send keeps the sender's copy under the sender itself (an agent's under the agent); a
        // group thread keeps it in the sender's mailbox (deliveryTargetFor).
        for (const mailbox of new Set([sender, deliveryTargetFor(sender)])) {
            const copy = await storage.getDirectMessage(String(message_id), mailbox);
            if (copy && copy.direction === 'outbound' && copy.origin === 'local'
                && copy.originNodeId === config.nodeId && sameAccount(copy.senderGhii, sender)) { msg = copy; break; }
        }
        if (!msg || msg.recipientGhii !== recipient_ghii || source_node === config.nodeId || parseGaiiLoose(String(recipient_ghii)).node !== source_node) {
            res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'No matching message for this grant'));
            return;
        }
        const sentBy = msg.senderGhii;
        const att = msg.attachments?.find(a => a.storageKey === storage_key
            && a.originNodeId === config.nodeId && sameAccount(a.ownerGhii, sentBy));
        if (!att) {
            res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Attachment not part of this message'));
            return;
        }
        // The file is read from the identity that HOLDS it, as the send recorded it: the sending agent
        // for aimeat_dm_send_as_owner, which answered 404 here while the owner's name was read.
        const holder = att.ownerGhii;
        const file = await storage.getStorageFile(holder, storage_key);
        // Only the version that was sent (secaudit 2026-10 wave 3, v82): a file written under the key
        // after the send, or a stamped version that is gone, is refused for good, so a repeated grant
        // can only return the bytes the recipient was sent.
        if (file ? !isSentVersion(file, att, msg.createdAt) : !!att.version) {
            res.status(409).json(error(config.nodeId, 'FILE_CHANGED', FILE_CHANGED_REASON));
            return;
        }
        if (!file) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Attachment file not found'));
            return;
        }
        // The download token lets the peer pull the bytes, so the file passes leave() before one is
        // minted. Federation has no caller of this node behind it: the node's own reader (TARGET-082).
        const { left } = await systemReader({ storage, config }, holder)
            .leave([storage_key], k => fileTarget(holder, k, file.workspaceRef), { kind: 'federation', peer: source_node });
        if (left.length) {
            logger.info('storage grant refused: the attachment is classified', { peer: source_node, key: storage_key, label: left[0]!.label });
            res.status(403).json(error(config.nodeId, 'CLASSIFIED', `The attachment is ${left[0]!.reason}, so no download is granted.`));
            return;
        }

        const token = await generateDownloadToken(
            { sub: holder, key: storage_key, mimeType: file.mimeType, size: file.size, version: file.createdAt },
            300,
        );
        res.json(success(config.nodeId, {
            download_url: `${config.baseUrl}/v1/download/${token}`,
            expires_in_seconds: 300,
        }));
    });
}
