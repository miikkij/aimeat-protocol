/**
 * @file services/packages/sale/package-entitlements.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which customer node a package repository serves which private package to, and up to
 *   which version.
 *
 *   THE MODEL IS JOUNI'S (2026-09-28, wish-asennuspaketit-uusille-nodeille-ja-keskitetty-
 *   pakettireposit, decisions 8 and 10): a customer buys an install package once and pays monthly for
 *   updates and security. When the monthly fee ends, the install stays and receives no updates; to
 *   update again the customer buys the whole package again. So an entitlement is a node and an
 *   `updatesUntil` instant: the node may pull every published version made up to that instant and
 *   none made after it, and a null `updatesUntil` is a subscription that is running. Buying again
 *   moves the instant forward. Phase 5 (purchase) writes these; until then the package's author or
 *   an operator grants them.
 *
 *   WHERE IT LIVES. Per package group, an index record and shards of grants in the system namespace
 *   `package-entitlements` (package-grant-shards.ts, which every read and write goes through), a
 *   literal with no `@`, so no principal can address it (the pattern of commerce/beneficiary-split.ts).
 *   A package's author could otherwise grant themselves entitlements to their own package from an app
 *   token, which is harmless, but a customer node's owner could not be kept from writing to it if it
 *   lived in anybody's namespace.
 *
 *   ONLY PRIVATE PACKAGES NEED ONE. A public package is served to everyone as before; the repository
 *   role (config.packageRepository) adds the entitled nodes to the readers of a private one.
 * @structure PackageEntitlement · readEntitlements() · grantEntitlement() · revokeEntitlement()
 *   · listEntitlements() · entitlementOf() · entitledVersion() · resolveNodeRead() · entitledGroupsOf()
 *   · pendingPeerProof() · headerNode()
 *
 *   A GRANT IS BOUND TO THE NODE'S KEY (secaudit2026nov26). Each grant records the node's public key
 *   (`nodeKey`), and a node's signed read is served a grant only when the request verified with that
 *   key; the rules are in package-grant-keys.ts.
 * @usage
 *   const pkg = await entitledVersion(storage, groupId, nodeId, versionParam, nodeKey);
 * @version-history
 *   2026-12-26 — A withdrawn row carries `round` when the version was put back and withdrawn again
 *     (security review portion 63, decision U4-3). The row of a group with nothing to serve names a
 *     withdrawn version, not a draft (U4-2).
 *   2026-12-26 — The public rows of the repository's listing are read without component content
 *     (F-a0f1331112, security review portion 63).
 *   2026-12-25 — A package the caller has no relation to answers as a missing one (package-read.ts
 *     knowsPackage; consumer accounts phase 1, row 7).
 *   2026-12-25 — The one-member group of a grant is made only while the account that gives it and the
 *     package's author stand: the node's card is read over the network in between
 *     (services/account/late-write.ts; security review portion 60).
 *   2026-12-25 — A revoke deletes a one-member group only while it has no package, and a sale that meets
 *     the delete makes the group again (security review portion 60, F-e980852a78).
 *   2026-12-17 — A grant to a node that holds no grant and is no peer takes the node's own id rule
 *     (utils/gaii.ts validateNodeId) (coherence C4); a claim's redeem keeps the key of a grant the node
 *     holds already (`claim`, F-b635c6bf69) (secaudit portion 28).
 *   2026-12-05 — The listing's public rows are one per package (listPackages latestPerGroup), at the
 *     version an install takes; the 500 counted versions, and the first version read was the newest made.
 *   2026-12-04 — A grant is written through a one-member AIMEAT group and computed from every group
 *     that gives the package to the node (services/packages/distribution/; wish-private-packages-
 *     distributed-to-aimeat-groups-seen-in-get-ap). A revoke removes the one-member groups and is refused
 *     IN_AIMEAT_GROUP while a group of several AIMEATs gives the package. `fromGroups` on the grant. A
 *     private row of the listing carries `source` and the catalogue fields.
 *   2026-11-28 — A grant records the node's key (`nodeKey`, package-grant-keys.ts grantKeyFor) and is
 *     refused NODE_KEY_REQUIRED for a node that is not a peer and names no key; resolveNodeRead and the
 *     listing serve a grant only to the key it holds (403 GRANT_KEY_MISMATCH); listEntitlements names
 *     each grant's key state. A grant finds its earlier self by id, not on a plain object (secaudit2026nov26).
 *   2026-11-27 — A bundle brings a package only when the bundle version and the package have the same
 *     author column, not only the same author text in their group ids (secaudit2026nov26).
 *   2026-11-25 — The grants of a package group are stored in shards with an index, through
 *     package-grant-shards.ts: the one record outgrew the 1024 kB value cap at about 2,088 installs
 *     (Jouni, 2026-11-24, package sale decision part b). An older single record is read as before and
 *     converted on its group's next write.
 *   2026-10-27 — grantEntitlement takes peerOpts.securityProfile for the node link, so a public node
 *     takes only an https node address (secaudit2026oct26, linkPackagePeer-no-peerUrlRefusal).
 *   v1.9.0 — 2026-10-10 — resolveNodeRead adopts a pending node only for a request signed with the key
 *     its grant named (pendingPeerProof); an unsigned request naming it had its card read and the node
 *     registered (secaudit 2026-10-10 I7). pendingPeerProof takes its fields from package-node-auth.ts.
 *   v1.8.0 — 2026-10-05 — A grant and a revoke change their own node with a compare-and-swap write
 *     (record-cas.ts writeNode); they wrote the whole record from a copy read before the network
 *     step, so concurrent grants wiped each other (secaudit 2026-10, PKG-7).
 *   v1.7.0 — 2026-10-05 — A grant refuses this node's own id, and registers a new node only on a node
 *     that runs the repository role (`repository` in the peer options; secaudit 2026-10, PKG-8).
 *   v1.6.0 — 2026-10-05 — A sale onto a grant another seller or the author made keeps the grant's
 *     channel: a later date with `channel: beta` moved the customer to beta (secaudit 2026-10, PKG-2).
 *     The second-buyer half is refused on the selling node (package-sale-checkout.ts, NODE_HELD).
 *   v1.5.0 — 2026-10-02 — The repository listing names each group's withdrawn versions (`withdrawn`, with
 *     the reason), for the customer node's daily check (package sale design, phase 5: T6).
 *   v1.4.0 — 2026-10-02 — An omitted `updates_until` keeps the grant's own date instead of resetting it
 *     to updates forever. A grant records the seller that sold it (`soldBy`, or the note of an older
 *     one); a seller changes and revokes only its own grants and may extend another's only to a later
 *     date (NOT_YOUR_GRANT). Package sale design, phase 1.
 *   v1.3.0 — 2026-10-01 — A grant's `node` is registered only after the node's own card answers with
 *     the same id and key (linkPackagePeer); a node that does not answer leaves the grant standing and
 *     the registration pending, and its first signed request finishes it (adoptPendingPeer, called from
 *     resolveNodeRead). `seller` names a signed sale's seller node as the one who asked. The
 *     peer-registration incident (finding F).
 *   2026-09-30 — A package bought inside a bundle whose update period is over answers UPDATES_ENDED
 *     (after the node's signature is checked) instead of a bare 403 (updatesEndedInBundle).
 *   v1.1.0 — 2026-09-28 — Release channels (Jouni, 2026-09-28): an entitlement follows `stable` (published
 *     versions) or `beta` (beta versions too); the listing names the channel. UPDATES_ENDED only when a
 *     version on the node's channel was made after its cutoff; anything else a held node cannot have is
 *     NOT_FOUND. Channels apply to private packages, the ones served by entitlement.
 *     entitlementOf(): an entitlement to an install bundle carries the packages the bundle lists, from
 *     the same author, on the bundle's terms (install packages, phase 4).
 *   v1.2.0 — 2026-09-28 — A grant with `node` registers an unknown node as a packages-only peer
 *     (package-peer-register.ts), and a peer that shares no catalogue is heard for what it holds an
 *     entitlement to (install packages, phase 5; approved by Jouni 2026-09-28).
 *   v1.0.0 — 2026-09-28 — Initial (install packages, phase 3).
 */
import type { Storage, PackageRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { verifyPackageNode, fieldsOf } from '../peer/package-node-auth.js';
import { bundleOfPackage } from '../../install-set/set-spec.js';
import { linkPackagePeer, adoptPendingPeer } from '../peer/package-peer-register.js';
import { nodeRequestSignedBy } from '../../signed-node-request.js';
import { withdrawnVersions } from '../compose/internal/package-withdrawal-record.js';
import { knowsPackage } from '../compose/package-read.js';
import { NS_PACKAGE_ENTITLEMENTS, readGrants, writeGrant, listAllGrants } from '../../package-grants/package-grant-shards.js';
import { grantKeyFor, grantKeyView, grantKeyMismatchMessage, type GrantKeyView } from './package-grant-keys.js';
import { applyGrant } from '../distribution/distribution-grants.js';
import { accountsNow } from '../../account/late-write.js';
import type { CatalogueEntry } from '../catalogue/catalogue-listing.js';
import { giveToSingleNode, SINGLE_NODE_TRIES } from '../distribution/distribution-groups.js';
import { validateNodeId } from '../../../utils/gaii.js';

export { NS_PACKAGE_ENTITLEMENTS };

export type PackageChannel = 'stable' | 'beta';

export interface PackageEntitlement {
    nodeId: string;
    /** Versions published after this instant are not served to the node. Null: the updates run on. */
    updatesUntil: string | null;
    /**
     * `stable` (the default, and what a grant written before channels existed reads as): published
     * versions only. `beta`: `beta` versions too, the newest of either. Jouni, 2026-09-28.
     */
    channel?: PackageChannel;
    note?: string;
    /**
     * The seller node whose signed sale made this grant. A seller changes and revokes only its own
     * grants; the author and an operator change any. A grant sold before this field existed is read
     * from its note ("sold by <node>"), which every seller grant has carried.
     */
    soldBy?: string;
    /**
     * The author's terms the sale was made on (package-offer.ts): what the seller accepted to pay the
     * author, kept so a later price change reaches only new sales. Absent for a grant made by hand.
     */
    terms?: { offerTermsId: string; price: { amount: number; currency: string } | null; renewal: { amount: number; currency: string; period_days: number } | null; acceptedAt: string };
    /**
     * The node's Ed25519 public key (base64) this grant is bound to (package-grant-keys.ts). A pull is
     * served only when its signature verifies with this key, so a node id registered again under
     * another key is not served. Absent on a grant from before keys were recorded and left unbound by
     * the start step: not served until it is rebound.
     */
    nodeKey?: string;
    /** When the key was bound, and by which code path: the grant itself, a copy of the peer's key, a key rotation, a rebind or the start step. */
    keyBoundAt?: string;
    keyBoundVia?: 'grant' | 'peer' | 'rotation' | 'rebind' | 'migration';
    /**
     * Written from the AIMEAT groups that give the package to the node (services/packages/distribution/
     * distribution-grants.ts). A grant without it is from before groups, and no group code changes it
     * until the start step moved it into a group.
     */
    fromGroups?: boolean;
    grantedAt: string;
    grantedBy: string;
    updatedAt: string;
}

/** Every node's entitlement to `groupId`, from the group's grant shards (package-grant-shards.ts). */
export async function readEntitlements(storage: Storage, groupId: string): Promise<PackageEntitlement[]> {
    return readGrants<PackageEntitlement>(storage, groupId);
}

/**
 * Set one node's entitlement (null removes it) and leave every other node as it is NOW. The grant
 * wrote the whole record from the copy it read before its network step, so a grant to one node
 * wiped any other node granted in that window (secaudit 2026-10, PKG-7). writeGrant writes the one
 * shard that holds the node, on its record version.
 */
async function writeNode(storage: Storage, groupId: string, nodeId: string, entitlement: PackageEntitlement | null): Promise<void> {
    await writeGrant<PackageEntitlement>(storage, groupId, nodeId, entitlement);
}

export type EntitlementResult =
    | { ok: true; entitlement: PackageEntitlement; peerRegistered?: boolean; peerPending?: boolean }
    | { ok: false; status: number; code: string; message: string };

/** Only the package's author or an operator decides who a package is served to. */
async function mayManage(storage: Storage, groupId: string, caller: { owner: string; isOperator: boolean }): Promise<EntitlementResult | null> {
    const latest = (await storage.listVersions(groupId, 1, 0)).versions[0];
    if (!latest || !(await knowsPackage(storage, latest, caller))) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Package not found: ${groupId}` };
    if (latest.author !== caller.owner && !caller.isOperator) {
        return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only the package\'s author or an operator decides which nodes it is served to.' };
    }
    return null;
}

const NODE_RE = /^[a-z0-9][a-z0-9.-]{2,127}$/i;

/** The seller node that sold this grant, or undefined when the author or an operator made it. */
export function sellerOf(e: PackageEntitlement): string | undefined {
    return e.soldBy ?? /^sold by ([a-z0-9][a-z0-9.-]*)/i.exec(e.note ?? '')?.[1];
}

/**
 * A seller acting on a grant it did not sell. It may sell the customer a later end of updates (a new
 * sale: `extendsTo` after the grant's own date), and nothing else: not an earlier date, not a revoke,
 * so one seller cannot end another's customer or the author's. Null when the act is allowed.
 */
function notYourGrant(prev: PackageEntitlement | undefined, seller: string | undefined, extendsTo?: string | null): EntitlementResult | null {
    if (!seller || !prev || sellerOf(prev) === seller) return null;
    const extension = typeof extendsTo === 'string' && prev.updatesUntil !== null && Date.parse(extendsTo) > Date.parse(prev.updatesUntil);
    if (extension) return null;
    return {
        ok: false, status: 403, code: 'NOT_YOUR_GRANT',
        message: `${prev.nodeId}'s entitlement was not sold by ${seller}. A seller may extend it to a later date, as a new sale, `
            + 'but changes and revokes only the grants it sold; the package\'s author decides the others.',
    };
}

/**
 * Grant a node the package, or change the grant: `updatesUntil` null keeps the updates running, and
 * an omitted one keeps what the grant had (a new grant without one runs on).
 * With `node` ({ url, public_key }) and the peers, a node this repository does not know yet is
 * registered as a packages-only peer in the same call (package-peer-register.ts), after every other
 * check has passed and its own card has answered with the same id and key. A node that does not
 * answer is granted all the same, and its registration waits for its first signed request.
 * `seller` is the seller node of a signed sale, recorded as the one who asked for the peer.
 * The grant is bound to the node's key (`nodeKey`): the key `node` names, the key the grant already
 * holds, or the key of the peer under that id; a node that is none of those is refused with
 * NODE_KEY_REQUIRED (package-grant-keys.ts grantKeyFor).
 */
export async function grantEntitlement(
    storage: Storage,
    caller: { owner: string; isOperator: boolean },
    input: { groupId: string; nodeId: string; updatesUntil?: unknown; note?: unknown; channel?: unknown; node?: unknown; terms?: PackageEntitlement['terms'] },
    peers?: Map<string, PeerInfo>,
    peerOpts: {
        timeoutMs?: number; seller?: string; thisNodeId?: string; peerCap?: number; repository?: boolean; securityProfile?: 'local' | 'public';
        /** A claim code's redeem (package-claims.ts): the redeemer proves only its own key. */
        claim?: boolean;
    } = {},
): Promise<EntitlementResult> {
    // The author is the last part of a package's group id, and an operator may grant another's package.
    // Neither needs an account here: a package of the node's own is granted as before.
    const author = input.groupId.split('::').pop();
    const accounts = await accountsNow(storage, null, [caller.owner, ...(author ? [author] : [])]);
    const refused = await mayManage(storage, input.groupId, caller);
    if (refused) return refused;
    if (!NODE_RE.test(input.nodeId)) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'node_id is a node id such as "aimeat-customer-001".' };
    // Neither this node itself nor, on a node that is not a package repository, a peer added on the
    // side: any package author could add packages-only peers at an address they control, up to the
    // cap, and name this node's own id among them (secaudit 2026-10, PKG-8).
    if (peerOpts.thisNodeId && input.nodeId.toLowerCase() === peerOpts.thisNodeId.toLowerCase()) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'node_id names this node itself, which needs no entitlement.' };
    }
    if (input.node !== undefined && input.node !== null && peerOpts.repository !== true) {
        return { ok: false, status: 409, code: 'NOT_A_REPOSITORY', message: 'This node does not run the package repository role (federation.package_repository), so a grant cannot register a new node. Grant a node that is already a peer, or ask the operator.' };
    }
    if (input.channel !== undefined && input.channel !== 'stable' && input.channel !== 'beta') {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'channel is "stable" or "beta".' };
    }
    // Read first: a seller is refused another's grant before a peer is linked or anything written.
    // Found by id, not looked up on a plain object, where a node id such as "constructor" reads a property every object has.
    const prev = (await readEntitlements(storage, input.groupId)).find(e => e.nodeId === input.nodeId);
    // A node new here takes the node's own id rule (utils/gaii.ts), which refuses "constructor" and
    // its kind; a node that holds a grant or is a peer already keeps its id (secaudit portion 28, C4).
    if (!prev && !peers?.get(input.nodeId) && validateNodeId(input.nodeId) !== null) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: validateNodeId(input.nodeId)! };
    }
    const notYours = notYourGrant(prev, peerOpts.seller, typeof input.updatesUntil === 'string' ? input.updatesUntil : undefined);
    if (notYours) return notYours;
    // An omitted date keeps the grant's own. Resetting it to null turned an ending subscription into
    // updates forever whenever a grant changed only its channel or note (package sale design, D).
    let updatesUntil: string | null = input.updatesUntil === undefined ? (prev?.updatesUntil ?? null) : null;
    if (input.updatesUntil !== undefined && input.updatesUntil !== null) {
        const t = typeof input.updatesUntil === 'string' ? Date.parse(input.updatesUntil) : NaN;
        if (!Number.isFinite(t)) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'updates_until is an ISO date-time, or null for updates that run on.' };
        updatesUntil = new Date(t).toISOString();
    }
    // A SALE ONTO A GRANT ANOTHER SELLER (or the author) MADE (secaudit 2026-10, PKG-2). notYourGrant
    // lets it through only with a later end of updates, as a new sale; it does not move the customer
    // to another channel, which a sale with `channel: beta` and a later date did before. A seller's
    // own grants it manages in full, and the selling node keeps one of its buyers from naming
    // another buyer's node (package-sale-checkout.ts, NODE_HELD).
    const othersGrant = !!peerOpts.seller && !!prev && sellerOf(prev) !== peerOpts.seller;
    // The node key the grant is bound to, decided before a peer is linked or anything is written
    // (package-grant-keys.ts; secaudit2026nov26).
    // A claim code's holder proves the key it signed with and nothing about the node id it names, so a
    // grant that node holds already keeps its key, as another seller's grant does (secaudit portion 28,
    // F-b635c6bf69): the claimant moved a customer's grant to its own key when the customer was no peer.
    const keyHeld = othersGrant || (peerOpts.claim === true && !!prev);
    const key = grantKeyFor(peers ?? new Map(), input.nodeId, input.groupId, input.node, prev, keyHeld);
    if (!key.ok) return key;
    let peerRegistered = false;
    let peerPending = false;
    if (input.node !== undefined && input.node !== null) {
        if (!peers) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'node cannot be registered on this path.' };
        const link = await linkPackagePeer(
            { storage, peers, timeoutMs: peerOpts.timeoutMs ?? 10_000, thisNodeId: peerOpts.thisNodeId, cap: peerOpts.peerCap, securityProfile: peerOpts.securityProfile }, input.nodeId, input.node,
            peerOpts.seller
                ? { source: 'package-sale', by: peerOpts.seller, groupId: input.groupId }
                : { source: 'package-grant', by: caller.owner, groupId: input.groupId },
            { pendingWhenUnreachable: true },
        );
        if (!link.ok) return link;
        peerRegistered = link.registered;
        peerPending = link.pending;
    }
    const now = new Date().toISOString();
    const channel = othersGrant ? (prev!.channel ?? 'stable') : ((input.channel as PackageChannel | undefined) ?? prev?.channel ?? 'stable');
    // THE GRANT IS WRITTEN THROUGH A ONE-MEMBER AIMEAT GROUP (services/packages/distribution/): the
    // seller's for a sale or a claim, else the caller's. The grant is then computed from every group
    // that gives the package to the node, so a later end another group gives still counts.
    const owner = peerOpts.seller ? { kind: 'seller' as const, ref: peerOpts.seller } : { kind: 'account' as const, ref: caller.owner };
    const nodeUrl = input.node && typeof (input.node as { url?: unknown }).url === 'string' ? (input.node as { url: string }).url : null;
    // A key this call names (a node, or a new grant's peer key) is written as named; a grant that keeps
    // its own key keeps the one stored when it is written, so a rotation since the read stays
    // (distribution-grants.ts applyGrant; secaudit portion 28, F-7a8f84936d).
    const named = (input.node !== undefined && input.node !== null) || !prev?.nodeKey;
    let entitlement: PackageEntitlement | null = null;
    // No grant was computed when the node was taken out of the group, or the group deleted, between the
    // two writes: the package is written again, into the group there is then or a new one.
    for (let i = 0; i < SINGLE_NODE_TRIES && !entitlement; i++) {
        await giveToSingleNode(storage, owner, input.nodeId, { nodeKey: key.nodeKey, nodeUrl, actor: peerOpts.seller ?? caller.owner, now, accounts }, input.groupId, had => ({
            // An omitted date keeps this group's own date, or the grant's for a group made now.
            updatesUntil: input.updatesUntil === undefined ? (had ? had.updatesUntil : updatesUntil) : updatesUntil,
            channel,
            terms: (input.terms ?? had?.terms ?? (peerOpts.seller && prev?.terms ? prev.terms : null)) as Record<string, unknown> | null,
            since: had?.since ?? now, updatedAt: now,
        }));
        entitlement = await applyGrant(storage, input.groupId, input.nodeId, {
            mode: 'end', actor: caller.owner, ...(named ? { explicitKey: key.nodeKey, explicitVia: key.via } : {}), now,
            ...(typeof input.note === 'string' && input.note ? { note: input.note.slice(0, 500) } : {}),
        });
    }
    if (!entitlement) throw new Error(`The grant of ${input.nodeId} to ${input.groupId} was not written.`);
    return { ok: true, entitlement, peerRegistered, peerPending };
}

export async function revokeEntitlement(
    storage: Storage, caller: { owner: string; isOperator: boolean }, groupId: string, nodeId: string,
    /** The seller node of a signed revoke: it may revoke only a grant it sold. */
    seller?: string,
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
    const refused = await mayManage(storage, groupId, caller);
    if (refused) return refused as { ok: false; status: number; code: string; message: string };
    const current = (await readEntitlements(storage, groupId)).find(e => e.nodeId === nodeId);
    if (!current) return { ok: false, status: 404, code: 'NOT_FOUND', message: `${nodeId} holds no entitlement to ${groupId}.` };
    const notYours = notYourGrant(current, seller);
    if (notYours) return notYours as { ok: false; status: number; code: string; message: string };
    // The groups that give the package to the node. A revoke removes the one-member groups (a seller's
    // only its own); a group of several AIMEATs is changed on the group, so a revoke that one of them
    // would undo is refused before anything is written.
    const memberships = await storage.listDistributionMembershipsOfNode(nodeId);
    const groups = await storage.getDistributionGroups(memberships.map(m => m.groupId));
    const giving = new Set((await storage.listDistributionPackages(groups.map(g => g.id))).filter(d => d.packageGroupId === groupId).map(d => d.groupId));
    const rows = groups.filter(g => giving.has(g.id));
    const removable = rows.filter(g => g.singleNode === nodeId && (!seller || (g.ownerKind === 'seller' && g.ownerRef === seller)));
    const shared = seller ? [] : rows.filter(g => g.singleNode !== nodeId);
    if (shared.length) {
        return {
            ok: false, status: 409, code: 'IN_AIMEAT_GROUP',
            message: `${nodeId} gets ${groupId} through the AIMEAT group${shared.length > 1 ? 's' : ''} ${shared.map(g => `"${g.name}"`).join(', ')}. `
                + 'Remove the AIMEAT from the group, or stop the package for the group (aimeat_package_distribution). Nothing was changed.',
        };
    }
    if (!rows.length) {
        // A grant from before groups, which no group gives: removed as before.
        await writeNode(storage, groupId, nodeId, null);
        return { ok: true };
    }
    // The grant first, computed without the groups being removed; nothing left means nothing served.
    await applyGrant(storage, groupId, nodeId, { mode: 'delete', actor: caller.owner, exclude: removable.map(g => ({ groupId: g.id, packageGroupId: groupId })) });
    for (const g of removable) {
        await storage.deleteDistributionPackage(g.id, groupId);
        // Asked and deleted in one act: a package sold to the node meanwhile keeps the group.
        await storage.deleteDistributionGroupIfEmpty(g.id, 'packages');
    }
    return { ok: true };
}

/**
 * The group's grants for its author or an operator. With the peers, each grant says whether its key
 * is the key the node is registered under (`keyState`, `needsRebind`; package-grant-keys.ts).
 */
export async function listEntitlements(
    storage: Storage, caller: { owner: string; isOperator: boolean }, groupId: string, peers?: Map<string, PeerInfo>,
): Promise<{ ok: true; entitlements: Array<PackageEntitlement & Partial<GrantKeyView>> } | { ok: false; status: number; code: string; message: string }> {
    const refused = await mayManage(storage, groupId, caller);
    if (refused) return refused as { ok: false; status: number; code: string; message: string };
    const grants = await readEntitlements(storage, groupId);
    return { ok: true, entitlements: peers ? grants.map(g => ({ ...g, ...grantKeyView(g, peers) })) : grants };
}

/**
 * The version of a private package this node may have: the newest one on its channel made up to its
 * `updatesUntil`, or the one it names if that one is within its entitlement. Null when the node holds
 * no entitlement, or the version it names was made after its updates ended. With `nodeKey`, only an
 * entitlement bound to that key counts.
 */
export async function entitledVersion(
    storage: Storage, groupId: string, nodeId: string, version?: string, nodeKey?: string,
): Promise<PackageRecord | null> {
    const ent = await entitlementOf(storage, groupId, nodeId, nodeKey);
    if (!ent) return null;
    const until = ent.updatesUntil ? Date.parse(ent.updatesUntil) : Infinity;
    const allowed = (await channelVersions(storage, groupId, ent, version))
        .filter(v => Date.parse(v.createdAt) <= until);
    return allowed[0] ?? null;
}

/**
 * The node's entitlement to `groupId`: its own, or the one it holds to an install bundle of the same
 * author that lists the package (install-set-spec.ts). A customer buys the bundle, and the bundle's
 * packages come with it on the bundle's terms: the same end of updates and the same channel.
 * With `nodeKey`, only a grant bound to that key counts, the bundle's grant included: a node whose
 * request verified with another key holds nothing here (package-grant-keys.ts).
 */
export async function entitlementOf(storage: Storage, groupId: string, nodeId: string, nodeKey?: string): Promise<PackageEntitlement | null> {
    const own = (await readEntitlements(storage, groupId)).find(e => e.nodeId === nodeId && keyMatches(e, nodeKey));
    if (own) return own;
    const author = groupId.split('::')[1];
    const packageAuthor = await authorOfGroup(storage, groupId);
    for (const { groupId: held, entitlement } of await entitledGroupsOf(storage, nodeId, nodeKey)) {
        if (held === groupId || held.split('::')[1] !== author) continue;
        // The bundle version the node may have: a package added to the bundle after its updates
        // ended does not come with it.
        const until = entitlement.updatesUntil ? Date.parse(entitlement.updatesUntil) : Infinity;
        const pkg = (await channelVersions(storage, held, entitlement)).find(v => Date.parse(v.createdAt) <= until);
        const bundle = pkg ? bundleOfPackage(pkg) : null;
        if (bundle?.ok && pkg!.author === packageAuthor && bundle.value.packages.some(p => p.groupId === groupId)) return entitlement;
    }
    return null;
}

/**
 * The author column of the group's versions. The group id holds the author's name as text, and an
 * erased account's name is released for reuse: the column takes the erasure's pseudonym
 * (storage/erased-account-records.ts) and the id does not, so a bundle of an erased author must not
 * bring a package that the next holder of the name made under a group id the bundle lists
 * (secaudit2026nov26).
 */
async function authorOfGroup(storage: Storage, groupId: string): Promise<string | undefined> {
    return (await storage.listVersions(groupId, 1, 0)).versions[0]?.author;
}

/** The versions on the entitlement's channel, newest first; only `version` when it names one. */
async function channelVersions(
    storage: Storage, groupId: string, ent: PackageEntitlement, version?: string,
): Promise<PackageRecord[]> {
    const statuses = ent.channel === 'beta' ? ['published', 'beta'] : ['published'];
    const { versions } = await storage.listVersions(groupId, 200, 0);
    return versions
        .filter(v => statuses.includes(v.status) && (!version || v.version === version))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/**
 * Whether the node holds an entitlement and was refused only because its updates ended: a version on
 * its channel exists and was made after `updatesUntil`. A beta version asked for on the stable
 * channel is not that case, and the endpoint answers it as not found.
 */
/**
 * Whether `nodeId` bought `groupId` inside a bundle whose update period is over, with no bundle
 * version from before the end that lists it. entitlementOf() answers null then, so the node used to
 * get a bare 403 for a package it had paid for, and its owner read `SOURCE_REFUSED ... 403`
 * (the shop's test, 2026-09-30). The node is still a customer whose updates ended.
 */
async function updatesEndedInBundle(storage: Storage, groupId: string, nodeId: string, nodeKey?: string): Promise<boolean> {
    const author = groupId.split('::')[1];
    const packageAuthor = await authorOfGroup(storage, groupId);
    for (const { groupId: held, entitlement } of await entitledGroupsOf(storage, nodeId, nodeKey)) {
        if (held === groupId || held.split('::')[1] !== author || !entitlement.updatesUntil) continue;
        if (Date.parse(entitlement.updatesUntil) > Date.now()) continue;
        for (const v of await channelVersions(storage, held, entitlement)) {
            const bundle = bundleOfPackage(v);
            if (bundle?.ok && v.author === packageAuthor && bundle.value.packages.some(p => p.groupId === groupId)) return true;
        }
    }
    return false;
}

async function updatesEndedFor(storage: Storage, groupId: string, nodeId: string, version?: string, nodeKey?: string): Promise<boolean> {
    const ent = await entitlementOf(storage, groupId, nodeId, nodeKey);
    if (!ent?.updatesUntil) return false;
    const until = Date.parse(ent.updatesUntil);
    return (await channelVersions(storage, groupId, ent, version)).some(v => Date.parse(v.createdAt) > until);
}

export type NodeRead =
    | { kind: 'unsigned' }
    | { kind: 'refused'; status: number; code: string; message: string }
    | { kind: 'served'; pkg: PackageRecord; nodeId: string };

/**
 * A read of `groupId` by another node, on the repository's terms. `unsigned` when the request names
 * no node, and the endpoint answers on visibility as it always has. With the repository role off, a
 * signed request is `unsigned` too: nothing private is served on a node that has not taken the role.
 */
export async function resolveNodeRead(
    storage: Storage, config: { packageRepository: boolean; federationTimeoutMs?: number; nodeId?: string }, peers: Map<string, PeerInfo>,
    headers: Record<string, string | string[] | undefined>, groupId: string, version?: string,
): Promise<NodeRead> {
    if (!config.packageRepository) return { kind: 'unsigned' };
    // A node granted while it did not answer is registered on its first request signed with the key
    // the grant named; nothing is fetched or written for a request that is not (secaudit 2026-10-10 I7).
    await adoptPendingPeer({ storage, peers, timeoutMs: config.federationTimeoutMs ?? 10_000, thisNodeId: config.nodeId },
        headerNode(headers), pendingPeerProof(headers, groupId, config.nodeId ?? ''));
    const who = await verifyPackageNode(headers, peers, groupId, config.nodeId ?? '', Date.now(),
        // A node whose bundle's updates ended is let through the peer gate too, so its signature is
        // checked before it hears anything about its purchase; it is served nothing.
        async nodeId => (await entitlementOf(storage, groupId, nodeId)) !== null || await updatesEndedInBundle(storage, groupId, nodeId));
    if (!who) return { kind: 'unsigned' };
    if (!who.ok) return { kind: 'refused', status: who.status, code: who.code, message: who.message };
    const latest = (await storage.listVersions(groupId, 1, 0)).versions[0];
    if (!latest || latest.visibility === 'public') return { kind: 'unsigned' };
    // The grant serves only the key it is bound to, besides the peer checks above: a node id
    // registered again under another key holds nothing here (package-grant-keys.ts; secaudit2026nov26).
    const nodeKey = who.publicKey;
    if (!await entitlementOf(storage, groupId, who.nodeId, nodeKey) && !await updatesEndedInBundle(storage, groupId, who.nodeId, nodeKey)
        && (await entitlementOf(storage, groupId, who.nodeId) || await updatesEndedInBundle(storage, groupId, who.nodeId))) {
        return { kind: 'refused', status: 403, code: 'GRANT_KEY_MISMATCH', message: grantKeyMismatchMessage(who.nodeId, groupId) };
    }
    const pkg = await entitledVersion(storage, groupId, who.nodeId, version, nodeKey);
    if (!pkg) {
        return (await updatesEndedFor(storage, groupId, who.nodeId, version, nodeKey) || await updatesEndedInBundle(storage, groupId, who.nodeId, nodeKey))
            ? { kind: 'refused', status: 403, code: 'UPDATES_ENDED', message: `${who.nodeId}'s updates for ${groupId} ended before that version was published. Buying the package again brings them back.` }
            : { kind: 'refused', status: 404, code: 'NOT_FOUND', message: `Package not found: ${groupId}` };
    }
    return { kind: 'served', pkg, nodeId: who.nodeId };
}

/**
 * Whether a package request for `groupId` is signed with `publicKey`, without taking its nonce: what
 * adoptPendingPeer asks before it reads a pending node's card, over the fields package-node-auth.ts
 * signs a package request with.
 */
export function pendingPeerProof(
    headers: Record<string, string | string[] | undefined>, groupId: string, thisNodeId: string,
): (publicKey: string) => Promise<boolean> {
    return publicKey => nodeRequestSignedBy(headers, { thisNodeId, fields: fieldsOf(groupId), publicKey });
}

/** The node a signed request names (x-source-node), or undefined. */
export function headerNode(headers: Record<string, string | string[] | undefined>): string | undefined {
    const v = headers['x-source-node'];
    const id = Array.isArray(v) ? v[0] : v;
    return typeof id === 'string' && NODE_RE.test(id) ? id : undefined;
}

export interface RepositoryListingEntry {
    group_id: string;
    name: string;
    version: string;
    published_at: string;
    description: string;
    category: string;
    visibility: 'public' | 'private';
    updates_until: string | null;
    channel: PackageChannel;
    /** The seller node that sold the entitlement, and its address when this node knows it: where to renew. */
    sold_by?: string;
    sold_by_url?: string;
    /** The group's withdrawn versions, each with the reason its author gave. */
    withdrawn?: Array<{ version: string; reason: string; at: string; round?: number }>;
    /**
     * A private row only: how the node holds it, `bought` (a seller's group gives it) or `distributed`,
     * and the catalogue fields of the version it may have, so Get apps shows it with the same page as a
     * public entry (catalogue-listing.ts catalogueEntryOf). No group, no group name, no other member.
     */
    source?: 'bought' | 'distributed';
    catalog?: CatalogueEntry['catalog'];
    parts?: CatalogueEntry['parts'];
    changelog?: string;
    includes?: string[];
}

/**
 * What `nodeId` may pull here: every published public package (its latest version), and each private
 * one it is entitled to (the latest version its entitlement reaches).
 */
export async function repositoryListing(
    storage: Storage, nodeId: string,
    /**
     * `nodeKey`: the key the listing request verified with; only grants bound to it are listed.
     * `entryOf`: a private row's catalogue fields (catalogue-listing.ts catalogueEntryOf, passed by the
     * route: that module reads this one, so this one does not import it).
     */
    opts: { includePublic?: boolean; urlOf?: (nodeId: string) => string | undefined; nodeKey?: string; entryOf?: (pkg: PackageRecord) => Promise<CatalogueEntry> } = {},
): Promise<RepositoryListingEntry[]> {
    const out: RepositoryListingEntry[] = [];
    const { packages } = opts.includePublic === false
        ? { packages: [] }
        // One row per package, at the version an install takes, so the limit counts packages.
        : await storage.listPackages({ status: 'published', visibility: 'public', latestPerGroup: true, withoutContent: true, limit: 500 });
    // The public groups already listed; an entitled group that is also public is not listed twice.
    const seen = new Set<string>();
    for (const p of packages) {
        seen.add(p.packageGroupId);
        out.push({
            group_id: p.packageGroupId, name: p.name, version: p.version, published_at: p.createdAt,
            description: p.description, category: p.category, visibility: 'public', updates_until: null, channel: 'stable',
        });
    }
    for (const { groupId, entitlement } of await entitledGroupsOf(storage, nodeId, opts.nodeKey)) {
        // With every version withdrawn there is nothing to serve, and the row still goes out: it is
        // how the customer node learns that the version it holds was withdrawn. It names a withdrawn
        // version, never the group's newest one: that may be a draft, which is its author's.
        let pkg = await entitledVersion(storage, groupId, nodeId, undefined, opts.nodeKey);
        if (!pkg) {
            const taken = Object.keys(await withdrawnVersions(storage, groupId)).sort().at(-1);
            pkg = taken ? await storage.getPackageByGroupAndVersion(groupId, taken) : null;
        }
        if (!pkg || seen.has(groupId)) continue;
        const entry = opts.entryOf ? await opts.entryOf(pkg) : null;
        out.push({
            group_id: groupId, name: pkg.name, version: pkg.version, published_at: pkg.createdAt,
            description: pkg.description, category: pkg.category, visibility: 'private', updates_until: entitlement.updatesUntil,
            channel: entitlement.channel ?? 'stable',
            source: sellerOf(entitlement) ? 'bought' : 'distributed',
            ...(entry ? { catalog: entry.catalog, parts: entry.parts, changelog: entry.changelog } : {}),
            ...(entry?.includes ? { includes: entry.includes } : {}),
            ...(() => {
                const seller = sellerOf(entitlement);
                const url = seller ? opts.urlOf?.(seller) : undefined;
                return seller ? { sold_by: seller, ...(url ? { sold_by_url: url } : {}) } : {};
            })(),
        });
    }
    // The versions taken back, with why: a customer node's daily check acts on a copy of one
    // (package-withdrawals.ts, package-upstream-refresh.ts).
    for (const row of out) {
        const w = Object.values(await withdrawnVersions(storage, row.group_id));
        if (w.length) row.withdrawn = w.map(x => ({ version: x.version, reason: x.reason, at: x.at, ...(x.round ? { round: x.round } : {}) }));
    }
    return out;
}

/**
 * The private packages this node is entitled to, for the repository's listing. With `nodeKey`, only
 * the grants bound to that key.
 */
export async function entitledGroupsOf(storage: Storage, nodeId: string, nodeKey?: string): Promise<Array<{ groupId: string; entitlement: PackageEntitlement }>> {
    const out: Array<{ groupId: string; entitlement: PackageEntitlement }> = [];
    for (const { groupId, grants } of await listAllGrants<PackageEntitlement>(storage)) {
        const ent = grants.find(g => g.nodeId === nodeId && keyMatches(g, nodeKey));
        if (ent) out.push({ groupId, entitlement: ent });
    }
    return out;
}

/** Whether a grant counts for a request verified with `nodeKey`; any grant when no key is asked about. */
function keyMatches(e: PackageEntitlement, nodeKey: string | undefined): boolean {
    return nodeKey === undefined || (!!e.nodeKey && e.nodeKey === nodeKey);
}
