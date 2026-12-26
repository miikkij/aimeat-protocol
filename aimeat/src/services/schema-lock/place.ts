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
 * @structure LockPlace · operatorNodeWideLocks() · lockPlace() · storeLocks()
 * @usage
 *   const place = await lockPlace(storage, config.nodeId, { keyPattern, applyTo, owner, isOperator });
 *   const max = await accountLockMax(storage, config.nodeId, owner);
 *   if (!(await storeLocks(storage, [{ record, place }], max, accounts))) return refuse(accountLockLimit(max));
 * @version-history
 *   v1.2.0 — 2026-12-25 — storeLocks() takes the accounts of the request and stores nothing when one was erased
 *     meanwhile (security review portion 59).
 *   v1.1.0 — 2026-12-25 — operatorNodeWideLocks(): a redeploy by the operator's agent keeps the operator's
 *     lock on every account. storeLocks() takes the place of storeLock(): several locks at once, inside the
 *     account's limit in one step.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { SchemaRecord, Storage } from '../../storage/interface.js';
import { invalidateSchemaLockCache } from '../../storage/schema-lock-cache.js';
import type { AccountsNow } from '../account/late-write.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { isOwnersLock } from '../packages/compose/package-component-collisions.js';
import { lockAccountFor } from './account.js';
import { lockRowKey, type LockRow } from './limit.js';

export interface LockPlace {
  /** The account whose records the lock governs; undefined: node-wide. */
  account: string | undefined;
  /** The node-wide row on the same pattern is this account's and goes when the lock is stored. */
  replacesNodeWide: boolean;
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
  const account = lockAccountFor(at.keyPattern, at.owner, at.isOperator);
  if (!account || at.stays?.has(lockRowKey(at))) return { account: undefined, replacesNodeWide: false };
  const nodeWide = await storage.getSchema(at.keyPattern, at.applyTo);
  if (!nodeWide || !isOwnersLock(nodeWide.lockedBy, account, `${account}@${nodeId}`)) return { account, replacesNodeWide: false };
  return isOperatorAccount(await storage.getOwner(account))
    ? { account: undefined, replacesNodeWide: false }
    : { account, replacesNodeWide: true };
}

/**
 * Store each lock in its place. With a `limit`, the locks on an account's own records are written only when
 * the account has room for all of them; false: it has not, and nothing was written. Without one (an operator
 * who sets another person's locks) the limit is not asked. A new row is written before the node-wide one it
 * replaces goes, so the key is never without a lock.
 *
 * `accounts` are the accounts the locks are set for and by, read when the request started. One erased
 * since then stores nothing and throws AccountGoneError: the lock would hold the next account of the name.
 */
export async function storeLocks(
  storage: Storage, locks: ReadonlyArray<{ record: Omit<SchemaRecord, 'account'>; place: LockPlace }>, limit: number | null,
  accounts?: AccountsNow,
): Promise<boolean> {
  if (locks.length === 0) return true;
  const own = locks.filter(l => l.place.account).map(l => ({ ...l.record, account: l.place.account! }));
  const store = async (): Promise<boolean> => {
    if (limit === null) for (const record of own) await storage.setSchema(record);
    else if (own.length > 0 && !(await storage.setAccountSchemas(own, limit))) return false;
    for (const { record, place } of locks) if (!place.account) await storage.setSchema({ ...record });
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
