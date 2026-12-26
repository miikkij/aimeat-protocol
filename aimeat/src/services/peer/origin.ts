/**
 * @file src/services/peer/origin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a federation peer arrived when no operator added it, and the registrations still
 *   waiting for their node to answer.
 *
 *   WHY. A peer record says nothing about who made it. Four code paths add a peer without an
 *   operator: a package grant, a package seller, a sale that links its repository, and an
 *   install set that links its repository. An operator who finds a peer they never added could not
 *   tell which of them it was, or who asked for it (the peer-registration incident, 2026-10-01). Each
 *   of those paths now writes one record here, and the operator's peer listing reads it.
 *
 *   PENDING. A package grant names a node that did not answer when the grant was made. The grant
 *   stands, because a sale must not fail on a customer node that is down for a moment; the peer is
 *   not added until its card is read. The pending record holds what the grant said (url, key, who),
 *   and the node's first signed request to this repository reads the card and finishes the
 *   registration (package-peer-register.ts adoptPendingPeer).
 *
 *   WHERE IT LIVES. A system namespace, `federation-peer-origin`, which no principal can address
 *   (no identity resolves to a name without an `@`), the pattern package-entitlements.ts follows.
 *   Keys `origin.<nodeId>`, `pending.<nodeId>` and `removal.<nodeId>` (a removal this node began itself).
 * @structure PeerOrigin · PendingPeer · pendingExpired() · recordPeerOrigin() · listPeerOrigins() · readPeerOrigin() · readPendingPeer() ·
 *   writePendingPeer() · deletePendingPeer() · listPendingPeers() · pendingRegistrationView() · revokePeerApprovals() ·
 *   forgetPeer() · forgetPeerOriginForGood() · noteNodeRemoval() · nodeBeganRemoval() · clearNodeRemoval() ·
 *   removalOf() · removedByOperator()
 * @version-history
 *   2026-12-26 — A removal this node began itself is on record until the peer's row is gone, so one that stopped
 *     part way is not finished as the operator's (security review portion 80).
 *   2026-12-26 — readPeerOrigin: one peer's origin without reading every one (security review, portion 80).
 *   2026-12-24 — forgetPeerOriginForGood: an erased person's home computers leave no origin in the bin.
 *   2026-12-24 — The source `home-computer`: an account holder's own computer, proved by its signed request.
 *   v1.4.0 — 2026-12-23 — A removal by the operator always leaves a revoked peering request, also for a peer
 *     that never had one, and removedByOperator() reads it: such a server waits for the operator at an open
 *     join or an open network role (Jouni, 2026-12-23; security review portion 47). A removal of an id is
 *     cleared only by an approval for that id, and a removal by this node's own cleanup marks the
 *     approvals `lapsed`, so it is not read as the operator's (change-prover run on portion 47). Under another
 *     id with the same key only an approval newer than the removal clears it (run 2).
 *   v1.3.0 — 2026-10-31 — forgetPeer also removes the settlement ceiling the operator gave the peer
 *     (services/settlement-ceiling.ts; secaudit2026oct31w2 round 10).
 *   v1.2.0 — 2026-10-23 — revokePeerApprovals, called by forgetPeer: a removed peer's approved peering
 *     requests are marked revoked, so a key exchange cannot re-admit it (Core FED-15; secaudit2026oct22).
 *   v1.1.0 — 2026-10-01 — forgetPeer also removes the markers of the peer's Security page events.
 *   v1.0.0 — 2026-10-01 — Initial (the peer-registration incident, finding F).
 */
import { randomBytes } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { PeeringRequestRecord } from '../../storage/types/organisms-federation.js';
import { forgetPeerSettlementCeiling } from '../settlement-ceiling.js';

export const NS_PEER_ORIGIN = 'federation-peer-origin';

/** The code path that added the peer. */
export type PeerOriginSource =
    | 'package-grant'           // a package author or an operator granted the node a package
    | 'package-sale'            // a seller node granted the node a package, signed with its own key
    | 'package-seller'          // a package author named the node a seller
    | 'sale-repository'         // this node's operator linked a repository to sell from
    | 'install-set-repository' // an install set linked the repository it installs from
    | 'home-computer'         // an account holder allowed their own computer (services/home-link/ops.ts)
    | 'home-link';            // this home computer joined the node (services/home-link/join.ts)

export interface PeerOrigin {
    nodeId: string;
    source: PeerOriginSource;
    /** Who asked: the local account, or the seller node for a signed sale. */
    by: string;
    /** The package group, when a grant made it. */
    groupId?: string;
    url: string;
    publicKey: string;
    /** What was checked: the node's own card answered with this id and key, or the node signed its request with the key. */
    proof: 'node-card' | 'signed-request';
    /** When the request was made, and when the card answered (later than `requestedAt` for a pending one). */
    requestedAt: string;
    provenAt: string;
}

export type PendingPeer = Omit<PeerOrigin, 'proof' | 'provenAt'> & { lastTryAt: string; lastProblem: string };

/**
 * How long a pending registration waits for its node. A customer node that is down for a moment
 * answers within days; one that never answers should not hold its node id against a later grant
 * under the right key for ever.
 */
const PENDING_DAYS = 30;

export function pendingExpired(p: PendingPeer, now = Date.now()): boolean {
    return now - Date.parse(p.requestedAt) > PENDING_DAYS * 86_400_000;
}

const originKey = (nodeId: string): string => `origin.${nodeId}`;
const pendingKey = (nodeId: string): string => `pending.${nodeId}`;

async function put(storage: Storage, key: string, value: unknown, tag: string): Promise<void> {
    const now = new Date().toISOString();
    const existing = await storage.getMemory(NS_PEER_ORIGIN, key);
    await storage.setMemory({
        key, ownerGaii: NS_PEER_ORIGIN, value, visibility: 'private', tags: [tag], ttlHours: null,
        version: existing ? existing.version + 1 : 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
    });
}

/** The records under `prefix`, each read only from its own key (`<prefix><nodeId>`). */
async function list<T extends { nodeId: string }>(storage: Storage, prefix: string): Promise<T[]> {
    return (await storage.listMemory(NS_PEER_ORIGIN, { prefix }))
        .map(r => ({ key: r.key, value: r.value as T | undefined }))
        .filter(r => r.value && r.key === `${prefix}${r.value.nodeId}`)
        .map(r => r.value as T);
}

export async function recordPeerOrigin(storage: Storage, origin: PeerOrigin): Promise<void> {
    await put(storage, originKey(origin.nodeId), origin, 'peer-origin');
}

/** Every recorded origin, by node id. */
export async function listPeerOrigins(storage: Storage): Promise<Map<string, PeerOrigin>> {
    return new Map((await list<PeerOrigin>(storage, 'origin.')).map(o => [o.nodeId, o]));
}

/** The recorded origin of one peer. */
export async function readPeerOrigin(storage: Storage, nodeId: string): Promise<PeerOrigin | undefined> {
    const origin = (await storage.getMemory(NS_PEER_ORIGIN, originKey(nodeId)))?.value as PeerOrigin | undefined;
    return origin?.nodeId === nodeId ? origin : undefined;
}

export async function readPendingPeer(storage: Storage, nodeId: string): Promise<PendingPeer | null> {
    return ((await storage.getMemory(NS_PEER_ORIGIN, pendingKey(nodeId)))?.value as PendingPeer | undefined) ?? null;
}

export async function writePendingPeer(storage: Storage, pending: PendingPeer): Promise<void> {
    await put(storage, pendingKey(pending.nodeId), pending, 'peer-pending');
}

export async function deletePendingPeer(storage: Storage, nodeId: string): Promise<void> {
    await storage.deleteMemory(NS_PEER_ORIGIN, pendingKey(nodeId));
}

export async function listPendingPeers(storage: Storage): Promise<PendingPeer[]> {
    return list<PendingPeer>(storage, 'pending.');
}

/** A pending registration as the operator's listings show it. */
export function pendingRegistrationView(p: PendingPeer): Record<string, unknown> {
    return {
        node_id: p.nodeId, source: p.source, by: p.by, ...(p.groupId ? { group_id: p.groupId } : {}),
        url: p.url, public_key: p.publicKey, requested_at: p.requestedAt,
        last_try_at: p.lastTryAt, last_problem: p.lastProblem, expired: pendingExpired(p),
    };
}

/**
 * The approved peering requests of a removed peer stop being a way back in. POST
 * /v1/federation/key-exchange takes no sign-in and admits a node that has an approved or auto-approved
 * request and no peer row, so a request left standing let a node the operator removed come back with
 * one key exchange, against Core FED-15 (secaudit2026oct22; Jouni, 2026-10-23). Each such request is
 * marked, never deleted: it stays in the history, and a node that is welcome again is introduced and
 * approved again, or invited.
 *
 * WHO REMOVED IT is in the mark: `revoked` when the operator did (`byOperator`, the default), `lapsed` when
 * this node's own cleanup did. Neither admits at the key exchange; only `revoked` is the operator's act for
 * removalOf(). An operator's removal marks the lapsed ones `revoked` too, so an approval or a lapsed
 * request that stands is always newer than the last removal of that id.
 * @returns how many requests were marked
 */
export async function revokePeerApprovals(storage: Storage, nodeId: string, opts: { byOperator?: boolean } = {}): Promise<number> {
    const status = opts.byOperator === false ? 'lapsed' as const : 'revoked' as const;
    let marked = 0;
    for (const r of await storage.listPeeringRequests()) {
        if (r.fromNodeId !== nodeId || r.status === status || !LET_IN.has(r.status)) continue;
        await storage.updatePeeringRequest(r.id, { status, updatedAt: new Date().toISOString() });
        marked++;
    }
    return marked;
}

/** The statuses of a request on which its node was let in, and that no operator took back. */
const LET_IN: ReadonlySet<PeeringRequestRecord['status']> = new Set(['approved', 'auto_approved', 'lapsed'] as const);

/**
 * The revoked request that stands for a removal of this node by the operator, among `requests`; null when
 * there is none, or when the node was let in again after it. The node is matched by its id and by its key,
 * so a removed server does not come in under another id with the same key.
 *
 * WHAT CLEARS A REMOVAL. An approval for the same node id. One that shares only the key does not: whoever
 * holds a key may introduce itself under any id, so a join under another name would clear the removal of
 * this one. A removal matched by the key alone, of a server under another id, is cleared by an approval
 * under that key: of the removed id, or of this node after the removal. A request of this node from before
 * the removal says nothing of it: the operator removed the same server later, under its other id. An
 * approval of the removed id under another key is of another server.
 */
export function removalOf(requests: readonly PeeringRequestRecord[], node: { nodeId: string; publicKey?: string }): PeeringRequestRecord | null {
    const letIn = requests.filter(r => LET_IN.has(r.status));
    // A lapsed request has the time of the cleanup, so the time it was made says when its node came in.
    const cameInAfter = (a: PeeringRequestRecord, removal: PeeringRequestRecord): boolean =>
        Date.parse(a.status === 'lapsed' ? a.createdAt : a.updatedAt) > Date.parse(removal.updatedAt);
    const cleared = (removal: PeeringRequestRecord): boolean => letIn.some(a => (removal.fromNodeId === node.nodeId
        ? a.fromNodeId === node.nodeId
        : a.publicKey === node.publicKey && (a.fromNodeId === removal.fromNodeId || (a.fromNodeId === node.nodeId && cameInAfter(a, removal)))));
    return requests.find(r => r.status === 'revoked'
        && (r.fromNodeId === node.nodeId || (!!node.publicKey && r.publicKey === node.publicKey)) && !cleared(r)) ?? null;
}

/**
 * Whether the operator removed this server and has not let it in again since. An open join and an open
 * network role do not bring such a server back: it waits for the operator, whose own invite or approval
 * works at once (Jouni, 2026-12-23). The operator's deletion of the revoked request clears it too.
 */
export async function removedByOperator(storage: Storage, node: { nodeId: string; publicKey?: string }): Promise<boolean> {
    const revoked = await storage.listPeeringRequests('revoked');
    if (!removalOf(revoked, node)) return false;
    const letIn = (await Promise.all([...LET_IN].map(s => storage.listPeeringRequests(s)))).flat();
    return !!removalOf([...revoked, ...letIn], node);
}

const removalKey = (nodeId: string): string => `removal.${nodeId}`;

/**
 * This node began the removal of a peer itself: a cleanup, or a home link that ended. `end` is the end stored
 * with the parked row, and the record holds for that row only: a removal that starts again, and a peer taken
 * back and removed later, have another end. A removal with no such record is the operator's.
 */
export async function noteNodeRemoval(storage: Storage, nodeId: string, end: string): Promise<void> {
    await put(storage, removalKey(nodeId), { nodeId, by: 'node', end }, 'peer-removal');
}

/** Whether this node, not its operator, began the removal of this leaving peer. */
export async function nodeBeganRemoval(storage: Storage, peer: { nodeId: string; status: string; depeerGraceEnd?: string | null }): Promise<boolean> {
    if (peer.status !== 'depeering' || !peer.depeerGraceEnd) return false;
    const noted = (await storage.getMemory(NS_PEER_ORIGIN, removalKey(peer.nodeId)))?.value as { nodeId?: string; end?: string } | undefined;
    return noted?.nodeId === peer.nodeId && Date.parse(noted.end ?? '') === Date.parse(peer.depeerGraceEnd);
}

/** The removal is over. Call it after the peer's row is gone: until then a stop part way still asks for the record. */
export async function clearNodeRemoval(storage: Storage, nodeId: string): Promise<void> {
    await storage.deleteMemory(NS_PEER_ORIGIN, removalKey(nodeId));
}

/** The origin of a removed peer out of the bin too, for a peer whose origin names an erased person. */
export async function forgetPeerOriginForGood(storage: Storage, nodeId: string): Promise<void> {
    await storage.bulkDeleteMemory([{ ownerGaii: NS_PEER_ORIGIN, key: originKey(nodeId) }]);
}

/**
 * A peer is removed: its origin, any pending registration and the markers of its Security
 * page events (peer-incidents.ts) go with it, so the name is free and a new event about it is recorded.
 * Its approved peering requests are marked (revokePeerApprovals), so it does not come back on its own.
 * When the operator removed it (`byOperator`, the default; a cleanup of this node says false) and it had no
 * request, one is written as revoked, so that the removal is on record for removedByOperator(); one kept from
 * an earlier removal gets the time of this one, which is compared with the approvals. Call it while the
 * peer's row is still stored.
 */
export async function forgetPeer(storage: Storage, nodeId: string, opts: { byOperator?: boolean } = {}): Promise<void> {
    await revokePeerApprovals(storage, nodeId, opts);
    const row = opts.byOperator === false ? null : await storage.getFederationPeer(nodeId);
    const now = new Date().toISOString();
    const kept = row ? (await storage.listPeeringRequests('revoked')).find(r => r.fromNodeId === nodeId && (r.publicKey ?? '') === (row.publicKey ?? '')) : undefined;
    if (kept) await storage.updatePeeringRequest(kept.id, { updatedAt: now });
    else if (row) {
        await storage.createPeeringRequest({
            id: `peer-req-${randomBytes(8).toString('hex')}`, fromNodeUrl: row.url, fromNodeId: nodeId, targetUrl: row.url,
            ...(row.publicKey ? { publicKey: row.publicKey } : {}), message: '', status: 'revoked', ...(row.tier ? { tier: row.tier } : {}),
            createdAt: now, updatedAt: now,
        });
    }
    await storage.deleteMemory(NS_PEER_ORIGIN, originKey(nodeId));
    await storage.deleteMemory(NS_PEER_ORIGIN, pendingKey(nodeId));
    // A ceiling the operator gave this peer goes with it: a node that peers again under the id starts
    // on the node's ceiling (services/settlement-ceiling.ts).
    await forgetPeerSettlementCeiling(storage, nodeId);
    for (const r of await storage.listMemory(NS_PEER_ORIGIN, { prefix: `incident.${nodeId}.` })) {
        if ((r.value as { nodeId?: string } | undefined)?.nodeId === nodeId) await storage.deleteMemory(NS_PEER_ORIGIN, r.key);
    }
}
