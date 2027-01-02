/**
 * @file src/routes/federation-sync/catalogue-trust.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation catalogue sync (signed upsert of peer actions) + trust-advisory routes
 *   (warning/suspend/ban with tier demotion and peer purge). Extracted from federation-sync.ts to satisfy max-file-lines.
 * @version-history
 *   2027-01-02 — The operator's own advisory refuses a target_node, reason or evidence_hash that is not text,
 *     400 INVALID_INPUT.
 *   2026-12-28 — A signed trust notice of a person's home computer is refused (security review, portion 88).
 *   2026-12-24 — A ban removes the peer through removePeer (services/federation/peer-remove.ts), as every
 *     other removal: its work is cancelled, its stored copies go, and a home computer's join ends.
 *   2026-12-23 — The catalogue sync's storing moved to services/federation/peer-actions.ts: a maximum
 *     per peer, the shape of each action, the source always the signing node, and an action the peer
 *     withdrew deleted (`removed`, `resync_required`). A ban ends the link as the emergency removal
 *     does (security review portion 48).
 *   2026-11-15 — The catalogue sync keeps only actions whose provider_gaii is on the signing
 *     source_node; the others are skipped and listed in the answer's `rejected` with a reason (the
 *     field is present only when one was skipped), and the rest of the sync proceeds (audit 2026-11 M130).
 *   2026-11-05 — The catalogue sync and the signed trust notice declare the 'federation-peer' credential strategy, which verifies the peer and its signature in the same order with the same refusals; an unsigned notice still passes on to the operator's door (codebase analysis 2026-11-03, decision 2 of 2026-11-05).
 *   2026-11-04 — The single use of a signed trust notice is spent in the node's storage (signedMessageRefusalOnNode), so another process refuses a replay too (codebase analysis 2026-11-03, HA stage 2).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.5.2 — 2026-10-23 — A ban that removes the peer also revokes its approved peering requests, so a key
 *     exchange cannot re-admit it (Core FED-15; secaudit2026oct22).
 *   v1.5.1 — 2026-10-18 — A peer's trust notice is stored on the version read (setMemoryIfVersion), and
 *     a new one is claimed with createMemoryIfAbsent and MAX_RECEIVED_PER_PEER counted after the claim.
 *   v1.5.0 — 2026-10-16 — POST /v1/federation/trust-advisory takes a signed notice from a peer (gatePeer,
 *     the peer's signature, the audience proof, once) and stores it for the operator without acting on
 *     it; the operator's own advisory is stored too (a warning answered 201 and stored nothing), and its
 *     ban and suspend writes are awaited instead of fire-and-forget (QA audit S6-06).
 *   v1.4.0 — 2026-10-11 — A synced action's pricing is its pacing amount: toll_morsels from a 4.x peer, base_morsels from a 3.x peer (actionPricingFromPeer). A morsel is pacing, not a price.
 *   v1.3.0 — 2026-10-10 — A peer that has once sent a verified delivery proof is held to it: a catalogue-sync without one is refused from it whatever AIMEAT_FEDERATION_AUDIENCE_REQUIRED says (pinnedRefusal; secaudit 2026-10-10 I21).
 *   v1.2.0 — 2026-10-06 — catalogue-sync checks a delivery proof: this node named, sent inside five minutes, heard once (deliveryRefusal; secaudit 2026-10 last items, D3).
 *   v1.1.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.0.0 — 2026-07-13 — Extracted from federation-sync.ts (max-file-lines)
 */

import type { Router } from 'express';
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { logger } from '../../utils/logger.js';
import type { PeerInfo } from '../../services/federation.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { badInput, bodyOf, signedJson } from '../../auth/credential-strategies-node.js';
import {
    deliveryRefusal, pinnedRefusal, federationPeerProofPin, audienceRefusal, signedMessageRefusalOnNode,
} from '../../services/signed-node-request.js';
import { TRUST_ADVISORY_TYPES, trustNoticeSignString } from '../../services/federation/trust-notice.js';

/** A node id as nodes write them: letters, digits, dot, dash and underscore. */
const NODE_ID_SHAPE = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_REASON_CHARS = 1000;
/** How many trust notices one peer may have stored here at a time. */
const MAX_RECEIVED_PER_PEER = 50;
import { deriveTierFlags, isHomePeer, tierRank, coerceTier } from '../../services/federation-record/tiers.js';
import { emitChange } from '../../services/event-bus.js';
import { CAS_ATTEMPTS } from '../../services/record-cas.js';
import { revokePeerApprovals } from '../../services/peer/origin.js';
import { storePeerCatalogue, type StoredCatalogue } from '../../services/federation/peer-actions.js';
import { settleAfterStore } from '../../services/federation/peer-end.js';
import { PeerStoreBusy } from '../../services/federation/peer-store-turn.js';
import { removePeer } from '../../services/federation/peer-remove.js';
import { notText } from '../../utils/text-fields.js';

export function registerCatalogueTrustRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    // POST /v1/federation/catalogue-sync — Receive catalogue updates from peer
    // Supports incremental sync: if `since_timestamp` is provided, only actions
    // newer than that timestamp are expected. Existing actions are updated rather
    // than duplicated (upsert by federated ID).
    // P1-11: a signed catalogue sync, the peer and its signature verified by the 'federation-peer'
    // credential strategy (src/auth/credential-strategies-node.ts).
    router.post('/v1/federation/catalogue-sync', acceptCredential('federation-peer', {
        config, peers, storage, capability: 'shareCatalogue', node: (req) => bodyOf(req).source_node,
        before: (req) => {
            const { source_node, actions } = bodyOf(req);
            return !source_node || !Array.isArray(actions) ? badInput('source_node and actions array required') : null;
        },
        unsigned: { when: 'absent', message: 'Missing signature on catalogue-sync request' },
        signed: signedJson('source_node', 'actions', 'since_timestamp', 'catalogue_hash'),
        forged: 'Invalid signature on catalogue-sync request',
    }), async (req, res) => {
        const { source_node, actions: actionList, since_timestamp, catalogue_hash } = req.body ?? {};
        const { peer, signed: catalogueSyncPayload } = credentialOf(req, 'federation-peer');
        // No send time is signed above (since_timestamp is the previous sync), so the delivery proof
        // carries it: this node named, inside five minutes, once (secaudit 2026-10 last items, D3). A
        // peer that has once sent it is held to it (secaudit 2026-10-10 I21).
        const undelivered = await pinnedRefusal(await federationPeerProofPin(storage, peer), req.body, provenSince => deliveryRefusal({
            sourceNode: source_node, signed: catalogueSyncPayload, body: req.body, publicKey: peer.publicKey,
            thisNodeId: config.nodeId, provenSince,
        }));
        if (undelivered) {
            res.status(undelivered.status).json(error(config.nodeId, undelivered.code, undelivered.message));
            return;
        }

        // What is stored, refused and deleted, one implementation (services/federation/peer-actions.ts).
        // A sync that names no earlier one is the peer's whole catalogue.
        let stored: StoredCatalogue;
        try {
            stored = await storePeerCatalogue({ config, storage }, peer.nodeId, actionList as unknown[], !since_timestamp);
        } catch (err) {
            if (!(err instanceof PeerStoreBusy)) throw err;
            res.setHeader('Retry-After', err.retryAfterSec);
            res.status(err.status).json(error(config.nodeId, err.code, err.message));
            return;
        }
        // The peer was stopped, removed or banned while this was stored: these copies go as the others did.
        await settleAfterStore({ config, storage, peers }, peer.nodeId, 'actions');

        res.json(success(config.nodeId, {
            synced: stored.synced,
            updated: stored.updated,
            // Each present only when it happened, so an ordinary sync answers as before.
            ...(stored.removed > 0 ? { removed: stored.removed } : {}),
            ...(stored.rejected.length > 0 ? { rejected: stored.rejected } : {}),
            // A sender of any version takes this by sending its whole catalogue next time.
            ...(stored.resyncRequired ? { resync_required: true } : {}),
            source_node,
            total_received: actionList.length,
            incremental: !!since_timestamp,
            catalogue_hash: catalogue_hash ?? null,
        }));
        emitChange('federation');
    });

    // POST /v1/federation/trust-advisory, first handler: a signed trust notice from a PEER (the
    // emergency removal of a peer with notify_network, or the other operator's advisory; sender in
    // services/federation/trust-notice.ts). It is taken when the body carries a signature; any other
    // request goes on to the operator's handler below (next('route'), the strategy's unsignedPassesOn).
    // The sending peer and its signature are verified by the 'federation-peer' credential strategy.
    //
    // A peer's notice is STORED for this node's operator to read (GET /v1/admin/federation/trust-
    // advisories) and acts on nothing: a peer's word does not ban or demote a third node here. Until
    // 2026-10-16 the sender posted unsigned to the operator-only handler, which refused it (QA audit S6-06).
    router.post('/v1/federation/trust-advisory', acceptCredential('federation-peer', {
        config, peers, storage, capability: null, node: (req) => bodyOf(req).source_node, unsignedPassesOn: true,
        before: (req) => {
            const { source_node, target_node, advisory_type, reason, evidence_hash, timestamp } = bodyOf(req);
            if (typeof source_node !== 'string' || typeof target_node !== 'string' || typeof advisory_type !== 'string'
                || typeof reason !== 'string' || !reason || typeof timestamp !== 'string') {
                return badInput('A signed trust notice needs source_node, target_node, advisory_type, reason and timestamp as text.');
            }
            if (!(TRUST_ADVISORY_TYPES as readonly string[]).includes(advisory_type)) {
                return badInput(`advisory_type must be one of: ${TRUST_ADVISORY_TYPES.join(', ')}`);
            }
            if (!NODE_ID_SHAPE.test(target_node) || reason.length > MAX_REASON_CHARS
                || (evidence_hash !== undefined && evidence_hash !== null && (typeof evidence_hash !== 'string' || evidence_hash.length > 200))) {
                return badInput(`target_node must be a node id, the reason at most ${MAX_REASON_CHARS} characters and evidence_hash at most 200.`);
            }
            return null;
        },
        signed: (req) => {
            const { source_node, target_node, advisory_type, reason, evidence_hash, timestamp } = bodyOf(req) as Record<string, string>;
            return trustNoticeSignString({
                source_node, target_node, advisory_type, reason, evidence_hash: (evidence_hash as string | null | undefined) ?? '', timestamp,
            });
        },
        forged: 'The signature on this trust notice does not verify against the sending peer\'s key.',
    }), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const { source_node, target_node, advisory_type, reason, evidence_hash, timestamp } = body as Record<string, string>;
        const { peer, signed, signature } = credentialOf(req, 'federation-peer');
        // The list holds the word of the servers the operator has as peers. An account holder joined this
        // one, so no notice is taken from it, as none is sent to it (services/federation/trust-notice.ts).
        if (isHomePeer(peer)) {
            res.status(403).json(error(config.nodeId, 'POLICY_DENIED',
                'This node takes trust notices from servers, not from a person\'s home computer. Its person writes to this node\'s operators instead (support@operators).'));
            return;
        }
        const refusal = await audienceRefusal({
            signed, audience: body.audience, audienceSignature: body.audience_signature,
            publicKey: peer.publicKey, thisNodeId: config.nodeId,
        }) ?? await signedMessageRefusalOnNode(source_node, timestamp, signature);
        if (refusal) { res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message)); return; }

        // One stored notice per sending peer, target and kind: a repeat replaces it, and one peer holds at
        // most MAX_RECEIVED_PER_PEER, so a peer cannot fill this node's system namespace.
        //
        // Written on the version that was read: a repeat replaces the stored notice only if it is
        // still the one read, and a new notice is claimed (createMemoryIfAbsent) and the peer's
        // notices counted after the claim, so the bound holds on what is stored when several arrive
        // at once; a claim past it is removed again and refused.
        const systemGaii = `system@${config.nodeId}`;
        const key = `trust_advisory:recv:${source_node}:${target_node}:${advisory_type}`;
        const tooMany = () => res.status(429).json(error(config.nodeId, 'RATE_LIMITED', `This node already holds ${MAX_RECEIVED_PER_PEER} trust notices from your node. Its operator reads them before more are stored.`));
        let record: Record<string, unknown> | null = null;
        for (let attempt = 0; attempt < CAS_ATTEMPTS && !record; attempt++) {
            const existing = await storage.getMemory(systemGaii, key);
            const now = new Date().toISOString();
            const value = {
                id: (existing?.value as { id?: string } | undefined)?.id ?? `adv-${randomBytes(8).toString('hex')}`,
                target_node, advisory_type, reason, evidence_hash: evidence_hash ?? null,
                issued_by: source_node, received_from: source_node, direction: 'received', status: 'received',
                acted: false, created_at: now,
            };
            const next = {
                key, ownerGaii: systemGaii, value, visibility: 'private' as const,
                tags: ['trust_advisory', 'received', `target:${target_node}`, `type:${advisory_type}`, `from:${source_node}`],
                ttlHours: null, version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
            };
            if (existing) {
                if (await storage.setMemoryIfVersion(next, existing.version)) record = value;
                continue;
            }
            if (!await storage.createMemoryIfAbsent(next)) continue;
            const held = await storage.listMemory(systemGaii, { prefix: `trust_advisory:recv:${source_node}:` });
            if (held.length > MAX_RECEIVED_PER_PEER) {
                await storage.deleteMemory(systemGaii, key);
                tooMany();
                return;
            }
            record = value;
        }
        if (!record) {
            res.status(409).json(error(config.nodeId, 'CONFLICT', 'This trust notice changed under every attempt to store it. Send it again.'));
            return;
        }
        logger.warn('Trust notice received from a peer and stored for the operator', { from: source_node, target: target_node, type: advisory_type });

        res.status(201).json(success(config.nodeId, { '@type': 'aimeat:TrustAdvisory', ...record, stored: true }));
        emitChange('federation');
    });

    // POST /v1/federation/trust-advisory, second handler: this node's operator acts on a node here
    // (ban removes the peer, suspend demotes it, warning records it). Every advisory is stored; a
    // warning answered 201 with an id and stored nothing until 2026-10-16 (QA audit S6-06).
    router.post('/v1/federation/trust-advisory', requireAuth(), requireOperator(storage), async (req, res) => {
        const { target_node, advisory_type, reason, evidence_hash } = req.body ?? {};

        if (!target_node || !advisory_type || !reason) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'target_node, advisory_type, and reason are required'));
            return;
        }

        if (!(TRUST_ADVISORY_TYPES as readonly string[]).includes(advisory_type)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `advisory_type must be one of: ${TRUST_ADVISORY_TYPES.join(', ')}`));
            return;
        }

        const wrongField = notText(req.body, ['target_node', 'reason', 'evidence_hash']);
        if (wrongField) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `${wrongField} must be text`));
            return;
        }

        // Store advisory and optionally de-peer
        const advisoryId = `adv-${randomBytes(8).toString('hex')}`;
        let acted: 'removed' | 'demoted' | 'stopped' | false = false;

        // A ban ends the link with the target as the emergency removal does (services/federation/
        // peer-remove.ts): its open work ends with what was held for it returned, and its replicas,
        // actions and listings go. Until 2026-12-23 it deleted the peer row only.
        if (advisory_type === 'ban') {
            const targetPeer = [...peers.values()].find(p => p.nodeId === target_node);
            if (targetPeer) {
                // A home computer's id stays held as a stopped peer: its person allows it, not the operator.
                const removed = await removePeer({ config, storage, peers }, targetPeer.nodeId, { emergency: true, reason: String(reason), keepStopped: true });
                // A banned node does not come back through a key exchange on its old approval (Core
                // FED-15; secaudit2026oct22).
                await revokePeerApprovals(storage, targetPeer.nodeId);
                if (removed.ok) acted = isHomePeer(targetPeer) ? 'stopped' : 'removed';
            }
        }

        // If suspend advisory, demote a full member back to the low-trust visiting tier and strip
        // its elevated permission flags (provider/relay/replication/auth). This is the trust-revocation
        // lever for the visiting/member model — a suspended node can never be a provider until re-vouched.
        //
        // A demotion has to check it IS one. The test used to be "not already visiting", which for a
        // `contact` peer is true, so suspending the least-trusted kind of peer we have would have
        // handed it catalogue read and taken it out of privacy — a punishment that promotes.
        if (advisory_type === 'suspend') {
            const entry = [...peers.entries()].find(([, p]) => p.nodeId === target_node);
            if (entry) {
                const peer = entry[1];
                if (tierRank(coerceTier(peer.tier)) > tierRank('visiting')) {
                    peer.tier = 'visiting';
                    Object.assign(peer, deriveTierFlags('visiting'));
                    await storage.saveFederationPeer(peer);
                    acted = 'demoted';
                    logger.warn(`Peer ${target_node} demoted to visiting after suspend advisory`, { reason });
                }
            }
        }

        const advisory = {
            id: advisoryId,
            target_node,
            advisory_type,
            reason,
            evidence_hash: evidence_hash ?? null,
            issued_by: config.nodeId,
            direction: 'local',
            status: 'applied',
            acted,
            created_at: new Date().toISOString(),
        };
        await storage.setMemory({
            key: `trust_advisory:${advisoryId}`, ownerGaii: `system@${config.nodeId}`, value: advisory, visibility: 'private',
            tags: ['trust_advisory', 'local', `target:${target_node}`, `type:${advisory_type}`],
            ttlHours: null, version: 1, createdAt: advisory.created_at, updatedAt: advisory.created_at,
        });

        res.status(201).json(success(config.nodeId, {
            '@type': 'aimeat:TrustAdvisory',
            ...advisory,
            stored: true,
        }));
        emitChange('federation');
    });
}
