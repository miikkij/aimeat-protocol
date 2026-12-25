/**
 * @file src/storage/providers/sqlite/repos/memory-tally.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL for the memory write tally. Counts are DELTAS: every statement adds rather
 *   than sets, keeps the EARLIEST firstAt and the LATEST lastAt, and creates the row on first
 *   sighting. There is no delete and no prune here, on purpose — see the repository contract.
 * @structure upsertWriteTally · upsertFamilyTally · listWriteTally · pseudonymiseWriter
 * @usage import * as repo from '../repos/memory-tally.js';
 * @version-history
 *   2026-12-25 — pseudonymiseWriter folds the rows of the person and their agents on one key or family
 *     into one: under the one marker they met the primary key, and the account could not be erased
 *     (security review portion 59, F-aa0c3a631b).
 *   2026-12-13 — listWriteTally takes `after`: keyset pages in (key, writer) order, for the data export.
 *   v1.1.0 — 2026-09-09 — listFamilyTally and countTalliedKeys deleted: no caller.
 *   v1.0.0 — 2026-08-24 — Initial creation for TARGET-073 step 8.
 */
import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import type {
  MemoryWriteTallyRow,
  MemoryWriteTallyUpsert, MemoryFamilyTallyUpsert,
} from '../../../repositories/memory-tally.repository.js';

/**
 * `min()`/`max()` with two arguments are SQLite's SCALAR forms, not the aggregates. That is what
 * keeps firstAt at the earliest sighting even when touches arrive out of order — which they do,
 * because the buffer flushes on a timer and a late flush can carry an older timestamp than one
 * already stored.
 */
const WRITE_UPSERT = `
  INSERT INTO memory_write_tally (ownerGaii, key, writerPrincipal, writeCount, deleteCount, firstAt, lastAt)
  VALUES (@ownerGaii, @key, @writerPrincipal, @writeCount, @deleteCount, @at, @at)
  ON CONFLICT(ownerGaii, key, writerPrincipal) DO UPDATE SET
    writeCount  = writeCount  + excluded.writeCount,
    deleteCount = deleteCount + excluded.deleteCount,
    firstAt     = min(firstAt, excluded.firstAt),
    lastAt      = max(lastAt,  excluded.lastAt)
`;

const FAMILY_UPSERT = `
  INSERT INTO memory_family_tally (ownerGaii, keyFamily, writerPrincipal, tier, writeCount, deleteCount, firstAt, lastAt)
  VALUES (@ownerGaii, @keyFamily, @writerPrincipal, @tier, @writeCount, @deleteCount, @at, @at)
  ON CONFLICT(ownerGaii, keyFamily, writerPrincipal) DO UPDATE SET
    tier        = excluded.tier,
    writeCount  = writeCount  + excluded.writeCount,
    deleteCount = deleteCount + excluded.deleteCount,
    firstAt     = min(firstAt, excluded.firstAt),
    lastAt      = max(lastAt,  excluded.lastAt)
`;

export function upsertWriteTally(db: Database.Database, rows: MemoryWriteTallyUpsert[]): void {
  if (rows.length === 0) return;
  const stmt = db.prepare(WRITE_UPSERT);
  db.transaction((batch: MemoryWriteTallyUpsert[]) => { for (const r of batch) stmt.run(r); })(rows);
}

export function upsertFamilyTally(db: Database.Database, rows: MemoryFamilyTallyUpsert[]): void {
  if (rows.length === 0) return;
  const stmt = db.prepare(FAMILY_UPSERT);
  db.transaction((batch: MemoryFamilyTallyUpsert[]) => { for (const r of batch) stmt.run(r); })(rows);
}

export function listWriteTally(
  db: Database.Database,
  f: { ownerGaii: string; key?: string; keyPrefix?: string; limit?: number; after?: { key: string; writer: string } },
): MemoryWriteTallyRow[] {
  const where: string[] = ['ownerGaii = ?'];
  const args: unknown[] = [f.ownerGaii];
  if (f.after) {
    // Keyset pages over the whole namespace in (key, writer) order (the account's data export).
    return db.prepare(
      'SELECT * FROM memory_write_tally WHERE ownerGaii = ? AND (key > ? OR (key = ? AND writerPrincipal > ?)) ORDER BY key ASC, writerPrincipal ASC LIMIT ?',
    ).all(f.ownerGaii, f.after.key, f.after.key, f.after.writer, Math.min(f.limit ?? 500, 5000)) as MemoryWriteTallyRow[];
  }
  if (f.key) { where.push('key = ?'); args.push(f.key); }
  else if (f.keyPrefix) { where.push('key LIKE ? ESCAPE \'\\\''); args.push(`${escapeLike(f.keyPrefix)}%`); }
  args.push(Math.min(f.limit ?? 500, 5000));
  return db.prepare(
    `SELECT * FROM memory_write_tally WHERE ${where.join(' AND ')} ORDER BY lastAt DESC LIMIT ?`,
  ).all(...args) as MemoryWriteTallyRow[];
}

/**
 * Rewrite this owner's name out of the WRITER column, wherever the row belongs to somebody else.
 *
 * A stable hash rather than a constant, so two erased writers stay two hands and do not merge into
 * one. Rows in the erased owner's OWN namespace are not touched here — the account cascade deletes
 * those with the rest of their data.
 *
 * The person and each of their agents have a row of their own, and the marker is the same for all of
 * them, so the rows of one key (or key family) are folded into one: the counts added, the earliest
 * firstAt, the latest lastAt and the tier of the latest write. A row an earlier erasure of the same
 * name left takes the counts too. Two rows under one marker would break the primary key, and the whole
 * erasure with it. Answers how many rows carried the name.
 */
export function pseudonymiseWriter(db: Database.Database, ownerName: string, nodeId: string): number {
  const mine = `${ownerName}@${nodeId}`;
  const args = {
    marker: `erased:${createHash('sha256').update(mine).digest('hex').slice(0, 12)}`,
    mine,
    asAgent: `%#${mine}`,
  };
  const carriesName = 'ownerGaii <> @mine AND (writerPrincipal = @mine OR writerPrincipal LIKE @asAgent)';
  // The rows go in one at a time, the oldest first, so the second row of a key updates the first one's.
  const add = `writeCount = writeCount + excluded.writeCount, deleteCount = deleteCount + excluded.deleteCount,
      firstAt = min(firstAt, excluded.firstAt), lastAt = max(lastAt, excluded.lastAt)`;
  return db.transaction((): number => {
    db.prepare(`
      INSERT INTO memory_write_tally (ownerGaii, key, writerPrincipal, writeCount, deleteCount, firstAt, lastAt)
      SELECT ownerGaii, key, @marker, writeCount, deleteCount, firstAt, lastAt
        FROM memory_write_tally WHERE ${carriesName} ORDER BY lastAt
      ON CONFLICT(ownerGaii, key, writerPrincipal) DO UPDATE SET ${add}`).run(args);
    db.prepare(`
      INSERT INTO memory_family_tally (ownerGaii, keyFamily, writerPrincipal, tier, writeCount, deleteCount, firstAt, lastAt)
      SELECT ownerGaii, keyFamily, @marker, tier, writeCount, deleteCount, firstAt, lastAt
        FROM memory_family_tally WHERE ${carriesName} ORDER BY lastAt
      ON CONFLICT(ownerGaii, keyFamily, writerPrincipal) DO UPDATE SET
        tier = CASE WHEN excluded.lastAt >= lastAt THEN excluded.tier ELSE tier END, ${add}`).run(args);
    const named = { mine: args.mine, asAgent: args.asAgent };
    return db.prepare(`DELETE FROM memory_write_tally WHERE ${carriesName}`).run(named).changes
      + db.prepare(`DELETE FROM memory_family_tally WHERE ${carriesName}`).run(named).changes;
  })();
}

/** LIKE has its own wildcards; a key holding `%` or `_` must not become a prefix match for more. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, m => `\\${m}`);
}
