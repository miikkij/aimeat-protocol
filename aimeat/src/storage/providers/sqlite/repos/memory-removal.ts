/**
 * @file src/storage/providers/sqlite/repos/memory-removal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking memory rows out of the database, shared by the memory methods of this provider:
 *   a row goes together with its kept earlier versions (memory_history), and a row that no read shows
 *   any more (in the bin, or past its time to live) leaves its key to a new record. The PostgreSQL twin
 *   is postgres-kysely/memory-rows.ts.
 * @structure EXPIRED_SQL · deleteRowsAndVersions · deleteRowAndVersions · deleteAbsentRow
 * @usage import { deleteRowsAndVersions } from '../repos/memory-removal.js';   // in methods/memory.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-dcd75c545e, F-20a94978d1, F-a49a7a1ec5,
 *     F-84321fcdfc).
 */
import type Database from 'better-sqlite3';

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
