/**
 * @file src/routes/federation-peer/introduce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation peer directory + node-to-node introduction/handshake routes (directory,
 *   service-summary, signed introduce, peering-request CRUD, readiness test). Extracted from federation-peer.ts to satisfy max-file-lines.
 * @version-history
 *   2027-01-02 — The open join compares the policy's minimum protocol version with the version the peer's card
 *     states (services/federation/peer-version.ts, Core FED-12); before, a minimum above v1 refused every node.
 *   2026-12-26 — When the network policy cannot be read, the open join admits nobody and the introduction
 *     waits for the operator (security review portion 66, F-b3dace63b9).
 *   2026-12-25 — The branch that answered an unsigned service summary request on an older node is gone.
 *   2026-12-24 — An introduction the node dispatches for a caller counts to that caller's account (security review portion 53, F-b5e77c3180).
 *   2026-12-24 — A home computer admitted as a server of its own is first removed as a home computer.
 *   2026-12-23 — A network code the operator allowed for a held id makes that server a member when it shows the
 *     code again, a private peer that is leaving is not named to a stranger with a code, and a member the
 *     network withdrew may come back under a new id (security review portion 47).
 *   2026-12-23 — The body of an introduction is checked field by field first (services/federation/introduction.ts).
 *     An open join and an open role let in at most federation.introductions_per_hour new nodes per address
 *     and OPEN_JOINS_PER_DAY a day, bring no server back that the operator removed, and leave the tier and
 *     the permissions of a peer that was only down as the operator set them. A stranger who names a private
 *     peer is answered as for an unknown node, a packages-only peer excepted, and the operator hears of
 *     both (security review portion 47).
 *   2026-12-23 — A peer the operator stopped is not let in again by an open join or an open network role;
 *     an invite or an approval brings it back (security review portion 46, F-e5a98c4c2a).
 *   2026-12-23 — An open join, or a code that names no node, does not take the id of a member of another
 *     network this node is in or runs under another key, and an introduction does not replace a link the
 *     operator changed while it was checked (network/node-keys.ts; security review portion 47).
 *   2026-12-23 — A server its network withdrew "only with a new code" is told so before a code is spent
 *     (network/admission.ts newCodeRefusal; security review portion 47).
 *   2026-12-16 — open_network: a node joins a network's open role with no code (federation phase C.4).
 *   2026-12-16 — A node the network withdrew, whose link here is parked under the same key, comes back with a new code of a network this node runs (federation phase C.1).
 *   2026-12-15 — GET /v1/federation/peer/request/:id/status asks requireOperator, as the POST that makes
 *     the request does: a signed-in owner who is not the operator read the request's addresses and state.
 *   2026-12-14 — A node admitted to a network gets the sum of what every network that links the two
 *     gives (services/federation/network/relations.ts, finding L4 of federation phase 4).
 *   2026-12-13 — A node admitted to a network with an AIMEAT group joins the group at once
 *     (services/federation-admin/network-distribution.ts, federation phase 3).
 *   2026-12-13 — A code that names a network this node runs as hub admits the node with the role's
 *     tier and flags and answers its membership credential (services/federation/network/admission.ts);
 *     a code whose network or role is gone is refused while still unused.
 *   2026-12-03 — The signed service summary request takes the peer's ML-DSA-65 request signature:
 *     pinned from the first, required once pinned (services/federation/pq-peer.ts).
 *   2026-11-15 — The introduction refuses a public_key that is not an Ed25519 public key, or is a
 *     small-order one, with 400 INVALID_PEER_KEY before the signature is checked against it: a
 *     small-order key verifies a forged signature (ed25519PublicKeyProblem; audit 2026-11 L056).
 *   2026-11-04 — The single use of a signed introduction is spent in the node's storage (signedMessageRefusalOnNode), so another process refuses a replay too (codebase analysis 2026-11-03, HA stage 2).
 *   2026-10-29 — A peering request nobody answered in federation.peering_request_days (30, 0 never)
 *     expires: the introduction sweeps expired rows before it stores one, and the status route answers
 *     404 for an expired request and deletes it (services/peer/peering-request-expiry.ts; secaudit2026oct26
 *     round 8c, federation-06).
 *   2026-10-27 — An invite that names no node, presented for a node id held under another key, files a
 *     pending request the operators allow with one press (services/peer-replace-ask.ts) instead of the
 *     409 PEER_KEY_MISMATCH the entry below names; the invite is used only on Allow (coordinator's ruling, secaudit2026oct26).
 *   2026-10-27 — The introduction refuses this node's own id (400 SELF_NODE_ID). An invite replaces a
 *     peer held under another key only when it names that node (409 PEER_KEY_MISMATCH otherwise, the
 *     invite unused, the held id recorded). A note is stored up to 10 000 characters; introductions
 *     that end in a pending request are bounded per address and hour (federation.introductions_per_hour,
 *     429 TOO_MANY_INTRODUCTIONS), and a repeat from the same node, key and address answers with its
 *     waiting request instead of adding one (secaudit2026oct26).
 *   2026-10-16 — Through node 4.0.4 GET /v1/federation/service-summary also answers an unsigned request from a
 *     peer whose own signed heartbeat named 4.0.2 or older (unsignedServiceSummaryAccepted), logged once per
 *     peer per start; a peer of unknown or newer version is refused as before (decision 2026-10-16).
 *   2026-10-16 — GET /v1/federation/service-summary answers a signed request only: a signature over
 *     { source_node, timestamp, purpose } with the peer's key, the audience headers and one use inside
 *     five minutes (signedGetRefusal; QA audit S6-09). The x-source-node header alone was the gate.
 *   v1.7.0 — 2026-10-12 — The introduction, the outbound peering request and the readiness test ask
 *     peerUrlRefusal: a public node takes an https:// address only from 4.0.0 (Core 2026-11 FED-13).
 *   v1.6.0 — 2026-10-10 — A peer held under the signing key that has once sent a verified audience or
 *     delivery proof is refused an introduction without one, whatever AIMEAT_FEDERATION_AUDIENCE_REQUIRED
 *     says (pinnedRefusal; secaudit 2026-10-10 I21).
 *   v1.5.0 — 2026-10-06 — The introduction names this node as its audience (audienceRefusal; secaudit
 *     2026-10 follow-up, A7).
 *   v1.4.1 — 2026-10-06 — A signed introduction passes once (signedMessageRefusal; secaudit 2026-10
 *     follow-up, A7).
 *   v1.4.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.3.0 — 2026-10-01 — An introduction that only becomes a pending request no longer deletes the
 *     offline or de-peering peer of that node id; only an admission (an invite or an open join)
 *     replaces it, and an open join may not replace one held under another key (409
 *     PEER_KEY_MISMATCH). Until then anyone who signed an introduction with a key of their own removed
 *     a peer that was down for a moment (incident federation-an-unsigned-in-caller-can-delete-a-peer-
 *     that-is-o-muptibe1). A node id held under another key is recorded on the Security page.
 *     The key exchange after an admission names the node it expects.
 *   v1.2.0 — 2026-09-01 — The outbound peering request records NO publicKey field when it has no
 *     key, instead of `publicKey: ''`. Absent and present-and-empty are different facts and only
 *     one of them is true; the empty string is the shape the whole keyless-peer class is made of.
 *   v1.1.0 — 2026-08-23 — SECURITY (audit AI-triage, invariant 14): the outbound-URL check runs
 *     before consumeLinkInvite, so a 400 INVALID_URL no longer burns the one-time invite token.
 *   v1.0.0 — 2026-07-13 — Extracted from federation-peer.ts (max-file-lines)
 */

import type { Request, Response, Router } from 'express';
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { limitCallerOf } from '../../middleware/rate-limit.js';
import { executeHooks } from '../../services/hooks/hooks.js';
import { PeeringRequestSchema, validateBody } from '../../models/schemas.js';
import { OPERATOR_PARKED, type PeerInfo } from '../../services/federation.js';
import { verify, ed25519PublicKeyProblem } from '../../auth/keypair.js';
import {
    signedMessageRefusalOnNode, audienceRefusal, pinnedRefusal, federationPeerProofPin, signedGetRefusal, SERVICE_SUMMARY_PURPOSE,
} from '../../services/signed-node-request.js';
import { validateOutboundUrl, safeFetch } from '../../utils/url-validator.js';
import { emitChange } from '../../services/event-bus.js';
import { performKeyExchange } from '../../services/federation/helpers.js';
import { computeServiceSummary } from '../../utils/service-summary.js';
import { coerceTier, deriveTierFlags, isHomePeer, staysPrivate, tierRank, type PeerTier } from '../../services/federation-record/tiers.js';
import { removePeer } from '../../services/federation/peer-remove.js';
import { consumeLinkInvite, peekInviteNetwork } from '../../services/federation/link-invites.js';
import { admitToNetwork, mayRejoinNetwork, newCodeRefusal, openJoinInvite, OPEN_JOINS_PER_DAY } from '../../services/federation/network/admission.js';
import { applyNetworkRelations, networkMadeRow, plainVisitor, recordApplied, setByOperator, VISITOR } from '../../services/federation/network/relations.js';
import { appliedOf } from '../../services/federation/network/links.js';
import { syncAllNetworkGroups } from '../../services/federation-admin/network-distribution.js';
import { getHubNetwork, revokeMember } from '../../services/federation/network/store.js';
import { newcomerKeyRefusal } from '../../services/federation/network/node-keys.js';
import { readPolicyOrNull, evaluateAutoAdmit } from '../../services/federation/network-policy.js';
import { asksForVersion, newcomerVersion } from '../../services/federation/peer-version.js';
import { logger } from '../../utils/logger.js';
import { reportPeerIncident } from '../../services/peer/incidents.js';
import { boundedNote, countOpenJoin, introductionProblem, introductionWindow } from '../../services/federation/introduction.js';
import { removedByOperator } from '../../services/peer/origin.js';
import { LIVENESS_RECOVERABLE, replaceStoredPeer } from '../../services/peer/registry.js';
import { peerUrlRefusal } from '../../services/peer/url-policy.js';
import { selfNodeIdMessage } from '../../services/federation-record/peer-gate.js';
import { askPeerReplacement } from '../../services/federation/replace-ask.js';
import { packagesOnly } from '../../services/packages/peer/package-peer-limits.js';
import { sweepExpiredPeeringRequests, peeringRequestExpired, expiredRequestMessage } from '../../services/peer/peering-request-expiry.js';
import { pqPeerRefusal } from '../../services/federation/pq-peer.js';
import type { PqSignedRequest } from '../../auth/pq-request.js';

export function registerIntroduceRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    // Per node: the introductions one address may leave in an hour (services/federation/introduction.ts).
    const introductionWait = introductionWindow();
    /** Answers 429 when this address has left as many as the setting allows, and says whether it did. */
    const tooMany = (req: Request, res: Response): boolean => {
        // One introduction counts once, also when its card was read before it became a waiting request.
        if (res.locals.introductionCounted) return false;
        res.locals.introductionCounted = true;
        const from = limitCallerOf(req);
        const wait = introductionWait(from.account ?? from.address ?? '', config.federationIntroductionsPerHour);
        if (wait === null) return false;
        res.setHeader('Retry-After', String(wait));
        res.status(429).json(error(config.nodeId, 'TOO_MANY_INTRODUCTIONS',
            `This address has left as many peering requests this hour as this node takes. Try again in ${wait} seconds; the requests already sent wait for the operator.`,
            429, { retry_after_seconds: wait }));
        return true;
    };

    // GET /v1/federation/directory — public peer directory (Tier 0)
    router.get('/v1/federation/directory', async (_req, res) => {
        const peerList = [...peers.values()]
            .filter(p => p.peerMode !== 'private')
            .map(p => ({
                node_id: p.nodeId,
                url: p.url,
                status: p.status,
                last_seen: p.lastSeen,
                tier: p.tier ?? 'member',
                availability: p.availability ?? null,
                software_version: p.softwareVersion ?? null,
                expires_at: p.expiresAt ?? null,
            }));

        // Include personal nodes in the directory
        let personalNodesList: {
            node_id: string;
            type: string;
            anchor_operator: string;
            status: string;
            last_seen: string;
            agent_count: number;
            note: string;
        }[] = [];

        if (config.personalNodesEnabled) {
            const personalNodes = await storage.listPersonalNodes();
            const publicNodes = personalNodes.filter(pn => pn.visibility === 'public');
            personalNodesList = publicNodes.map(pn => ({
                node_id: pn.nodeId,
                type: 'personal',
                anchor_operator: pn.anchorNodeId,
                status: pn.status,
                last_seen: pn.lastSeen,
                agent_count: pn.agentGaiis.length,
                note: 'Personal node. Availability not guaranteed. Use async patterns.',
            }));
        }

        res.json(success(config.nodeId, {
            self: {
                node_id: config.nodeId,
                capabilities: ['memory', 'actions', 'work', 'wallet', 'boards'],
            },
            peers: peerList,
            total: peerList.length,
            ...(personalNodesList.length > 0 ? { personal_nodes: personalNodesList } : {}),
        }, [
            { description: 'Request peering', method: 'POST', url: '/v1/federation/peer/request' },
        ]));
    });

    // GET /v1/federation/service-summary — return compact summary of all federated items
    // Used by hub nodes to aggregate service listings from peers.
    router.get('/v1/federation/service-summary', async (req, res) => {
        const sourceNode = req.headers['x-source-node'] as string | undefined;
        if (!sourceNode) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'x-source-node header is required'));
            return;
        }

        const peer = [...peers.values()].find(p => p.nodeId === sourceNode);
        if (!peer || peer.status !== 'active') {
            res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Source node is not an active peer'));
            return;
        }

        if (!peer.shareCatalogue) {
            res.status(403).json(error(config.nodeId, 'POLICY_DENIED', 'Catalogue sharing is disabled for this peer'));
            return;
        }

        // The header names a node, and a node id is public (GET /v1/federation/directory), so the
        // caller proves it is that node: a signature over { source_node, timestamp, purpose } with
        // the peer's key, the audience headers naming this node, and one use inside five minutes
        // (Core 2026-11 FED-08; QA audit S6-09).
        const timestamp = req.headers['x-timestamp'] as string | undefined;
        const signature = req.headers['x-signature'] as string | undefined;
        if (!timestamp || !signature || !peer.publicKey) {
            res.status(401).json(error(config.nodeId, 'UNAUTHORIZED',
                'The service summary is for peer nodes: sign the request as your node (x-timestamp, x-signature, x-audience, x-audience-signature).'));
            return;
        }
        const signed = JSON.stringify({ source_node: sourceNode, timestamp, purpose: SERVICE_SUMMARY_PURPOSE });
        if (!await verify(peer.publicKey, signed, signature)) {
            res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', 'The signature on this service summary request is not the sending node\'s.'));
            return;
        }
        // The post-quantum half: required once the peer's ML-DSA-65 key is pinned (services/federation/pq-peer.ts).
        const pq = await pqPeerRefusal(req as PqSignedRequest, peer, { storage });
        if (pq) { res.status(pq.status).json(error(config.nodeId, pq.code, pq.message)); return; }
        const refusal = await signedGetRefusal({
            pin: await federationPeerProofPin(storage, peer), headers: req.headers, signed, sourceNode,
            timestamp, signature, publicKey: peer.publicKey, thisNodeId: config.nodeId,
        });
        if (refusal) { res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message)); return; }

        const summary = await computeServiceSummary(config, storage);
        res.json(success(config.nodeId, summary));
    });

    // POST /v1/federation/peer/introduce — unauthenticated "knock on the door" for joining nodes
    // SECURITY: Requires cryptographic signature + operator approval (never auto-approve)
    router.post('/v1/federation/peer/introduce', async (req, res) => {
        const { node_id, node_url, public_key, role, message, signature, timestamp, invite_token, open_network } = req.body ?? {};

        if (!node_id || !node_url || !public_key || !role) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'node_id, node_url, public_key, and role are required'));
            return;
        }

        if (role !== 'contributor' && role !== 'operator') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'role must be "contributor" or "operator"'));
            return;
        }

        // The kind and the length of every field, before any of them is read further, used or stored.
        const problem = introductionProblem(req.body);
        if (problem) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', problem)); return; }

        // The signature below is checked against the key this body brings, so the key is checked
        // first: a small-order key verifies a forged signature and audience proof over any text, and
        // the request it left would carry that key to the operator's approval (audit 2026-11 L056).
        const keyProblem = ed25519PublicKeyProblem(public_key);
        if (keyProblem) {
            res.status(400).json(error(config.nodeId, 'INVALID_PEER_KEY', keyProblem));
            return;
        }

        // A peer speaks for the people of its node id, so a peer under this node's own id would speak
        // for every person here. Refused before anything is read, used or stored (secaudit2026oct26).
        if (node_id === config.nodeId) {
            res.status(400).json(error(config.nodeId, 'SELF_NODE_ID', selfNodeIdMessage(config.nodeId)));
            return;
        }

        // A public node takes an https:// peer address only (Core 2026-11 FED-13, peer-url-policy.ts).
        const schemeRefusal = peerUrlRefusal(config, node_url);
        if (schemeRefusal) { res.status(400).json(error(config.nodeId, schemeRefusal.code, schemeRefusal.message)); return; }

        // SECURITY: Require signature and timestamp
        if (!signature || !timestamp) {
            res.status(400).json(error(config.nodeId, 'MISSING_SIGNATURE',
                'Peer introduction must include signature and timestamp'));
            return;
        }

        // SECURITY: Verify timestamp freshness (5 minute window)
        const ts = new Date(timestamp).getTime();
        if (isNaN(ts) || Math.abs(Date.now() - ts) > 300_000) {
            res.status(400).json(error(config.nodeId, 'STALE_TIMESTAMP',
                'Timestamp is missing, invalid, or outside the 5-minute freshness window'));
            return;
        }

        // SECURITY: Verify signature with provided public key
        const messageToVerify = `${node_id}${node_url}${timestamp}`;
        let valid: boolean;
        try {
            valid = await verify(public_key, messageToVerify, signature);
        } catch (err) {
          logger.warn('introduce: suppressed failure, continuing', { error: String(err) });
            valid = false;
        }
        if (!valid) {
            res.status(401).json(error(config.nodeId, 'INVALID_SIGNATURE',
                'Signature verification failed'));
            return;
        }
        // For this node, and once inside the window checked above (secaudit 2026-10 follow-up, A7).
        // A peer this node already holds under the key that signed here, and that has once sent the
        // proof, is held to it (pinnedRefusal; secaudit 2026-10-10 I21). A node under another key is
        // not that peer and has no pin; it is refused below as a held id.
        const known = peers.get(node_id);
        const pin = known && known.publicKey === public_key
            ? await federationPeerProofPin(storage, known)
            : { at: null, set: async () => {} };
        const replayed = await pinnedRefusal(pin, req.body ?? {}, provenSince => audienceRefusal({
            signed: messageToVerify, audience: req.body?.audience, audienceSignature: req.body?.audience_signature,
            publicKey: public_key, thisNodeId: config.nodeId, provenSince,
        })) ?? await signedMessageRefusalOnNode(node_id, timestamp, signature);
        if (replayed) { res.status(replayed.status).json(error(config.nodeId, replayed.code, replayed.message)); return; }

        // Check if already a peer (allow re-introduction if depeering/offline). This is a pure
        // refusal — it deletes nothing, so it stays early. The DELETE of a re-introducible
        // (depeering/offline) row is a write and is deferred until every refusal below has passed
        // (invariant 14): a rejected re-introduction must not destroy the existing link (audit
        // AI-triage 2026-08-23).
        const existingPeer = peers.get(node_id);
        // Read now: the node's own heartbeat may mark the row active while the introduction is checked.
        const wasDown = existingPeer?.status === 'offline';
        // The checks below wait on DNS, extension hooks and other hubs, and the operator may make, park or
        // remove a link to this node meanwhile. That link is theirs: an admission is refused, never
        // written over it. Asked before an invite is used and again right before the row is written. The
        // heartbeat marking a link up or down meanwhile is no such change.
        const linkNow = () => { const p = peers.get(node_id); return p ? `${LIVENESS_RECOVERABLE.has(p.status) ? 'held' : p.status} ${p.publicKey ?? ''}` : ''; };
        const linkThen = linkNow();
        // The stored row too: another process of this node may have written one since this one read its list.
        // A row that is gone from storage is found by the write below, which patches only a row that is there.
        const rowMoved = async (): Promise<boolean> => {
            const row = await storage.getFederationPeer(node_id);
            return !!row && (row.publicKey ?? '') !== (existingPeer?.publicKey ?? '');
        };
        const refuseMoved = () => {
            res.status(409).json(error(config.nodeId, 'CONFLICT', `The link to "${node_id}" changed on this node while the introduction was checked, so the introduction did not replace it. Try again.`));
        };
        // The caller holds `public_key` (it signed with it). An existing peer under another key is a
        // node id this node holds for someone else, and its operator hears of it (peer-incidents.ts).
        const heldUnderAnotherKey = !!existingPeer && !!existingPeer.publicKey && existingPeer.publicKey !== public_key;
        // A private peer is left out of the public directory, so a stranger who names its id is answered as
        // for an id this node does not hold: the introduction waits for the operator, who sees both keys.
        // A packages-only peer is the exception: its id was registered for it by a package grant or sale, and
        // a newcomer that is the real holder of the id needs to hear that the id is held here.
        const hidden = !!existingPeer && existingPeer.peerMode === 'private' && existingPeer.publicKey !== public_key && !packagesOnly(existingPeer);
        // No code, a network this node runs whose rules have an open role (federation phase C.4).
        const opensNetwork = !hidden && !invite_token && typeof open_network === 'string' && open_network.length >= 2 && open_network.length <= 48 ? open_network : null;
        const reportHeld = (via: string) => {
            if (!heldUnderAnotherKey) return;
            void reportPeerIncident(storage, config.nodeId, {
                kind: 'id-held', nodeId: node_id, via, actor: node_id,
                presented: { key: public_key, url: node_url }, other: { key: existingPeer!.publicKey, url: existingPeer!.url },
            });
        };
        // A member the network withdrew keeps its link here parked (suspended), under the same key: a new
        // admission of the kind it held brings it back, as a withdrawn member comes back with a new code
        // (federation phase C.1; network/links.ts parks the row; admission.ts mayRejoinNetwork). A peer the
        // operator parked by hand while a live member, and an active link, still refuse.
        const rejoinCode = existingPeer && existingPeer.status === 'suspended' && existingPeer.publicKey === public_key && !opensNetwork
            ? await peekInviteNetwork(storage, invite_token) : null;
        // A server the network's operator withdrew "only with a new code" hears that, before its code is
        // spent and before the open joins of the day are counted (network/admission.ts newCodeRefusal).
        const asksNetwork = opensNetwork ? { network: opensNetwork, open: true } : await peekInviteNetwork(storage, invite_token);
        const barred = asksNetwork ? await newCodeRefusal(storage, asksNetwork.network, { nodeId: node_id, publicKey: public_key }, asksNetwork) : null;
        if (barred) { res.status(barred.status).json(error(config.nodeId, barred.code, barred.message)); return; }
        const rejoinsNetwork = !!existingPeer && existingPeer.status === 'suspended' && existingPeer.publicKey === public_key
            && (opensNetwork ? await mayRejoinNetwork(storage, node_id, public_key, { network: opensNetwork, open: true })
                : !!rejoinCode && await mayRejoinNetwork(storage, node_id, public_key, { network: rejoinCode.network, owner: rejoinCode.owner }));
        // The operator allowed this key to take the id from the peer held now, with this network code (federation/replace-ask.ts).
        const operatorAllowed = !!existingPeer && existingPeer.publicKey !== public_key && !!asksNetwork && 'allowedKey' in asksNetwork && asksNetwork.nodeId === node_id
            && asksNetwork.allowedKey === public_key && asksNetwork.allowedOver === existingPeer.publicKey;
        const linkStands = !!existingPeer && existingPeer.status !== 'depeering' && existingPeer.status !== 'offline' && !rejoinsNetwork && !operatorAllowed;
        // The operator hears of it for a private peer too; only the answer to the caller differs.
        if (linkStands) reportHeld('introduce');
        if (linkStands && !hidden) {
            res.status(409).json(error(config.nodeId, 'CONFLICT', `Node "${node_id}" is already a peer`));
            return;
        }

        // Extension hook: pre_federation_peer
        const hookResult = await executeHooks(config, storage, 'pre_federation_peer', { target_url: node_url, target_node_id: node_id });
        if (!hookResult.allowed) {
            res.status(403).json(error(config.nodeId, 'HOOK_REJECTED', hookResult.reason ?? 'Introduction denied by extension hook'));
            return;
        }

        const id = `peer-req-${randomBytes(8).toString('hex')}`;
        const now = new Date().toISOString();

        // ── Open federation join (opt-in) ──
        // When the operator has enabled open join, a verified introduction self-admits
        // as a LOW-TRUST 'visiting' peer immediately — no manual approval. Visiting
        // peers can browse/discover + request paid work, but get NO provider/relay/
        // memory-replication/federated-auth rights (deriveTierFlags('visiting')).
        // Reaching 'member' still requires a deliberate local-operator promotion.
        // Network policy may further gate (or disable) auto-admit by domain/protocol.
        // SSRF: node_url drives the outbound key-exchange below. Checked BEFORE the invite is
        // consumed — refuse before you write (invariant 14): the consume marks a one-time token
        // used, so every refusal this handler can still make has to happen first, or a rejected
        // request burns the invite without creating the link it paid for (audit AI-triage,
        // 2026-08-23).
        const urlCheck = await validateOutboundUrl(node_url);
        if (!urlCheck.valid) {
            res.status(400).json(error(config.nodeId, 'INVALID_URL', urlCheck.reason ?? 'node_url failed validation'));
            return;
        }

        // An INVITE this node minted earlier. Its tier is this node's own decision quoted back, which
        // is why the tier is read from the stored invite and never from the request body — a door that
        // believes a caller's claim about its own trust level is not a door (the F1 finding in
        // lifecycle.ts). An unknown, expired or already-used token is not an error: it falls through
        // to the ordinary pending path below, so a leaked token is worth one link, at one tier, once.
        // A code that admits to a network this node runs: refused while still unused when the network
        // or the role it named is gone (invariant 14), so the code is not spent on a link it cannot make.
        const networkInvite = await peekInviteNetwork(storage, invite_token);
        if (networkInvite) {
            const net = await getHubNetwork(storage, networkInvite.network);
            if (!net || !net.roles.some(r => r.id === networkInvite.role)) {
                res.status(409).json(error(config.nodeId, 'NETWORK_ROLE_GONE',
                    'The code names a network or a role this node no longer has. Ask the network\'s operator for a new code.'));
                return;
            }
        }
        // An open role admits with no code: any node, never one that takes a node id held under another
        // key, and at most a day's number (federation phase C.4, admission.ts openJoinInvite).
        if (opensNetwork && heldUnderAnotherKey) {
            reportHeld('open-network');
            res.status(409).json(error(config.nodeId, 'PEER_KEY_MISMATCH', `Node "${node_id}" is a peer of this node under another key. Its operator decides; nothing was admitted.`));
            return;
        }
        // Nor a peer the operator is removing or has removed: it comes back by the operator's act, a new code
        // or an approval, never by an open join, an open role or a code a person made for their own node
        // (Jouni, 2026-12-23; services/peer/origin.ts removedByOperator). The same key under another node id is
        // the same server: a peer parked or on its way out under that key keeps the new name waiting too, unless
        // a network withdrew it and it could come back under its own id by this same admission.
        const comesBackBy = opensNetwork ? { network: opensNetwork, open: true } : networkInvite?.owner ? { network: networkInvite.network, owner: networkInvite.owner } : null;
        const parkedUnderKey = async (): Promise<boolean> => {
            for (const p of peers.values()) {
                if (p.publicKey !== public_key || !OPERATOR_PARKED.has(p.status)) continue;
                if (p.status !== 'suspended' || !comesBackBy || !await mayRejoinNetwork(storage, p.nodeId, public_key, comesBackBy)) return true;
            }
            return false;
        };
        const stoppedHere = existingPeer?.status === 'depeering'
            || (!existingPeer && (!!opensNetwork || !!networkInvite?.owner || config.federationOpenJoin)
                && (await parkedUnderKey() || await removedByOperator(storage, { nodeId: node_id, publicKey: public_key })));
        // A private peer on its way out is not named to a stranger: with a valid code the operator is asked.
        const asksOfHidden = hidden && existingPeer!.status === 'depeering' && !!networkInvite?.owner && !operatorAllowed;
        if ((opensNetwork || networkInvite?.owner) && stoppedHere && !hidden) {
            res.status(409).json(error(config.nodeId, 'CONFLICT', `The operator of this node ${existingPeer ? 'stopped' : 'ended'} the peering with "${node_id}". Ask them for a new code.`));
            return;
        }
        // Nor one that takes the id of a member of another network this node is in: its link would be this
        // node's word on whose id that is (network/node-keys.ts). Asked once, for whichever admission comes.
        let asked: ReturnType<typeof newcomerKeyRefusal> | null = null;
        const knownElsewhere = (via: string) => (asked ??= existingPeer
            ? Promise.resolve(null) : newcomerKeyRefusal({ storage, config, peers }, { node: node_id, key: public_key, via, joins: opensNetwork ?? undefined }));
        const refuseElsewhere = (r: NonNullable<Awaited<ReturnType<typeof newcomerKeyRefusal>>>) => {
            res.status(r.status).json(error(config.nodeId, r.code, r.message));
        };
        const openRefusal = opensNetwork ? await knownElsewhere('open-network') : null;
        if (openRefusal) { refuseElsewhere(openRefusal); return; }
        if (await rowMoved() || linkNow() !== linkThen) { refuseMoved(); return; }
        if (opensNetwork && !existingPeer && tooMany(req, res)) return;
        const openJoin = opensNetwork ? await openJoinInvite(storage, opensNetwork) : null;
        if (openJoin && !openJoin.ok) { res.status(openJoin.status).json(error(config.nodeId, openJoin.code, openJoin.message)); return; }
        const invited: Awaited<ReturnType<typeof consumeLinkInvite>> = openJoin?.ok
            ? { ok: true, tier: openJoin.tier, invite: { id: `open-${opensNetwork}`, tier: openJoin.tier, createdBy: 'open-join', createdAt: now, expiresAt: now, ...openJoin.invite } }
            // A private peer's link that is in use: a valid invite asks the operator, at the invite's own tier.
            : await consumeLinkInvite(storage, invite_token, node_id, {
                linkStands: (linkStands && hidden) || asksOfHidden, publicKey: public_key, heldKey: existingPeer?.publicKey,
                heldUnderAnotherKey: async () => heldUnderAnotherKey || !!await knownElsewhere('invite') || linkNow() !== linkThen,
            });
        if (linkNow() !== linkThen) { refuseMoved(); return; }
        // An invite that names no node does not replace a peer held under another key on its own: the
        // replacement waits as a pending request the operators allow with one press, and the invite is
        // used only then (services/federation/replace-ask.ts; secaudit2026oct26). An invite that names this
        // node goes straight through below.
        // With no peer of that id here, another network named it: there is no link to replace, and the
        // operator makes a code that names the node when the newcomer is right. The invite stays unused.
        const inviteRefusal = !invited.ok && invited.reason === 'held' && !heldUnderAnotherKey ? await knownElsewhere('invite') : null;
        if (inviteRefusal) { refuseElsewhere(inviteRefusal); return; }
        if (!invited.ok && invited.reason === 'held') {
            const waiting = await askPeerReplacement({ storage, config }, {
                inviteKey: invited.key, invite: invited.invite, nodeId: node_id, nodeUrl: node_url,
                publicKey: public_key, held: existingPeer!, message: boundedNote(message),
            });
            res.status(202).json(success(config.nodeId, {
                request_id: waiting.requestId,
                status: 'pending',
                message: hidden ? 'Peer introduction received. Awaiting operator approval.'
                    : `This server holds ${node_id} as a peer under another key. Its operator decides whether this node takes that place; the invite is used only if they allow it.`,
            }, [
                { description: 'Check introduction status', method: 'GET', url: `/v1/federation/peer/introduce/${waiting.requestId}/status` },
            ]));
            return;
        }

        // Null when it could not be read: then nobody joins by themselves, and the introduction waits for the operator.
        const policy = await readPolicyOrNull(storage);
        // A minimum above v1 is compared with the version the peer's card states (peer-version.ts, Core FED-12).
        // The card is read only when nothing but the version decides, and after the address was counted,
        // because an unsigned-in caller names where this node sends the request.
        const min = policy?.auto_admit.min_protocol_version;
        const versionDecides = !invited.ok && config.federationOpenJoin && !stoppedHere && !hidden && !heldUnderAnotherKey
            && asksForVersion(min) && evaluateAutoAdmit({ node_url, protocol_version: min }, policy).allowed;
        if (versionDecides && !existingPeer && tooMany(req, res)) return;
        const protocol_version = versionDecides
            ? await newcomerVersion({ nodeId: node_id, url: node_url, publicKey: public_key }, min, config.federationTimeoutMs) : undefined;
        const policyAdmit = evaluateAutoAdmit({ node_url, protocol_version }, policy);
        // An open join admits whoever signs. It may not replace a peer that holds this node id under
        // another key, offline or leaving as it may be: that is somebody else's link. An invite is this
        // operator's decision for this node id and may; a pending request leaves the row alone.
        if (!invited.ok && config.federationOpenJoin && policyAdmit.allowed && heldUnderAnotherKey && !hidden) {
            reportHeld('open-join');
            res.status(409).json(error(config.nodeId, 'PEER_KEY_MISMATCH',
                `Node "${node_id}" is a peer of this node under another key. Its operator decides; nothing was admitted.`));
            return;
        }
        // A peer the operator stopped or removed is not let in by the open join either: its introduction waits
        // for the operator as a pending request (security review portion 46, F-e5a98c4c2a; Jouni, 2026-12-23).
        const opensItself = config.federationOpenJoin && policyAdmit.allowed && !stoppedHere && !hidden;
        const visitorRefusal = !invited.ok && opensItself ? await knownElsewhere('open-join') : null;
        if (visitorRefusal) { refuseElsewhere(visitorRefusal); return; }
        if (invited.ok || opensItself) {
            // An open join leaves a peer that nobody approved, so new ones are bounded as the requests are:
            // per address and hour, and per day (services/federation/introduction.ts).
            if (!invited.ok && !existingPeer) {
                if (tooMany(req, res)) return;
                if (!await countOpenJoin(storage)) {
                    res.status(429).json(error(config.nodeId, 'OPEN_JOIN_LIMIT', `This node took ${OPEN_JOINS_PER_DAY} new nodes by its open join today, the most it takes in a day. Try again tomorrow, or ask its operator for an invite.`));
                    return;
                }
            }
            // A peer that was only down comes back with its own key: its row keeps the tier and the permissions
            // the operator set, and only an invite the operator made decides them anew.
            // A home computer that comes as a server of its own starts anew: its row says how it was joined.
            const comesFromHome = !!existingPeer && isHomePeer(existingPeer);
            const keepsRow = !comesFromHome && (wasDown || existingPeer?.status === 'offline') && existingPeer!.publicKey === public_key
                && (!invited.ok || !!opensNetwork || !!networkInvite?.owner);
            const operatorsOwn = keepsRow && invited.ok && await setByOperator(storage, config, existingPeer!);
            // Asked before the admission makes this node a member. What the networks applied before is on record already.
            const networkMade = operatorsOwn && await networkMadeRow(storage, config, node_id);
            if (await rowMoved() || linkNow() !== linkThen) { refuseMoved(); return; }
            // A network code: the role decides the tier and the flags, and the answer carries the
            // membership credential (services/federation/network/admission.ts).
            const admission = invited.ok && invited.invite.network
                ? await admitToNetwork(storage, config, invited.invite, { nodeId: node_id, nodeUrl: node_url, publicKey: public_key })
                : null;
            if (admission && !admission.ok) {
                res.status(admission.status).json(error(config.nodeId, admission.code, admission.message));
                return;
            }
            const admitTier: PeerTier = keepsRow ? coerceTier(existingPeer!.tier) : admission ? admission.tier : invited.ok ? invited.tier : 'visiting';
            if (linkNow() !== linkThen) {
                // This admission issued a credential to another key than the one on the link that is there now.
                const other = peers.get(node_id)?.publicKey;
                if (admission?.issued && other && other !== public_key) await revokeMember(storage, config, admission.answer.id, node_id, admission.issued);
                refuseMoved();
                return;
            }
            // Its join ends whole, with its connection and the record of its account.
            if (comesFromHome) await removePeer({ config, storage, peers }, node_id, { emergency: true, reason: 'replaced' });
            const back = { url: node_url as string, status: 'active' as const, lastSeen: now };
            const admittedPeer: PeerInfo = keepsRow ? { ...peers.get(node_id)!, ...back } : {
                nodeId: node_id,
                publicKey: public_key,
                addedAt: now,
                ...back,
                ...(admission ? admission.flags : deriveTierFlags(admitTier)),
                tier: admitTier,
                ...staysPrivate(existingPeer),
            };
            peers.set(node_id, admittedPeer);
            // Past every refusal now: retire the re-introducible (depeering/offline) row so the new
            // admission replaces it cleanly. Deferred to here on purpose (invariant 14), and only on an
            // admission: until 2026-10-01 it ran before the pending branch too, so any caller who signed
            // an introduction with a key of their own deleted a peer that was offline for a moment.
            if (keepsRow) {
                if (await storage.saveFederationPeer(admittedPeer, { fields: ['url', 'status', 'lastSeen'], heldKey: public_key, whileStatus: [...LIVENESS_RECOVERABLE] }) === false) {
                    // Another process removed or parked it meanwhile; that stands, and the list is read again on its event.
                    peers.set(node_id, existingPeer!);
                    refuseMoved();
                    return;
                }
            } else if (existingPeer) await replaceStoredPeer(storage, admittedPeer);
            else await storage.saveFederationPeer(admittedPeer);
            // The row gets what every network that links the two gives it, this admission included
            // (services/federation/network/relations.ts, finding L4 of federation phase 4). A link the
            // operator made themselves keeps its rights; what the network gives is noted beside it, so a later
            // change of the rules can only tighten that link (network/links.ts).
            // A visitor that an open join left as it came gets the relation of a role that gives more.
            if (admission) {
                const given = appliedOf({ tier: admission.tier, flags: admission.flags });
                const untouched = operatorsOwn && plainVisitor(existingPeer!);
                if (untouched && tierRank(admission.tier) > tierRank('visiting')) {
                    await recordApplied(storage, node_id, VISITOR);
                    await applyNetworkRelations({ storage, peers, config }, node_id);
                } else if (!operatorsOwn) await applyNetworkRelations({ storage, peers, config }, node_id, { prior: given, newRow: !keepsRow });
                else if (!networkMade) await recordApplied(storage, node_id, untouched ? given : { ...given, own: true });
            }
            // A new member of a network with an AIMEAT group joins the group now, not at the next round
            // (services/federation-admin/network-distribution.ts). Not awaited: the answer does not wait on it.
            if (admission) void syncAllNetworkGroups({ storage, config, peers });

            // Record the (auto-approved) request for audit + reciprocal auto-add on key exchange.
            await storage.createPeeringRequest({
                id,
                fromNodeUrl: node_url,
                fromNodeId: node_id,
                toNodeId: config.nodeId,
                targetUrl: node_url,
                publicKey: public_key,
                message: boundedNote(message),
                status: 'auto_approved',
                // The tier this admission was for. The key-exchange auto-add reads it, so a de-peered
                // link cannot come back one rung higher than it was let in at.
                tier: admitTier,
                createdAt: now,
                updatedAt: now,
            });

            const keyExchange = await performKeyExchange(node_url, config, storage, node_id, admittedPeer.publicKey || undefined)
                .catch(() => ({ success: false }));

            res.status(200).json(success(config.nodeId, {
                request_id: id,
                status: 'active',
                tier: peers.get(node_id)?.tier ?? admitTier,
                key_exchange: keyExchange.success ? 'completed' : 'failed',
                ...(admission ? { network: admission.answer } : {}),
                message: admission
                    ? `Joined the network "${admission.answer.name}" as ${admission.answer.role}. Show the membership credential to another member to connect to it.`
                    : keepsRow
                    ? `This server is a peer here already and its link is active again, at the tier it had (${admitTier}).`
                    : admitTier === 'contact'
                    ? 'Linked for messages. Direct messages cross this link and nothing else does: no catalogue, no memory, no routing, and neither node is listed in the public directory of the other.'
                    : 'Joined as a visiting node. Browse the catalogue and request work; ask the operator to promote you to a full member.',
            }, [
                { description: 'Browse the federation directory', method: 'GET', url: '/v1/federation/directory' },
            ]));
            emitChange('federation');
            return;
        }

        // An unsigned-in caller stores a row here, so the rows one address leaves are bounded per hour
        // (federation.introductions_per_hour, 0 for no limit), and a repeat from the same node id and
        // key replaces its waiting request instead of adding one (secaudit2026oct26).
        if (tooMany(req, res)) return;
        // The operator hears that the request names an id held under another key; the request shows both keys.
        reportHeld('introduce');
        // A request nobody answered in federation.peering_request_days expires before a new one is
        // stored, so the table holds only requests still waiting (secaudit2026oct26 round 8c).
        await sweepExpiredPeeringRequests(storage, config);
        const earlier = (await storage.listPeeringRequests('pending'))
            .filter(r => r.fromNodeId === node_id && r.publicKey === public_key);
        // The same node, key and address again: its waiting request stands, under the id the node
        // already polls. A new address replaces it, so the operator approves the address in use.
        const same = earlier.find(r => r.fromNodeUrl === node_url);
        if (same) {
            res.status(202).json(success(config.nodeId, {
                request_id: same.id,
                status: 'pending',
                message: 'Peer introduction received. Awaiting operator approval.',
            }, [
                { description: 'Check introduction status', method: 'GET', url: `/v1/federation/peer/introduce/${same.id}/status` },
            ]));
            return;
        }

        // SECURITY: Never auto-approve — always create pending request for operator review
        await storage.createPeeringRequest({
            id,
            fromNodeUrl: node_url,
            fromNodeId: node_id,
            toNodeId: config.nodeId,
            targetUrl: node_url,
            publicKey: public_key,
            message: boundedNote(message),
            status: 'pending',
            createdAt: now,
            updatedAt: now,
        });
        for (const r of earlier) await storage.deletePeeringRequest(r.id);

        res.status(202).json(success(config.nodeId, {
            request_id: id,
            status: 'pending',
            message: 'Peer introduction received. Awaiting operator approval.',
        }, [
            { description: 'Check introduction status', method: 'GET', url: `/v1/federation/peer/introduce/${id}/status` },
        ]));
        emitChange('federation');
    });

    // GET /v1/federation/peer/introduce/:id/status — check introduction status (no auth, request_id acts as bearer)
    router.get('/v1/federation/peer/introduce/:id/status', async (req, res) => {
        const id = req.params.id as string;
        const request = await storage.getPeeringRequest(id);
        if (!request) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Introduction request not found: ${id}`));
            return;
        }
        if (peeringRequestExpired(request, config)) {
            await storage.deletePeeringRequest(id);
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', expiredRequestMessage(id, config.federationPeeringRequestDays)));
            return;
        }

        res.json(success(config.nodeId, {
            request_id: request.id,
            status: request.status,
        }));
    });

    // POST /v1/federation/peer/request — request peering (operator auth)
    router.post('/v1/federation/peer/request', requireAuth(), requireOperator(storage), validateBody(PeeringRequestSchema, config.nodeId), async (req, res) => {
        const { target_url, target_node_id, public_key, message } = req.body ?? {};

        const schemeRefusal = peerUrlRefusal(config, target_url);
        if (schemeRefusal) { res.status(400).json(error(config.nodeId, schemeRefusal.code, schemeRefusal.message)); return; }

        // Extension hook: pre_federation_peer
        const hookResult = await executeHooks(config, storage, 'pre_federation_peer', { target_url, target_node_id });
        if (!hookResult.allowed) {
            res.status(403).json(error(config.nodeId, 'HOOK_REJECTED', hookResult.reason ?? 'Peering denied by extension hook'));
            return;
        }

        const id = `peer-req-${randomBytes(8).toString('hex')}`;
        const now = new Date().toISOString();

        // NO KEY MEANS THE FIELD IS ABSENT, not present and empty. This is the OUTBOUND direction —
        // we are asking to peer with a node whose key we have usually not been told yet — so having
        // nothing to record is normal here, and `publicKey: ''` said something different and false:
        // that a key was recorded and it is the empty string. Every gate downstream then has to
        // special-case the empty string, and the whole keyless-peer class is made of code that did
        // not. `absent` and `present and empty` are different facts and only one of them is true.
        const requestKey = typeof public_key === 'string' ? public_key.trim() : '';
        await storage.createPeeringRequest({
            id,
            fromNodeUrl: target_url,
            fromNodeId: config.nodeId,
            toNodeId: target_node_id ?? 'unknown',
            targetUrl: target_url,
            ...(requestKey ? { publicKey: requestKey } : {}),
            message: message ?? '',
            status: 'pending',
            createdAt: now,
            updatedAt: now,
        });

        res.status(201).json(success(config.nodeId, {
            request_id: id,
            target_url,
            status: 'pending',
            created_at: now,
        }, [
            { description: 'Check request status', method: 'GET', url: `/v1/federation/peer/request/${id}/status` },
        ]));
        emitChange('federation');
    });

    // GET /v1/federation/peer/request/:id/status — check peering request status. The request is the
    // operator's own, made by the operator-only POST above, so it is read by the operator alone.
    router.get('/v1/federation/peer/request/:id/status', requireAuth(), requireOperator(storage), async (req, res) => {
        const id = req.params.id as string;
        const request = await storage.getPeeringRequest(id);
        if (!request) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Peering request not found: ${id}`));
            return;
        }

        res.json(success(config.nodeId, {
            id: request.id,
            from_node_id: request.fromNodeId,
            to_node_id: request.toNodeId,
            target_url: request.targetUrl,
            status: request.status,
            created_at: request.createdAt,
            updated_at: request.updatedAt,
        }));
    });

    // POST /v1/federation/test — test federation readiness of a target node
    router.post('/v1/federation/test', requireAuth(), requireOperator(storage), async (req, res) => {
        const { target_url } = req.body ?? {};
        if (!target_url) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'target_url is required'));
            return;
        }

        const schemeRefusal = peerUrlRefusal(config, target_url);
        if (schemeRefusal) { res.status(400).json(error(config.nodeId, schemeRefusal.code, schemeRefusal.message)); return; }

        // SSRF validation: block requests to private/reserved IPs
        const urlCheck = await validateOutboundUrl(target_url);
        if (!urlCheck.valid) {
            res.status(400).json(error(config.nodeId, 'INVALID_URL', urlCheck.reason ?? 'URL validation failed'));
            return;
        }

        // Test connectivity by checking well-known endpoint
        const checks: Record<string, { passed: boolean; detail: string }> = {};

        try {
            // safeFetch, not fetch: validateOutboundUrl above checks the initial URL, but a plain
            // fetch would still follow a 3xx into an internal host without re-validating. safeFetch
            // re-checks every redirect hop (CodeQL js/request-forgery, AI-triage 2026-08-23).
            const response = await safeFetch(`${target_url}/.well-known/aimeat`, {
                signal: AbortSignal.timeout(5000),
            });
            checks['well_known'] = {
                passed: response.ok,
                detail: response.ok ? 'Node responds to discovery' : `HTTP ${response.status}`,
            };

            if (response.ok) {
                const data = await response.json() as { data?: { protocol?: string } };
                checks['protocol'] = {
                    passed: data?.data?.protocol === 'aimeat',
                    detail: data?.data?.protocol === 'aimeat' ? 'AIMEAT protocol confirmed' : 'Not an AIMEAT node',
                };
            }
        } catch (e) {
            checks['well_known'] = {
                passed: false,
                detail: `Connection failed: ${(e as Error).message}`,
            };
        }

        const allPassed = Object.values(checks).every(c => c.passed);

        res.json(success(config.nodeId, {
            target_url,
            ready: allPassed,
            checks,
            tested_at: new Date().toISOString(),
        }));
        emitChange('federation');
    });
}
