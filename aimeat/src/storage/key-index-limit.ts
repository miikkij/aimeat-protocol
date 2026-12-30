/**
 * @file src/storage/key-index-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Recognises the database's refusal of a key that does not fit its index, so that a writer
 *   answers it as a wrong key and not as a failure of the node.
 *
 *   THE LIMIT. PostgreSQL keeps at most 2704 bytes in one entry of a B-tree index, and memory records and
 *   stored files are indexed by owner and key together. The bytes are counted AFTER compression, so no
 *   length of the text says whether it fits: 3,056 bytes of one repeated character fit, 2,670 bytes of
 *   text without repetition do not (measured on PostgreSQL 17, 2026-12-30). A limit in bytes before the write
 *   would refuse keys that are stored today, so the database decides and its refusal is translated. SQLite
 *   has no such limit.
 * @structure KEY_TOO_LONG · isKeyTooLongForIndex(err) · orKeyTooLong(err)
 * @usage
 *   try { ... } catch (err) { if (isKeyTooLongForIndex(err)) return { status: 400, message: KEY_TOO_LONG }; throw err; }
 *   await storage.setMemory(record).catch(orKeyTooLong);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-16).
 */

/** What the writer of the key reads. 800 characters fit in every script, beside the longest owner name. */
export const KEY_TOO_LONG = 'The key is too long to be stored. A key of at most 800 characters always fits.';

/** SQLSTATE program_limit_exceeded, which a search text over its own limit has too: the routine tells them apart. */
const LIMIT_EXCEEDED = '54000';
/** Where PostgreSQL refuses an entry: the B-tree's third-of-a-page rule, and the 8 kB limit of any index entry. */
const INDEX_ROUTINE = /^(_bt_check_third_page|_bt_findinsertloc|index_form_tuple(_context)?)$/;

/** Is this the database saying that an index entry (here: owner and key) is too long? */
export function isKeyTooLongForIndex(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { code, routine } = err as { code?: unknown; routine?: unknown };
  return code === LIMIT_EXCEEDED && typeof routine === 'string' && INDEX_ROUTINE.test(routine);
}

/** For a writer that throws: the same refusal as an error with a sentence, any other error as it was. */
export function orKeyTooLong(err: unknown): never {
  if (isKeyTooLongForIndex(err)) throw new Error(`INVALID_KEY: ${KEY_TOO_LONG}`, { cause: err });
  throw err;
}
