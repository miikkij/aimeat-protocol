/**
 * @file src/services/home-link/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home computers of an account, at the node they joined. One record a computer in the
 *   account's service namespace (`home.computer.<id>`), which no agent or app of the person can write.
 *   The peer itself is an ordinary federation peer of tier `home`; its recorded origin
 *   (services/peer/origin.ts, source `home-computer`) names the account, and its URL carries the id.
 * @structure HomeComputer · homeComputers(storage) · homeComputerOfPeer(storage, peer, origins?)
 * @usage const mine = await homeComputers(storage).list(ownerGhii);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import type { Storage } from '../../storage/interface.js';
import { homeIdOf } from '../../utils/home-route.js';
import { listPeerOrigins, type PeerOrigin } from '../peer/origin.js';
import { serviceRecords, type ServiceRecords } from '../service-records.js';

/** The change event of a person's list of home computers. */
export const HOME_COMPUTERS_DOMAIN = 'home-computers';

export interface HomeComputer {
  /** `hc_<16 hex>`. */
  id: string;
  /** The name the person saw when they allowed it. */
  name: string;
  /** The AIMEAT on the computer. */
  node_id: string;
  approved_at: string;
}

const parse = (v: unknown): HomeComputer | null => {
  const c = v as Partial<HomeComputer> | null;
  return c && typeof c === 'object' && [c.id, c.name, c.node_id, c.approved_at].every(x => typeof x === 'string') ? c as HomeComputer : null;
};

/** The records of joined home computers. */
export function homeComputers(storage: Storage): ServiceRecords<HomeComputer> {
  return serviceRecords<HomeComputer>(storage, 'home.computer.', { parse });
}

/**
 * The computer behind a `home` peer: its account and its record. `record` is null when the record is
 * gone or names another node, and the whole answer when the peer was not made by an approval.
 */
export async function homeComputerOfPeer(
  storage: Storage, peer: { nodeId: string; url: string }, origins?: Map<string, PeerOrigin>,
): Promise<{ id: string; ownerGhii: string; record: HomeComputer | null } | null> {
  const id = homeIdOf(peer.url);
  const origin = (origins ?? await listPeerOrigins(storage)).get(peer.nodeId);
  if (!id || origin?.source !== 'home-computer') return null;
  const record = await homeComputers(storage).get(origin.by, id);
  return { id, ownerGhii: origin.by, record: record?.node_id === peer.nodeId ? record : null };
}
