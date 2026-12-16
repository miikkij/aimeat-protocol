/**
 * @file src/routes/federation-peer/introduce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation peer directory + node-to-node introduction/handshake routes (directory,
 *   service-summary, signed introduce, peering-request CRUD, readiness test). Extracted from federation-peer.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-16 — open_network: a node joins a network's open role with no code (federation phase C.4).
 *   2026-12-16 — A node the network withdrew, whose link here is parked under the same key, comes back with a new code of a network this node runs (federation phase C.1).
 *   2026-12-15 — GET /v1/federation/peer/request/:id/status asks requireOperator, as the POST that makes
 *     the request does: a signed-in owner who is not the operator read the request's addresses and state.
 *   2026-12-14 — A node admitted to a network gets the sum of what every network that links the two
 *     gives (services/federation/network/relations.ts, finding L4 of federation phase 4).
 *   2026-12-13 — A node admitted to a network with an AIMEAT group joins the group at once
 *     (services/federation/network/distribution.ts, federation phase 3).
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
 *     404 for an expired request and deletes it (services/peering-request-expiry.ts; secaudit2026oct26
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

import type { Router } from 'express';
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { executeHooks } from '../../services/hooks.js';
import { PeeringRequestSchema, validateBody } from '../../models/schemas.js';
import type { PeerInfo } from '../../services/federation.js';
import { verify, ed25519PublicKeyProblem } from '../../auth/keypair.js';
import {
    signedMessageRefusalOnNode, audienceRefusal, pinnedRefusal, federationPeerProofPin, signedGetRefusal, SERVICE_SUMMARY_PURPOSE,
} from '../../services/signed-node-request.js';
import { validateOutboundUrl, safeFetch } from '../../utils/url-validator.js';
import { emitChange } from '../../services/event-bus.js';
import { performKeyExchange } from '../../services/federation/helpers.js';
import { computeServiceSummary } from '../../utils/service-summary.js';
import { deriveTierFlags, type PeerTier } from '../../services/federation/tiers.js';
import { consumeLinkInvite, peekInviteNetwork } from '../../services/link-invites.js';
import { admitToNetwork, mayRejoinNetwork, openJoinInvite } from '../../services/federation/network/admission.js';
import { applyNetworkRelations } from '../../services/federation/network/relations.js';
import { appliedOf } from '../../services/federation/network/links.js';
import { syncAllNetworkGroups } from '../../services/federation/network/distribution.js';
import { getHubNetwork } from '../../services/federation/network/store.js';
import { getActivePolicy, evaluateAutoAdmit } from '../../services/network-policy.js';
import { logger } from '../../utils/logger.js';
import { reportPeerIncident } from '../../services/peer/incidents.js';
import { peerUrlRefusal } from '../../services/peer/url-policy.js';
import { selfNodeIdMessage } from '../../services/federation/peer-gate.js';
import { askPeerReplacement } from '../../services/peer/replace-ask.js';
import { sweepExpiredPeeringRequests, peeringRequestExpired, expiredRequestMessage } from '../../services/peering-request-expiry.js';
import { unsignedServiceSummaryAccepted, UNSIGNED_SERVICE_SUMMARY_REMOVED_IN } from '../../config/federation.js';
import { pqPeerRefusal } from '../../services/federation/pq-peer.js';
import type { PqSignedRequest } from '../../auth/pq-request.js';

/** Peers whose unsigned service summary request was answered since this process started, logged once each. */
const unsignedSummaryPeersLogged = new Set<string>();

/** The longest introduction note stored, the bound the outbound peering request has (PeeringRequestSchema). */
const INTRODUCTION_NOTE_MAX = 10_000;
/** The window the per-address bound on introductions counts in. */
const INTRODUCTION_WINDOW_MS = 3_600_000;
/** Addresses remembered at once by that bound; the oldest goes first past it. */
const INTRODUCTION_ADDRESSES_MAX = 10_000;

/** An introduction's note as stored: a string is cut to the bound, anything else is kept as it was. */
function boundedNote(message: unknown): string {
    if (typeof message === 'string') return message.slice(0, INTRODUCTION_NOTE_MAX);
    return (message ?? '') as string;
}

export function registerIntroduceRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    // Per node: when each address left a pending peering request in the last hour.
    const introductionsByAddress = new Map<string, number[]>();

    /**
     * Seconds until `address` may leave another pending request, or null when it may now (and the
     * request is counted). `limit` 0 is no limit (secaudit2026oct26, unbounded pending peering requests).
     */
    const introductionWait = (address: string, limit: number): number | null => {
        if (!limit || limit <= 0) return null;
        const now = Date.now();
        const recent = (introductionsByAddress.get(address) ?? []).filter(t => t > now - INTRODUCTION_WINDOW_MS);
        if (recent.length >= limit) {
            introductionsByAddress.set(address, recent);
            return Math.max(1, Math.ceil((recent[0] + INTRODUCTION_WINDOW_MS - now) / 1000));
        }
        recent.push(now);
        introductionsByAddress.delete(address);
        introductionsByAddress.set(address, recent);
        while (introductionsByAddress.size > INTRODUCTION_ADDRESSES_MAX) {
            const oldest = introductionsByAddress.keys().next().value;
            if (oldest === undefined) break;
            introductionsByAddress.delete(oldest);
        }
        return null;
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
        // (Core 2026-11 FED-08; QA audit S6-09). The header alone was the whole gate before, the
        // finding templates.ts closed for the template listing in 2026-08.
        const timestamp = req.headers['x-timestamp'] as string | undefined;
        const signature = req.headers['x-signature'] as string | undefined;
        // THE ONE-RELEASE WINDOW (decision 2026-10-16). Through node 4.0.4 a peer on 4.0.2 or older,
        // which sends x-source-node alone, is still answered. The version is the one that peer named
        // in its own signed heartbeat (the ping route writes peer.softwareVersion after the signature
        // verified), never a claim this request makes; a peer of unknown or newer version is refused.
        if (!timestamp && !signature && unsignedServiceSummaryAccepted(peer.softwareVersion)) {
            if (!unsignedSummaryPeersLogged.has(peer.nodeId)) {
                unsignedSummaryPeersLogged.add(peer.nodeId);
                logger.warn('Service summary answered to an unsigned request from a peer on an older version', {
                    peer: peer.nodeId, peer_version: peer.softwareVersion, signed_only_from: UNSIGNED_SERVICE_SUMMARY_REMOVED_IN,
                });
            }
            res.json(success(config.nodeId, await computeServiceSummary(config, storage)));
            return;
        }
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
            timestamp, signature, publicKey: peer.publicKey, thisNodeId: config.nodeId, required: config.federationAudienceRequired,
        });
        if (refusal) { res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message)); return; }

        const summary = await computeServiceSummary(config, storage);
        res.json(success(config.nodeId, summary));
    });

    // POST /v1/federation/peer/introduce — unauthenticated "knock on the door" for joining nodes
    // SECURITY: Requires cryptographic signature + operator approval (never auto-approve)
    router.post('/v1/federation/peer/introduce', async (req, res) => {
        const { node_id, node_url, public_key, role, message, signature, timestamp, invite_token, open_network } = req.body ?? {};
        // No code, a network this node runs whose rules have an open role (federation phase C.4).
        const opensNetwork = !invite_token && typeof open_network === 'string' && open_network.length >= 2 && open_network.length <= 48 ? open_network : null;

        if (!node_id || !node_url || !public_key || !role) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'node_id, node_url, public_key, and role are required'));
            return;
        }

        if (role !== 'contributor' && role !== 'operator') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'role must be "contributor" or "operator"'));
            return;
        }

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
            publicKey: public_key, thisNodeId: config.nodeId, required: config.federationAudienceRequired, provenSince,
        })) ?? await signedMessageRefusalOnNode(node_id, timestamp, signature);
        if (replayed) { res.status(replayed.status).json(error(config.nodeId, replayed.code, replayed.message)); return; }

        // Check if already a peer (allow re-introduction if depeering/offline). This is a pure
        // refusal — it deletes nothing, so it stays early. The DELETE of a re-introducible
        // (depeering/offline) row is a write and is deferred until every refusal below has passed
        // (invariant 14): a rejected re-introduction must not destroy the existing link (audit
        // AI-triage 2026-08-23).
        const existingPeer = peers.get(node_id);
        // The caller holds `public_key` (it signed with it). An existing peer under another key is a
        // node id this node holds for someone else, and its operator hears of it (peer-incidents.ts).
        const heldUnderAnotherKey = !!existingPeer && !!existingPeer.publicKey && existingPeer.publicKey !== public_key;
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
        const rejoinsNetwork = !!existingPeer && existingPeer.status === 'suspended' && existingPeer.publicKey === public_key
            && (opensNetwork ? await mayRejoinNetwork(storage, node_id, public_key, { network: opensNetwork, open: true })
                : !!rejoinCode && await mayRejoinNetwork(storage, node_id, public_key, { network: rejoinCode.network, owner: rejoinCode.owner }));
        if (existingPeer && existingPeer.status !== 'depeering' && existingPeer.status !== 'offline' && !rejoinsNetwork) {
            reportHeld('introduce');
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
        const openJoin = opensNetwork ? await openJoinInvite(storage, opensNetwork) : null;
        if (openJoin && !openJoin.ok) { res.status(openJoin.status).json(error(config.nodeId, openJoin.code, openJoin.message)); return; }
        const invited: Awaited<ReturnType<typeof consumeLinkInvite>> = openJoin?.ok
            ? { ok: true, tier: openJoin.tier, invite: { id: `open-${opensNetwork}`, tier: openJoin.tier, createdBy: 'open-join', createdAt: now, expiresAt: now, ...openJoin.invite } }
            : await consumeLinkInvite(storage, invite_token, node_id, { heldUnderAnotherKey });
        // An invite that names no node does not replace a peer held under another key on its own: the
        // replacement waits as a pending request the operators allow with one press, and the invite is
        // used only then (services/peer/replace-ask.ts; secaudit2026oct26). An invite that names this
        // node goes straight through below.
        if (!invited.ok && invited.reason === 'held') {
            const asked = await askPeerReplacement({ storage, config }, {
                inviteKey: invited.key, invite: invited.invite, nodeId: node_id, nodeUrl: node_url,
                publicKey: public_key, held: existingPeer!, message: boundedNote(message),
            });
            res.status(202).json(success(config.nodeId, {
                request_id: asked.requestId,
                status: 'pending',
                message: `This server holds ${node_id} as a peer under another key. Its operator decides whether this node takes that place; the invite is used only if they allow it.`,
            }, [
                { description: 'Check introduction status', method: 'GET', url: `/v1/federation/peer/introduce/${asked.requestId}/status` },
            ]));
            return;
        }

        const policy = await getActivePolicy(storage);
        const policyAdmit = evaluateAutoAdmit({ node_url }, policy);
        // An open join admits whoever signs. It may not replace a peer that holds this node id under
        // another key, offline or leaving as it may be: that is somebody else's link. An invite is this
        // operator's decision for this node id and may; a pending request leaves the row alone.
        if (!invited.ok && config.federationOpenJoin && policyAdmit.allowed && heldUnderAnotherKey) {
            reportHeld('open-join');
            res.status(409).json(error(config.nodeId, 'PEER_KEY_MISMATCH',
                `Node "${node_id}" is a peer of this node under another key. Its operator decides; nothing was admitted.`));
            return;
        }
        if (invited.ok || (config.federationOpenJoin && policyAdmit.allowed)) {
            // A network code: the role decides the tier and the flags, and the answer carries the
            // membership credential (services/federation/network/admission.ts).
            const admission = invited.ok && invited.invite.network
                ? await admitToNetwork(storage, config, invited.invite, { nodeId: node_id, nodeUrl: node_url, publicKey: public_key })
                : null;
            if (admission && !admission.ok) {
                res.status(admission.status).json(error(config.nodeId, admission.code, admission.message));
                return;
            }
            const admitTier: PeerTier = admission ? admission.tier : invited.ok ? invited.tier : 'visiting';
            // Past every refusal now: retire the re-introducible (depeering/offline) row so the new
            // admission replaces it cleanly. Deferred to here on purpose (invariant 14), and only on an
            // admission: until 2026-10-01 it ran before the pending branch too, so any caller who signed
            // an introduction with a key of their own deleted a peer that was offline for a moment.
            if (existingPeer) {
                peers.delete(node_id);
                await storage.deleteFederationPeer(node_id);
            }

            const admittedPeer: PeerInfo = {
                nodeId: node_id,
                url: node_url,
                publicKey: public_key,
                status: 'active',
                addedAt: now,
                lastSeen: now,
                ...(admission ? admission.flags : deriveTierFlags(admitTier)),
                tier: admitTier,
            };
            peers.set(node_id, admittedPeer);
            await storage.saveFederationPeer(admittedPeer);
            // The row gets what every network that links the two gives it, this admission included
            // (services/federation/network/relations.ts, finding L4 of federation phase 4).
            if (admission) await applyNetworkRelations({ storage, peers, config }, node_id, { prior: appliedOf({ tier: admission.tier, flags: admission.flags }) });
            // A new member of a network with an AIMEAT group joins the group now, not at the next round
            // (services/federation/network/distribution.ts). Not awaited: the answer does not wait on it.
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
                tier: admitTier,
                key_exchange: keyExchange.success ? 'completed' : 'failed',
                ...(admission ? { network: admission.answer } : {}),
                message: admission
                    ? `Joined the network "${admission.answer.name}" as ${admission.answer.role}. Show the membership credential to another member to connect to it.`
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
        const wait = introductionWait(req.ip ?? '', config.federationIntroductionsPerHour);
        if (wait !== null) {
            res.setHeader('Retry-After', String(wait));
            res.status(429).json(error(config.nodeId, 'TOO_MANY_INTRODUCTIONS',
                `This address has left as many peering requests this hour as this node takes. Try again in ${wait} seconds; the requests already sent wait for the operator.`,
                429, { retry_after_seconds: wait }));
            return;
        }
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
