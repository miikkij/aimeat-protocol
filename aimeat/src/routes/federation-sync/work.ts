/**
 * @file src/routes/federation-sync/work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/federation/work: one signed step of work between two servers, over a direct
 *   link (federation phase 5.3). The sending server signs the source node, the step and the send time
 *   (services/federation/work/send.ts workTransportText) and adds the audience proof a message carries;
 *   the 'federation-peer' credential verifies an active link that carries routed work (`allowRouting`)
 *   and that signature, and this route the audience, the five-minute window and the single use. The step
 *   carries its own signature, read with the key pinned on the link (services/federation/work/receive.ts),
 *   and runs the code a step relayed through a network's hub runs.
 * @structure registerWorkFederationRoute(router, config, storage, peers)
 * @usage registerWorkFederationRoute(router, config, storage, peers); (routes/federation-sync.ts)
 * @version-history
 *   v1.1.0 — 2026-12-23 — A step from a peer the operator stopped is taken inside its grace, so open work
 *     finishes; a new request gets the reason (peer-gate.ts WORK_STEP_PEERS; security review portion 46).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { SignedWorkStep, Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../../services/federation.js';
import { error } from '../../middleware/envelope.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { badInput, bodyOf } from '../../auth/credential-strategies-node.js';
import { signedMessageRefusalOnNode, audienceRefusal, pinnedRefusal, federationPeerProofPin } from '../../services/signed-node-request.js';
import { WORK_STEP_PEERS } from '../../services/federation/peer-gate.js';
import { workTransportText } from '../../services/federation/work/send.js';
import { receiveWorkStep } from '../../services/federation/work/receive.js';
import { WORK_STEP_MAX_BYTES } from '../../services/federation/work/wire.js';
import { validateBody } from '../../models/schemas.js';
import { z } from 'zod';

const NodeId = z.string().min(3).max(128);
/** The body of a step over a direct link: the signed step and the request's own signature and audience proof. */
const WorkStepBody = z.object({
    source_node: NodeId,
    step: z.object({ node: NodeId, text: z.string().min(2).max(WORK_STEP_MAX_BYTES), signature: z.string().min(1).max(512) }).strict(),
    timestamp: z.string().min(10).max(40),
    signature: z.string().min(1).max(512),
    audience: NodeId.optional(),
    audience_signature: z.string().min(1).max(512).optional(),
}).strict();

export function registerWorkFederationRoute(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
    router.post('/v1/federation/work', validateBody(WorkStepBody, config.nodeId), acceptCredential('federation-peer', {
        config, peers, storage, capability: 'allowRouting', ...WORK_STEP_PEERS, node: (req) => bodyOf(req).source_node,
        before: (req) => {
            const { source_node, signature, step, timestamp } = bodyOf(req);
            if (typeof source_node !== 'string' || !source_node || typeof signature !== 'string' || !signature) return badInput('source_node and signature are required');
            return !step || typeof step !== 'object' || typeof timestamp !== 'string' ? badInput('step (the signed work step) and timestamp are required') : null;
        },
        signed: (req) => {
            const { source_node, step, timestamp } = bodyOf(req);
            return workTransportText(String(source_node), step as SignedWorkStep, String(timestamp));
        },
        forged: 'Invalid signature on work step',
    }), async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const { peer, signed, signature } = credentialOf(req, 'federation-peer');
        // Names this node, inside five minutes of its signed time, and once (signed-node-request.ts).
        const refusal = await pinnedRefusal(await federationPeerProofPin(storage, peer), body, provenSince => audienceRefusal({
            signed, audience: body.audience, audienceSignature: body.audience_signature,
            publicKey: peer.publicKey, thisNodeId: config.nodeId, required: config.federationAudienceRequired, provenSince,
        })) ?? await signedMessageRefusalOnNode(peer.nodeId, body.timestamp, signature);
        if (refusal) {
            res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message));
            return;
        }
        const answer = await receiveWorkStep({ config, storage, peers }, { node: peer.nodeId, publicKey: peer.publicKey, via: 'peer' }, body.step);
        res.status(answer.status).json(answer.body);
    });
}
