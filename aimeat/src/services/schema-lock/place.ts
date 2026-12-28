/**
 * @file src/services/schema-lock/place.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a schema lock is stored when somebody sets one: as a lock on their own account's
 *   records or as a node-wide one (services/schema-lock/account.ts). Asked by every code path that sets
 *   a lock for a caller, after its permission check: PUT /v1/memory/:key/schema and aimeat_csm lock_set,
 *   a cortex activation, and a package's cortex part.
 *
 *   A NODE-WIDE LOCK THE ACCOUNT STILL HOLDS on a key family of its own is there from before locks were per
 *   account and could not be moved at start, or from when the account ran the node. Setting the lock
 *   again makes it the account's own and removes the node-wide row. One an operator's account holds stays
 *   node-wide, also when that operator's agent, which is not the operator, sets it again.
 *
 *   A REDEPLOY of a cortex and an update of a package remove the old locks before they set the new ones,
 *   so the row is no longer there to be asked. They read operatorNodeWideLocks() before the removal and
 *   hand it on as `stays`.
 * @structure LockPlace · newLockPlace() · operatorNodeWideLocks() · lockPlace() · libraryLockRefusal() · storeLocks()
 * @usage
 *   const place = await lockPlace(storage, config.nodeId, { keyPattern, applyTo, owner, isOperator });
 *   const max = await accountLockMax(storage, config.nodeId, owner);
 *   if (!(await storeLocks(storage, [{ record, place }], max, accounts, lockRoom(config)))) return refuse(accountLockLimit(max));
 * @version-history
 *   v1.4.0 — 2026-12-28 — A lock an account sets under `csm.` is held to that account's limits, before the first
 *     write and in the step that writes it (security review portion 87, F-1; Jouni, 2026-12-28).
 *   v1.3.0 — 2026-12-26 — storeLocks() holds the locks of an account and of an organism to the node's room
 *     (services/place/lock-room.ts) in the step that writes them; libraryLockRefusal() asks it before a
 *     cortex or a package writes anything (security review portion 72, F-7e4aeccbbb and F-8b85baf2ef).
 *   v1.2.0 — 2026-12-25 — storeLocks() takes the accounts of the request and stores nothing when one was erased
 *     meanwhile (security review portion 59).
 *   v1.1.0 — 2026-12-25 — operatorNodeWideLocks(): a redeploy by the operator's agent keeps the operator's
 *     lock on every account. storeLocks() takes the place of storeLock(): several locks at once, inside the
 *     account's limit in one step.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { SchemaRecord, Storage } from '../../storage/interface.js';
import { invalidateSchemaLockCache } from '../../storage/schema-lock-cache.js';
import { lockBytes, lockRowKey } from '../../storage/schema-lock-size.js';
import type { AccountsNow } from '../account/late-write.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { isOwnersLock } from '../component-memory/package-component-collisions.js';
import { lockRoom, lockRoomRefusal, organismLockRefusal, organismOfKey, type LockLimitRefusal, type LockRoom } from '../place/lock-room.js';
import { lockAccountFor, lockCountsFor } from './account.js';
import { accountLockLimitRefusal, SchemaLockLimitError, type LockRow } from './limit.js';

export interface LockPlace {
  /** The account whose records the lock governs; undefined: node-wide. */
  account: string | undefined;
  /** The node-wide row on the same pattern is this account's and goes when the lock is stored. */
  replacesNodeWide: boolean;
  /** In whose limits the lock counts (account.ts lockCountsFor); absent for the operator's and an organism's. */
  counts?: { account: string; ghii: string };
}

/** The place of a lock where nothing is stored yet, or of a change in the setter's own row. */
export function newLockPlace(nodeId: string, at: { keyPattern: string; owner: string; isOperator: boolean }): LockPlace {
  const account = lockCountsFor(at.keyPattern, at.owner, at.isOperator);
  return {
    account: lockAccountFor(at.keyPattern, at.owner, at.isOperator), replacesNodeWide: false,
    ...(account ? { counts: { account, ghii: `${account}@${nodeId}` } } : {}),
  };
}

/** Which of these locks are node-wide today and held by `owner`'s account, where that account is an operator's. */
export async function operatorNodeWideLocks(
  storage: Storage, nodeId: string, owner: string, rows: readonly LockRow[],
): Promise<ReadonlySet<string>> {
  const kept = new Set<string>();
  if (rows.length === 0 || !isOperatorAccount(await storage.getOwner(owner))) return kept;
  for (const row of rows) {
    const held = await storage.getSchema(row.keyPattern, row.applyTo);
    if (held && isOwnersLock(held.lockedBy, owner, `${owner}@${nodeId}`)) kept.add(lockRowKey(row));
  }
  return kept;
}

export async function lockPlace(
  storage: Storage, nodeId: string,
  at: { keyPattern: string; applyTo: 'exact' | 'prefix'; owner: string; isOperator: boolean; stays?: ReadonlySet<string> },
): Promise<LockPlace> {
  if (at.stays?.has(lockRowKey(at))) return { account: undefined, replacesNodeWide: false };
  const place = newLockPlace(nodeId, at);
  const { account } = place;
  if (!account) return place;
  const nodeWide = await storage.getSchema(at.keyPattern, at.applyTo);
  if (!nodeWide || !isOwnersLock(nodeWide.lockedBy, account, `${account}@${nodeId}`)) return place;
  return isOperatorAccount(await storage.getOwner(account))
    ? { account: undefined, replacesNodeWide: false }
    : { ...place, replacesNodeWide: true };
}

/** `items` by the organism their key is in, in the order of the ids; null: the keys of no organism. */
function byOrganism<T>(items: readonly T[], keyOf: (item: T) => string): Array<[string | null, T[]]> {
  const groups = new Map<string | null, T[]>();
  for (const item of items) {
    const id = organismOfKey(keyOf(item));
    const group = groups.get(id);
    if (group) group.push(item); else groups.set(id, [item]);
  }
  // Two calls that store in the same organisms take their holds in the same order.
  return [...groups].sort(([a], [b]) => (a ?? '').localeCompare(b ?? ''));
}

/**
 * The limit that all the locks of a cortex or a package would go over together once `leaves` are gone, or
 * null. Asked before the first write; storeLocks() asks again as it writes. Reads only, and not asked for
 * what an operator sets.
 */
export async function libraryLockRefusal(
  storage: Storage, config: AimeatConfig, owner: string,
  locks: ReadonlyArray<LockRow & Pick<SchemaRecord, 'schemaJson'>>, opts: { leaves?: readonly LockRow[]; stays?: ReadonlySet<string> } = {},
): Promise<LockLimitRefusal | null> {
  const room = lockRoom(config, 'library');
  const adds = locks.map(l => ({ keyPattern: l.keyPattern, applyTo: l.applyTo, row: lockRowKey(l), bytes: lockBytes(l) }));
  const own: typeof adds = [];
  const nodeWide: typeof adds = [];
  for (const add of adds) {
    const place = await lockPlace(storage, config.nodeId, { keyPattern: add.keyPattern, applyTo: add.applyTo, owner, isOperator: false, stays: opts.stays });
    (place.counts ? own : nodeWide).push(add);
  }
  const full = await accountLockLimitRefusal(storage, config.nodeId, owner, own, opts.leaves, room);
  if (full) return full;
  const gone = new Set((opts.leaves ?? []).map(lockRowKey));
  for (const [organism, group] of byOrganism(nodeWide, a => a.keyPattern)) {
    const refused = organism ? await organismLockRefusal(storage, room, organism, group, gone) : null;
    if (refused) return refused;
  }
  return null;
}

/**
 * Store each lock in its place. With a `limit`, the locks on an account's own records and the ones it sets
 * under `csm.` are written only when the account has room for all of them; false: it has not, and nothing
 * was written. Without one (an operator who sets another person's locks) the limit is not asked. A new row
 * is written before the node-wide one it replaces goes, so the key is never without a lock.
 *
 * `accounts` are the accounts the locks are set for and by, read when the request started. One erased
 * since then stores nothing and throws AccountGoneError: the lock would hold the next account of the name.
 *
 * With `room`, the size of the account's locks and the number and size of an organism's are asked in the
 * step that writes them. One that is full throws SchemaLockLimitError, which takes the whole step back.
 */
export async function storeLocks(
  storage: Storage, locks: ReadonlyArray<{ record: Omit<SchemaRecord, 'account'>; place: LockPlace }>, limit: number | null,
  accounts?: AccountsNow, room?: LockRoom,
): Promise<boolean> {
  if (locks.length === 0) return true;
  const own = locks.filter(l => l.place.account).map(l => ({ ...l.record, account: l.place.account! }));
  // The node-wide ones under `csm.` that count in the setting account's limits are stored with its own.
  const counted = (l: { place: LockPlace }): boolean => limit !== null && !l.place.account && !!l.place.counts;
  const csm = locks.filter(counted).map(l => ({ ...l.record }));
  const nodeWide = locks.filter(l => !l.place.account && !counted(l)).map(l => ({ ...l.record }));
  const counts = locks.find(l => l.place.counts)?.place.counts;
  const store = async (): Promise<boolean> => {
    if (limit === null) for (const record of own) await storage.setSchema(record);
    else if (own.length + csm.length > 0) {
      const hit = await storage.setAccountSchemas(own, { locks: limit, totalBytes: room?.totalBytes, lockBytes: room?.lockBytes },
        counts && { ...counts, records: csm });
      if (hit === 'locks') return false;
      if (hit) throw new SchemaLockLimitError(lockRoomRefusal(hit, room!, 'account'));
    }
    for (const [organism, records] of byOrganism(nodeWide, r => r.keyPattern)) {
      if (!room || !organism) { for (const record of records) await storage.setSchema(record); continue; }
      const hit = await storage.setOrganismSchemas(organism, records, room);
      if (hit) throw new SchemaLockLimitError(lockRoomRefusal(hit, room, 'organism'));
    }
    for (const { record, place } of locks) if (place.replacesNodeWide) await storage.deleteSchema(record.keyPattern, record.applyTo);
    return true;
  };
  if (!accounts) return store();
  const stored = await accounts.write(store);
  // The storage dropped the cached locks before the commit, and a memory write in between cached the old ones again.
  for (const account of new Set(own.map(r => r.account))) invalidateSchemaLockCache(account);
  if (locks.some(l => !l.place.account || l.place.replacesNodeWide)) invalidateSchemaLockCache();
  return stored;
}
