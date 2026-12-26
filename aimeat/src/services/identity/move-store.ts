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
 *   Both records of a person are removed at their erasure (forgetMoves), and the round drops a record
 *   whose person no longer holds the name.
 * @structure MoveDeps · MoveIn · MoveOut · getMoveIn() · putMoveIn() · dropMoveIn() · getMoveOut() · putMoveOut() ·
 *   dropMoveOut() · forgetMoves() · assertMoving() · moveRecordsOf() · MOVE_REQUEST_DAYS · MOVE_FORWARD_DAYS · MOVE_PURGE_DAYS
 * @usage const out = await getMoveOut(storage, 'alice@old');
 * @version-history
 *   2026-12-25 — The records name what a move leaves at the old home (security review, decisions of portions 53 and 54).
 *   2026-12-25 — forgetMoves leaves nothing in the bin; assertMoving stops a copy whose account was erased
 *     (security review portion 53, change-prover).
 *   2026-12-24 — A change may leave the record as it is (UNCHANGED), and a delete is made on the version read;
 *     the records name what replaced a request, what did not move and how far the copy is; forgetMoves removes
 *     both records at an erasure (security review portion 53).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { updateRecord, type UNCHANGED } from '../record-cas.js';
import { PERSON_GAII, storedHomeLog } from './person-store.js';
import { verifyPersonLog } from './internal/person-log.js';
import type { LeftAtHome } from './internal/move-left.js';
import { FEDERATION_ADDRESSES_KEY, FEDERATION_PROVIDER, PERSON_PROVIDER } from '../federation/member-account/lookup.js';

/** An unconfirmed request is dropped after this many days. */
export const MOVE_REQUEST_DAYS = 7;
/** The old home answers with the new address this long after the move (W8). */
export const MOVE_FORWARD_DAYS = 90;
/** The moved data stays on the old home at most this long after the confirmation (W8). */
export const MOVE_PURGE_DAYS = 30;

const TAG = 'person-identity';
const IN_PREFIX = 'move-in.';
const OUT_PREFIX = 'move-out.';

/** What every step of a move works with. */
export interface MoveDeps {
  storage: Storage;
  config: AimeatConfig;
  peers: Map<string, PeerInfo>;
}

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
  /** When the copy that runs now last wrote that it runs. One older than COPY_STALE_MS stopped with its process. */
  copy_at?: string;
  /** Every page was taken: what is left is to tell the old home, with `counts` and `kept_back`. */
  copied?: boolean;
  kept_back?: KeptBack[];
  /** What did not move, for the person: refused here, held here already, or kept at the old home. */
  not_moved?: NotMoved[];
  /** Workflows that arrived and start by themselves: each waits until the person saves it here (moved-made.ts). */
  workflows_waiting?: string[];
  /** What the old home says it kept: connected accounts, scheduled posts, home computers (move-left.ts). */
  left?: LeftAtHome;
}

/** A record or file the new home did not take (its rules or limits, or a key it held already): the old home keeps it. */
export interface KeptBack { owner: string; key: string; kind: 'record' | 'file' }
/**
 * Something that did not move, and why: `refused` by this node's rules or limits, `held` here already
 * under that key, a `secret` to store again here, or a shared `place`'s.
 */
export interface NotMoved extends KeptBack { why: 'refused' | 'held' | 'secret' | 'place' }
/** At most this many of them are named on the person's record. */
export const NOT_MOVED_SHOWN = 200;
/** A copy that wrote nothing for this long is not running any more, and the next round starts it again. */
export const COPY_STALE_MS = 10 * 60_000;
/** At most this many are named; past it the old home keeps nothing back by name, and the page says how many were refused. */
export const KEPT_BACK_MAX = 10_000;

/** The two consents about another server a move carries: that it signs the person in, and that it acts for them there. */
export const SERVER_LEAVES = ['_identity', '_act'] as const;
export const isServerLeave = (c: { dataPattern: string; scope: string }): boolean => c.scope === 'auth' && (SERVER_LEAVES as readonly string[]).includes(c.dataPattern);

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
  /** The request of another node that waited for the person when this one took its place. */
  replaced?: { node_id: string; asked_at: string; at: string };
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
  /** The home computers whose permission to act in the account the move ended, by name (move-left.ts). */
  home_computers_ended?: string[];
}

const parseIn = (v: unknown): MoveIn | null => (v && typeof v === 'object' && (v as MoveIn).request_id ? v as MoveIn : null);
const parseOut = (v: unknown): MoveOut | null => (v && typeof v === 'object' && (v as MoveOut).request_id ? v as MoveOut : null);

export async function getMoveIn(storage: Storage, personId: string): Promise<MoveIn | null> {
  return parseIn((await storage.getMemory(PERSON_GAII, IN_PREFIX + personId))?.value);
}

/**
 * Write the new home's record with `mutate` on the stored one (null when none), or leave it
 * (UNCHANGED). Answers the record as stored; null only when there is none and `mutate` wrote none.
 */
export async function putMoveIn(storage: Storage, personId: string, mutate: (cur: MoveIn | null) => MoveIn | typeof UNCHANGED): Promise<MoveIn> {
  return updateRecord(storage, PERSON_GAII, IN_PREFIX + personId, parseIn, cur => mutate(cur), { tag: TAG }) as Promise<MoveIn>;
}

/** Every move into this node, for the round (a few per person at most). */
export async function listMoveIns(storage: Storage): Promise<MoveIn[]> {
  return (await storage.listMemory(PERSON_GAII, { prefix: IN_PREFIX })).map(r => parseIn(r.value)).filter((x): x is MoveIn => !!x);
}

export async function getMoveOut(storage: Storage, ghii: string): Promise<MoveOut | null> {
  return parseOut((await storage.getMemory(PERSON_GAII, OUT_PREFIX + ghii))?.value);
}

/** Write the old home's record with `mutate`, or leave it (UNCHANGED); as putMoveIn. */
export async function putMoveOut(storage: Storage, ghii: string, mutate: (cur: MoveOut | null) => MoveOut | typeof UNCHANGED): Promise<MoveOut> {
  return updateRecord(storage, PERSON_GAII, OUT_PREFIX + ghii, parseOut, cur => mutate(cur), { tag: TAG }) as Promise<MoveOut>;
}

/**
 * Remove a record that `only` accepts (any, without it), on the version read: one written in between
 * is read again and asked again, so a request the person confirms at that moment stays.
 */
async function dropRecord<T>(storage: Storage, key: string, parse: (v: unknown) => T | null, only?: (m: T) => boolean): Promise<boolean> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const record = await storage.getMemory(PERSON_GAII, key);
    const held = parse(record?.value);
    if (!record || !held || (only && !only(held))) return false;
    if (await storage.deleteMemoryIfVersion(PERSON_GAII, key, record.version)) return true;
  }
  return false;
}
export const dropMoveOut = (storage: Storage, ghii: string, only?: (m: MoveOut) => boolean): Promise<boolean> => dropRecord(storage, OUT_PREFIX + ghii, parseOut, only);
export const dropMoveIn = (storage: Storage, personId: string, only?: (m: MoveIn) => boolean): Promise<boolean> => dropRecord(storage, IN_PREFIX + personId, parseIn, only);

/** The person's identifiers here: the one their account carries, and the one of their home log. */
async function personIdsOf(storage: Storage, ghii: string): Promise<string[]> {
  const carried = (await storage.getGHII(ghii))?.externalIdentities?.[PERSON_PROVIDER];
  return [...new Set([carried, (await storedHomeLog(storage, ghii))?.id].filter((x): x is string => !!x))];
}

/** Both move records of a person, as the data export shows them. */
export async function moveRecordsOf(storage: Storage, ghii: string): Promise<{ move_out: MoveOut | null; move_in: MoveIn[] }> {
  const ins: MoveIn[] = [];
  for (const id of await personIdsOf(storage, ghii)) {
    const m = await getMoveIn(storage, id);
    if (m?.ghii === ghii) ins.push(m);
  }
  return { move_out: await getMoveOut(storage, ghii), move_in: ins };
}

/**
 * Forget both move records at the person's erasure: they hold the person's address at the other
 * home and their agents' names, and the next holder of the name would have read them. Asked before
 * the home log is forgotten, which names the person. Answers how many went.
 */
export async function forgetMoves(storage: Storage, ghii: string): Promise<number> {
  const gone = await dropMoveOut(storage, ghii) ? [OUT_PREFIX + ghii] : [];
  for (const id of await personIdsOf(storage, ghii)) if (await dropMoveIn(storage, id, m => m.ghii === ghii)) gone.push(IN_PREFIX + id);
  // A delete puts the record in the bin; an erasure leaves nothing there.
  if (gone.length) await storage.purgeBinnedMemory(PERSON_GAII, gone);
  return gone.length;
}

/** The copy of a move stops: its record here is gone, or another request took its place. */
export class MoveStoppedError extends Error {
  constructor(readonly erased: boolean) {
    super(erased ? 'MOVE_GONE: the account or its move is gone here, so the copy stopped.' : 'MOVE_REPLACED: another request took the place of this move, so the copy stopped.');
    this.name = 'MoveStoppedError';
  }
}

/**
 * Asked after each thing the copy wrote: does the move still go on? An erasure of the account here takes
 * its move record (forgetMoves), and what the copy writes after that would be the next holder's of the
 * name. `takeBack` removes what was just written then; the erasure's own sweep takes what came before.
 */
export async function assertMoving(storage: Storage, move: Pick<MoveIn, 'person_id' | 'request_id' | 'ghii'>, takeBack?: () => Promise<unknown>): Promise<void> {
  const cur = await getMoveIn(storage, move.person_id);
  if (cur?.request_id === move.request_id && cur.state === 'moving' && await storage.getGHII(move.ghii)) return;
  const erased = !cur || !(await storage.getGHII(move.ghii));
  if (erased) await takeBack?.();
  throw new MoveStoppedError(erased);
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
  // A person who moved away and came back has their home here again, and their agents act from here.
  if (!read?.ok || ghii.endsWith(`@${read.state.home.node_id}`)) return null;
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
