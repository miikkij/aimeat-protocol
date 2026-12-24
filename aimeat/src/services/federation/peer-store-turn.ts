/**
 * @file src/services/federation/peer-store-turn.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One store of a peer's list at a time. A store reads how many entries of the peer are here,
 *   then adds up to the maximum per peer (federation.catalogue_max_per_peer). Requests of one peer that
 *   arrived together each counted the same room, so the peer held several times the maximum (security
 *   review portion 48). The turn is held in the node's storage, so the processes of one node share it.
 * @structure PeerStoreBusy · onePeerAtATime(config, list, peerNodeId, store)
 * @usage return onePeerAtATime(config, 'actions', peer.nodeId, () => store());   // throws PeerStoreBusy
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import { takeLock } from '../ephemeral-claims.js';

/** How long a turn stands when its process stopped, and how long the next request of the peer waits for one. */
const STAND_MS = 120_000;
const WAIT_MS = 20_000;

/** The peer's earlier list is still being stored. A route answers 429 with Retry-After, and the peer sends again. */
export class PeerStoreBusy extends Error {
  readonly status = 429;
  readonly code = 'RATE_LIMITED';
  readonly retryAfterSec = 30;
  constructor(peerNodeId: string) {
    super(`An earlier list of ${peerNodeId} is still being stored here. Send this one again in 30 s.`);
    this.name = 'PeerStoreBusy';
  }
}

/** Run `store` when no other store of the same list of this peer runs, waiting for it a while. */
export async function onePeerAtATime<T>(
  config: Pick<AimeatConfig, 'nodeId'>, list: 'actions' | 'genesis', peerNodeId: string, store: () => Promise<T>,
): Promise<T> {
  const turn = await takeLock('peer-list-store', `${config.nodeId} ${list} ${peerNodeId}`, { standMs: STAND_MS, waitMs: WAIT_MS });
  if (!turn) throw new PeerStoreBusy(peerNodeId);
  try {
    return await store();
  } finally {
    await turn.release();
  }
}
