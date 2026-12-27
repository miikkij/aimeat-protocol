/**
 * @file src/services/home-link-record/link-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two records a home computer keeps in its own system namespace: which AIMEAT it joined
 *   (`home.link`, written by ./join.ts), and which account here is connected to the person's account
 *   there (`home.account`, written by ./home-account.ts). Each has a mark of its own, so work that
 *   began for one link never writes on a newer one.
 * @structure HomeLinkDeps · HomeLink · readLink · changeLink · HomeAccountLink · readAccountLink · changeAccountLink · HOME_LINK_DOMAIN
 * @usage const link = await readLink(deps);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Extracted from join.ts, with the record of the connected account.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import type { PeerInfo } from '../federation.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import type { HomeAccountRights } from './account-rights.js';

export interface HomeLinkDeps { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> }
export type StoreDeps = Pick<HomeLinkDeps, 'config' | 'storage'>;

/** The change event of the join panel. */
export const HOME_LINK_DOMAIN = 'home-link';

/** Why a link ended: nobody allowed it in time, the other AIMEAT removed it, or this one left. */
export type EndedWhy = 'expired' | 'removed' | 'left';

export interface HomeLink {
  /** Tells one join from the next, so a loop that is still ending never writes on a newer link. */
  try_id: string;
  state: 'waiting' | 'joined' | 'ended';
  url: string;
  node_id: string;
  public_key: string;
  name: string;
  asked_at: string;
  /** While waiting: where the person allows this computer, and until when. */
  approve_url?: string;
  expires_at?: string;
  /** Since it joined: its id there, and the account that allowed it. */
  id?: string;
  account?: string;
  joined_at?: string;
  ended_at?: string;
  ended_why?: EndedWhy;
}

/** The account here that acts in the person's account at the joined AIMEAT, or asks to. */
export interface HomeAccountLink {
  try_id: string;
  state: 'waiting' | 'linked' | 'ended';
  /** The account here, and when it was made. */
  ghii: string;
  created_at: string;
  url: string;
  node_id: string;
  asked_at: string;
  approve_url?: string;
  expires_at?: string;
  /** Since it is connected: the account there, and what the person allows. */
  account?: string;
  rights?: HomeAccountRights;
  linked_at?: string;
  ended_at?: string;
  /** This end stopped it, the other end did (or 90 days without use), or the computer left. */
  ended_why?: 'stopped' | 'ended_there' | 'computer_left';
}

export const systemOf = (config: Pick<AimeatConfig, 'nodeId'>): string => `system@${config.nodeId}`;

type Kept = { try_id: string; state: string };

async function read<T extends Kept>(deps: StoreDeps, key: string): Promise<T | null> {
  const v = (await deps.storage.getMemory(systemOf(deps.config), key))?.value as T | undefined;
  return v && typeof v === 'object' && typeof v.state === 'string' ? v : null;
}

/** Change the record when it is still the one `tryId` names (null: whatever is there). Null when it is not, or `change` answers null. */
async function change<T extends Kept>(deps: StoreDeps, key: string, tryId: string | null, to: (v: T | null) => T | null): Promise<T | null> {
  let written: T | null = null;
  await updateRecord<T | null>(deps.storage, systemOf(deps.config), key, v => (v as T | undefined) ?? null, (v) => {
    written = tryId !== null && v?.try_id !== tryId ? null : to(v);
    return written ?? UNCHANGED;
  }, { tag: 'home-link' });
  if (written) emitChange(HOME_LINK_DOMAIN);
  return written;
}

const LINK = 'home.link';
const ACCOUNT = 'home.account';

export const readLink = (deps: StoreDeps): Promise<HomeLink | null> => read<HomeLink>(deps, LINK);
export const changeLink = (deps: StoreDeps, tryId: string | null, to: (l: HomeLink | null) => HomeLink | null): Promise<HomeLink | null> =>
  change<HomeLink>(deps, LINK, tryId, to);

export const readAccountLink = (deps: StoreDeps): Promise<HomeAccountLink | null> => read<HomeAccountLink>(deps, ACCOUNT);
export const changeAccountLink = (deps: StoreDeps, tryId: string | null, to: (a: HomeAccountLink | null) => HomeAccountLink | null): Promise<HomeAccountLink | null> =>
  change<HomeAccountLink>(deps, ACCOUNT, tryId, to);

/** The account is erased here: nothing of it stays in the record, nor in the bin. */
export async function forgetAccountLink(deps: StoreDeps): Promise<void> {
  await deps.storage.bulkDeleteMemory([{ ownerGaii: systemOf(deps.config), key: ACCOUNT }]);
  emitChange(HOME_LINK_DOMAIN);
}
