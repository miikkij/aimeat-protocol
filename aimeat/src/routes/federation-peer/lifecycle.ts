/**
 * @file src/routes/federation-peer/lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Peer de-peering (grace + emergency), federation ping (cached service-summary hash), and
 *   Ed25519 key-exchange with key-continuity rotation guard. Extracted from federation-peer.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-24 — key-exchange compares the caller's address in one pass, and an incident keeps 500 characters of it.
 *   2026-12-24 — A ping from a home computer does not write its status; its connection does.
 *   2026-12-23 — A signed key rotation passes inside the five-minute window and once, and for this node when
 *     it names one. key-exchange answers about a private peer as about an unknown node to a caller it cannot
 *     check (security review portion 47).
 *   2026-12-23 — Removing a peer says how many member accounts of its people are open here, and takes
 *     close_member_accounts to close them in the same step (security review portion 46).
 *   2026-12-23 — A ping and a key rotation write their own fields of a peer row that is still there, and
 *     key-exchange admits only while the approval still stands after its checks (409 PEER_CHANGED;
 *     security review portion 46).
 *   2026-12-23 — Removing a peer names the networks of this node where it is still a member, and takes
 *     withdraw_networks to withdraw it from them in the same step (security review portion 47).
 *   2026-12-03 — The signed ping takes the peer's ML-DSA-65 request signature: pinned from the first,
 *     required once pinned (services/federation/pq-peer.ts). A key change of a pinned peer also needs
 *     `signature_pq` over the rotation text with the pinned ML-DSA-65 key; the accepted change drops
 *     the pin with the old key, and the peer's next signed request pins its new one.
 *   2026-11-28 — A key rotation that key-exchange accepts (signed with the current key) moves the package
 *     grants bound to the old key to the new one (services/packages/sale/package-grant-keys.ts moveGrantKeys;
 *     secaudit2026nov26).
 *   2026-11-15 — key-exchange's re-admission under an approved peering request refuses that request's
 *     stored key when it is not an Ed25519 public key or is a small-order one (400 INVALID_PEER_KEY,
 *     nothing admitted; audit 2026-11 L056, the stored-request writers).
 *   2026-11-15 — key-exchange refuses a node_public_key that is not an Ed25519 public key, or is a
 *     small-order one, with 400 INVALID_PEER_KEY (ed25519PublicKeyProblem; audit 2026-11 L056).
 *   2026-11-04 — The single use of a signed lifecycle message is spent in the node's storage (signedMessageRefusalOnNode), so another process refuses a replay too (codebase analysis 2026-11-03, HA stage 2).
 *   v1.10.2 — 2026-10-27 — key-exchange refuses this node's own id (400 SELF_NODE_ID) and reads the
 *     approved peering requests by status instead of every request an introduction left
 *     (secaudit2026oct26).
 *   v1.10.1 — 2026-10-25 — key-exchange keeps the row of a degraded, offline or unreachable peer as
 *     the operator set it, status included, instead of rebuilding it from the peering request
 *     (secaudit2026oct22).
 *   v1.10.0 — 2026-10-16 — DELETE /v1/federation/peers/:nodeId takes notify_network from the query as
 *     well as the body (the connector and CLI send no body), and its answer lists each peer's outcome
 *     of the signed notice (QA audit S6-06).
 *   2026-10-16 — key-exchange answers no agent roster to any tier (agent_keys is an empty list) and
 *     keeps none it receives (QA audit S6-04).
 *   v1.9.0 — 2026-10-12 — A re-admission asks peerUrlRefusal for the address it admits: a public node
 *     takes an https:// address only from 4.0.0 (Core 2026-11 FED-13).
 *   v1.8.0 — 2026-10-10 — A peer that has once sent a verified audience or delivery proof is refused a
 *     ping without one, whatever AIMEAT_FEDERATION_AUDIENCE_REQUIRED says (pinnedRefusal; secaudit 2026-10-10 I21).
 *   v1.7.0 — 2026-10-06 — The ping names this node as its audience (audienceRefusal; secaudit 2026-10
 *     follow-up, A7).
 *   v1.6.0 — 2026-10-06 — The ping passes only inside the five-minute window and once
 *     (signedMessageRefusal; secaudit 2026-10 follow-up, A7). It checked no time.
 *   v1.5.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.4.0 — 2026-10-01 — key-exchange takes a key it cannot check against an established one only from
 *     the card at the address the operator approved: for an approval this node's own join wrote (it
 *     carries no key) and for a peer with no key. Until then the first unauthenticated caller set the
 *     key (incident federation-join-the-target-s-card-names-the-peer-id-an-exist-muptit8h). A refused
 *     rotation is recorded on the Security page as an id held under another key (peer-incidents.ts).
 *   v1.3.0 — 2026-10-01 — DELETE /peers/:nodeId frees the name completely: an emergency delete takes the
 *     peer's recorded origin and any pending package registration with it, and a node id that is only a
 *     pending registration (no peer yet) is deleted as that (`pending_deleted`). The operator's way to
 *     release a node id taken under a wrong key (the peer-registration incident, finding F).
 *   v1.2.0 — 2026-09-17 — key-exchange re-admits a peer at the address of its approved request, not the
 *     address in the unauthenticated body, and checks that address as outbound traffic. Anyone who knew
 *     a purged peer's id and public key could point it at a server of their own.
 *   v1.1.0 — 2026-08-10 — Security audit H-13/H-14: ping verifies the signature the heartbeat client has
 *     always sent and only lifts a peer out of a LIVENESS state; key-exchange refuses to re-admit a peer
 *     an operator parked, and admits with the key from the approved peering request rather than the body.
 *   v1.0.0 — 2026-07-13 — Extracted from federation-peer.ts (max-file-lines)
 */

import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';
import { LIVENESS_RECOVERABLE, OPERATOR_PARKED, saveHeartbeat, type PeerInfo } from '../../services/federation.js';
import { verify, ed25519PublicKeyProblem } from '../../auth/keypair.js';
import { signedMessageRefusalOnNode, audienceRefusal, pinnedRefusal, federationPeerProofPin } from '../../services/signed-node-request.js';
import { stripTrailingSlashes, validateOutboundUrl } from '../../utils/url-validator.js';
import { peerUrlRefusal } from '../../services/peer/url-policy.js';
import { emitChange } from '../../services/event-bus.js';
import { peerKeyCache } from '../../services/federation/helpers.js';
import { computeServiceSummary } from '../../utils/service-summary.js';
import { deriveTierFlags, coerceTier, isHomePeer, type PeerTier } from '../../services/federation/tiers.js';
import { proveNodeCard } from '../../services/packages/peer/package-peer-register.js';
import { moveGrantKeys } from '../../services/packages/sale/package-grant-keys.js';
import { reportPeerIncident } from '../../services/peer/incidents.js';
import { z } from 'zod';
import { removePeerAndMemberships } from '../../services/federation/peer-remove-networks.js';
import { selfNodeIdMessage } from '../../services/federation/peer-gate.js';
import { pqPeerRefusal } from '../../services/federation/pq-peer.js';
import { mlDsaVerify } from '../../auth/node-pq-key.js';
import { resolveIdentity } from '../../utils/gaii.js';
import type { PqSignedRequest } from '../../auth/pq-request.js';

/** The networks to withdraw a removed peer from (DELETE /v1/federation/peers/:nodeId). */
const WithdrawNetworks = z.array(z.string().max(48)).max(100);

/** Cached service summary hash to avoid recomputing on every ping (60s TTL). */
let cachedSummaryHash = '';
let summaryHashExpiry = 0;

export function registerLifecycleRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    /** Whether the card at `url`, an address the operator chose, publishes `key` for `nodeId`. */
    const keyFromApprovedCard = async (nodeId: string, url: string, key: string): Promise<boolean> =>
        !!url && !!key && (await proveNodeCard(nodeId, url, key, config.federationTimeoutMs)).kind === 'proven';

    // DELETE /v1/federation/peers/:nodeId — de-peer (operator only)
    // Normal: grace period (configurable, default 72h) — in-flight work completes, new requests blocked
    // Emergency (?emergency=true): immediate disconnect, cancel in-flight work, return escrow
    router.delete('/v1/federation/peers/:nodeId', requireAuth(), requireOperator(storage), async (req, res) => {
        // The networks this node runs to withdraw the server from in the same step: a list in the body, or
        // ids separated by commas in the query. Without it nothing is withdrawn, and the answer names them.
        const asked: unknown = req.body?.withdraw_networks ?? (typeof req.query.withdraw_networks === 'string' ? req.query.withdraw_networks.split(',') : req.query.withdraw_networks);
        if (asked !== undefined && !WithdrawNetworks.safeParse(asked).success) {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'withdraw_networks is a list of network ids of this node (in the query, separated by commas).')); return;
        }
        // Whether to close the member accounts of the peer's people in the same step: the body, or the query.
        const close: unknown = req.body?.close_member_accounts ?? req.query.close_member_accounts;
        if (close !== undefined && ![true, false, 'true', 'false'].includes(close as boolean | string)) {
            res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'close_member_accounts is true or false.')); return;
        }
        const out = await removePeerAndMemberships({ config, storage, peers }, req.params.nodeId as string, {
            ...(asked !== undefined ? { withdrawNetworks: asked as string[] } : {}),
            ...(close === true || close === 'true' ? { closeMemberAccounts: { by: req.auth!.owner, actorGaii: resolveIdentity(req.auth!, config.nodeId) } } : {}),
            emergency: req.query.emergency === 'true',
            // The signed notice to the other peers (services/federation/trust-notice.ts); emergency only.
            notifyNetwork: req.body?.notify_network === true || req.query.notify_network === 'true',
            // The reason from the body (the page) or the query (the MCP tool's connector and CLI twins,
            // whose DELETE carries no body).
            ...(typeof req.body?.reason === 'string' ? { reason: req.body.reason as string }
                : typeof req.query.reason === 'string' ? { reason: req.query.reason } : {}),
        });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.json(success(config.nodeId, out.body));
    });

    // POST /v1/federation/ping — federation health check (used by peers)
    router.post('/v1/federation/ping', async (req, res) => {
        const { from_node, node_id, software_version, signature, timestamp, version, stats } = req.body ?? {};
        const fromId = (from_node || node_id) as string | undefined;

        if (fromId && peers.has(fromId)) {
            const peer = peers.get(fromId)!;
            // SECURITY (audit H-14): a liveness signal used to be taken on the body's word alone, and
            // it wrote `status = 'active'`. So one unauthenticated request from anywhere on the
            // internet cancelled a de-peering the operator had started. The heartbeat client has
            // always signed this payload (services/federation.ts) — the receiving end simply never
            // looked. It looks now, over exactly the fields the client signs.
            const pingPayload = JSON.stringify({ node_id: fromId, timestamp, version, software_version, stats });
            let pingValid = false;
            if (typeof signature === 'string' && peer.publicKey) {
                try {
                    pingValid = await verify(peer.publicKey, pingPayload, signature);
                } catch (err) {
                    logger.warn('Federation ping: signature verification threw, treating as invalid', { peer: fromId, error: String(err) });
                    pingValid = false;
                }
            }
            // The post-quantum half: required once the peer's ML-DSA-65 key is pinned (services/federation/pq-peer.ts).
            const pq = pingValid ? await pqPeerRefusal(req as PqSignedRequest, peer, { storage }) : null;
            if (pq) { res.status(pq.status).json(error(config.nodeId, pq.code, pq.message)); return; }
            if (!pingValid) {
                res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'Missing or invalid signature on federation ping'));
                return;
            }
            // A captured ping kept a peer that had gone down `active` for ever, and could set its
            // version back: it passes inside the five-minute window and once (secaudit 2026-10 follow-up, A7).
            // And it names this node as its audience, so a ping meant for another node does not pass here (A7).
            // A peer that has once sent the proof is held to it (pinnedRefusal; secaudit 2026-10-10 I21).
            const stale = await pinnedRefusal(await federationPeerProofPin(storage, peer), req.body ?? {}, provenSince => audienceRefusal({
                signed: pingPayload, audience: req.body?.audience, audienceSignature: req.body?.audience_signature,
                publicKey: peer.publicKey, thisNodeId: config.nodeId, required: config.federationAudienceRequired, provenSince,
            })) ?? await signedMessageRefusalOnNode(fromId, timestamp, signature as string);
            if (stale) { res.status(stale.status).json(error(config.nodeId, stale.code, stale.message)); return; }
            // The checks above waited for storage and for the peer, and an operator may have removed or
            // replaced the peer meanwhile: then the ping is answered and says nothing about the new row.
            if (peers.get(fromId) === peer) {
                peer.lastSeen = new Date().toISOString();
                // A liveness signal proves the peer is up. It does not undo a decision about whether we
                // want to talk to it: `depeering`, `suspended`, `pending` and `approved` are states an
                // operator or an admission flow put the peer in, and only that flow may leave them.
                // A home computer is up when its connection is open (services/home-link/hub.ts), not when it calls.
                const home = isHomePeer(peer);
                if (LIVENESS_RECOVERABLE.has(peer.status) && !home) peer.status = 'active';
                // Federation version visibility: record the peer's advertised AIMEAT version.
                if (typeof software_version === 'string') peer.softwareVersion = software_version.slice(0, 64);
                (home ? storage.saveFederationPeer(peer, { fields: ['softwareVersion'] }) : saveHeartbeat(storage, peer)).catch(err => { logger.warn('fromId: continuing after a suppressed failure', { error: String(err) }); });
            }
        }

        // Compute service summary hash with 60s cache
        if (!cachedSummaryHash || Date.now() > summaryHashExpiry) {
            try {
                const summary = await computeServiceSummary(config, storage);
                cachedSummaryHash = summary.summary_hash;
                summaryHashExpiry = Date.now() + 60_000;
            } catch (err) {
                // Keep stale hash on error
              logger.warn('fromId: continuing after a suppressed failure', { error: String(err) });
            }
        }

        res.json(success(config.nodeId, {
            pong: true,
            node_id: config.nodeId,
            timestamp: new Date().toISOString(),
            service_summary_hash: cachedSummaryHash,
        }));
        emitChange('federation');
    });

    // ── A.3: Key Exchange Endpoint ──

    // POST /v1/federation/key-exchange — Exchange public keys with a peer node
    router.post('/v1/federation/key-exchange', async (req, res) => {
        const { node_id, node_url, node_public_key, timestamp } = req.body ?? {};

        if (!node_id || !node_public_key) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                'node_id and node_public_key are required'));
            return;
        }
        // A key that is not an Ed25519 key, or a small-order one a forged signature passes for, is
        // refused before any peer row is written (audit 2026-11 L056). The key a peer already has on
        // file is not checked again: stored keys are left as they are, so its refresh answers as before.
        const onFile = [...peers.values()].find(p => p.nodeId === node_id)?.publicKey;
        const keyProblem = node_public_key === onFile ? null : ed25519PublicKeyProblem(node_public_key);
        if (keyProblem) {
            res.status(400).json(error(config.nodeId, 'INVALID_PEER_KEY', keyProblem));
            return;
        }
        // No peer under this node's own id (secaudit2026oct26).
        if (node_id === config.nodeId) {
            res.status(400).json(error(config.nodeId, 'SELF_NODE_ID', selfNodeIdMessage(config.nodeId)));
            return;
        }

        // Find or auto-add the sender as a peer (bidirectional peering)
        let peer = [...peers.values()].find(p => p.nodeId === node_id);
        // The answer for a node this one does not hold. A private peer is left out of the public directory, so
        // a caller this route cannot check gets the same answer about it: no sign that the link exists or is
        // parked. Its operator hears of it on the Security page.
        const notRecognized = (): void => {
            res.status(403).json(error(config.nodeId, 'FORBIDDEN', `Node ${node_id} is not a recognized peer`));
        };

        // SECURITY (audit H-13): a peer the operator parked does not walk back in through a key
        // exchange. De-peering never deletes the peering request, so the old approval sat there as a
        // permanent re-admission ticket: the branch below fired for any status that was not
        // active/approved, re-created the peer at tier `member`, and took the public key from the
        // REQUEST BODY. Whoever knew the node id (the federation directory publishes it) could come
        // back with a key of their own choosing and then sign settlements this node would verify.
        if (peer && OPERATOR_PARKED.has(peer.status)) {
            if (peer.peerMode === 'private') { notRecognized(); return; }
            res.status(403).json(error(config.nodeId, 'PEER_PARKED',
                `Node ${node_id} is ${peer.status} on this node. An operator must re-admit it; a key exchange cannot.`));
            return;
        }

        // A peer that is only down (degraded, offline, unreachable) is still a peer: its row keeps
        // what the operator set (tier, permission words, key, address, peer mode) and its status,
        // which a signed ping or a heartbeat lifts. The branch below rebuilt such a row from the old
        // peering request, unsigned, before the key checks further down ran (secaudit2026oct22).
        const onlyDown = !!peer && peer.status !== 'active' && LIVENESS_RECOVERABLE.has(peer.status);
        if (!peer || (peer.status !== 'active' && peer.status !== 'approved' && !onlyDown)) {
            // Auto-add ONLY when there is an operator-approved peering request from this node.
            // SECURITY (F1): never derive admission/trust from the request BODY (e.g. node_url ===
            // config.genesisUrl) — an unauthenticated caller could otherwise self-admit as an active
            // peer with an attacker-controlled key and then mint via /settle. A genesis/peer is
            // established through the signed introduce → operator-approval flow like any other peer.
            const senderUrl = node_url as string | undefined;
            // The approved requests only, oldest first as the table holds them: this route takes no
            // sign-in, and reading every pending request an introduction left was work a caller
            // could grow (secaudit2026oct26).
            const requests = [...await storage.listPeeringRequests('approved'), ...await storage.listPeeringRequests('auto_approved')]
                .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
            const approvedRequest = requests.find(r => r.fromNodeId === node_id && (r.status === 'approved' || r.status === 'auto_approved'));
            const hasApprovedRequest = !!approvedRequest;

            // The approval is for the node whose key the operator saw at introduce time. When that
            // key is on file it is the one that is trusted, not the one this request carries: an
            // approval must not become a blank cheque for whatever key turns up later. A caller
            // presenting a different key gets admitted with the ESTABLISHED one, which they cannot
            // sign for, so the re-admission is worthless to anyone but the real node.
            const admittedKey = approvedRequest?.publicKey || (node_public_key as string);
            // node_public_key was checked above; an approved request's key may have been stored before
            // the introduction checked keys (audit 2026-11 L056), and it is the key the peer is pinned to.
            // The key of a row already on file for this node is not checked again.
            const admittedKeyProblem = hasApprovedRequest && approvedRequest?.publicKey && approvedRequest.publicKey !== peer?.publicKey
                ? ed25519PublicKeyProblem(approvedRequest.publicKey) : null;
            if (admittedKeyProblem) {
                res.status(400).json(error(config.nodeId, 'INVALID_PEER_KEY',
                    `${admittedKeyProblem} It is the key of the approved peering request for ${node_id}, stored before keys were checked, so nothing was admitted. That node introduces itself again with its real key.`));
                return;
            }
            // An approval written by this node's own join (admin-monitoring.ts) carries no key. Then the
            // key in this unauthenticated body is taken only when the card at the address the operator
            // approved publishes it under this node id: that address is the operator's choice, so its
            // card is the operator's word, which a body sent from anywhere is not.
            if (hasApprovedRequest && !approvedRequest?.publicKey) {
                const proven = await keyFromApprovedCard(node_id as string, approvedRequest?.fromNodeUrl || '', node_public_key as string);
                if (!proven) {
                    res.status(403).json(error(config.nodeId, 'KEY_NOT_PROVEN',
                        `The node at the approved address does not publish this key for ${node_id}. Nothing was admitted.`));
                    return;
                }
            }
            // The same holds for the ADDRESS. This door is unauthenticated, and the address it
            // re-admits a peer at is where this node then sends that peer's traffic: attached MCP
            // credentials, relayed messages, a federated sign-in's password. It took the address from
            // the body, so anyone who knew the node id and its published key could move the peer to a
            // server of their own. The approved request's address is the one the operator saw; a node
            // that really moved is re-introduced and approved again.
            const admittedUrl = approvedRequest?.fromNodeUrl || senderUrl;
            if (admittedUrl) {
                // A public node takes an https:// peer address only (Core 2026-11 FED-13).
                const schemeRefusal = peerUrlRefusal(config, admittedUrl);
                if (schemeRefusal) { res.status(400).json(error(config.nodeId, schemeRefusal.code, schemeRefusal.message)); return; }
                const urlCheck = await validateOutboundUrl(admittedUrl);
                if (!urlCheck.valid) {
                    res.status(400).json(error(config.nodeId, 'INVALID_URL', urlCheck.reason ?? 'The peer address is not allowed'));
                    return;
                }
            }

            // The card and the address were asked over the network above. An approval the operator took
            // back meanwhile (a removal, a withdrawn request) admits nobody, and a row they made or parked
            // meanwhile is theirs. Nothing waits between this look and the write to the list.
            const approvalNow = approvedRequest ? await storage.getPeeringRequest(approvedRequest.id) : null;
            const stillApproved = approvalNow?.status === 'approved' || approvalNow?.status === 'auto_approved';
            const heldNow = peers.get(node_id as string);
            if (hasApprovedRequest && (!stillApproved || heldNow !== peer || (heldNow && OPERATOR_PARKED.has(heldNow.status)))) {
                res.status(409).json(error(config.nodeId, 'PEER_CHANGED',
                    `This node's operator changed the peering with ${node_id} while the keys were exchanged. Nothing was admitted.`));
                return;
            }
            if (hasApprovedRequest && admittedUrl) {
                const now = new Date().toISOString();
                // The tier the operator APPROVED, not a hardcoded 'member'. Same reasoning as the key
                // just above: de-peering leaves the approved request standing, so this branch is a
                // re-admission ticket, and a ticket that upgrades the holder is worse than one that
                // does not expire. A contact link comes back as a contact link, or not at all.
                const tier: PeerTier = coerceTier(approvedRequest?.tier);
                const newPeer: PeerInfo = {
                    nodeId: node_id,
                    url: admittedUrl,
                    publicKey: admittedKey,
                    status: 'active',
                    addedAt: now,
                    lastSeen: now,
                    ...deriveTierFlags(tier),
                    tier,
                };
                peers.set(node_id, newPeer);
                await storage.saveFederationPeer(newPeer);
                peer = newPeer;
                logger.info(`Auto-added peer ${node_id} during key exchange (operator-approved request)`);
            } else {
                notRecognized();
                return;
            }
        }

        // Key continuity (SECURITY F1): once a peer's signing key is established, a CHANGE to it is a
        // rotation that MUST be authorized by a signature from the CURRENT key (proof of possession).
        // Without this, an unauthenticated caller could replace a trusted peer's key and then have
        // attacker-signed settlements/replication verify against it. Newly auto-added peers set their
        // key just above (no change), so this only bites an EXISTING peer presenting a different key.
        // A legitimate key rotation is re-established via the operator introduce/approval flow.
        // A peer with no key at all took the first key any caller sent here: the rotation check below
        // has nothing to check against. Its key is taken only from the card at the peer's own address.
        if (!peer.publicKey && !(await keyFromApprovedCard(node_id as string, peer.url, node_public_key as string))) {
            if (peer.peerMode === 'private') { notRecognized(); return; }
            res.status(403).json(error(config.nodeId, 'KEY_NOT_PROVEN',
                `${node_id} is a peer of this node with no key, and the node at its address does not publish this one. Nothing was changed.`));
            return;
        }
        if (peer.publicKey && node_public_key !== peer.publicKey) {
            const sig = (req.body?.signature as string | undefined) ?? '';
            const rotationPayload = `${node_id}:${node_public_key}:${timestamp ?? ''}`;
            // Once the peer's ML-DSA-65 key is pinned, the change also needs `signature_pq` over the same
            // text with that pinned key, so a forger who can break Ed25519 cannot move the peer to a key
            // of their own (services/federation/pq-peer.ts).
            const pqSig = typeof req.body?.signature_pq === 'string' ? req.body.signature_pq as string : '';
            const pqOk = !peer.pqPublicKey || (pqSig.length > 0 && mlDsaVerify(peer.pqPublicKey, rotationPayload, pqSig));
            const rotationOk = sig.length > 0 && await verify(peer.publicKey, rotationPayload, sig) && pqOk;
            if (!rotationOk) {
                void reportPeerIncident(storage, config.nodeId, {
                    kind: 'id-held', nodeId: node_id as string, via: 'key-exchange', actor: node_id as string,
                    // 500 characters, as an introduction takes: the address is the caller's own text.
                    presented: { key: node_public_key as string, ...(typeof node_url === 'string' ? { url: node_url.slice(0, 500) } : {}) },
                    other: { key: peer.publicKey, url: peer.url },
                });
                // A caller that names the address this node holds for a private peer knows of the link, and the
                // peer itself reads here why its new key is not taken.
                const base = (u: unknown): string => stripTrailingSlashes(String(u ?? ''));
                if (peer.peerMode === 'private' && base(node_url) !== base(peer.url)) { notRecognized(); return; }
                res.status(409).json(error(config.nodeId, 'KEY_ROTATION_DENIED',
                    peer.pqPublicKey
                        ? 'Changing an established peer key requires a signature from the current key and, since this peer\'s ML-DSA-65 key is pinned, `signature_pq` with that key over the same text. Re-establish the peer via the operator introduce/approval flow to rotate.'
                        : 'Changing an established peer key requires a signature from the current key. Re-establish the peer via the operator introduce/approval flow to rotate.'));
                return;
            }
            // A captured rotation moved a peer back to a key it had left, at any later time, and one signed for
            // one node could be handed to every other. It passes inside the five-minute window and once, and
            // for this node when it names one. A sender that names none runs an older version, and its
            // rotation still passes.
            const named = req.body?.audience !== undefined || req.body?.audience_signature !== undefined;
            const spent = (named ? await audienceRefusal({
                signed: rotationPayload, audience: req.body?.audience, audienceSignature: req.body?.audience_signature,
                publicKey: peer.publicKey, thisNodeId: config.nodeId, required: false,
            }) : null) ?? await signedMessageRefusalOnNode(node_id, timestamp, sig);
            if (spent) { res.status(spent.status).json(error(config.nodeId, spent.code, spent.message)); return; }
        }

        // Store the peer's node key with TTL. Agent keys an older peer sends are not kept: nothing
        // reads them, and this branch takes no signature when the key is unchanged (QA audit S6-04).
        const ttlMs = config.keyCacheRefreshMinutes * 60_000;
        peerKeyCache.set(node_id, {
            publicKey: node_public_key,
            expiresAt: Date.now() + ttlMs,
        });

        // Also update the peer's public key in the peers map if it changed
        if (node_public_key !== peer.publicKey) {
            const previousKey = peer.publicKey;
            peer.publicKey = node_public_key;
            // The ML-DSA-65 pin belongs to the old key's seed: it goes with it, and the peer's next
            // signed request pins its new key (services/federation/pq-peer.ts).
            peer.pqPublicKey = null;
            peer.pqPinnedAt = null;
            await storage.saveFederationPeer(peer, { fields: ['publicKey', 'pqPublicKey', 'pqPinnedAt'], heldKey: previousKey });
            // A rotation signed with the old key (checked above) moves the package grants bound to the
            // old key to the new one, so the node keeps what it was sold (package-grant-keys.ts). A first
            // key taken from the approved card moves nothing: no grant is bound to an empty key.
            if (previousKey) {
                await moveGrantKeys(storage, node_id as string, previousKey, node_public_key as string)
                    .then(moved => { if (moved) logger.info(`Moved ${moved} package grant(s) of ${node_id} to its rotated key`); })
                    .catch(err => logger.error('The package grants of a rotated peer key were not moved; the grant list shows them as needing a rebind', { nodeId: node_id, error: String(err) }));
            }
        }

        logger.info(`Received key exchange from peer ${node_id}`, { timestamp });

        // Return our own NODE key, which the node's well-known card publishes anyway.
        //
        // The AGENT keys were a roster: every agent's GAII and public key on this node, which names
        // every person here and how many AIs each of them runs. Cross-node delivery signs with the
        // NODE key alone (services/message/delivery.ts), nothing on the receiving side reads agent
        // keys, and this branch answers a caller that signed nothing when the key is unchanged. So no
        // tier gets the roster; agent_keys stays in the answer as an empty list for older peers that
        // read the field (QA audit S6-04).
        const nodeKey = await storage.getNodeKey();

        res.json(success(config.nodeId, {
            node_id: config.nodeId,
            node_public_key: nodeKey?.publicKey ?? '',
            accepted: true,
            capabilities: req.body?.capabilities ?? [],
            agent_keys: [],
            timestamp: new Date().toISOString(),
        }));
        emitChange('federation');
    });
}
