/**
 * @file src/services/home-link-record/registry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the rest of the node asks the home computers' connections, without importing the
 *   code that makes them: the removal of a peer closes the connection of a home computer
 *   (services/federation/peer-remove.ts), the closing of an account closes its computers
 *   (services/owner/lifecycle.ts, erasure.ts), and the removal of the node this computer joined ends
 *   the join. Those modules are imported by the connections themselves, so a direct import is a cycle.
 * @structure HomeLinks · registerHomeLinks(nodeId, links) · homeLinksOf(nodeId) · closeHomeComputersOf(owner)
 * @usage homeLinksOf(config.nodeId)?.closeForNode(peerId, 'removed');
 * @version-history
 *   2026-12-24 — forgetAccount takes a line, so the next holder of the name keeps theirs (security review,
 *     item 51.4b).
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import type { CLOSE } from './contract.js';

export interface HomeLinks {
  /** Close the connection of the home computer `peerId`. */
  closeForNode(peerId: string, why: keyof typeof CLOSE): void;
  /** Close the connections of the home computers of account `owner`. */
  closeForOwner(owner: string): void;
  /**
   * Account `ownerGhii` is erased: its home computers go, with their peers, and its connection to an account
   * elsewhere. A computer allowed after `upTo` and a connection of the account that holds the name now stay.
   */
  forgetAccount(ownerGhii: string, upTo: string): Promise<void>;
  /** `peerId` is removed here: when it is the AIMEAT this computer joined, leave it. True when it was. */
  leaveJoined(peerId: string): Promise<boolean>;
}

// process-local: each process of a node makes its own at boot; keyed by node id, so a process with several nodes keeps them apart.
const links = new Map<string, HomeLinks>();

export function registerHomeLinks(nodeId: string, l: HomeLinks): void {
  links.set(nodeId, l);
}

export function homeLinksOf(nodeId: string): HomeLinks | undefined {
  return links.get(nodeId);
}

/**
 * The account is deactivated or erased: its computers' connections in this process close now. Another
 * process closes its own at its next round over them (HomeHub.beat). A computer whose account may
 * still connect opens a new connection.
 */
export function closeHomeComputersOf(owner: string): void {
  for (const l of links.values()) l.closeForOwner(owner);
}
