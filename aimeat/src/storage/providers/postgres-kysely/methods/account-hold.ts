/**
 * @file src/storage/providers/postgres-kysely/methods/account-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write under an account hold (storage/account-hold.ts) on PostgreSQL. The write takes a
 *   key share of the owner rows, so writes of one account do not wait for each other; the erasure takes
 *   the row whole (lockOwnerDb, the first statement of deleteOwnerCascade), so the two wait for each other.
 * @structure lockOwnerDb(db, name) · writeHeld(storage, row, hold, write)
 * @usage return writeHeld(this, row, hold, r => this.db.insertInto(…).values(r).execute());
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 51.4a and 51.4b).
 */
import type { Kysely } from 'kysely';
import type { AccountHold } from '../../../account-hold.js';
import type { DB } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';

/** The erasure's side: every held write of the account ends before it, or starts after its commit. */
export async function lockOwnerDb(db: Kysely<DB>, name: string): Promise<void> {
  await db.selectFrom('Owner').select('name').where('name', '=', name).forUpdate().execute();
}

/** Run `write` with what `hold` settles on, or as it is without one. Null when nothing was stored. */
export async function writeHeld<T, R>(
  storage: PostgresKyselyStorage, row: T, hold: AccountHold<T> | undefined, write: (row: T) => Promise<R>,
): Promise<R | null> {
  if (!hold) return write(row);
  return storage.transaction(async () => {
    // One order for every writer. After a wait, the next statement sees what the erasure committed.
    if (hold.accounts.length) {
      await storage.db.selectFrom('Owner').select('name').where('name', 'in', [...hold.accounts]).orderBy('name').forKeyShare().execute();
    }
    const now = await hold.settle(row);
    return now === null ? null : write(now);
  }, { againOnDeadlock: true });
}
