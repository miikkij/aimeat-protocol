/**
 * @file src/services/federation/decide-request.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's answer to a peering request, and the request as the operator reads it. One
 *   implementation for PUT /v1/admin/peering/requests/:id, POST …/:id/decision and the MCP tool
 *   aimeat_admin_federation_request_decide, and one view for the lists.
 *
 *   A REQUEST FOR AN ID THAT IS HELD. An introduction names its node id itself, so a stranger can name the
 *   id of a peer that is down. The approval then wrote the stranger's key and address over that peer, with
 *   nothing on the screen that said so. Now the list shows both keys, and an approval that would replace a
 *   peer held under another key is refused with 409 PEER_KEY_MISMATCH until the call names the held key in
 *   `replace_key`. Naming the key, not only saying yes, ties the answer to the peer the operator looked at.
 *
 *   THE SAME KEY. The request is the peer's own, usually after a break. The approval updates the address
 *   and keeps the tier and the permissions the operator set on that peer. A peer the operator is
 *   removing or parked is brought back at the request's tier, as before.
 * @structure PeeringDecision · DecideResult · peeringRequestView() · decidePeeringRequest()
 * @usage
 *   const out = await decidePeeringRequest({ storage, config, peers }, id, { decision: 'approve' }, req.auth?.owner ?? null);
 * @version-history
 *   v1.0.3 — 2026-12-24 — A home computer approved as a server of its own is first removed as a home computer.
 *   v1.0.2 — 2026-12-23 — The answer names the server the request came from, for the operator trail.
 *   v1.0.1 — 2026-12-23 — An approval that lets a server join a network with the same code again says so in `next`.
 *   v1.0.0 — 2026-12-23 — Moved out of routes/federation-peer/peers.ts, with `replace_key`, the kept
 *     permissions of a peer under the same key, and the held peer in the view (security review portion 47).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { FederationPeerRecord, PeeringRequestRecord } from '../../storage/types/organisms-federation.js';
import type { PeerInfo } from '../federation.js';
import { ed25519PublicKeyProblem } from '../../auth/keypair.js';
import { emitChange } from '../event-bus.js';
import { deriveTierFlags, coerceTier, isHomePeer, staysPrivate } from '../federation-record/tiers.js';
import { removePeer } from './peer-remove.js';
import { selfNodeIdMessage } from '../federation-record/peer-gate.js';
import { peeringRequestExpired, expiredRequestMessage } from '../peer/peering-request-expiry.js';
import { decidePeerReplacement } from './replace-ask.js';
import { removalOf } from '../peer/origin.js';
import { LIVENESS_RECOVERABLE, replaceStoredPeer } from '../peer/registry.js';

export interface PeeringDecision {
    decision: 'approve' | 'reject';
    reason?: string;
    /** The key of the peer held under the request's node id, when the approval is to replace that peer. */
    replace_key?: string;
}

export type DecideResult =
    /** `node` is the server the request came from, for the caller's line on the operator trail. */
    | { ok: true; node: string; body: Record<string, unknown> }
    | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

type Held = Pick<FederationPeerRecord, 'nodeId' | 'url' | 'status' | 'publicKey' | 'tier'>;

const heldView = (p: Held): Record<string, unknown> => ({
    node_id: p.nodeId, url: p.url, status: p.status, public_key: p.publicKey || null, tier: p.tier ?? 'member',
});

/**
 * What a waiting request would do here: the key it brings, the peer this node holds under that id and
 * whether the approval replaces it, and whether the operator removed that server before.
 */
export function peeringRequestView(
    r: PeeringRequestRecord, all: readonly PeeringRequestRecord[], peers: ReadonlyMap<string, PeerInfo>,
): Record<string, unknown> {
    const held = r.status === 'pending' && r.fromNodeId ? peers.get(r.fromNodeId) : undefined;
    const removed = r.status === 'pending' && r.fromNodeId
        ? removalOf(all, { nodeId: r.fromNodeId, publicKey: r.publicKey }) : null;
    return {
        public_key: r.publicKey || null,
        ...(held ? { held_peer: heldView(held), replaces_held_peer: !!held.publicKey && held.publicKey !== (r.publicKey ?? '').trim() } : {}),
        ...(removed ? { removed_before: removed.updatedAt } : {}),
    };
}

/** Approve or reject the request `id`. Every refusal comes before anything is written. */
export async function decidePeeringRequest(
    deps: { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> },
    id: string, input: PeeringDecision, decidedBy: string | null,
): Promise<DecideResult> {
    const { storage, config, peers } = deps;
    const { decision, reason } = input;
    const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): DecideResult =>
        ({ ok: false, status, code, message, ...(details ? { details } : {}) });

    const request = await storage.getPeeringRequest(id);
    if (!request) return refuse(404, 'NOT_FOUND', `Peering request not found: ${id}`);
    // Unanswered past federation.peering_request_days: it expired, and is not approved or rejected now.
    if (peeringRequestExpired(request, config)) {
        await storage.deletePeeringRequest(id);
        emitChange('federation');
        return refuse(404, 'NOT_FOUND', expiredRequestMessage(id, config.federationPeeringRequestDays));
    }
    const nodeId = request.fromNodeId ?? request.id;
    const requestKey = (request.publicKey ?? '').trim();

    // A request stored before the introduction checked its key (audit 2026-11 L056) can hold text
    // that is not an Ed25519 key, or a small-order key a forged signature passes for. Approving it
    // pins a new peer to that key, or replaces a held one with it (replace-ask.ts reads the same key),
    // so the approval is refused before the request is marked; a rejection stays open. A key equal to
    // the one already on file for that node is not checked again.
    if (decision === 'approve' && requestKey && requestKey !== peers.get(nodeId)?.publicKey) {
        const keyProblem = ed25519PublicKeyProblem(requestKey);
        if (keyProblem) {
            return refuse(400, 'INVALID_PEER_KEY',
                `${keyProblem} This request was stored before keys were checked, so nothing was approved. Reject it; that node can introduce itself again with its real key.`);
        }
    }

    // A node presenting an invite for a node id held under another key: the question already named the
    // held peer, and the answer replaces it or leaves it (replace-ask.ts; secaudit2026oct26).
    if (request.status === 'pending') {
        const replaced = await decidePeerReplacement({ storage, config, peers }, id, decision, decidedBy);
        if (replaced) return replaced.ok ? { ok: true, node: nodeId, body: { id, decision, reason, status: replaced.status, ...(replaced.next ? { next: replaced.next } : {}) } } : replaced;
    }

    const newStatus = decision === 'approve' ? 'approved' : 'rejected';
    if (decision === 'approve') {
        // The same rule as the direct add: no key, no peer record. An introduction always carries one, so
        // this meets only a request this node sent itself, stored before it was told the other node's key.
        if (requestKey === '') {
            return refuse(409, 'PEER_KEY_REQUIRED',
                'This request carries no verification key for that node, so approving it would create a peer nothing can be checked against. Wait for that node to introduce itself, which is what brings its key.');
        }
        // No peer under this node's own id (secaudit2026oct26). Rejecting such a request stays open.
        if (nodeId === config.nodeId) return refuse(400, 'SELF_NODE_ID', `${selfNodeIdMessage(config.nodeId)} Reject this request instead.`);

        const refused = await admit(deps, request, nodeId, requestKey, input.replace_key?.trim());
        if (refused) return refused;
    }
    await storage.updatePeeringRequest(id, { status: newStatus, updatedAt: new Date().toISOString() });
    emitChange('federation');
    return { ok: true, node: nodeId, body: { id, decision, reason, status: newStatus } };
}

/** Write the approved peer, or answer why not. The live list is changed only when the row was written. */
async function admit(
    deps: { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> }, request: PeeringRequestRecord, nodeId: string, requestKey: string, replaceKey: string | undefined,
): Promise<DecideResult | null> {
    const { storage, peers } = deps;
    const url = request.targetUrl ?? request.fromNodeUrl;
    const stored = await storage.getFederationPeer(nodeId);
    const live = peers.get(nodeId);
    const held = live ?? stored ?? undefined;
    const changed = (): DecideResult => ({ ok: false, status: 409, code: 'PEER_CHANGED',
        message: `The link to ${nodeId} changed on this node while the request was approved, so nothing was changed. Look at the request again and decide.` });
    // Another process of this node may have replaced the row since this one read its list.
    if (live && stored && live.publicKey !== stored.publicKey) return changed();

    if (held?.publicKey && held.publicKey !== requestKey && replaceKey !== held.publicKey) {
        return { ok: false, status: 409, code: 'PEER_KEY_MISMATCH',
            message: `This node already holds ${nodeId} as a peer under another key. Held: ${held.publicKey} at ${held.url} (${held.status}). In the request: ${requestKey} at ${url}. `
                + `Approving it replaces that peer: messages, sign-ins and settlements of ${nodeId} would then be checked with the key of the request. Nothing was changed. `
                + `Ask the operator of ${nodeId}, in another channel, whether the server has a new key. If it has, approve again with replace_key set to the held key. If not, reject the request.`,
            details: { held_peer: heldView(held), request: { node_id: nodeId, url, public_key: requestKey } } };
    }

    // A home computer approved as a server of its own starts anew: its join ends whole, with its
    // connection and the record of its account, and none of its row is kept.
    const home = !!held && isHomePeer(held);
    if (home) {
        if (!live) peers.set(nodeId, held as PeerInfo);
        await removePeer(deps, nodeId, { emergency: true, reason: 'replaced' });
    }

    // The peer's own request under its own key: the address is updated, and what the operator set stays.
    if (held && !home && held.publicKey === requestKey && LIVENESS_RECOVERABLE.has(held.status)) {
        const same = { ...held, url } as PeerInfo;
        if (await storage.saveFederationPeer(same, { fields: ['url'], heldKey: requestKey, whileStatus: [...LIVENESS_RECOVERABLE] }) === false || peers.get(nodeId) !== live) return changed();
        if (live) live.url = url; else peers.set(nodeId, same);
        return null;
    }

    // The tier the REQUEST carries, not a hardcoded 'member'. A request minted by a contact invite says
    // so, and an ordinary request has no tier and coerces to 'member'. The key-exchange auto-add reads
    // the same request, so the two code paths agree.
    const tier = coerceTier(request.tier);
    const now = new Date().toISOString();
    const peer: PeerInfo = {
        nodeId, url, publicKey: requestKey, status: 'approved', addedAt: now, lastSeen: now, ...deriveTierFlags(tier), tier, ...staysPrivate(held),
    };
    if (peers.get(nodeId) !== (home ? undefined : live)) return changed();
    peers.set(nodeId, peer);
    // Nothing of a replaced peer stays on the row: its proof time and its ML-DSA-65 pin belong to its key.
    if (held && !home && held.publicKey !== requestKey) await replaceStoredPeer(storage, peer);
    else await storage.saveFederationPeer(peer);
    return null;
}
