/**
 * @file src/services/federation/peer-remove.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Remove a federation peer: the operator's way to end a link, and to free a node id that
 *   somebody else holds. One implementation for DELETE /v1/federation/peers/:nodeId and the MCP tool
 *   aimeat_admin_federation_peer_remove, so a chat and the Federation page cannot drift apart.
 *
 *   EMERGENCY removes the peer at once with its recorded origin and event markers (peer-origin.ts
 *   forgetPeer), cancels in-flight work with the peer and returns its escrow, and can tell the other
 *   peers. Without it the peer enters its de-peering grace: open work finishes and is settled, new
 *   requests are refused, and at its end the rest goes (peer-end.ts; Jouni, 2026-12-23). A node id
 *   that is only a waiting package registration is deleted as that.
 * @structure PeerRemoveResult · removePeer()
 * @version-history
 *   2026-12-27 — The removal is named to the reload of the peer list (removingPeer), which reads the row that goes last.
 *   2026-12-26 — An `automatic` removal is on record as this node's own until the row is gone, so one that stopped
 *     part way is finished as that; one the operator began stays the operator's (security review portion 80).
 *   2026-12-25 — The computer's record goes before its folders, so a sync that is running cleans up after itself.
 *   2026-12-24 — The folders a removed home computer shared go with it.
 *   2026-12-24 — A person's home computer ends at once, with its connection and the record of its account
 *     (services/home-link/). One the operator stopped or bans keeps its peer row, `suspended` (keepStopped).
 *   v1.7.0 — 2026-12-23 — `automatic` for a cleanup that is not the operator's decision: such a removal does
 *     not keep the server out of an open join (peer/origin.ts removedByOperator; security review portion 47).
 *   v1.6.0 — 2026-12-23 — The end of the grace is stored with the row, and the answer says what the grace
 *     is; settleReplicas moved to peer-replicas.ts (security review portion 46, F-cd8a81649a).
 *   v1.5.0 — 2026-12-23 — An emergency removal also deletes the copies of the peer's actions
 *     (`removed_actions`), ends work in progress as well as pending and accepted (open-work.ts), and
 *     clears the peer's cached key. The stored row is parked as leaving first and deleted last, so a
 *     removal that stopped part way is finished by a second call. A retagged action is dated, so the
 *     hourly sweep removes it when the grace ends (security review portion 48).
 *   v1.4.0 — 2026-12-11 — Removing the support upstream the settings name is remembered as the
 *     operator's switch-off, so the next start does not link it again (support-upstream.ts).
 *   v1.3.0 — 2026-10-27 — An emergency removal settles the peer's replicas: those of the peer's own
 *     people are deleted (`removed_replicas`), and one the peer saved home for a person or agent of
 *     this node becomes an expiring copy as on the grace path (`expiring_replicas`). Until then the
 *     emergency branch left every replica readable until its TTL (secaudit2026oct26).
 *   v1.2.1 — 2026-10-25 — An emergency de-peering cancels a work item on its status
 *     (storage.transitionWorkStatus) before returning its escrow, so the escrow moves once
 *     (secaudit2026oct22, work-status-transition-without-cas).
 *   v1.2.0 — 2026-10-20 — The de-peering grace converts the peer's replicas by KEY PREFIX across every
 *     owner principal (listAllMemory, paged), not by walking the local agents table. A replica sits
 *     under the SENDING node's principal, which is in no agents table, so the walk converted none of
 *     them and the copies survived de-peering (secaudit 2026-10, replica retention).
 *   v1.1.0 — 2026-10-16 — The emergency notice to the network is a signed peer request
 *     (federation-trust-notice.ts) and each peer's answer is read: the response lists the outcome per
 *     peer (`network_notices`), and `network_notified` is true only when every peer accepted (QA audit
 *     S6-06). A removed peer's stored template listings are deleted with it (QA audit F1-04).
 *   v1.0.0 — 2026-10-01 — Moved out of routes/federation-peer/lifecycle.ts for the MCP tool (follow-up
 *     to the peer-registration incident, item 5). Unchanged but for the network notice, which goes
 *     through safeFetch and logs the error it caught.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { sendTrustNotice } from './trust-notice.js';
import { deleteRemoteTemplates } from './remote-templates.js';
import { peerKeyCache } from './helpers.js';
import { endOpenWorkWith } from './internal/open-work.js';
import { expirePeerActions, forgetCatalogueSync, removePeerActions } from './peer-actions.js';
import { removeExpiringReplicas, settleReplicas } from './internal/peer-replicas.js';
import { removingPeer } from './peer-reload.js';
import { clearNodeRemoval, deletePendingPeer, forgetPeer, nodeBeganRemoval, noteNodeRemoval, readPendingPeer } from '../peer/origin.js';
import { noteSupportUpstreamChoice } from './support-upstream.js';
import { isHomePeer } from '../federation-record/tiers.js';
import { HOME_COMPUTERS_DOMAIN, homeComputerOfPeer, homeComputers } from '../home-link-record/store.js';
import { homeLinksOf } from '../home-link-record/registry.js';
import { forgetFoldersOf } from '../folder-share/lists.js';

export type PeerRemoveResult =
    | { ok: false; status: number; code: string; message: string }
    | { ok: true; body: Record<string, unknown> };

export async function removePeer(
    deps: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> },
    nodeId: string,
    opts: {
        emergency: boolean; notifyNetwork?: boolean; reason?: string;
        /** A cleanup of this node, not the operator's decision: the peer may come in again by an open join. */
        automatic?: boolean;
        /** A home computer the operator stopped or bans. All of it goes but the peer row, which stays
         *  `suspended`, so its person cannot join it again until the operator removes that row. */
        keepStopped?: boolean;
    },
): Promise<PeerRemoveResult> {
    const { config, storage, peers } = deps;
    const notifyNetwork = opts.notifyNetwork === true;
    const peer = peers.get(nodeId);
    // A person's home computer has no grace period: it serves nobody but its person.
    const home = !!peer && isHomePeer(peer);
    const emergency = opts.emergency || home;
    const reason = opts.reason ?? (opts.emergency ? 'emergency_depeer' : 'operator_decision');
    if (!peer) {
        // Not a peer, but a package grant may still be waiting for a node by this id. Deleting it
        // frees the id for a grant under another key.
        if (await readPendingPeer(storage, nodeId)) {
            await deletePendingPeer(storage, nodeId);
            emitChange('federation');
            return { ok: true, body: { deleted: true, node_id: nodeId, pending_deleted: true } };
        }
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Peer not found: ${nodeId}` };
    }

    // The AIMEAT this home computer joined: leaving it removes the peer, and no connection brings it back.
    if (await homeLinksOf(config.nodeId)?.leaveJoined(nodeId)) {
        return { ok: true, body: { deleted: true, node_id: nodeId, emergency: true, reason, note: 'This home computer left the AIMEAT it had joined, and the peer is removed.' } };
    }

    // Removing the support upstream the settings name is the operator switching it off: the next
    // start does not link it again (services/federation/support-upstream.ts).
    await noteSupportUpstreamChoice(storage, config, nodeId, false);
    // Linked again, the peer sends its whole catalogue, because the copies here go below.
    forgetCatalogueSync(config, nodeId);

    if (emergency) {
        // ── Emergency de-peering: immediate disconnect ──
        const computer = home ? await homeComputerOfPeer(storage, peer) : null;
        // A home computer the operator stopped or bans: all of it goes but the row, which holds its id.
        const stopped = home && opts.keepStopped === true;
        // Who began it: a cleanup that meets a peer the operator is removing already only finishes that.
        const byNode = !home && opts.automatic === true && (peer.status !== 'depeering' || await nodeBeganRemoval(storage, peer));

        // 1. From here on every signed door refuses the peer: it is out of the live list, and its cached
        // key with it, so a document it signed no longer verifies from the cache.
        const removed = removingPeer(peers, nodeId);
        peers.delete(nodeId);
        peerKeyCache.delete(nodeId);
        // Out of the list first, so a computer that connects again at once finds no peer.
        if (home) homeLinksOf(config.nodeId)?.closeForNode(nodeId, 'removed');

        // 2. What the node holds of the peer goes, and the stored peer row goes LAST. The row is first
        // parked as leaving, so a stop part way (an error, a restart) keeps the peer refused and listed,
        // and the operator's second call finishes what is left; with the row deleted first, a second
        // call answered 404 and the rest stayed (security review portion 48).
        const parked = {
            ...peer, status: stopped ? 'suspended' as const : 'depeering' as const,
            // The end is now: an emergency removal has no grace. A stop part way leaves the peer listed
            // and refused, a second call of the operator finishes at once, and without one the next
            // heartbeat cycle does (peer-end.ts).
            depeerGraceEnd: stopped ? undefined : new Date().toISOString(),
        };
        let cancelledCount: number;
        let removedActions: number;
        let replicas: { expired: number; removed: number };
        try {
            // Before the row, so a stop after any later step leaves both.
            if (byNode && parked.depeerGraceEnd) await noteNodeRemoval(storage, nodeId, parked.depeerGraceEnd);
            await storage.saveFederationPeer(parked);
            if (computer) {
                // The record first: a sync of its folders that is running sees it gone and removes what it
                // wrote. The recorded origin still names the computer, so a second call finishes the rest.
                await homeComputers(storage).delete(computer.ownerGhii, computer.id);
                await forgetFoldersOf({ config, storage }, computer.ownerGhii, computer.id);
                emitChange(HOME_COMPUTERS_DOMAIN, computer.ownerGhii);
            }
            // Every open work item with the peer ends and what was held for it is returned (open-work.ts).
            cancelledCount = await endOpenWorkWith(storage, nodeId);
            // The stored template listings of this peer go with it (services/federation/remote-templates.ts).
            await deleteRemoteTemplates(storage, nodeId);
            // Its replicas go with it too. Until 2026-10-27 the emergency branch left every replica in
            // place until the cache TTL, or for as long as the time the peer had dated it, and the peer
            // could no longer take one back (secaudit2026oct26).
            replicas = await settleReplicas(storage, nodeId, 'emergency');
            // A peer removed inside its grace has its copies marked already; its own people's go now too.
            replicas.removed += await removeExpiringReplicas(storage, nodeId);
            // And the copies of its actions, which stayed in the catalogue for ever until 2026-12-23.
            removedActions = await removePeerActions(storage, nodeId);
            if (stopped) {
                // The origin stays too: it names the account, whose erasure removes the row.
                peers.set(nodeId, parked);
            } else {
                // The recorded origin goes with the row, so the name is free. No removal of a home computer
                // is kept as the operator's: the one who stops it keeps its row, and removing that row is
                // what lets the person join it again.
                await forgetPeer(storage, nodeId, { byOperator: !byNode && !home });
                await storage.deleteFederationPeer(nodeId);
                if (byNode) await clearNodeRemoval(storage, nodeId);
            }
        } catch (err) {
            peers.set(nodeId, parked);
            emitChange('federation');
            throw err;
        } finally {
            removed();
        }

        // 3. Notify other peers if requested: a signed notice to each, and each answer read. Until
        // 2026-10-16 this was an unsigned POST to a route that requires the receiving operator's own
        // session, its answer was not read, and the response said network_notified: true (QA audit S6-06).
        const notices = notifyNetwork
            ? await sendTrustNotice({ config, storage, peers }, { target_node: nodeId, advisory_type: 'suspend', reason })
            : [];
        for (const n of notices) {
            if (!n.accepted) logger.warn(`A peer did not accept the notice about the emergency de-peering of ${nodeId}`, { peer: n.node, status: n.status, error: n.error });
        }
        const accepted = notices.filter(n => n.accepted).length;

        emitChange('federation');
        return { ok: true, body: {
            deleted: true,
            node_id: nodeId,
            emergency: true,
            reason,
            cancelled_work_items: cancelledCount,
            removed_replicas: replicas.removed,
            expiring_replicas: replicas.expired,
            removed_actions: removedActions,
            // True only when the notice was asked for, there was a peer to tell, and every peer accepted it.
            network_notified: notifyNetwork && notices.length > 0 && accepted === notices.length,
            ...(notifyNetwork ? { network_notices: notices, network_notified_peers: accepted } : {}),
            note: notifyNetwork
                ? `Peer immediately de-peered — all in-flight work cancelled, escrow returned. ${accepted} of ${notices.length} peers accepted the notice.`
                : 'Peer immediately de-peered — all in-flight work cancelled, escrow returned',
        } };
    } else {
        // ── Normal de-peering: grace period ──
        const graceHours = config.depeeringGracePeriodHours;
        const gracePeriodEnd = new Date(Date.now() + graceHours * 3600_000).toISOString();

        // Another request of the operator removed or replaced the peer meanwhile: nothing is written over that.
        if (peers.get(nodeId) !== peer) {
            return { ok: false, status: 409, code: 'PEER_CHANGED', message: `The peer ${nodeId} changed while it was being removed. Look at the peer list and try again.` };
        }
        peer.status = 'depeering';
        // Stored with the row, so the grace ends after a restart too (peer-end.ts).
        peer.depeerGraceEnd = gracePeriodEnd;
        await storage.saveFederationPeer(peer);

        // Remove federated catalogue entries from this peer (mark expiring)
        const expiredActions = await expirePeerActions(storage, nodeId);

        // C.4: Rename replica entries to expiring for grace period.
        const { expired: expiredReplicas } = await settleReplicas(storage, nodeId, 'grace');

        // Remove peer keys from cache
        peerKeyCache.delete(nodeId);
        // A peer in its grace is no longer read for listings; its stored ones go now.
        await deleteRemoteTemplates(storage, nodeId);

        logger.info(`De-peering grace period started for peer ${nodeId}`, {
            expiredActions,
            expiredReplicas,
            graceHours,
            gracePeriodEnd: gracePeriodEnd,
        });

        emitChange('federation');
        return { ok: true, body: {
            deleted: false,
            node_id: nodeId,
            emergency: false,
            status: 'depeering',
            reason,
            grace_period_hours: graceHours,
            grace_period_ends: gracePeriodEnd,
            expiring_actions: expiredActions,
            expiring_replicas: expiredReplicas,
            note: `The peering is stopped. Work that is open is finished, delivered and settled as agreed for ${graceHours} hours, and new requests are refused from now on. `
                + 'After that, work still open is cancelled, morsels held for it go back, the copies of the peer\'s memory and actions are deleted, and the peer is removed.',
        } };
    }
}
