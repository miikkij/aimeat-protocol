/**
 * @file src/storage/providers/sqlite/repos/memory-removal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking memory rows out of the database, shared by the memory methods of this provider:
 *   a row goes together with its kept earlier versions (memory_history), and a row that no read shows
 *   any more (in the bin, or past its time to live) leaves its key to a new record. The PostgreSQL twin
 *   is postgres-kysely/memory-rows.ts.
 * @structure EXPIRED_SQL · deleteRowsAndVersions · deleteRowAndVersions · deleteAbsentRow · flagsInBin ·
 *   removeForNewRecord · replaceAbsentRow · versionKeysWithoutRecord · deleteVersionsWithoutRecord
 * @usage import { deleteRowsAndVersions } from '../repos/memory-removal.js';   // in methods/memory.ts
 * @version-history
 *   2026-12-27 — removeForNewRecord and replaceAbsentRow: a new record keeps the flag count of the deleted
 *     one it replaces (security review portion 72/73, 72-3).
 *   v1.1.0 — 2026-12-26 — versionKeysWithoutRecord and deleteVersionsWithoutRecord, for the versions that final
 *     deletes before 2026-12-25 left behind (services/memory-versions/left-versions-once.ts).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-dcd75c545e, F-20a94978d1, F-a49a7a1ec5,
 *     F-84321fcdfc).
 */
import type Database from 'better-sqlite3';
import type { VersionKey, VersionKeyPage, VersionKeysWithoutRecord } from '../../../repositories/memory.repository.js';

/** The opposite of LIVE_SQL (./memory.ts), bound to one `?`: the ISO time of now. */
export const EXPIRED_SQL = '(ttlHours IS NOT NULL AND ttlHours <> 0 AND julianday(createdAt) + ttlHours / 24.0 < julianday(?))';

/** Delete the memory rows `where` names and the kept versions of each, in one transaction. Answers the number of rows. */
export function deleteRowsAndVersions(db: Database.Database, where: string, ...params: unknown[]): number {
  return db.transaction(() => {
    const gone = db.prepare(`DELETE FROM memory WHERE ${where} RETURNING ownerGaii, key`).all(...params) as { ownerGaii: string; key: string }[];
    const versions = db.prepare('DELETE FROM memory_history WHERE ownerGaii = ? AND key = ?');
    for (const r of gone) versions.run(r.ownerGaii, r.key);
    return gone.length;
  })();
}

/** One record and its kept versions. */
export function deleteRowAndVersions(db: Database.Database, ownerGaii: string, key: string): number {
  return deleteRowsAndVersions(db, 'ownerGaii = ? AND key = ?', ownerGaii, key);
}

/**
 * Remove the row that holds a key although no read shows it: a row in the bin, or one past its time to
 * live. A live row stays. A new record of the key then starts its own history.
 */
export function deleteAbsentRow(db: Database.Database, ownerGaii: string, key: string): number {
  return deleteRowsAndVersions(db, `ownerGaii = ? AND key = ? AND (deletedAt IS NOT NULL OR ${EXPIRED_SQL})`, ownerGaii, key, new Date().toISOString());
}

/**
 * The flag count of the deleted record that waits in the bin under this key, 0 when there is none. Read
 * before the row is removed, in the same transaction: the count follows the record that replaces it.
 */
function flagsInBin(db: Database.Database, ownerGaii: string, key: string): number {
  const row = db.prepare('SELECT flagCount FROM memory WHERE ownerGaii = ? AND key = ? AND deletedAt IS NOT NULL')
    .get(ownerGaii, key) as { flagCount: number | null } | undefined;
  return row?.flagCount ?? 0;
}

/** Remove a row a write starts over, versions included. Answers the flag count the new record starts with. */
export function removeForNewRecord(db: Database.Database, ownerGaii: string, key: string): number {
  const flags = flagsInBin(db, ownerGaii, key);
  deleteRowAndVersions(db, ownerGaii, key);
  return flags;
}

/** Remove the absent row under a key and insert the new record with its flag count, in one transaction. 0: a live row is there. */
export function replaceAbsentRow(db: Database.Database, ownerGaii: string, key: string, insert: (binnedFlags: number) => number): number {
  return db.transaction(() => {
    const flags = flagsInBin(db, ownerGaii, key);
    return deleteAbsentRow(db, ownerGaii, key) ? insert(flags) : 0;
  })();
}

/**
 * One page of the keys that have kept versions, in (holder, key) order after `after`: those of them that
 * have no record, where any row counts as one: live, archived, in the bin or expired. `next` is the last
 * key read, or null at the end.
 */
export function versionKeysWithoutRecord(db: Database.Database, page: VersionKeyPage): VersionKeysWithoutRecord {
  const limit = Math.max(1, Math.floor(page.limit));
  const rows = db.prepare(`SELECT k.ownerGaii, k.key, NOT EXISTS (SELECT 1 FROM memory m WHERE m.ownerGaii = k.ownerGaii AND m.key = k.key) AS gone
    FROM (SELECT DISTINCT ownerGaii, key FROM memory_history ${page.after ? 'WHERE (ownerGaii, key) > (?, ?)' : ''} ORDER BY ownerGaii, key LIMIT ?) k
    ORDER BY k.ownerGaii, k.key`).all(...(page.after ? [page.after.ownerGaii, page.after.key] : []), limit) as Array<VersionKey & { gone: number }>;
  const last = rows.at(-1);
  return {
    keys: rows.filter(r => r.gone).map(({ ownerGaii, key }) => ({ ownerGaii, key })),
    next: last && rows.length === limit ? { ownerGaii: last.ownerGaii, key: last.key } : null,
  };
}

/** Delete the kept versions of those of `keys` that have no record when the statement runs. Answers the number of versions. */
export function deleteVersionsWithoutRecord(db: Database.Database, keys: VersionKey[]): number {
  if (keys.length === 0) return 0;
  const drop = db.prepare(`DELETE FROM memory_history WHERE ownerGaii = ? AND key = ?
    AND NOT EXISTS (SELECT 1 FROM memory m WHERE m.ownerGaii = memory_history.ownerGaii AND m.key = memory_history.key)`);
  return db.transaction(() => keys.reduce((n, k) => n + drop.run(k.ownerGaii, k.key).changes, 0)).immediate();
}
