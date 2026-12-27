/**
 * @file src/routes/federation-sync/messaging.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation messaging + memory-replication routes — signed peer replicate, human↔human
 *   direct message, operator broadcast, delivery/read receipt, and attachment download grant. Extracted from federation-sync.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-27 — A peer stores no copy in the name of a read-only account (consumer accounts phase 7).
 *   2026-12-24 — A broadcast stores nothing for an account erased since the list of accounts was read
 *     (security review, item 51.4a).
 *   2026-12-24 — A replica lives 168 hours from its arrival, and the same record sent again starts that time
 *     over and leaves no conflict copy (services/federation/replica-life.ts; Jouni, 2026-12-24).
 *   2026-12-23 — A replicate meets a size, a pace and a number of records per node, and leaves one conflict
 *     copy per record (services/federation/replica-intake.ts). A broadcast meets the size of a message and
 *     a pace per hour. A read receipt counts from the node the message went to
 *     (services/message/read-receipt-in.ts; security review portion 48).
 *   2026-12-22 — The broadcast meets the size limits and the count per minute of the message route, one
 *     count for one frame (overInboundCount), and each copy gets its content risk marks at the intake.
 *     Its first contact is settled by the shared rule (services/contact/acceptance.ts), and its live
 *     event names the mailbox it reached, as a read receipt's event does. A block set while the
 *     broadcast runs keeps the copy out.
 *   2026-12-15 — The storage grant's authority check moved unchanged to services/message/attachment-grant.ts,
 *     which a network member's grant runs too (federation phase 5.1, V6).
 *   2026-12-15 — The message's intake after the signature and the count moved unchanged to
 *     services/message/federated-intake.ts, which the hub-relayed door runs too (federation phase 5.1).
 *   2026-12-14 — A message from a peer meets the local send limits (body, subject, attachments) and
 *     a count of 600 a minute per signing node (services/message-record/inbound-limits.ts; federation phase 5, M1).
 *   2026-12-14 -- A message for a person or agent who moved their home away is answered 410 RECIPIENT_MOVED with the new address and whether to forward (federation phase 4).
 *   2026-12-11 — A message names the thread binding's supportNode when the sending peer answers this
 *     node's support, so its reply lands in the person's ticket (services/message/internal/thread-binding.ts).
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
 *   2026-10-27 — normalizeInboundAttachments moved to ./inbound-attachments.ts unchanged (max-file-lines; services/message/ since 2026-12-15).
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
 *     download token now must (services/stored-files/download-token.ts).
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
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';
import type { PeerInfo } from '../../services/federation.js';
import type { PeerCapability } from '../../services/federation-record/peer-gate.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { badInput, bodyOf, signedJson, type FederationPeerOptions } from '../../auth/credential-strategies-node.js';
import {
    signedMessageRefusalOnNode, audienceRefusal, deliveryRefusal, pinnedRefusal, federationPeerProofPin,
} from '../../services/signed-node-request.js';
import { emitChange } from '../../services/event-bus.js';
import { notify } from '../../services/notify.js';
import { parseGaiiLoose, localAccountName, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { blockedSenderAccount } from '../../services/contact-record/same-account.js';
import { settleFirstContact } from '../../services/contact/acceptance.js';
import { whileAccountStands } from '../../services/account/late-write.js';
import { accountMark } from '../../services/account/mark.js';
import { emitMailboxChange } from '../../services/message-record/mailbox-change.js';
import { readPeerOperators } from '../../services/federation/book.js';
import { messagePreview, conversationIdFor } from '../../utils/messaging.js';
import { CAS_ATTEMPTS } from '../../services/record-cas.js';
import { peerActRefusal } from '../../services/federation/auth-consent.js';
import { readOnlyRefusal } from '../../services/account/read-only.js';
import {
    keepConflictCopy, noteReplicaStored, replicaRoomRefusal, replicaTime, replicateBodyRefusal, takeBroadcast, takeReplicate, type IntakeRefusal,
} from '../../services/federation/replica-intake.js';
import { settleAfterStore } from '../../services/federation/peer-end.js';
import type { RateTake } from '../../services/rate-buckets.js';
import { readInboundFields } from '../../services/message/inbound-fields.js';
import { applyRemoteReadReceipt } from '../../services/message/read-receipt-in.js';
import { receiveFederatedMessage } from '../../services/message/federated-intake.js';
import { grantAttachment } from '../../services/message/attachment-grant.js';
import { contentRiskAfterWrite, contentRiskMessageText } from '../../services/content/risk-intake.js';
import { inboundMessageTooLarge, takeInboundMessage } from '../../services/message-record/inbound-limits.js';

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
            publicKey: audience.peer.publicKey, thisNodeId: config.nodeId, provenSince,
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
            sourceNode, signed, body, publicKey: peer.publicKey, thisNodeId: config.nodeId, provenSince,
        }));
        if (refusal) res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message));
        return !!refusal;
    };

    const refuse = (res: Response, r: IntakeRefusal): void => { res.status(r.status).json(error(config.nodeId, r.code, r.message)); };

    /** A peer past its pace: 429 with Retry-After, which a sender of any version retries later. True when refused. */
    const overPace = (res: Response, taken: RateTake | null, says: (limit: number) => string): boolean => {
        if (!taken || taken.ok) return false;
        res.setHeader('Retry-After', taken.retryAfterSec);
        refuse(res, { status: 429, code: 'RATE_LIMITED', message: `${says(taken.limit)} Try again in ${taken.retryAfterSec} s.` });
        return true;
    };

    /**
     * After the signature, so another node cannot spend this node's count: one message or broadcast
     * from the signing node against its messages of this minute. True when refused.
     */
    const overInboundCount = (res: Response, sourceNode: unknown): boolean => {
        const counted = takeInboundMessage(String(sourceNode));
        if (counted.ok) return false;
        res.setHeader('Retry-After', counted.retryAfterSec);
        res.status(429).json(error(config.nodeId, 'RATE_LIMITED', `${String(sourceNode)} may deliver ${counted.limit} messages a minute here. Try again in ${counted.retryAfterSec} s.`));
        return true;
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
        return await peerActRefusal(storage, { ...peer, nodeId: sourceNode }, person, config.nodeId)
            // A copy is a write in the account's name, so a read-only account takes none.
            ?? readOnlyRefusal(storage, person);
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
        if (overPace(res, takeReplicate(peer.nodeId, config.federationReplicatesPerMinute), n => `${peer.nodeId} may replicate ${n} records a minute here.`)) return;
        const malformed = replicateBodyRefusal(config, req.body ?? {});
        if (malformed) { refuse(res, malformed); return; }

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
        // The record time is the peer's word, so it is read here (replica-intake.ts replicaTime). A
        // sender signs the record's real update time, which is never ahead.
        const incomingUpdatedAt = replicaTime(timestamp);

        // C.2: LWW (Last-Writer-Wins) conflict resolution. The comparison is made against the record
        // as stored and the replica is written on the version that was compared (createMemoryIfAbsent
        // / setMemoryIfVersion); when another write landed in between, the record is read and
        // compared again.
        const incomingTime = new Date(incomingUpdatedAt).getTime();
        let existing: Awaited<ReturnType<typeof storage.getMemory>> = null;
        let stored = false;
        // The sender sends an unchanged record again to keep its copy here (replica-life.ts): the copy's
        // life starts over, and nothing was replaced (Jouni, 2026-12-24).
        let renewed = false;
        for (let attempt = 0; attempt < CAS_ATTEMPTS && !stored; attempt++) {
            existing = await storage.getMemory(gaii, replicaKey);
            const held = existing ? new Date(existing.updatedAt).getTime() : -Infinity;
            renewed = incomingTime === held;
            if (existing && incomingTime < held) {
                // Incoming is older — reject silently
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
                // The copy lives from its arrival, which is its createdAt; updatedAt is the record's own time.
                // No ttlHours: the hourly sweep ends the copy (replica-life.ts says why).
                ttlHours: null,
                version,
                createdAt: new Date().toISOString(),
                updatedAt: incomingUpdatedAt,
            };
            if (!existing) {
                // Only a record that is not here yet takes room; one that is here is always renewed.
                const noRoom = await replicaRoomRefusal({ config, storage }, peer.nodeId);
                if (noRoom) { refuse(res, noRoom); return; }
                stored = !!await storage.createMemoryIfAbsent(replica);
            } else {
                stored = !!await storage.setMemoryIfVersion(replica, existing.version);
            }
        }
        if (!stored) {
            res.status(409).json(error(config.nodeId, 'CONFLICT', 'This record changed under every attempt to store the replica. Send it again.'));
            return;
        }

        // Incoming is newer and is stored: the version it replaced is kept beside it (one copy per record).
        if (existing && !renewed) await keepConflictCopy({ config, storage }, peer.nodeId, key, existing);
        else if (!existing) noteReplicaStored(config, peer.nodeId);
        // The peer was stopped, removed or banned while this was stored: this copy goes as the others did.
        await settleAfterStore({ config, storage, peers }, peer.nodeId, 'replicas');

        res.json(success(config.nodeId, {
            replicated: true,
            key: replicaKey,
            source_node,
            version,
            conflict: !!existing && !renewed,
            ...(renewed ? { renewed: true } : {}),
        }));
        if (!renewed) emitChange('federation');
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
        if (overInboundCount(res, source_node)) return;
        // The intake both doors share (services/message/federated-intake.ts): the sender of the node
        // that signed, the support alias, the recipient, the block and the first-contact gate.
        const answer = await receiveFederatedMessage({ config, storage, peers }, { sourceNode: String(source_node), message, peer });
        res.status(answer.status).json(answer.body);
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
            if (!source_node || !broadcast || typeof broadcast.senderGhii !== 'string') return badInput('source_node and broadcast{senderGhii} are required');
            // The body is stored once for every account here. A long subject is shortened below, not refused.
            const { body } = broadcast as { body?: unknown };
            const tooLarge = body !== undefined && body !== null && typeof body !== 'string' ? 'The message body is text.' : inboundMessageTooLarge({ ...broadcast, subject: undefined });
            return tooLarge ? badInput(tooLarge) : null;
        },
        unsigned: { when: 'absent', message: 'Missing signature or peer key' },
        signed: signedJson('source_node', 'broadcast', 'timestamp'),
        forged: 'Invalid signature on broadcast',
    })), async (req, res) => {
        const { source_node, broadcast, timestamp } = req.body ?? {};
        const { peer, signed: payload, signature } = credentialOf(req, 'federation-peer');
        if (await refuseOldOrReplayed(res, source_node, timestamp, signature, { signed: payload, body: req.body ?? {}, peer })) return;
        // One frame is one message, however many accounts here receive a copy.
        if (overInboundCount(res, source_node)) return;
        if (overPace(res, takeBroadcast(peer.nodeId, config.federationBroadcastsPerHour), n => `${peer.nodeId} may send ${n} broadcasts an hour here.`)) return;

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
        // The question form, the ids and the time in the shape a message written here has.
        const fields = readInboundFields(broadcast, { sourceNode: peer.nodeId, id: String(broadcast.broadcastId ?? '') });
        const ghiis = await storage.listGHIIs();
        let delivered = 0;
        for (const g of ghiis) {
            try {
                if (g.ghii === senderGhii) continue; // don't deliver back to the sender if they're local
                // Respect a block: a recipient who blocked the sender, or the sender's person, does NOT
                // get the announcement (contact-same-account.ts blockedSenderAccount).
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
                // Another sender of the peer meets the rule an ordinary first message follows, which also
                // accepts a request that waits when its recipient has accepted the sender since.
                // An account erased since the list was read gets nothing: the profile listed is the account.
                const mailbox = g.createdAt;
                const state = await settleFirstContact({ storage, config }, {
                    mailboxGhii: g.ghii, senderGhii, messageId: id, callerAccepts: () => fromPeerOperator,
                    marks: { mailbox, sender: await accountMark(storage, senderGhii) },
                });
                // Blocked since the check above: no copy, as for a block that was there before.
                if (state === 'blocked' || state === null) continue;
                const isRequest = state === 'pending';
                const stored = await storage.createDirectMessage({
                    id, ownerGhii: g.ghii, conversationId, senderGhii, recipientGhii: g.ghii,
                    subject: peerSubject,
                    body: broadcast.body ?? '', interactive: fields.interactive,
                    broadcastId: fields.broadcastId, respondable: fields.respondable,
                    status: 'delivered', direction: 'inbound', origin: 'federation', originNodeId: source_node,
                    createdAt: fields.createdAt, deliveredAt: now,
                }, whileAccountStands(storage, g.ghii, mailbox));
                if (!stored) continue;
                // Content from outside, as an ordinary message from a peer: its risk marks are written beside it.
                contentRiskAfterWrite({ storage, config }, { kind: 'dm', owner: g.ghii, id },
                    { point: 'intake', text: contentRiskMessageText(peerSubject, broadcast.body) });
                await notify(storage, g.ghii, isRequest ? {
                    // A held first contact: the same bell an ordinary first message rings.
                    type: 'direct_message_request', messageId: id,
                    title: `${senderGhii} wants to message you`,
                    body: messagePreview(broadcast.body ?? ''),
                    link: `/v1/profile#inbox/req:${conversationId}`,
                    i18n: { key: 'direct_message_request', vars: { who: senderGhii, preview: messagePreview(broadcast.body ?? '') } },
                } : {
                    type: 'direct_message', messageId: id,
                    title: `Announcement from ${senderGhii}`,
                    body: messagePreview(broadcast.body ?? ''),
                    link: `/v1/profile#inbox/${conversationId}`,
                    i18n: { key: 'direct_message_announcement', vars: { who: senderGhii, preview: messagePreview(broadcast.body ?? '') } },
                });
                delivered++;
                emitMailboxChange([g.ghii]);
            } catch (err) {
                logger.warn('Federation broadcast: failed to deliver to a local owner', { error: (err as Error).message });
            }
        }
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

        // Counted from the node the message went to (services/message/read-receipt-in.ts). The answer is
        // the same either way, so a node learns nothing about a message that did not go to it.
        if (kind === 'read') await applyRemoteReadReceipt(storage, peer.nodeId, message_id, timestamp);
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

        // The authority over this node's own storage, one check for both doors (services/message/attachment-grant.ts).
        const granted = await grantAttachment({ config, storage }, {
            sourceNode: String(source_node), messageId: String(message_id), storageKey: String(storage_key),
            ownerGhii: String(owner_ghii), recipientGhii: String(recipient_ghii),
        });
        res.status(granted.status).json(granted.body);
    });
}
