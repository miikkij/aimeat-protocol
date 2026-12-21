/**
 * @file services/packages/sale/package-sellers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which nodes may sell a package author's packages on a package repository: read the
 *   questions a package asks, grant a customer node, end its updates and revoke it, by a request
 *   signed with the seller node's own key (package-sale-auth.ts), with no token.
 *
 *   A DECISION, NOT A SECRET. The author names the seller once ("store.aimeat.io sells my packages"),
 *   from a chat or the API. Nothing is copied between machines: a seller this repository does not
 *   know yet is given as { url, public_key }, and it is registered only when its own
 *   /.well-known/aimeat answers with the same node id and key (package-peer-register.ts). Jouni ruled
 *   on 2026-09-29 that the system does this itself.
 *
 *   WHO MAY NAME ONE. An author: the caller holds at least one package here, and the node has taken
 *   the repository role. Naming a seller is not a sale, so a seller that does not answer is refused
 *   (PEER_UNREACHABLE) rather than left pending; the author tries again.
 *
 *   PER AUTHOR. A seller sells every package of the author who named it, and nothing of anyone else's:
 *   an install bundle and the packages it lists share their author (package-entitlements.ts), so one
 *   decision covers a whole product. Only the author or an operator changes the list.
 *
 *   WHERE IT LIVES. The system namespace of the entitlements, `package-entitlements`, key
 *   `sellers.<author>`: no principal can address it.
 * @structure SellerRecord · listSellers() · addSeller() · removeSeller() · isSellerFor()
 * @version-history
 *   2026-12-17 — isSellerFor and removeSeller read a seller only as an own entry of the list, so a node
 *     registered as "constructor" or "toString" is nobody's seller (F-4c1fb31321); the list is written
 *     on its version, so an add at the same moment cannot undo a removal (F-a912f8ee70); a seller that is
 *     neither on the list nor a peer takes the node's own id rule (utils/gaii.ts, coherence C4) (secaudit portion 28).
 *   2026-10-27 — The seller link passes config.securityProfile, so a public node takes only an https
 *     seller address (secaudit2026oct26, linkPackagePeer-no-peerUrlRefusal).
 *   v1.2.0 — 2026-10-02 — A new seller node counts against the packages-only peer cap (package-peer-limits.ts).
 *   v1.1.0 — 2026-10-01 — A new seller is registered only after its card answers with the same id and
 *     key; adding one needs the repository role and an author with a package here. Until then any
 *     owner with packages:write could register any node id as a peer through this route (the
 *     peer-registration incident, finding F).
 *   v1.0.0 — 2026-09-29 — Initial (install packages, phase 5: seller nodes).
 */
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { NS_PACKAGE_ENTITLEMENTS } from './package-entitlements.js';
import { linkPackagePeer } from '../peer/package-peer-register.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { validateNodeId } from '../../../utils/gaii.js';

export interface SellerRecord { nodeId: string; addedAt: string; addedBy: string; note?: string }
type Stored = { author: string; nodes: Record<string, SellerRecord> };
type Refusal = { ok: false; status: number; code: string; message: string };

const key = (author: string): string => `sellers.${author}`;
const NODE_RE = /^[a-z0-9][a-z0-9.-]{2,127}$/i;

const nodesOf = (v: unknown): Record<string, SellerRecord> => ({ ...((v as Stored | null | undefined)?.nodes ?? {}) });

async function read(storage: Storage, author: string): Promise<Record<string, SellerRecord>> {
    return nodesOf((await storage.getMemory(NS_PACKAGE_ENTITLEMENTS, key(author)))?.value);
}

/**
 * The seller named `nodeId` in `nodes`, only as an own entry: the stored list is a plain object, and a
 * node id such as "constructor" or "toString" (which the node id rule admits) reads a property every
 * object has, which made such a node a seller of every author (secaudit portion 28, F-4c1fb31321).
 */
function sellerIn(nodes: Record<string, SellerRecord>, nodeId: string): SellerRecord | undefined {
    return Object.hasOwn(nodes, nodeId) ? nodes[nodeId] : undefined;
}

/**
 * Change the author's list on its version (services/record-cas.ts): `change` runs on what is stored
 * now, so an add and a removal at the same moment never undo each other (F-a912f8ee70).
 */
async function update(
    storage: Storage, author: string, change: (nodes: Record<string, SellerRecord>) => Record<string, SellerRecord> | typeof UNCHANGED,
): Promise<void> {
    await updateRecord<Stored>(storage, NS_PACKAGE_ENTITLEMENTS, key(author), v => ({ author, nodes: nodesOf(v) }), cur => {
        const next = change(cur.nodes);
        return next === UNCHANGED ? UNCHANGED : { author, nodes: next };
    }, { tag: 'package-sellers' });
}

/** The seller nodes of `author`. */
export async function listSellers(storage: Storage, author: string): Promise<SellerRecord[]> {
    return Object.values(await read(storage, author));
}

/** Whether `nodeId` may sell `author`'s packages. */
export async function isSellerFor(storage: Storage, author: string, nodeId: string): Promise<boolean> {
    return !!sellerIn(await read(storage, author), nodeId);
}

/**
 * Name `nodeId` a seller of the caller's packages. With `node` ({ url, public_key }) a node this
 * repository does not know yet is registered as a packages-only peer once its card answers with the
 * same id and key (package-peer-register.ts); a known peer must be active and under the same key.
 */
export async function addSeller(
    deps: { storage: Storage; peers: Map<string, PeerInfo>; config: { packageRepository: boolean; federationTimeoutMs: number; nodeId: string; packagePeerCap?: number; securityProfile?: 'local' | 'public' } },
    caller: { owner: string },
    input: { nodeId: string; node?: unknown; note?: unknown },
): Promise<Refusal | { ok: true; seller: SellerRecord; peerRegistered: boolean }> {
    const { storage, peers, config } = deps;
    if (!NODE_RE.test(input.nodeId)) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'node_id is a node id such as "aimeat-finland-003-store".' };
    if (!config.packageRepository) {
        return { ok: false, status: 404, code: 'NOT_A_REPOSITORY', message: 'This node does not serve packages as a repository, so nothing here can be sold. The operator turns the role on with AIMEAT_PACKAGE_REPOSITORY.' };
    }
    if ((await storage.listPackages({ author: caller.owner, limit: 1, offset: 0 })).total === 0) {
        return { ok: false, status: 403, code: 'NOT_AN_AUTHOR', message: 'You have no packages on this repository, so there is nothing for a seller to sell. Publish a package first.' };
    }
    // A seller new here takes the node's own id rule (utils/gaii.ts), which refuses "constructor" and
    // its kind; one on the list or a peer already keeps its id (secaudit portion 28, coherence C4).
    const idProblem = validateNodeId(input.nodeId);
    if (idProblem && !peers.get(input.nodeId) && !sellerIn(await read(storage, caller.owner), input.nodeId)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: idProblem };
    }
    let peerRegistered = false;
    if (input.node !== undefined && input.node !== null) {
        const link = await linkPackagePeer({ storage, peers, timeoutMs: config.federationTimeoutMs, thisNodeId: config.nodeId, cap: config.packagePeerCap, securityProfile: config.securityProfile }, input.nodeId, input.node,
            { source: 'package-seller', by: caller.owner }, { pendingWhenUnreachable: false });
        if (!link.ok) return link;
        peerRegistered = link.registered;
    } else {
        const known = peers.get(input.nodeId);
        if (!known || known.status !== 'active' || !known.publicKey) {
            return { ok: false, status: 409, code: 'PEER_UNKNOWN', message: `${input.nodeId} is not an active peer of this repository. Give node: { url, public_key } to register it.` };
        }
    }
    const now = new Date().toISOString();
    let seller: SellerRecord = { nodeId: input.nodeId, addedAt: now, addedBy: caller.owner };
    await update(storage, caller.owner, nodes => {
        seller = {
            nodeId: input.nodeId, addedAt: sellerIn(nodes, input.nodeId)?.addedAt ?? now, addedBy: caller.owner,
            ...(typeof input.note === 'string' && input.note ? { note: input.note.slice(0, 500) } : {}),
        };
        return { ...nodes, [input.nodeId]: seller };
    });
    return { ok: true, seller, peerRegistered };
}

/** Stop `nodeId` selling the caller's packages. Its grants stay; revoke them separately. */
export async function removeSeller(storage: Storage, caller: { owner: string }, nodeId: string): Promise<Refusal | { ok: true }> {
    let found = false;
    await update(storage, caller.owner, nodes => {
        found = !!sellerIn(nodes, nodeId);
        return found ? Object.fromEntries(Object.entries(nodes).filter(([id]) => id !== nodeId)) : UNCHANGED;
    });
    if (!found) return { ok: false, status: 404, code: 'NOT_FOUND', message: `${nodeId} is not a seller of your packages.` };
    return { ok: true };
}
