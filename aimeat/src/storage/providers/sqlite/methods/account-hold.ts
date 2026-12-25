/**
 * @file src/storage/providers/sqlite/methods/account-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write under an account hold (storage/account-hold.ts) on SQLite. A transaction here
 *   waits for the one that runs, the erasure's included, and the file has one writer at a time, so no
 *   row needs a lock of its own.
 * @structure writeHeld(storage, row, hold, write)
 * @usage return writeHeld(this, record, hold, r => directMessageRepo.createDirectMessage(this.db, r));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 51.4a and 51.4b).
 */
import type { AccountHold } from '../../../account-hold.js';
import type { SqliteStorage } from '../index.js';

/** Run `write` with what `hold` settles on, or as it is without one. Null when nothing was stored. */
export async function writeHeld<T, R>(
  storage: SqliteStorage, row: T, hold: AccountHold<T> | undefined, write: (row: T) => R,
): Promise<R | null> {
  if (!hold) return write(row);
  return storage.transaction(async () => {
    const now = await hold.settle(row);
    return now === null ? null : write(now);
  });
}
