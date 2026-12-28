/**
 * @file src/services/home-link/internal/known-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a node id that a home computer asks for is the name of another server this node
 *   knows without holding it as a peer. An account holder allows a home computer, no operator does, so
 *   the id must not be one this node already reaches in another way: the direct link comes before the
 *   network's hub (services/message-delivery/delivery.ts), and a computer under that id would get the messages
 *   to that server's people, while the server's own would be refused here.
 *
 *   Two places know such servers. A NETWORK names a member with its key, so the member's own computer
 *   under the same key may join. The federation's signed DIRECTORY (services/federation/book.ts) names a
 *   node and its address and no key; an entry with an address on the internet is a server, and an entry
 *   with a private address is a computer such as the one that asks.
 *
 *   A hub that does not answer cannot say the name is free, so the join waits for it (`unanswered`).
 *
 *   nameHeldHere() asks the same of what this node holds itself: a server its operator removed, one whose
 *   people have member accounts here, and an id that differs from a known one only in letter case.
 * @structure nameKnownElsewhere(deps, nodeId, publicKey) · nameHeldHere(deps, nodeId, publicKey)
 * @usage const known = await nameKnownElsewhere(deps, r.node_id, r.public_key);
 * @version-history
 *   2026-12-28 — `stopped`: the key of a peer the operator stopped (security review, portion 88).
 *   2026-12-26 — nameHeldHere; ids are compared without letter case (security review, portion 80).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import { isPrivateHost } from '../../../config/private-host.js';
import type { Storage } from '../../../storage/interface.js';
import { listPendingPeers, removedByOperator } from '../../peer/origin.js';
import { OPERATOR_PARKED, type PeerInfo } from '../../federation.js';
import { getActiveBook } from '../../federation/book.js';
import { liveMember } from '../../federation/network/relay-hub.js';
import { networkKeysOf } from '../../federation/network/relay-send.js';
import { listHubNetworks } from '../../federation/network/store.js';

/** What `managedBy` of a member account starts with; the home node's id follows (federation-accounts/account.ts). */
const MANAGER = 'federation:';

/** Node ids are compared without letter case: two that differ only in it read as the same server to a person. */
const fold = (nodeId: string): string => nodeId.toLowerCase();
/** The id as it was asked for, and as it is usually written. */
const spellings = (nodeId: string): string[] => [...new Set([nodeId, fold(nodeId)])];

/** `taken`: another server has the name. `unanswered`: a network this node is in could not be asked. Null: free. */
export async function nameKnownElsewhere(
  deps: { storage: Storage; config: AimeatConfig }, nodeId: string, publicKey: string,
): Promise<'taken' | 'unanswered' | null> {
  const { storage, config } = deps;
  const now = Date.now();
  // The networks this node runs, then the ones it is a member of.
  const keys = (await listHubNetworks(storage))
    .flatMap(n => n.members.filter(m => fold(m.nodeId) === fold(nodeId)).map(m => liveMember(n, m.nodeId, now)?.publicKey))
    .filter((k): k is string => !!k);
  let unanswered = false;
  for (const id of spellings(nodeId)) {
    const asked = await networkKeysOf({ storage, config }, id);
    keys.push(...asked.keys);
    unanswered ||= asked.unanswered;
  }
  if (keys.some(k => k !== publicKey)) return 'taken';
  // The key it asks with is the one its network names: it is that server itself.
  if (keys.length > 0) return null;
  const listed = (await getActiveBook(storage))?.nodes.find(n => fold(n.node_id) === fold(nodeId) && !isPrivateHost(n.url));
  if (listed) return 'taken';
  return unanswered ? 'unanswered' : null;
}

/**
 * Whether the id, or the key, is one this node holds for a server of its own past or present:
 * - `removed`: the operator removed that server and has not let it in again (removedByOperator);
 * - `accounts`: people of that server have member accounts here, which its node id manages;
 * - `stopped`: the operator stopped a peer with the same key, so another id does not end the stop;
 * - `variant`: a peer, a waiting peer or this node has the id in another letter case.
 * An exact match with a peer is not asked here: that is the computer's own second approval.
 */
export async function nameHeldHere(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId'>; peers: ReadonlyMap<string, Pick<PeerInfo, 'publicKey' | 'status'>> }, nodeId: string, publicKey: string,
): Promise<'removed' | 'stopped' | 'accounts' | 'variant' | null> {
  const { storage, config, peers } = deps;
  for (const [id, peer] of peers) {
    if (peer.publicKey !== publicKey) continue;
    // The stored row too: another process of the node may have written the stop a moment ago.
    if (OPERATOR_PARKED.has(peer.status) || OPERATOR_PARKED.has((await storage.getFederationPeer(id))?.status ?? peer.status)) return 'stopped';
  }
  const same = (id: string): boolean => fold(id) === fold(nodeId);
  const removedIds = (await storage.listPeeringRequests('revoked')).map(r => r.fromNodeId).filter((id): id is string => !!id && same(id));
  for (const id of new Set([nodeId, ...removedIds])) {
    if (await removedByOperator(storage, { nodeId: id, publicKey })) return 'removed';
  }
  for (const id of spellings(nodeId)) {
    // A closed member account counts too: its home's notice opens or erases it.
    if ((await storage.listOwnersManagedBy(MANAGER + id, { limit: 1 })).length) return 'accounts';
  }
  if ((await storage.countOpenOwnersByManager(MANAGER)).some(r => same(r.managedBy.slice(MANAGER.length)))) return 'accounts';
  const known = [config.nodeId, ...peers.keys(), ...(await listPendingPeers(storage)).map(p => p.nodeId)];
  if (known.some(id => id !== nodeId && same(id))) return 'variant';
  // The map holds the stored peers (peer-reload.ts). One that another process added a moment ago is read by its usual spelling.
  return fold(nodeId) !== nodeId && await storage.getFederationPeer(fold(nodeId)) ? 'variant' : null;
}
