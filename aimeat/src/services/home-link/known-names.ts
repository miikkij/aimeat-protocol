/**
 * @file src/services/home-link/known-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a node id that a home computer asks for is the name of another server this node
 *   knows without holding it as a peer. An account holder allows a home computer, no operator does, so
 *   the id must not be one this node already reaches in another way: the direct link comes before the
 *   network's hub (services/message/delivery.ts), and a computer under that id would get the messages
 *   to that server's people, while the server's own would be refused here.
 *
 *   Two places know such servers. A NETWORK names a member with its key, so the member's own computer
 *   under the same key may join. The federation's signed DIRECTORY (services/federation/book.ts) names a
 *   node and its address and no key; an entry with an address on the internet is a server, and an entry
 *   with a private address is a computer such as the one that asks.
 *
 *   A hub that does not answer cannot say the name is free, so the join waits for it (`unanswered`).
 * @structure nameKnownElsewhere(deps, nodeId, publicKey)
 * @usage const known = await nameKnownElsewhere(deps, r.node_id, r.public_key);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import { isPrivateHost } from '../../config/private-host.js';
import type { Storage } from '../../storage/interface.js';
import { getActiveBook } from '../federation/book.js';
import { liveMember } from '../federation/network/relay-hub.js';
import { networkKeysOf } from '../federation/network/relay-send.js';
import { listHubNetworks } from '../federation/network/store.js';

/** `taken`: another server has the name. `unanswered`: a network this node is in could not be asked. Null: free. */
export async function nameKnownElsewhere(
  deps: { storage: Storage; config: AimeatConfig }, nodeId: string, publicKey: string,
): Promise<'taken' | 'unanswered' | null> {
  const { storage, config } = deps;
  const now = Date.now();
  // The networks this node runs, then the ones it is a member of.
  const keys = (await listHubNetworks(storage)).map(n => liveMember(n, nodeId, now)?.publicKey).filter((k): k is string => !!k);
  const asked = await networkKeysOf({ storage, config }, nodeId);
  keys.push(...asked.keys);
  if (keys.some(k => k !== publicKey)) return 'taken';
  // The key it asks with is the one its network names: it is that server itself.
  if (keys.length > 0) return null;
  const listed = (await getActiveBook(storage))?.nodes.find(n => n.node_id === nodeId);
  if (listed && !isPrivateHost(listed.url)) return 'taken';
  return asked.unanswered ? 'unanswered' : null;
}
