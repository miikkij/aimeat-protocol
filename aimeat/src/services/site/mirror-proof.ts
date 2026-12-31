/**
 * @file src/services/site/mirror-proof.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a mirror of a node's site proves which node it is, and the origin's check of it. Both
 *   ends of GET /v1/site/sync are here, so the signed fields are written in one place.
 *
 *   WHY. The feed answers anyone, because the portal is public. The layouts of the members' pages are
 *   not: on the origin they are read with a session. They leave in the feed only for a mirror that signs
 *   its request (services/signed-node-request.ts) with the key the origin holds for it, over an active
 *   link whose `replicateMemory` is on: a layout is a memory record, and that flag is the operator's word
 *   on which node may copy one. No setting of its own names the mirrors.
 *
 *   A PROOF THAT FAILS REFUSES NOTHING PUBLIC. The caller gets what anyone gets, with the reason beside
 *   it, so a mirror whose link is stopped still copies the portal, and its operator reads why the
 *   members' pages stay as they were.
 *
 *   THE MIRROR signs for the peer whose address is its `site.lb_origin_url`, because the request names the
 *   node it is for and only a link says which node answers at an address.
 * @structure MirrorProof · mirrorProof(headers, peers, thisNodeId, since) · MirrorRequest ·
 *   mirrorRequest(config, storage, peers, url, since) · sameAddress(a, b)
 * @usage
 *   const proof = credentialOf(req, 'site-mirror');                       // the origin (auth/credential-strategies-node.ts)
 *   const request = await mirrorRequest(config, storage, peers, url, since); // the mirror (site-sync.ts)
 * @version-history
 *   v1.0.0 — 2026-12-31 — Initial (Jouni, 2026-12-31; the later part of F-843bbd433b).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { gatePeer } from '../federation-record/peer-gate.js';
import { LIVENESS_RECOVERABLE } from '../peer/registry.js';
import { checkNodeRequest, signNodeRequest } from '../signed-node-request.js';
import { pqRequestHeaders } from '../../auth/pq-request.js';

/** What a mirror signs besides the common fields: what the request is for, and the moment it asks from. */
const fieldsOf = (since: string): Record<string, string> => ({ purpose: 'site-mirror', since });

/** The mirror that signed, or why the caller is not one, in words for the operator of the mirror. */
export type MirrorProof = { proven: true; nodeId: string } | { proven: false; code: string; message: string };

/**
 * Which mirror asks for the feed. A request without any of the headers is an ordinary read of the public
 * portal. What the link may do is asked after the signature, so only the peer itself learns that. Whether
 * a node id is an active peer shows in the code, as on every route that takes a peer's signature.
 */
export async function mirrorProof(
    headers: Record<string, string | string[] | undefined>, peers: Map<string, PeerInfo> | undefined, thisNodeId: string, since: string,
): Promise<MirrorProof> {
    if (!headers['x-source-node'] && !headers['x-signature']) {
        return {
            proven: false, code: 'PROOF_REQUIRED',
            message: 'The layouts of the members\' pages go to a mirror that signs its request as an active peer of this server which may copy memory.',
        };
    }
    const links = peers ?? new Map<string, PeerInfo>();
    const who = await checkNodeRequest(headers, {
        thisNodeId, fields: fieldsOf(since),
        missingMessage: 'A mirror\'s request needs x-source-node, x-timestamp and x-signature.',
        badSignatureMessage: 'The signature of the mirror\'s request does not check out.',
        keyOf: (sourceNode) => {
            const gate = gatePeer(links, sourceNode, null);
            return gate.ok
                ? { publicKey: gate.peer.publicKey, pqPublicKey: gate.peer.pqPublicKey, pqPinnedAt: gate.peer.pqPinnedAt }
                : { ok: false, status: gate.status, code: gate.code, message: gate.message };
        },
    });
    if (!who.ok) return { proven: false, code: who.code, message: who.message };
    const may = gatePeer(links, who.nodeId, 'replicateMemory');
    return may.ok ? { proven: true, nodeId: who.nodeId } : { proven: false, code: may.code, message: may.message };
}

/** The headers of a signed request for the feed, or why this mirror cannot sign one. */
export type MirrorRequest = { signed: true; headers: Record<string, string> } | { signed: false; code: string; message: string };

/**
 * The peer that answers at the origin's address. Two can hold one address, as when the origin was
 * installed again under a new node id, so a link in use goes first, and of those one that copies memory.
 * A link is in use until an operator stops it, also in the time its peer does not answer the heartbeat.
 */
function originOf(config: AimeatConfig, peers: Map<string, PeerInfo> | undefined): PeerInfo | undefined {
    const rank = (p: PeerInfo): number => (LIVENESS_RECOVERABLE.has(p.status) ? 2 : 0) + (p.replicateMemory ? 1 : 0);
    return [...(peers?.values() ?? [])].filter(p => sameAddress(p.url, config.siteLbOriginUrl)).sort((a, b) => rank(b) - rank(a))[0];
}

/** Sign this mirror's request for `url`, the feed of the peer it mirrors. `peers`: this node's live links. */
export async function mirrorRequest(
    config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo> | undefined, url: string, since: string,
): Promise<MirrorRequest> {
    const origin = originOf(config, peers);
    if (!origin) {
        return {
            signed: false, code: 'ORIGIN_NOT_A_PEER',
            message: 'This server has no link with a peer at the address in site.lb_origin_url, so it cannot prove itself there. Link the two servers, with memory replication on at the origin.',
        };
    }
    const headers = await signNodeRequest(storage, config, origin.nodeId, fieldsOf(since));
    if (!headers['x-signature']) return { signed: false, code: 'NO_NODE_KEY', message: 'This server has no signing key yet.' };
    // The ML-DSA-65 half, which an origin that pinned this node's key requires (auth/pq-request.ts).
    return { signed: true, headers: { ...headers, ...pqRequestHeaders(url, { method: 'GET', headers }) } };
}

/** Whether two settings name the same address: the same origin and path, a slash at the end aside. */
export function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
    const place = (text: string | null | undefined): string | null => {
        if (!text || !URL.canParse(text)) return null;
        const url = new URL(text);
        return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    };
    const first = place(a);
    return first !== null && first === place(b);
}
