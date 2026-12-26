/**
 * @file src/storage/providers/sqlite/repos/start-repairs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three start steps of the SQLite schema (schema.ts), each a no-op once it has run.
 *   - One subscription of an identity on a board, and one membership row of a person in an organism:
 *     PostgreSQL has had both unique keys since 0001_base_schema.sql and SQLite had neither. Rows that
 *     repeat a key are removed first, because the unique index cannot be made over them. Of two
 *     subscriptions the newest stands, since the follower made it to replace the other. Of two
 *     memberships a block stands before an active seat, an active seat before an invitation, and of two
 *     equal ones the stronger role, then the older row. The row that stays gets the role the organism's own
 *     lists give the person, so an old row brings no right back; with no organism there, it keeps its own.
 *   - The page files of a portfolio and a company page made the owner's: once per database, as Postgres
 *     migration 0103 does it. At every start it made private again a file its owner had made public.
 * @structure BOARD_SUBSCRIPTION_INDEX · MEMBERSHIP_INDEX · oneRowEach(db) · PAGE_FILES_RECORD · makePageFilesPrivateOnce(db)
 * @usage oneRowEach(db); makePageFilesPrivateOnce(db);   // schema.ts, after the columns exist
 * @version-history
 *   v1.1.0 — 2026-12-26 — The membership that stays has the role of the organism's owner and admin lists.
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61b: F-7cc6533253, F-c2a7edaf2e).
 */
import type Database from 'better-sqlite3';
import { logger } from '../../../../utils/logger.js';

export const BOARD_SUBSCRIPTION_INDEX = 'ux_board_subscriptions_board_gaii';
export const MEMBERSHIP_INDEX = 'ux_organism_memberships_organism_ghii';

/** Remove the repeating rows and make the unique index, once: the index says the step ran. */
function uniqueAfterRepair(db: Database.Database, index: string, removeRepeats: () => Array<{ id: string }>, makeIndex: string): void {
  const run = db.transaction(() => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(index)) return;
    const removed = removeRepeats();
    if (removed.length) logger.warn('sqlite schema: rows that repeat a unique key were removed', { index, ids: removed.map(r => r.id) });
    db.exec(makeIndex);
  });
  // IMMEDIATE takes the write lock before the index is looked for, so two processes do not both make it.
  run.immediate();
}

/** One subscription per (board, identity) and one membership per (organism, person). */
export function oneRowEach(db: Database.Database): void {
  uniqueAfterRepair(db, BOARD_SUBSCRIPTION_INDEX, () => db.prepare(`
    DELETE FROM board_subscriptions WHERE rowid IN (
      SELECT rowid FROM (
        SELECT rowid, ROW_NUMBER() OVER (PARTITION BY boardId, gaii ORDER BY createdAt DESC, rowid DESC) AS n
        FROM board_subscriptions
      ) WHERE n > 1
    ) RETURNING id`).all() as Array<{ id: string }>,
  `CREATE UNIQUE INDEX ${BOARD_SUBSCRIPTION_INDEX} ON board_subscriptions(boardId, gaii)`);
  uniqueAfterRepair(db, MEMBERSHIP_INDEX, () => removeRepeatedMemberships(db),
    `CREATE UNIQUE INDEX ${MEMBERSHIP_INDEX} ON organism_memberships(organismId, ghii)`);
}

function removeRepeatedMemberships(db: Database.Database): Array<{ id: string }> {
  const repeated = db.prepare('SELECT organismId, ghii FROM organism_memberships GROUP BY organismId, ghii HAVING COUNT(*) > 1').all() as Array<{ organismId: string; ghii: string }>;
  const removed = db.prepare(`
    DELETE FROM organism_memberships WHERE rowid IN (
      SELECT rowid FROM (
        SELECT rowid, ROW_NUMBER() OVER (PARTITION BY organismId, ghii ORDER BY
          CASE status WHEN 'banned' THEN 0 WHEN 'active' THEN 1 WHEN 'invited' THEN 2 ELSE 3 END,
          CASE role WHEN 'creator' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, joinedAt, rowid) AS n
        FROM organism_memberships
      ) WHERE n > 1
    ) RETURNING id`).all() as Array<{ id: string }>;
  // A demotion changed one of the rows only, so no row's role is proof. An organism from before `owners`
  // names its owner in creatorGhii (services/organism/owners.ts).
  const roleFromLists = db.prepare(`
    UPDATE organism_memberships SET role = (
      SELECT CASE
        WHEN EXISTS (SELECT 1 FROM json_each(CASE WHEN COALESCE(o.owners, '[]') = '[]' THEN json_array(o.creatorGhii) ELSE o.owners END) WHERE value = @ghii) THEN 'creator'
        WHEN EXISTS (SELECT 1 FROM json_each(COALESCE(o.admins, '[]')) WHERE value = @ghii) THEN 'admin'
        ELSE 'member' END
      FROM organisms o WHERE o.id = @organismId)
    WHERE organismId = @organismId AND ghii = @ghii AND EXISTS (SELECT 1 FROM organisms WHERE id = @organismId)`);
  for (const key of repeated) roleFromLists.run(key);
  return removed;
}

/** The system_settings row that says the step ran, named after the Postgres file it mirrors. */
export const PAGE_FILES_RECORD = 'migration:0103_page_files_owner_only.sql';

/**
 * A portfolio or company page is served by its own origin from storage, never by its file address, so
 * the file itself is the owner's. It was written public until 2026-10-17, and a page taken off the web
 * stayed readable at /v1/pub. The keys are exact: 'portfolio/index.html' and 'company/<id>/index.html'.
 */
export function makePageFilesPrivateOnce(db: Database.Database): void {
  const run = db.transaction(() => {
    if (db.prepare('SELECT 1 FROM system_settings WHERE key = ?').get(PAGE_FILES_RECORD)) return;
    db.exec(`UPDATE storage_files SET visibility = 'owner' WHERE visibility = 'public'
             AND (key = 'portfolio/index.html' OR (key GLOB 'company/?*/index.html' AND key NOT GLOB 'company/*/*/index.html'))`);
    db.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run(PAGE_FILES_RECORD, new Date().toISOString());
  });
  run.immediate();
}
