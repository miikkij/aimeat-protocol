/**
 * @file src/services/federation/home-relay.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description In whose name a person's home computer relays through this node. No operator admitted the
 *   computer: an account holder here did, so its relay claim is not a server's word about other people.
 *   It names an account of the computer itself (`alice@<the computer's node id>`, which is what a home
 *   computer signs) or the account here that joined it. Any other name is refused.
 *
 *   The account that joined it is the answer. A call that goes on to another server
 *   (routes/federation-sync/routing.ts) goes in that account's name and takes the routing morsel from it,
 *   as that person's own call of the route does. An account that is not active relays nothing, as its
 *   computers hold no connection (services/home-link/internal/hub.ts standingOf).
 * @structure homeRelayAccount(storage, peer, caller)
 * @usage const account = await homeRelayAccount(storage, peer, claim.caller);  // null: refuse the relay
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review, portion 88).
 */
import { ownerRefuses, recordIssuedAt } from '../../auth/credential-age.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { homeComputerOfPeer } from '../home-link-record/store.js';

/** The GHII of the account the home computer `peer` relays for, or null when it may not relay with this caller. */
export async function homeRelayAccount(
  storage: Storage, peer: { nodeId: string; url: string }, caller: unknown,
): Promise<string | null> {
  const at = await homeComputerOfPeer(storage, peer);
  if (!at?.record) return null;
  // An empty caller names nobody (relay-claim.ts); the account is known either way.
  const named = typeof caller === 'string' ? caller : '';
  const ofTheComputer = named.lastIndexOf('@') > 0 && named.slice(named.lastIndexOf('@') + 1) === peer.nodeId;
  if (named !== '' && named !== at.ownerGhii && !ofTheComputer) return null;
  const owner = await storage.getOwner(localAccountName(at.ownerGhii));
  return ownerRefuses(owner, recordIssuedAt(at.record.approved_at)) ? null : at.ownerGhii;
}
