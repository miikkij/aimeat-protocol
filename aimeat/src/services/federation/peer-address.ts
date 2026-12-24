/**
 * @file src/services/federation/peer-address.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Keeps with each peer row when its address was first reached on the public internet
 *   (`reachedPublicAt`), so that a peer whose name answers a private address later is refused also after a
 *   restart (utils/public-origin.ts; security review portion 46, F-e9993a9110).
 * @structure keepPublicAddresses()
 * @usage keepPublicAddresses(storage, peers);   // server-bootstrap/service-init.ts, once the rows are read
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { logger } from '../../utils/logger.js';
import { knownPublic, onReachedPublic } from '../../utils/public-origin.js';

/** Note the origins the rows hold, and write one to its peer row when it is first reached. Answers how to stop. */
export function keepPublicAddresses(storage: Pick<Storage, 'saveFederationPeer'>, peers: ReadonlyMap<string, PeerInfo>): () => void {
  for (const p of peers.values()) if (p.reachedPublicAt) knownPublic(p.url);
  return onReachedPublic(origin => {
    for (const p of peers.values()) {
      if (p.reachedPublicAt || !URL.canParse(p.url) || new URL(p.url).origin !== origin) continue;
      p.reachedPublicAt = new Date().toISOString();
      Promise.resolve(storage.saveFederationPeer(p, { fields: ['reachedPublicAt'] })).catch(err => {
        logger.warn('federation: could not note that a peer has a public address', { peer: p.nodeId, error: String(err) });
      });
    }
  });
}
