/**
 * @file src/services/identity/move-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records of a home move (federation phase 4, 4.2, plan doc-mxmp8be9l8tj): on the
 *   NEW home, the move a person asked for (`move-in.<personId>`); on the OLD home, the move another
 *   node asked for one of its people (`move-out.<ghii>`). One record per person and side, under the
 *   system identity of person logs, written on its version (record-cas.ts).
 *
 *   HOW A MOVE GOES STALE. A request the person does not confirm on the old home is dropped after
 *   seven days. A confirmed move keeps the old home's record for 90 days (decision W8): the old home
 *   answers sign-ins and messages with the new address that long. The moved data on the old home is
 *   removed when the new home says it took it all, or 30 days after the confirmation (W8).
 * @structure MoveIn · MoveOut · getMoveIn() · putMoveIn() · getMoveOut() · putMoveOut() · dropMoveOut()
 *   · MOVE_REQUEST_DAYS · MOVE_FORWARD_DAYS · MOVE_PURGE_DAYS
 * @usage const out = await getMoveOut(storage, 'alice@old');
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord } from '../record-cas.js';
import { PERSON_GAII, storedHomeLog } from './person-store.js';
import { verifyPersonLog } from './person-log.js';
import { FEDERATION_ADDRESSES_KEY, FEDERATION_PROVIDER } from '../federation/member-account/lookup.js';

/** An unconfirmed request is dropped after this many days. */
export const MOVE_REQUEST_DAYS = 7;
/** The old home answers with the new address this long after the move (W8). */
export const MOVE_FORWARD_DAYS = 90;
/** The moved data stays on the old home at most this long after the confirmation (W8). */
export const MOVE_PURGE_DAYS = 30;

const TAG = 'person-identity';
const IN_PREFIX = 'move-in.';
const OUT_PREFIX = 'move-out.';

/** The new home's record of a move a person asked for. */
export interface MoveIn {
  request_id: string;
  person_id: string;
  /** The person's account here (their member account, which becomes their home account). */
  ghii: string;
  /** The old home and the person's address there. */
  from: { node_id: string; url: string; ghii: string };
  state: 'asked' | 'moving' | 'done' | 'failed';
  /** Moved with the person's move key, without the old home (move-key.ts). */
  by_key?: boolean;
  asked_at: string;
  confirmed_at?: string;
  done_at?: string;
  /** What arrived: memory records, agents, morsels. */
  counts?: { records: number; files?: number; agents: number; morsels: number; refused?: number };
  /** The servers the old home told, and what each answered (its moveDone). */
  peers?: PeerTold[];
  error?: string;
}

/** A record or file the new home did not take (its limits, or a key it held already): the old home keeps it. */
export interface KeptBack { owner: string; key: string; kind: 'record' | 'file' }
/** At most this many are named; past it the old home keeps nothing back by name, and the page says how many were refused. */
export const KEPT_BACK_MAX = 10_000;

/** What one peer of the old home answered to the person's new log. */
export interface PeerTold { node: string; outcome: 'followed' | 'no_account' | 'unreachable' | 'refused'; at: string }

/** The old home's record of a move another node asked for one of its people. */
export interface MoveOut {
  request_id: string;
  person_id: string;
  /** The person's address here before the move. */
  ghii: string;
  to: { node_id: string; url: string; key: string; ghii: string };
  state: 'waiting' | 'confirmed' | 'done' | 'cancelled';
  /** The person moved with their move key, without this node (moved-notice.ts leftByKey). */
  by_key?: boolean;
  asked_at: string;
  confirmed_at?: string;
  done_at?: string;
  /** When the moved data here is removed: the new home's done, or this date. */
  purge_after?: string;
  /** When the moved data here was removed. */
  purged_at?: string;
  /** When the old home stops answering with the new address. */
  forward_until?: string;
  /** The agents that moved: old and new identifier. */
  agents?: { from: string; to: string }[];
  /** What each peer answered to the new log (move-home.ts tellPeers). */
  peers?: PeerTold[];
  /** What the new home did not take, kept here when the moved data is removed. */
  kept_back?: KeptBack[];
  counts?: { records: number; files?: number; agents: number; morsels: number; refused?: number };
}

const parseIn = (v: unknown): MoveIn | null => (v && typeof v === 'object' && (v as MoveIn).request_id ? v as MoveIn : null);
const parseOut = (v: unknown): MoveOut | null => (v && typeof v === 'object' && (v as MoveOut).request_id ? v as MoveOut : null);

export async function getMoveIn(storage: Storage, personId: string): Promise<MoveIn | null> {
  return parseIn((await storage.getMemory(PERSON_GAII, IN_PREFIX + personId))?.value);
}

/** Write the new home's record with `mutate` on the stored one (null when none). */
export async function putMoveIn(storage: Storage, personId: string, mutate: (cur: MoveIn | null) => MoveIn): Promise<MoveIn> {
  return updateRecord(storage, PERSON_GAII, IN_PREFIX + personId, parseIn, cur => mutate(cur), { tag: TAG }) as Promise<MoveIn>;
}

/** Every move into this node, for the round (a few per person at most). */
export async function listMoveIns(storage: Storage): Promise<MoveIn[]> {
  return (await storage.listMemory(PERSON_GAII, { prefix: IN_PREFIX })).map(r => parseIn(r.value)).filter((x): x is MoveIn => !!x);
}

export async function getMoveOut(storage: Storage, ghii: string): Promise<MoveOut | null> {
  return parseOut((await storage.getMemory(PERSON_GAII, OUT_PREFIX + ghii))?.value);
}

export async function putMoveOut(storage: Storage, ghii: string, mutate: (cur: MoveOut | null) => MoveOut): Promise<MoveOut> {
  return updateRecord(storage, PERSON_GAII, OUT_PREFIX + ghii, parseOut, cur => mutate(cur), { tag: TAG }) as Promise<MoveOut>;
}

export async function dropMoveOut(storage: Storage, ghii: string): Promise<void> {
  if (await storage.getMemory(PERSON_GAII, OUT_PREFIX + ghii)) await storage.deleteMemory(PERSON_GAII, OUT_PREFIX + ghii);
}

/** Every old-home record, for the round that drops stale requests and purges moved data. */
export async function listMoveOuts(storage: Storage): Promise<MoveOut[]> {
  return (await storage.listMemory(PERSON_GAII, { prefix: OUT_PREFIX })).map(r => parseOut(r.value)).filter((x): x is MoveOut => !!x);
}

/**
 * The new identifier of an agent of `ghii` that moved with its person, or null. An agent stays here
 * until the new home has its records (move-home.ts moveDone); from the confirmation on it acts from
 * the new home only, so a token for it here is refused (routes/auth.ts).
 */
export async function movedAgent(storage: Storage, ghii: string, gaii: string): Promise<string | null> {
  const out = await getMoveOut(storage, ghii);
  const listed = out && (out.state === 'confirmed' || out.state === 'done') ? out.agents?.find(a => a.from === gaii)?.to : undefined;
  if (listed) return listed;
  // After the move record's 90 days: the person's log kept here names every move of their agents.
  const log = await storedHomeLog(storage, ghii);
  const read = log ? await verifyPersonLog(log) : null;
  if (!read?.ok) return null;
  let to: string | null = null;
  for (const m of read.state.agentMoves) if (m.from === (to ?? gaii)) to = m.to;
  return to;
}

/**
 * Where a person or agent of this node who moved away is now, or null for one who did not move.
 * `forward`: within the forwarding time after the confirmation (MOVE_FORWARD_DAYS), a message for the
 * old address goes on to the new one; after it the sender is told the new address. A member account
 * that was never a home here names no address of this node among its addresses, and is not moved.
 */
export async function movedAddress(storage: Storage, address: string, now = Date.now()): Promise<{ to: string; forward: boolean } | null> {
  const hash = address.indexOf('#');
  const ghii = hash >= 0 ? address.slice(address.indexOf('#') + 1) : address;
  const record = await storage.getGHII(ghii);
  const ids = record?.externalIdentities ?? {};
  const addresses = (ids[FEDERATION_ADDRESSES_KEY] ?? '').split(',');
  const home = ids[FEDERATION_PROVIDER];
  if (!home || !addresses.includes(ghii) || home === ghii) return null;
  const out = await getMoveOut(storage, ghii);
  const forward = !!out?.forward_until && Date.parse(out.forward_until) > now;
  if (hash < 0) return { to: home, forward };
  const agent = await movedAgent(storage, ghii, address);
  return agent ? { to: agent, forward } : null;
}

export const daysFrom = (iso: string, days: number): string => new Date(Date.parse(iso) + days * 86_400_000).toISOString();
