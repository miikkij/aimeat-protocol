/**
 * @file src/services/home-link-record/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home computers of an account, at the node they joined. One record a computer in the
 *   account's service namespace (`home.computer.<id>`), which no agent or app of the person can write.
 *   The peer itself is an ordinary federation peer of tier `home`; its recorded origin
 *   (services/peer/origin.ts, source `home-computer`) names the account, and its URL carries the id.
 * @structure HomeAccess · HomeComputer · homeComputers(storage) · liveAccess · accessView · homeComputerOfPeer(storage, peer, origins?)
 * @usage const mine = await homeComputers(storage).list(ownerGhii);
 * @version-history
 *   2026-12-28 — Also for an account on a node whose id is a single word (`localhost`): a password change, a
 *     password reset and "sign out everywhere" there did their work and then answered 500.
 *   2026-12-26 — homeComputerOfPeer reads the one origin it needs (security review, portion 80).
 *   2026-12-24 — The permission of a home account to act in the account (`access`), and when it ends.
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import type { Storage } from '../../storage/interface.js';
import { homeIdOf } from '../../utils/home-route.js';
import { readPeerOrigin, type PeerOrigin } from '../peer/origin.js';
import { serviceRecords, type ServiceRecords } from '../service-records.js';
import { HOME_ACCOUNT_IDLE_DAYS } from './account-contract.js';
import type { HomeAccountRights } from './account-rights.js';

/** The change event of a person's list of home computers. */
export const HOME_COMPUTERS_DOMAIN = 'home-computers';

/** The person's permission to a home account on the computer to act in their account (account-access.ts). */
export interface HomeAccess {
  /** The home account, and when it was made. */
  ghii: string;
  created_at: string;
  rights: HomeAccountRights;
  allowed_at: string;
  used_at?: string;
}

export interface HomeComputer {
  /** `hc_<16 hex>`. */
  id: string;
  /** The name the person saw when they allowed it. */
  name: string;
  /** The AIMEAT on the computer. */
  node_id: string;
  approved_at: string;
  access?: HomeAccess;
}

const parse = (v: unknown): HomeComputer | null => {
  const c = v as Partial<HomeComputer> | null;
  return c && typeof c === 'object' && [c.id, c.name, c.node_id, c.approved_at].every(x => typeof x === 'string') ? c as HomeComputer : null;
};

/** The records of joined home computers. In the `svc:` namespace on every node (null), also one whose id is a single word. */
export function homeComputers(storage: Storage): ServiceRecords<HomeComputer> {
  return serviceRecords<HomeComputer>(storage, 'home.computer.', { parse, ownNamespaceWithoutServiceOne: null });
}

const accessEndsAt = (a: HomeAccess): number => Date.parse(a.used_at ?? a.allowed_at) + HOME_ACCOUNT_IDLE_DAYS * 86_400_000;

/** The permission of `computer` to act in the account while it holds, or null. */
export function liveAccess(computer: Pick<HomeComputer, 'access'>, now = Date.now()): HomeAccess | null {
  return computer.access && now < accessEndsAt(computer.access) ? computer.access : null;
}

/** The permission as its person reads it. */
export function accessView(computer: Pick<HomeComputer, 'access'>): Record<string, unknown> | null {
  const a = liveAccess(computer);
  return a && {
    ghii: a.ghii, rights: a.rights, allowed_at: a.allowed_at, ...(a.used_at ? { used_at: a.used_at } : {}),
    ends_at: new Date(accessEndsAt(a)).toISOString(),
  };
}

/**
 * The computer behind a `home` peer: its account and its record. `record` is null when the record is
 * gone or names another node, and the whole answer when the peer was not made by an approval.
 */
export async function homeComputerOfPeer(
  storage: Storage, peer: { nodeId: string; url: string }, origins?: Map<string, PeerOrigin>,
): Promise<{ id: string; ownerGhii: string; record: HomeComputer | null } | null> {
  const id = homeIdOf(peer.url);
  const origin = origins ? origins.get(peer.nodeId) : await readPeerOrigin(storage, peer.nodeId);
  if (!id || origin?.source !== 'home-computer') return null;
  const record = await homeComputers(storage).get(origin.by, id);
  return { id, ownerGhii: origin.by, record: record?.node_id === peer.nodeId ? record : null };
}
