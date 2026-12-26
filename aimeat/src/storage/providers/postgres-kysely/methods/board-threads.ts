/**
 * @file src/storage/providers/postgres-kysely/methods/board-threads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a delete inside a board locks and takes, for the Postgres backend: the board, and
 *   the replies that go with deleted posts (the replies to them, the replies to those, and so on). Used
 *   by the delete of one post and by the erasure of an identity, whose posts others have answered. SQLite does the same in one recursive statement
 *   (methods/boards.ts deletePostThread, methods/owner-cascade.ts).
 *
 *   ONE STATEMENT PER LEVEL, inside the caller's transaction. createReply locks the post it answers, so
 *   a delete of that post waits for the reply to be stored, and only a statement started after the
 *   wait sees it. One recursive statement reads the thread before it waits, and left such a reply.
 *
 *   THE BOARD FIRST. A thread holds posts of several people, so two deletes that lock posts one by one
 *   can each hold what the other needs, and PostgreSQL ends one of them with an error. Every delete of
 *   more than one row in a board locks the board before it, an erasure all of its boards in the order
 *   of their ids, and a new post or reply holds its board in share mode: it waits for a delete that
 *   runs, and then finds the board or the post gone.
 * @structure lockBoardDb(db, boardId) · lockBoardsOfDb(db, identities) · lockBoardsOfAccountDb(db, name, also) ·
 *   deleteRepliesUnderDb(db, posts)
 * @usage await deleteRepliesUnderDb(this.db, deletedPosts);   // inside a transaction
 * @version-history
 *   2026-12-25 — lockBoardsOfDb: the boards that hold a mark of the account too, because an erasure takes its
 *     marks out of other people's posts (security review portion 59, F-29bd08f5de).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';

export interface PostRef { boardId: string; postId: string }

/** Lock one board for a delete in it, until the transaction ends. */
export async function lockBoardDb(db: Kysely<DB>, boardId: string): Promise<void> {
  await db.selectFrom('Board').select('boardId').where('boardId', '=', boardId).forUpdate().execute();
}

/**
 * Lock every board an erasure of these identities changes: the ones they own, wrote in, follow or are
 * on the reader list of, and those with a post that a person among them, or an agent of that person,
 * marked: the marks go in the same transaction (named-in-others-erasure.ts). An agent removed alone
 * keeps its marks, so a list of agents only reads no marks. Called first in the transaction, so an
 * erasure that waits holds nothing.
 */
export async function lockBoardsOfDb(db: Kysely<DB>, identities: readonly string[]): Promise<void> {
  if (!identities.length) return;
  const people = identities.filter(i => i.includes('@') && !i.includes('#') && !i.includes(':')).map(i => i.replace(/[\\%_]/g, m => `\\${m}`));
  const marks = people.flatMap(p => [`%"${p}"%`, `%#${p}"%`]);
  const marked = marks.length ? sql`OR b."boardId" IN (SELECT "boardId" FROM "BoardPost" WHERE "reactions"::text LIKE ANY(${marks}::text[]))` : sql``;
  await sql`
    SELECT "boardId" FROM "Board" b
     WHERE b."ownerGaii" = ANY(${identities}::text[]) OR b."allowedGaiis" && ${identities}::text[]
        OR b."boardId" IN (SELECT "boardId" FROM "BoardPost" WHERE "authorGaii" = ANY(${identities}::text[]))
        OR b."boardId" IN (SELECT "boardId" FROM "BoardSubscription" WHERE "gaii" = ANY(${identities}::text[]))
        ${marked}
     ORDER BY b."boardId" FOR UPDATE OF b`.execute(db);
}

/** The same for a whole account: its GHIIs, with the `ghii:` form of a grant, its agents and its ecosystem apps. */
export async function lockBoardsOfAccountDb(db: Kysely<DB>, name: string, also: readonly string[]): Promise<void> {
  const { rows } = await sql<{ identity: string }>`
    SELECT "ghii" AS identity FROM "Ghii" WHERE "ownerName" = ${name}
    UNION SELECT 'ghii:' || "ghii" FROM "Ghii" WHERE "ownerName" = ${name}
    UNION SELECT "gaii" FROM "Agent" WHERE "owner" = ${name}
    UNION SELECT "geai" FROM "EcosystemApp" WHERE "owner" = ${name}`.execute(db);
  await lockBoardsOfDb(db, [...new Set([...rows.map(r => r.identity), ...also])]);
}

export async function deleteRepliesUnderDb(db: Kysely<DB>, posts: readonly PostRef[]): Promise<PostRef[]> {
  const gone: PostRef[] = [];
  for (let level = posts; level.length;) {
    const { rows } = await sql<PostRef>`
      DELETE FROM "BoardPost" WHERE ("boardId", "replyTo") IN (
        SELECT * FROM unnest(${level.map(p => p.boardId)}::text[], ${level.map(p => p.postId)}::text[]))
      RETURNING "boardId", "postId"`.execute(db);
    gone.push(...rows);
    level = rows;
  }
  return gone;
}
