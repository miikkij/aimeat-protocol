/**
 * @file src/routes/federation-peer/peers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Peering-request admin decisions + peer lifecycle routes (approve/reject/delete requests,
 *   activate, heartbeat, presence, peer list/add/update, visiting→member promotion). Extracted from federation-peer.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-11 — support_upstream on the peer the settings name as the support upstream is remembered
 *     as the operator's choice, so the next start does not switch it back on (support-upstream.ts).
 *   2026-12-03 — The heartbeat and the presence message take the peer's ML-DSA-65 request signature:
 *     pinned from the first, required once pinned (services/federation/pq-peer.ts). An operator's
 *     change of a peer's key drops its ML-DSA-65 pin.
 *   2026-11-15 — Approving a peering request whose stored key is not an Ed25519 public key, or is a
 *     small-order one, answers 400 INVALID_PEER_KEY and marks nothing; this covers the replacement
 *     approval of peer-replace-ask.ts too. A key equal to the peer's key on file is not checked again
 *     (audit 2026-11 L056, the stored-request writers).
 *   2026-11-15 — POST /v1/federation/peers and PUT /v1/federation/peers/:nodeId refuse a public_key
 *     that is not an Ed25519 public key, or is a small-order one, with 400 INVALID_PEER_KEY
 *     (ed25519PublicKeyProblem); keys already stored stay as they are (audit 2026-11 L056).
 *   2026-11-04 — A heartbeat tells the `federation` change only for a known peer whose signature and
 *     single use passed: an unknown sender or a refused one changed nothing, and with the event bus
 *     between processes (services/bus-relay.ts) every such event makes each process read the peers
 *     again (codebase analysis 2026-11-03, HA stage 2, e2-bus).
 *   2026-11-04 — The single use of a signed heartbeat or presence message is spent in the node's storage (signedMessageRefusalOnNode), so another process refuses a replay too (codebase analysis 2026-11-03, HA stage 2).
 *   v1.14.0 — 2026-10-31 — A peer's settlement ceiling: settlement_ceiling on GET /peers, on PUT
 *     /peers/:nodeId, and its own door PUT /peers/:nodeId/settlement-ceiling (a whole number, "none",
 *     or "node"; services/settlement-ceiling.ts; secaudit2026oct31w2 round 10, W2-4).
 *   v1.13.0 — 2026-10-29 — GET /v1/admin/peering/requests deletes the requests that expired before it
 *     lists, and a decision on an expired request answers 404 and deletes it
 *     (federation.peering_request_days; secaudit2026oct26 round 8c, federation-06).
 *   v1.12.0 — 2026-10-27 — POST /v1/admin/peering/requests/:id/decision, the same decision as the PUT,
 *     for a notice's Allow and Don't allow. A request that asks to replace a peer held under another
 *     key is decided by services/peer-replace-ask.ts (secaudit2026oct26).
 *   v1.11.1 — 2026-10-27 — Approving a peering request and adding a peer directly refuse this node's
 *     own id (400 SELF_NODE_ID); rejecting such a request works as before (secaudit2026oct26).
 *   v1.11.0 — 2026-10-12 — Adding a peer and changing its address ask peerUrlRefusal: a public node
 *     takes an https:// address only from 4.0.0 (Core 2026-11 FED-13).
 *   v1.10.0 — 2026-10-10 — A peer that has once sent a verified audience or delivery proof is refused a
 *     heartbeat or presence push without one, whatever AIMEAT_FEDERATION_AUDIENCE_REQUIRED says
 *     (pinnedRefusal; secaudit 2026-10-10 I21).
 *   v1.9.0 — 2026-10-06 — The heartbeat and the presence push name this node as their audience
 *     (audienceRefusal; secaudit 2026-10 follow-up, A7).
 *   v1.8.0 — 2026-10-06 — The heartbeat and the presence push pass only inside the five-minute window
 *     and once (signedMessageRefusal; secaudit 2026-10 follow-up, A7). The heartbeat checked no time.
 *   v1.7.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.6.0 — 2026-10-01 — GET /peers says how each peer arrived (`origin`, services/peer-origin-view.ts)
 *     and lists the package registrations still waiting for their node (`pending_registrations`), so
 *     an operator can find a peer no operator added (the peer-registration incident, finding F).
 *   v1.5.0 — 2026-09-25 — A peer's own relay-claim setting: `relay_claim` on PUT /peers/:nodeId, and
 *     PUT /peers/:nodeId/relay-claim, the door the operator's AI reaches it through.
 *   v1.4.0 — 2026-09-01 — The THIRD door closed: `PUT /peers/:nodeId` refuses `status: 'active'`
 *     when the resulting peer would still have no key. v1.3.0 left it on the argument that closing
 *     creation left none to activate, which is true only of peers created after that change — a row
 *     written before it is still here. Evaluated against the STAGED peer, so setting a key and
 *     activating in one call still works, and placed with the other refusals, before the commit.
 *   v1.3.0 — 2026-09-01 — A KEYLESS PEER IS NO LONGER WRITABLE OR ACTIVATABLE. Both write paths
 *     defaulted the key to `''` (POST /peers, and approving a request), and activate wrote
 *     `status = 'active'` BEFORE running key exchange, then warned and answered 200 when it failed
 *     — so an unreachable node became an active peer with no key. Now: `public_key` is required at
 *     the direct door, approving a keyless request is refused before the request itself is marked,
 *     the exchange runs first and a failure refuses the activation with the peer unchanged, and a
 *     successful exchange's key is actually STORED (it used to be discarded, so a "completed"
 *     activation left a keyless peer keyless). A different key on an established peer is refused as
 *     a rotation, the same rule the key-exchange door applies.
 *   v1.2.0 — 2026-08-23 — SECURITY (audit AI-triage, invariant 14): PUT /peers/:nodeId stages every
 *     change on a copy and touches the live peers-Map object only after the last refusal has passed.
 *     A support_upstream 409 used to leave a half-applied peer in memory, diverging from storage.
 *   v1.1.0 — 2026-08-10 — Security audit H-14: heartbeat refuses a missing signature instead of skipping
 *     verification, and recovers status only from a liveness state.
 *   v1.0.0 — 2026-07-13 — Extracted from federation-peer.ts (max-file-lines)
 */

import type { Router, RequestHandler } from 'express';
import type { AimeatConfig } from '../../config.js';
import { decidePeerReplacement } from '../../services/peer/replace-ask.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';
import { PeeringDecisionSchema, PeerSettlementCeilingSchema, validateBody } from '../../models/schemas.js';
import { LIVENESS_RECOVERABLE, type PeerInfo } from '../../services/federation.js';
import { verify, ed25519PublicKeyProblem } from '../../auth/keypair.js';
import { signedMessageRefusalOnNode, audienceRefusal, pinnedRefusal, federationPeerProofPin } from '../../services/signed-node-request.js';
import { emitChange } from '../../services/event-bus.js';
import { performKeyExchange } from '../../services/federation/helpers.js';
import { presence, presenceSignString, type PresenceUpdate } from '../../services/presence.js';
import { deriveTierFlags, coerceTier, clampFlagsToTier } from '../../services/federation/tiers.js';
import { gatePeer, selfNodeIdMessage } from '../../services/federation/peer-gate.js';
import { getActivePolicy, evaluatePromotion } from '../../services/network-policy.js';
import { parsePeerRelayClaim, setPeerRelayClaim, peerRelayClaimView } from '../../services/relay-claim-policy.js';
import {
    parseSettlementCeiling, peerSettlementCeiling, setPeerSettlementCeiling, writePeerSettlementCeiling, type SettlementCeilingSetting,
} from '../../services/settlement-ceiling.js';
import { promotionMetrics } from './promotion.js';
import { describePeerOrigins } from '../../services/peer/origin-view.js';
import { pendingRegistrationView } from '../../services/peer/origin.js';
import { peerUrlRefusal } from '../../services/peer/url-policy.js';
import { sweepExpiredPeeringRequests, peeringRequestExpired, expiredRequestMessage } from '../../services/peering-request-expiry.js';
import { pqPeerRefusal } from '../../services/federation/pq-peer.js';
import type { PqSignedRequest } from '../../auth/pq-request.js';
import { noteSupportUpstreamChoice } from '../../services/federation/support-upstream.js';

export function registerPeersRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    // GET /v1/admin/peering/requests — list pending peering requests (operator)
    router.get('/v1/admin/peering/requests', requireAuth(), requireOperator(storage), async (_req, res) => {
        await sweepExpiredPeeringRequests(storage, config);
        const requests = await storage.listPeeringRequests();

        res.json(success(config.nodeId, {
            requests: requests.map(r => ({
                id: r.id,
                from_node_id: r.fromNodeId,
                to_node_id: r.toNodeId,
                target_url: r.targetUrl,
                status: r.status,
                message: r.message,
                created_at: r.createdAt,
            })),
            total: requests.length,
        }));
    });

    // PUT /v1/admin/peering/requests/:id — approve/reject peering request (operator). The same
    // decision as POST …/:id/decision, the form a notice's Allow and Don't allow buttons call.
    const decidePeering: RequestHandler = async (req, res) => {
        const id = req.params.id as string;
        const { decision, reason } = req.body ?? {};

        const request = await storage.getPeeringRequest(id);
        if (!request) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Peering request not found: ${id}`));
            return;
        }
        // Unanswered past federation.peering_request_days: it expired, and is not approved or rejected now.
        if (peeringRequestExpired(request, config)) {
            await storage.deletePeeringRequest(id);
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', expiredRequestMessage(id, config.federationPeeringRequestDays)));
            emitChange('federation');
            return;
        }

        // A request stored before the introduction checked its key (audit 2026-11 L056) can hold text
        // that is not an Ed25519 key, or a small-order key a forged signature passes for. Approving it
        // pins a new peer to that key, or replaces a held one with it (peer-replace-ask.ts reads the
        // same key), so the approval is refused before the request is marked; a rejection stays open.
        // A key equal to the one already on file for that node is not checked again.
        if (decision === 'approve' && request.publicKey) {
            const asked = request.publicKey.trim();
            const keyProblem = asked && asked !== peers.get(request.fromNodeId ?? request.id)?.publicKey ? ed25519PublicKeyProblem(asked) : null;
            if (keyProblem) {
                res.status(400).json(error(config.nodeId, 'INVALID_PEER_KEY',
                    `${keyProblem} This request was stored before keys were checked, so nothing was approved. Reject it; that node can introduce itself again with its real key.`));
                return;
            }
        }

        // A node presenting an invite for a node id held under another key: the operator's answer
        // replaces the held peer or leaves it (services/peer/replace-ask.ts; secaudit2026oct26).
        if (request.status === 'pending') {
            const replaced = await decidePeerReplacement({ storage, config, peers }, id, decision, req.auth?.owner ?? null);
            if (replaced) {
                if (!replaced.ok) { res.status(replaced.status).json(error(config.nodeId, replaced.code, replaced.message)); return; }
                res.json(success(config.nodeId, { id, decision, reason, status: replaced.status }));
                return;
            }
        }

        const newStatus = decision === 'approve' ? 'approved' : 'rejected';

        // REFUSE BEFORE YOU WRITE (invariant 14), and that means before the REQUEST is marked too.
        // The same rule as the direct door: no key, no peer record. An inbound introduce always
        // carries one (introduce.ts refuses without it), so this bites only a request written by the
        // OUTBOUND `POST /v1/federation/peer/request` path, which stores `publicKey: ''` because at
        // that moment this node has not been told the other one's key. Approving such a request used
        // to mint a keyless peer. Marking the request approved and then refusing would leave the
        // operator an approved request with no peer behind it and no way to tell why.
        const requestKey = (request.publicKey ?? '').trim();
        if (decision === 'approve' && requestKey === '') {
            res.status(409).json(error(config.nodeId, 'PEER_KEY_REQUIRED',
                'This request carries no verification key for that node, so approving it would create a peer nothing can be checked against. Wait for that node to introduce itself, which is what brings its key.'));
            return;
        }
        // No peer under this node's own id (secaudit2026oct26). Rejecting such a request stays open.
        if (decision === 'approve' && (request.fromNodeId ?? request.id) === config.nodeId) {
            res.status(400).json(error(config.nodeId, 'SELF_NODE_ID', `${selfNodeIdMessage(config.nodeId)} Reject this request instead.`));
            return;
        }

        await storage.updatePeeringRequest(id, {
            status: newStatus,
            updatedAt: new Date().toISOString(),
        });

        // If approved, add to peers list and persist
        if (decision === 'approve') {
            const now = new Date().toISOString();
            // The tier the REQUEST carries, not a hardcoded 'member'. A request minted by a contact
            // invite says so, and an ordinary request has no tier and coerces to 'member' exactly as
            // before. The request is also what the key-exchange auto-add reads later, so the two
            // paths agree instead of one of them re-admitting the peer a rung higher.
            const approvedTier = coerceTier(request.tier);
            const peerInfo: PeerInfo = {
                nodeId: request.fromNodeId ?? request.id,
                url: request.targetUrl ?? request.fromNodeUrl,
                publicKey: requestKey,
                status: 'approved',
                addedAt: now,
                lastSeen: now,
                ...deriveTierFlags(approvedTier),
                tier: approvedTier,
            };
            peers.set(peerInfo.nodeId, peerInfo);
            await storage.saveFederationPeer(peerInfo);
        }

        res.json(success(config.nodeId, {
            id,
            decision,
            reason,
            status: newStatus,
        }));
        emitChange('federation');
    };
    router.put('/v1/admin/peering/requests/:id', requireAuth(), requireOperator(storage), validateBody(PeeringDecisionSchema, config.nodeId), decidePeering);
    router.post('/v1/admin/peering/requests/:id/decision', requireAuth(), requireOperator(storage), validateBody(PeeringDecisionSchema, config.nodeId), decidePeering);

    // DELETE /v1/admin/peering/requests/:id — delete a peering request (operator)
    router.delete('/v1/admin/peering/requests/:id', requireAuth(), requireOperator(storage), async (req, res) => {
        const id = req.params.id as string;
        const deleted = await storage.deletePeeringRequest(id);
        if (!deleted) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Peering request not found: ${id}`));
            return;
        }
        res.json(success(config.nodeId, { id, deleted: true }));
        emitChange('federation');
    });

    // POST /v1/federation/peer/activate — activate approved peering
    router.post('/v1/federation/peer/activate', requireAuth(), requireOperator(storage), async (req, res) => {
        const { peer_node_id } = req.body ?? {};
        if (!peer_node_id) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'peer_node_id is required'));
            return;
        }

        const peer = peers.get(peer_node_id);
        if (!peer) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Peer not found: ${peer_node_id}`));
            return;
        }

        // ── Key exchange FIRST, and a failure refuses the activation ──
        //
        // This used to write `status = 'active'` and save, then run the exchange, then log a warning
        // and answer 200 whichever way it went. So an unreachable peer — or one that answered
        // nothing usable — became an ACTIVE peer with whatever key it already had, which for a peer
        // added before this round could be none at all. Active is the state every other gate reads
        // as "this link works"; earning it has to mean something happened.
        //
        // Refuse before you write (invariant 14): nothing about the peer changes until the exchange
        // has succeeded, so a failed activation leaves the record exactly as it was and the operator
        // can press again once the far end is up.
        const keyExchangeResult = await performKeyExchange(peer.url, config, storage, peer.nodeId, peer.publicKey || undefined);
        if (!keyExchangeResult.success) {
            logger.warn('Peer activation refused: key exchange failed', {
                peer: peer_node_id, peerUrl: peer.url, reason: keyExchangeResult.error,
            });
            res.status(502).json(error(config.nodeId, 'KEY_EXCHANGE_FAILED',
                `Could not exchange keys with that node, so it stays as it was: ${keyExchangeResult.error ?? 'no reason given'}. Check it is running and reachable, then try again.`));
            return;
        }

        // WHAT THE EXCHANGE RETURNED IS WORTH KEEPING, and the old code threw it away — a successful
        // exchange left `peer.publicKey` untouched, so a keyless peer stayed keyless through a
        // "completed" activation. A peer with no key adopts the one it just proved it serves.
        const exchangedKey = keyExchangeResult.peerPublicKey ?? '';
        if (!peer.publicKey && !exchangedKey) {
            res.status(502).json(error(config.nodeId, 'PEER_KEY_REQUIRED',
                'That node did not return a verification key, so there is still nothing to check its messages against. It stays as it was.'));
            return;
        }
        if (peer.publicKey && exchangedKey && exchangedKey !== peer.publicKey) {
            // Key continuity, the same rule the key-exchange door applies (lifecycle.ts): once a
            // peer's key is established, a CHANGE to it is a rotation and needs proof of possession
            // of the current one. Adopting it here because an operator pressed activate would be the
            // rotation gate with a button in front of it.
            logger.warn('Peer activation refused: the node presented a different key', {
                peer: peer_node_id, peerUrl: peer.url,
            });
            res.status(409).json(error(config.nodeId, 'KEY_ROTATION_DENIED',
                'That node is presenting a different verification key than the one on file. A new key is a new party until it is re-established through the introduce and approval flow.'));
            return;
        }

        const now = new Date().toISOString();
        peer.publicKey = peer.publicKey || exchangedKey;
        peer.status = 'active';
        peer.lastSeen = now;
        await storage.saveFederationPeer(peer);

        res.json(success(config.nodeId, {
            peer_node_id,
            status: 'active',
            activated_at: now,
            key_exchange: 'completed',
        }));
        emitChange('federation');
    });

    // POST /v1/federation/heartbeat — peer health heartbeat
    // SECURITY: Verify signature from known peers
    router.post('/v1/federation/heartbeat', async (req, res) => {
        const { from_node_id, timestamp, signature } = req.body ?? {};

        if (from_node_id && peers.has(from_node_id)) {
            const peer = peers.get(from_node_id)!;

            // SECURITY (audit H-14): the check used to read `if (peer.publicKey && signature)`, so
            // omitting the signature skipped it entirely — the one thing an attacker controls was
            // also the switch that turned verification off. A missing signature is a refusal now.
            if (!signature || !peer.publicKey) {
                res.status(401).json(error(config.nodeId, 'UNAUTHORIZED',
                    'Heartbeat requires a signature from a peer with a known public key'));
                return;
            }
            const messageToVerify = `${from_node_id}${timestamp}`;
            let valid: boolean;
            try {
                valid = await verify(peer.publicKey, messageToVerify, signature);
            } catch (err) {
              logger.warn('peers: suppressed failure, continuing', { error: String(err) });
                valid = false;
            }
            if (!valid) {
                res.status(401).json(error(config.nodeId, 'INVALID_SIGNATURE',
                    'Heartbeat signature verification failed'));
                return;
            }
            // The post-quantum half: required once the peer's ML-DSA-65 key is pinned (services/federation/pq-peer.ts).
            const pq = await pqPeerRefusal(req as PqSignedRequest, peer, { storage });
            if (pq) {
                res.status(pq.status).json(error(config.nodeId, pq.code, pq.message));
                return;
            }
            // For this node, inside the five-minute window and once, as the ping (secaudit 2026-10 follow-up, A7).
            // A peer that has once sent the proof is held to it (pinnedRefusal; secaudit 2026-10-10 I21).
            const stale = await pinnedRefusal(await federationPeerProofPin(storage, peer), req.body ?? {}, provenSince => audienceRefusal({
                signed: messageToVerify, audience: req.body?.audience, audienceSignature: req.body?.audience_signature,
                publicKey: peer.publicKey, thisNodeId: config.nodeId, required: config.federationAudienceRequired, provenSince,
            })) ?? await signedMessageRefusalOnNode(from_node_id, timestamp, signature);
            if (stale) { res.status(stale.status).json(error(config.nodeId, stale.code, stale.message)); return; }

            peer.lastSeen = new Date().toISOString();
            // Liveness recovers a peer from a liveness state, never from an operator decision
            // (depeering, suspended) or an admission state (pending, approved). Same rule as ping.
            if (LIVENESS_RECOVERABLE.has(peer.status)) peer.status = 'active';
            // Only a verified heartbeat changed a peer; every process reads the peers again on it.
            emitChange('federation');
        }

        res.json(success(config.nodeId, {
            node_id: config.nodeId,
            timestamp: new Date().toISOString(),
            status: 'healthy',
            stats: {
                uptime_seconds: Math.floor(process.uptime()),
            },
        }));
    });

    // POST /v1/federation/presence — receive a peer's presence push (snapshot or delta)
    // SECURITY: must come from a known active peer with a valid Ed25519 signature.
    router.post('/v1/federation/presence', async (req, res) => {
        const { from_node_id, timestamp, updates, signature } = req.body ?? {};

        if (!from_node_id || !timestamp || !Array.isArray(updates)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'from_node_id, timestamp, and updates[] are required'));
            return;
        }

        // Presence is discovery, so it rides the catalogue word: a contact peer neither sees nor
        // publishes who is online here. gatePeer also refuses a peer with NO public key, which used
        // to skip the signature check below entirely rather than fail it.
        const gate = gatePeer(peers, from_node_id, 'shareCatalogue');
        if (!gate.ok) {
            res.status(gate.status).json(error(config.nodeId, gate.code, gate.message));
            return;
        }
        const peer = gate.peer;

        // Timestamp freshness (5-minute window)
        const ts = new Date(timestamp).getTime();
        if (isNaN(ts) || Math.abs(Date.now() - ts) > 300_000) {
            res.status(400).json(error(config.nodeId, 'STALE_TIMESTAMP', 'Timestamp is missing, invalid, or outside the 5-minute window'));
            return;
        }

        // Verify signature over the canonical (from_node_id|timestamp|updates) string.
        if (peer.publicKey) {
            let valid: boolean;
            try {
                valid = await verify(peer.publicKey, presenceSignString(from_node_id, timestamp, updates as PresenceUpdate[]), signature);
            } catch (err) {
              logger.warn('peers: suppressed failure, continuing', { error: String(err) });
                valid = false;
            }
            // The post-quantum half: required once the peer's ML-DSA-65 key is pinned (services/federation/pq-peer.ts).
            const pq = valid ? await pqPeerRefusal(req as PqSignedRequest, peer, { storage }) : null;
            if (pq) { res.status(pq.status).json(error(config.nodeId, pq.code, pq.message)); return; }
            if (!valid) {
                res.status(401).json(error(config.nodeId, 'INVALID_SIGNATURE', 'Presence signature verification failed'));
                return;
            }
        }
        // For this node, and once inside the window checked above (secaudit 2026-10 follow-up, A7).
        // A peer that has once sent the proof is held to it (pinnedRefusal; secaudit 2026-10-10 I21).
        const replayed = (peer.publicKey ? await pinnedRefusal(await federationPeerProofPin(storage, peer), req.body ?? {}, provenSince => audienceRefusal({
            signed: presenceSignString(from_node_id, timestamp, updates as PresenceUpdate[]),
            audience: req.body?.audience, audienceSignature: req.body?.audience_signature,
            publicKey: peer.publicKey, thisNodeId: config.nodeId, required: config.federationAudienceRequired, provenSince,
        })) : null) ?? await signedMessageRefusalOnNode(from_node_id, timestamp, String(signature));
        if (replayed) { res.status(replayed.status).json(error(config.nodeId, replayed.code, replayed.message)); return; }

        presence.applyRemoteUpdates(from_node_id, updates as PresenceUpdate[]);
        res.json(success(config.nodeId, { accepted: true, count: updates.length }));
    });

    // GET /v1/federation/peers — list active peers (operator auth)
    router.get('/v1/federation/peers', requireAuth(), requireOperator(storage), async (_req, res) => {
        // Compute promotion eligibility for visiting peers (one work scan + policy fetch reused).
        const policy = await getActivePolicy(storage);
        const allWork = await storage.listAllWork().catch(err => { logger.warn('GET /v1/federation/peers: continuing after a suppressed failure', { error: String(err) }); return []; }) as unknown as { status: string; providerGaii: string; requesterGaii: string }[];
        const origins = await describePeerOrigins(storage, peers.values());
        const peerList = await Promise.all([...peers.values()].map(async p => {
            let promotion_eligible: boolean | undefined;
            let promotion_failing: string[] | undefined;
            if ((p.tier ?? 'member') === 'visiting') {
                const verdict = evaluatePromotion(await promotionMetrics(storage, p, allWork), policy);
                promotion_eligible = verdict.eligible;
                promotion_failing = verdict.failing;
            }
            return {
                node_id: p.nodeId,
                url: p.url,
                public_key: p.publicKey,
                status: p.status,
                added_at: p.addedAt,
                last_seen: p.lastSeen,
                share_catalogue: p.shareCatalogue ?? true,
                replicate_memory: p.replicateMemory ?? true,
                allow_routing: p.allowRouting ?? true,
                allow_messaging: p.allowMessaging ?? true,
                allow_broadcast: p.allowBroadcast ?? true,
                allow_settlement: p.allowSettlement ?? true,
                // What this peer's settlements may add a day: a number, 'none', or null for the node's ceiling.
                settlement_ceiling: await peerSettlementCeiling(storage, p.nodeId),
                support_upstream: p.supportUpstream ?? false,
                peer_mode: p.peerMode ?? 'federation',
                allow_federated_auth: p.allowFederatedAuth ?? false,
                federation_auth_scopes: p.federationAuthScopes ?? [],
                tier: p.tier ?? 'member',
                availability: p.availability ?? null,
                availability_pct: p.availabilityPct ?? null,
                heartbeat_ok: p.heartbeatOk ?? 0,
                heartbeat_total: p.heartbeatTotal ?? 0,
                software_version: p.softwareVersion ?? null,
                expires_at: p.expiresAt ?? null,
                origin: origins.byNode.get(p.nodeId) ?? { kind: 'operator_or_federation' },
                ...(promotion_eligible !== undefined ? { promotion_eligible, promotion_failing } : {}),
                ...((p as PeerInfo & { depeerGraceEnd?: string }).depeerGraceEnd
                    ? { depeer_grace_end: (p as PeerInfo & { depeerGraceEnd?: string }).depeerGraceEnd } : {}),
            };
        }));

        res.json(success(config.nodeId, {
            peers: peerList,
            total: peerList.length,
            pending_registrations: origins.pending.map(pendingRegistrationView),
        }));
    });

    // POST /v1/federation/peers — add a peer directly (operator only)
    router.post('/v1/federation/peers', requireAuth(), requireOperator(storage), async (req, res) => {
        const { node_id, url, public_key } = req.body ?? {};

        if (!node_id || !url) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'node_id and url are required'));
            return;
        }
        if (node_id === config.nodeId) {
            res.status(400).json(error(config.nodeId, 'SELF_NODE_ID', selfNodeIdMessage(config.nodeId)));
            return;
        }
        // A public node takes an https:// peer address only (Core 2026-11 FED-13, peer-url-policy.ts).
        const schemeRefusal = peerUrlRefusal(config, url);
        if (schemeRefusal) { res.status(400).json(error(config.nodeId, schemeRefusal.code, schemeRefusal.message)); return; }

        // A PEER RECORD WITH NO KEY MUST BE IMPOSSIBLE TO WRITE. `public_key ?? ''` used to let this
        // door create one in a single call, and an empty key is not a peer that is merely unusual —
        // it is a row whose only remaining purpose is to be trusted by the next thing that reads it.
        // Every gate that checks a peer signature has to special-case the empty string or fail open,
        // and one of them did: federated login skipped verification entirely when the key was
        // missing. Closing that gate made these rows useless; this stops them being written.
        if (typeof public_key !== 'string' || public_key.trim() === '') {
            res.status(400).json(error(config.nodeId, 'PEER_KEY_REQUIRED',
                'A peer needs its verification key. Without one this node cannot check that anything claiming to come from that node really did.'));
            return;
        }
        // The key every signature from this peer is checked against, so it is checked here: text that
        // is not an Ed25519 key can never verify, and a small-order key verifies a forged signature
        // (audit 2026-11 L056).
        const keyProblem = ed25519PublicKeyProblem(public_key);
        if (keyProblem) {
            res.status(400).json(error(config.nodeId, 'INVALID_PEER_KEY', keyProblem));
            return;
        }

        if (peers.has(node_id)) {
            res.status(409).json(error(config.nodeId, 'CONFLICT', `Peer "${node_id}" already registered`));
            return;
        }

        const now = new Date().toISOString();
        const peerInfo: PeerInfo = {
            nodeId: node_id,
            url,
            publicKey: public_key,
            status: 'pending',
            addedAt: now,
            lastSeen: now,
            ...deriveTierFlags('member'),
            tier: 'member',
        };
        peers.set(node_id, peerInfo);
        await storage.saveFederationPeer(peerInfo);

        res.status(201).json(success(config.nodeId, {
            peer: {
                node_id,
                url,
                status: 'pending',
                added_at: now,
            },
        }, [
            { description: 'View peer directory', method: 'GET', url: '/v1/federation/directory' },
        ]));
        emitChange('federation');
    });

    // PUT /v1/federation/peers/:nodeId — update peer config (operator only)
    router.put('/v1/federation/peers/:nodeId', requireAuth(), requireOperator(storage), async (req, res) => {
        const nodeId = req.params.nodeId as string;
        const peer = peers.get(nodeId);
        if (!peer) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Peer not found: ${nodeId}`));
            return;
        }

        const { url, public_key, status, share_catalogue, replicate_memory, allow_routing, allow_messaging, allow_broadcast, allow_settlement, support_upstream, peer_mode, allow_federated_auth, federation_auth_scopes, tier, relay_claim, settlement_ceiling } = req.body ?? {};

        // Every change is staged on a COPY and the live peers-Map object is only touched after the
        // last refusal has passed (invariant 14 — refuse before you write; audit AI-triage
        // 2026-08-23). The old shape mutated `peer` field by field and 409'd in the middle, so a
        // rejected request had already changed what every gate reads from the live Map, and the
        // in-memory state diverged from the stored one until restart.
        const next: PeerInfo = { ...peer };
        const schemeRefusal = url ? peerUrlRefusal(config, url) : null;
        if (schemeRefusal) { res.status(400).json(error(config.nodeId, schemeRefusal.code, schemeRefusal.message)); return; }
        // The same key check as POST /v1/federation/peers, or this route would write the key that one
        // refuses (audit 2026-11 L056). A save that sends no public_key (the admin page sends none)
        // leaves the stored key as it is.
        const keyProblem = public_key ? ed25519PublicKeyProblem(public_key) : null;
        if (keyProblem) { res.status(400).json(error(config.nodeId, 'INVALID_PEER_KEY', keyProblem)); return; }
        if (url) next.url = url;
        if (public_key) next.publicKey = public_key;
        // A new Ed25519 key drops the ML-DSA-65 pin of the old one's seed; the peer's next signed
        // request pins its new key (services/federation/pq-peer.ts).
        if (public_key && public_key !== peer.publicKey) { next.pqPublicKey = null; next.pqPinnedAt = null; }
        if (status) next.status = status;

        // Tier change (e.g. promote visiting → member) re-derives the canonical flags first,
        // so a promotion grants the full member capability set in one step. Explicit flag
        // fields below may still override afterwards.
        const currentTier = coerceTier(peer.tier);
        if (tier === 'genesis' || tier === 'member' || tier === 'visiting' || tier === 'contact') {
            next.tier = tier;
            Object.assign(next, deriveTierFlags(tier));
        }
        const effectiveTier = coerceTier(next.tier);

        // Apply what was asked, then hold the whole set to what the tier permits. The rules used to
        // be five inline conditions here, which is why three of them were missing the moment a flag
        // was added; clampFlagsToTier owns them now and is tested on its own.
        if (typeof share_catalogue === 'boolean') next.shareCatalogue = share_catalogue;
        if (typeof replicate_memory === 'boolean') next.replicateMemory = replicate_memory;
        // allow_routing: this node may forward traffic to this peer, as a destination or as a relay
        // hop; it does not stop the peer from sending here, which that peer decides on its own side.
        // The name reads like an inbound permission and is not one — measured 2026-09-02, demoting a
        // peer here did not stop it relaying in, and only its own record of us did. Do not rename it:
        // it is in openapi.yaml, both storage providers, the admin surface and every peer record.
        if (typeof allow_routing === 'boolean') next.allowRouting = allow_routing;
        if (typeof allow_messaging === 'boolean') next.allowMessaging = allow_messaging;
        if (typeof allow_broadcast === 'boolean') next.allowBroadcast = allow_broadcast;
        if (typeof allow_settlement === 'boolean') next.allowSettlement = allow_settlement;
        if (peer_mode === 'federation' || peer_mode === 'private') next.peerMode = peer_mode;
        if (typeof allow_federated_auth === 'boolean') next.allowFederatedAuth = allow_federated_auth;
        if (Array.isArray(federation_auth_scopes)) next.federationAuthScopes = federation_auth_scopes;
        Object.assign(next, clampFlagsToTier(effectiveTier, next));

        // Where this node's `support@operators` is answered. Refused when another active peer already
        // holds it, so "who answers support here" cannot become two answers: a support request going
        // to two vendors at once serves neither of them, and the invalid state is better made
        // unrepresentable than resolved later by whichever peer the iterator reached first.
        if (typeof support_upstream === 'boolean') {
            if (support_upstream) {
                const held = [...peers.values()].find(p => p.nodeId !== nodeId && p.status === 'active' && p.supportUpstream);
                if (held) {
                    res.status(409).json(error(config.nodeId, 'ONE_UPSTREAM_ONLY',
                        `Support on this node is already answered by ${held.nodeId}. Turn that off before pointing it here.`));
                    return;
                }
                // Routing to a peer that cannot carry a message is a black hole with a green light.
                if (next.allowMessaging === false) {
                    res.status(409).json(error(config.nodeId, 'MESSAGING_DISABLED',
                        'This peer may not deliver messages here, so it cannot answer support. Enable allow_messaging first.'));
                    return;
                }
            }
            next.supportUpstream = support_upstream;
        }

        // THE THIRD DOOR TO `active`, and the one that survived the last round on a bad argument:
        // "with creation closed there is no keyless peer left to set active" is true only of peers
        // created AFTER that change. A row written before it is still here, still keyless, and this
        // route would still flip it on. `active` is what federated login, replication and settlement
        // read as "this link works", and none of them can check a signature against nothing.
        //
        // Evaluated against `next`, not `peer`, so setting a key and activating in ONE call still
        // works — the operator who has the key in hand is not made to do it twice.
        if (next.status === 'active' && !(next.publicKey ?? '').trim()) {
            res.status(409).json(error(config.nodeId, 'PEER_KEY_REQUIRED',
                'This peer has no verification key, so nothing it sends could be checked. Activate it instead — that exchanges keys with the node first.'));
            return;
        }

        // This peer's own answer to federation.relay_claim, read by the relay gate before the node's.
        // The same three words as PUT /peers/:nodeId/relay-claim; a stray one refuses the whole call.
        if (relay_claim !== undefined) {
            const parsed = parsePeerRelayClaim(relay_claim);
            if (!parsed.ok) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.message));
                return;
            }
            next.relayClaim = parsed.value;
        }

        // How much this peer's settlements may add a day (services/settlement-ceiling.ts): the same
        // words as PUT /peers/:nodeId/settlement-ceiling; a stray one refuses the whole call.
        let ceiling: { value: SettlementCeilingSetting } | null = null;
        if (settlement_ceiling !== undefined) {
            const parsed = parseSettlementCeiling(settlement_ceiling);
            if (!parsed.ok) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.message));
                return;
            }
            ceiling = { value: parsed.value };
        }

        // All refusals are behind us: commit to the live object and persist the same state.
        Object.assign(peer, next);
        await storage.saveFederationPeer(peer);
        if (ceiling) await writePeerSettlementCeiling(storage, nodeId, ceiling.value, req.auth?.owner ?? 'operator');
        // The operator's own choice about the upstream the settings name holds over a restart
        // (services/federation/support-upstream.ts): off is never switched back on at start.
        if (typeof support_upstream === 'boolean') await noteSupportUpstreamChoice(storage, config, nodeId, support_upstream);

        res.json(success(config.nodeId, {
            node_id: nodeId,
            url: peer.url,
            status: peer.status,
            tier: peer.tier ?? currentTier,
            share_catalogue: peer.shareCatalogue,
            replicate_memory: peer.replicateMemory,
            allow_routing: peer.allowRouting,
            allow_messaging: peer.allowMessaging,
            allow_broadcast: peer.allowBroadcast,
            allow_settlement: peer.allowSettlement,
            support_upstream: peer.supportUpstream ?? false,
            peer_mode: peer.peerMode,
            allow_federated_auth: peer.allowFederatedAuth,
            federation_auth_scopes: peer.federationAuthScopes,
            relay_claim: peer.relayClaim ?? null,
            settlement_ceiling: await peerSettlementCeiling(storage, nodeId),
            updated: true,
        }));
        emitChange('federation');
    });

    // PUT /v1/federation/peers/:nodeId/settlement-ceiling — how many morsels this peer's settlements
    // may add a day (operator only): a whole number, "none" for no limit, or "node" for this node's
    // daily ceiling. The door aimeat_admin_federation_settlement_ceiling_set calls;
    // services/settlement-ceiling.ts does the work for both (secaudit2026oct31w2 round 10, ruling 3).
    router.put('/v1/federation/peers/:nodeId/settlement-ceiling', requireAuth(), requireOperator(storage), validateBody(PeerSettlementCeilingSchema, config.nodeId), async (req, res) => {
        const out = await setPeerSettlementCeiling(config, storage, peers, req.params.nodeId as string, req.body?.settlement_ceiling, req.auth?.owner ?? 'operator');
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        res.json(success(config.nodeId, { node_id: out.peer.nodeId, settlement_ceiling: out.view }, [
            { description: 'The refused settlements, if any, on the Security page', method: 'GET', url: '/v1/admin/security/incidents' },
        ]));
        emitChange('federation');
    });

    // PUT /v1/federation/peers/:nodeId/relay-claim — keep one peer on its own answer to
    // federation.relay_claim (operator only). The door aimeat_admin_federation_relay_claim_set calls,
    // so an operator's AI can do it too; services/relay-claim-policy.ts does the work for both.
    router.put('/v1/federation/peers/:nodeId/relay-claim', requireAuth(), requireOperator(storage), async (req, res) => {
        const out = await setPeerRelayClaim(storage, peers, req.params.nodeId as string, req.body?.relay_claim);
        if (!out.ok) {
            res.status(out.status).json(error(config.nodeId, out.code, out.message));
            return;
        }
        res.json(success(config.nodeId, { node_id: out.peer.nodeId, relay_claim: peerRelayClaimView(config, out.peer) }, [
            { description: 'Which peers still relay without a claim', method: 'GET', url: '/v1/admin/federation/overview' },
        ]));
        emitChange('federation');
    });

    // POST /v1/federation/peers/:nodeId/promote — promote a visiting peer to full member.
    // This is the local operator's deliberate "vouch" (100% trust in the person who brought the
    // node). Eligibility is measured against the active network policy; an operator may override a
    // not-yet-eligible peer with { force: true } (audited) — the human vouch is itself the trust source.
    router.post('/v1/federation/peers/:nodeId/promote', requireAuth(), requireOperator(storage), async (req, res) => {
        const nodeId = req.params.nodeId as string;
        const peer = peers.get(nodeId) ?? [...peers.values()].find(p => p.nodeId === nodeId);
        if (!peer) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Peer not found: ${nodeId}`));
            return;
        }
        // A contact link is not a visiting peer that has yet to earn a vouch: it is a deliberate
        // "messages and nothing else", usually with a customer on the other end who agreed to
        // exactly that. Promoting it in one click, on availability metrics it was never measured
        // against, would widen what crosses the link without anyone on that side being asked.
        // Raising it is a de-peer and a re-link, which is a decision rather than a button.
        if (coerceTier(peer.tier) === 'contact') {
            res.status(409).json(error(config.nodeId, 'TIER_NOT_PROMOTABLE',
                'This is a contact link (messages only). Widening it is a re-peering decision, not a promotion.'));
            return;
        }

        const force = req.body?.force === true;
        const policy = await getActivePolicy(storage);
        const verdict = evaluatePromotion(await promotionMetrics(storage, peer), policy);
        if (!verdict.eligible && !force) {
            res.status(409).json(error(config.nodeId, 'NOT_ELIGIBLE', `Peer does not meet promotion criteria: ${verdict.failing.join(', ')}`, undefined, { failing: verdict.failing }));
            return;
        }

        peer.tier = 'member';
        Object.assign(peer, deriveTierFlags('member'));
        await storage.saveFederationPeer(peer);
        logger.info(`Peer ${nodeId} promoted to member`, { forced: !force ? false : !verdict.eligible, by: req.auth?.owner, failing: verdict.failing });

        res.json(success(config.nodeId, {
            node_id: nodeId,
            tier: peer.tier,
            promoted: true,
            forced: force && !verdict.eligible,
            was_eligible: verdict.eligible,
        }));
        emitChange('federation');
    });
}
