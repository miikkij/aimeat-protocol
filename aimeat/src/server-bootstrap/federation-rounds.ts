/**
 * @file src/server-bootstrap/federation-rounds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two timed federation rounds a start sets going: the directory book, which is part
 *   of cross-federation and follows its switch, and the network round, which does not. The network
 *   round is how a member applies its hub's withdrawals and expiries, so it runs on every node: a
 *   network is joined with that switch off as well. A node in no network reads its empty lists.
 * @structure startFederationRounds({ storage, config, peers })
 * @usage startFederationRounds({ storage, config, peers });   // service-init.ts, after the peers are loaded
 * @version-history
 *   2026-12-26 — The directory book stops at once when cross-federation is turned off (portion U8, F-1effbe60ec).
 *   v1.0.0 — 2026-12-26 — Initial: moved from service-init.ts, and the network round no longer waits for
 *     AIMEAT_CROSS_FEDERATION_ENABLED (security review portion 77, F-9f8e7a3a69).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { MemberDeps } from '../services/federation/network/member.js';
import { assembleBook, pullBook } from '../services/federation/book.js';
import { syncMemberships } from '../services/federation/network/member.js';
import { listMemberships } from '../services/federation/network/store.js';
import { heldReceiver } from '../services/federation-intake/relay-receive.js';
import { sweepOwnNodes } from '../services/federation-admin/own-nodes.js';
import { tellRefusals } from '../services/federation/network/agreement-hub.js';
import { tellHandovers } from '../services/federation/network/handover-ask.js';
import { syncAgreementLinks } from '../services/federation/network/agreement-member.js';
import { followHandovers } from '../services/federation/network/agreement-handover.js';
import { syncAnchors } from '../services/federation/anchor/operations.js';
import { syncAllNetworkGroups } from '../services/federation-admin/network-distribution.js';
import { claimedSweep } from '../services/process-lease.js';
import { logger } from '../utils/logger.js';

export const BOOK_INTERVAL_MS = 120_000;
export const NETWORK_SYNC_MS = 300_000;

export function startFederationRounds(deps: { storage: Storage; config: AimeatConfig; peers: MemberDeps['peers'] }): void {
  const { storage, config, peers } = deps;

  // Federation book — the primary (genesis/anchor, no genesisUrl) assembles the book of operator
  // GHIIs + resources from its peers' node-cards; leaf nodes mirror it by pulling from their genesis.
  // Runs on a low-frequency timer; manual rebuild/pull endpoints exist too.
  if (config.crossFederationEnabled !== false) {
    const isPrimary = !config.genesisUrl;
    // One process per round, as every sweep below (services/process-lease.ts claimSweepTick).
    const tick = claimedSweep(storage, config, 'federation-book', BOOK_INTERVAL_MS, () => {
      if (config.crossFederationEnabled === false) return; // turned off while the node runs
      if (isPrimary) {
        assembleBook(config, storage, peers).catch(err => logger.warn('Federation directory assembly failed', { error: String(err) }));
      } else {
        pullBook(config, storage, peers).then(r => {
          if (r.applied) logger.info('Federation directory mirrored from genesis', { version: r.book_version });
        }).catch(err => logger.warn('Federation directory pull failed', { error: String(err) }));
      }
    });
    setTimeout(tick, 15_000); // initial run shortly after boot
    // process-local: nothing; each process ticks, and claimedSweep lets one of them run the round.
    setInterval(tick, BOOK_INTERVAL_MS);
  }

  // Networks this node belongs to: the rules and revocations that moved, relations whose credential
  // was withdrawn or expired, and this node's own credential renewed (services/federation/network/member.ts).
  const networkTick = claimedSweep(storage, config, 'federation-network-sync', NETWORK_SYNC_MS, () => {
    syncMemberships({ storage, config, peers, receiveHeld: heldReceiver({ storage, config, peers }) })
      .then(() => syncAgreementLinks({ storage, config, peers }))
      .then(() => followHandovers({ storage, config, peers }))
      // The anchors' vouches, at most once an hour (services/federation/anchor/operations.ts, phase 5.5).
      .then(() => readVouches(deps))
      .catch(err => logger.warn('Network sync failed', { error: String(err) }));
    // On the hub: each network's AIMEAT group follows its live members, so an expired one leaves it
    // (services/federation-admin/network-distribution.ts, federation phase 3).
    syncAllNetworkGroups({ storage, config, peers }).catch(err => logger.warn('Network group sync failed', { error: String(err) }));
    // On the hub: a person's own node goes when their account closes, their home node leaves or the
    // rule stops allowing it (services/federation-admin/own-nodes.ts, federation phase C.1).
    sweepOwnNodes({ storage, config, peers }).catch(err => logger.warn('Own node round failed', { error: String(err) }));
    // On the hub: a refused agreement whose proposer did not answer is told to it again (agreement-hub.ts).
    tellRefusals({ storage, config }).catch(err => logger.warn('Telling refused agreements failed', { error: String(err) }));
    // On the hub: a handover, or the answer to one, that the partner did not take is sent again (handover-ask.ts).
    tellHandovers({ storage, config }).catch(err => logger.warn('Telling handovers failed', { error: String(err) }));
  });
  setTimeout(networkTick, 20_000);
  // process-local: nothing; each process ticks, and claimedSweep lets one of them run the round.
  setInterval(networkTick, NETWORK_SYNC_MS);
}

/** The vouches decide what a network's links may do. With cross-federation off, a node in no network asks no anchor. */
async function readVouches({ storage, config, peers }: { storage: Storage; config: AimeatConfig; peers: MemberDeps['peers'] }): Promise<void> {
  if (config.crossFederationEnabled === false && (await listMemberships(storage)).length === 0) return;
  await syncAnchors({ storage, config, peers });
}
