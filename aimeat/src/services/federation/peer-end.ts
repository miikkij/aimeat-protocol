/**
 * @file src/services/federation/peer-end.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The end of a peering the operator stopped. "Stop peering" parks the peer as `depeering`
 *   and stores when its grace ends (peer-remove.ts). In the grace, open work finishes, is delivered and
 *   is settled as agreed, and a new request is refused (Jouni, 2026-12-23). When it is over, this module
 *   ends what is left, as the emergency removal does at once: work still open is cancelled and the
 *   morsels held for it go back, the copies of the peer's memory and actions are deleted, and the row
 *   goes last.
 *
 *   EVERY LEAVING PEER HAS AN END. The end was kept in memory only until 2026-12-23, so a restart in the
 *   grace left the peer `depeering` for ever, with its copies and the held morsels (security review
 *   portion 46, F-a0b1eae3d8). A row with no end (one stopped before that date, or one an operator parked
 *   with a PUT) gets one from the first cycle that sees it. An emergency removal that stopped part way
 *   has an end that has passed, so it gets no grace: the next cycle finishes it.
 *
 *   A STOP PART WAY IS FINISHED LATER. The peer stays in the list, refused, until the stored row is gone,
 *   so the next cycle does the rest. Each step does only what is still there to do.
 * @structure settleAfterStore() · refreshPeers() · endFinishedPeerings()
 * @usage await endFinishedPeerings({ config, storage, peers });   // services/federation.ts runHeartbeatCycle
 * @version-history
 *   v1.0.2 — 2026-12-26 — A removal this node began itself is finished as its own (security review portion 80).
 *   v1.0.1 — 2026-12-26 — The end of a home computer is not kept as the operator's removal (security review portion 80).
 *   v1.0.0 — 2026-12-23 — Initial; the purge moved out of the heartbeat cycle (security review portion 46).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { clearNodeRemoval, forgetPeer, nodeBeganRemoval } from '../peer/origin.js';
import { peerKeyCache } from './helpers.js';
import { endOpenWorkWith } from './internal/open-work.js';
import { expirePeerActions, forgetCatalogueSync, removePeerActions } from './peer-actions.js';
import { reloadPeers } from './peer-reload.js';
import { removeExpiringReplicas, settleReplicas } from './internal/peer-replicas.js';
import { deleteRemoteTemplates } from './remote-templates.js';
import { isHomePeer } from '../federation-record/tiers.js';

type Deps = { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> };

/**
 * What an intake asks AFTER it stored something of `nodeId`: a removal that ran meanwhile listed the peer's
 * copies before this one was there, so the copy gets what the removal gave the others. In the grace it is
 * marked as running out; when the link is over (out of the live list, or a stored end that has passed, as
 * while an emergency removal works) it goes. A peer whose stored link stands keeps everything, and so does
 * one this process lists with no stored row: a removal in another process is met by refreshPeers.
 */
export async function settleAfterStore(deps: Deps, nodeId: string, stored: 'actions' | 'replicas'): Promise<void> {
  try {
    await settleStored(deps, nodeId, stored);
  } catch (err) {
    // The removal is over and the peer is refused, so nobody else comes back to this copy.
    owedBy(deps.peers).add(nodeId);
    throw err;
  }
}

async function settleStored({ config, storage, peers }: Deps, nodeId: string, stored: 'actions' | 'replicas'): Promise<void> {
  const row = await storage.getFederationPeer(nodeId);
  const listed = peers.has(nodeId);
  if (row ? row.status !== 'depeering' : listed) return;
  const over = !listed || (!!row?.depeerGraceEnd && Date.parse(row.depeerGraceEnd) <= Date.now());
  if (stored === 'replicas') { await settleReplicas(storage, nodeId, over ? 'emergency' : 'grace'); return; }
  // Linked again, the peer sends its whole catalogue, as after the removal itself.
  forgetCatalogueSync(config, nodeId);
  if (over) await removePeerActions(storage, nodeId);
  else await expirePeerActions(storage, nodeId);
}

/**
 * Bring this process's peer list to storage (peer-reload.ts), and take away what it stored of a peer that
 * another process of the node removed: until the list was read again, this one went on accepting the peer.
 * A peer whose copies could not be taken away stays owed, and the error reaches the relay, which reads the
 * list again later (services/process/bus-relay.ts).
 */
export async function refreshPeers(deps: Deps): Promise<void> {
  const before = [...deps.peers.keys()];
  await reloadPeers(deps.storage, deps.peers, deps.config.nodeId);
  const owed = owedBy(deps.peers);
  for (const nodeId of before) if (!deps.peers.has(nodeId)) owed.add(nodeId);
  const failed = await settleOwed(deps);
  if (failed) throw failed;
}

/**
 * The peers whose late copies this process has not taken away yet, per peer list: another process removed
 * the peer, or the copy stored during a removal could not be deleted. refreshPeers and each heartbeat cycle
 * (endFinishedPeerings) work through them.
 */
const owedEnds = new WeakMap<Map<string, PeerInfo>, Set<string>>();
function owedBy(peers: Map<string, PeerInfo>): Set<string> {
  let owed = owedEnds.get(peers);
  if (!owed) owedEnds.set(peers, owed = new Set());
  return owed;
}

/** Take away what is owed. Answers the last error, and what failed stays owed. */
async function settleOwed(deps: Deps): Promise<unknown> {
  const owed = owedBy(deps.peers);
  let failed: unknown;
  for (const nodeId of [...owed]) {
    // Off the list first: a copy that comes late and fails while this one works puts the peer back.
    owed.delete(nodeId);
    try {
      await settleStored(deps, nodeId, 'actions');
      await settleStored(deps, nodeId, 'replicas');
    } catch (err) {
      failed = err;
      owed.add(nodeId);
      logger.warn('The late copies of a removed peer are still here; the next cycle tries again', { peer: nodeId, error: String(err) });
    }
  }
  return failed;
}

/** What goes with a peer whose grace is over. The row is last: until then the peer is refused and listed. */
async function endPeering({ config, storage, peers }: Deps, nodeId: string, peer: PeerInfo): Promise<void> {
  const cancelled = await endOpenWorkWith(storage, nodeId);
  const actions = await removePeerActions(storage, nodeId);
  await deleteRemoteTemplates(storage, nodeId);
  // The grace renamed the peer's copies when it began. One that could not be renamed then goes now.
  await settleReplicas(storage, nodeId, 'emergency');
  const replicas = await removeExpiringReplicas(storage, nodeId);
  // An operator who took the peer back while this ran keeps the link.
  if (peers.get(nodeId) !== peer || peer.status !== 'depeering') return;
  // No removal of a home computer is kept as the operator's, as in peer-remove.ts: its person removes it
  // and joins it again under the same name. A removal this node began itself is not the operator's either.
  const byNode = await nodeBeganRemoval(storage, peer);
  await forgetPeer(storage, nodeId, { byOperator: !byNode && !isHomePeer(peer) });
  await storage.deleteFederationPeer(nodeId);
  if (byNode) await clearNodeRemoval(storage, nodeId);
  peers.delete(nodeId);
  peerKeyCache.delete(nodeId);
  forgetCatalogueSync(config, nodeId);
  emitChange('federation');
  logger.info(`Peer ${nodeId} purged after de-peering grace period expired`, { cancelled, actions, replicas });
}

/** Give a leaving peer with no end one, end the peerings whose grace is over, and take away what is owed. Never throws. */
export async function endFinishedPeerings(deps: Deps): Promise<void> {
  const { config, storage, peers } = deps;
  await settleOwed(deps);
  for (const [nodeId, peer] of [...peers.entries()].filter(([, p]) => p.status === 'depeering')) {
    try {
      const end = peer.depeerGraceEnd ? Date.parse(peer.depeerGraceEnd) : NaN;
      if (Number.isNaN(end)) {
        peer.depeerGraceEnd = new Date(Date.now() + config.depeeringGracePeriodHours * 3_600_000).toISOString();
        await storage.saveFederationPeer(peer, { fields: ['depeerGraceEnd'], whileStatus: ['depeering'] });
      } else if (end <= Date.now()) {
        await endPeering(deps, nodeId, peer);
      }
    } catch (err) {
      logger.warn('The end of a peering stopped part way; the next cycle does the rest', { peer: nodeId, error: String(err) });
    }
  }
}
