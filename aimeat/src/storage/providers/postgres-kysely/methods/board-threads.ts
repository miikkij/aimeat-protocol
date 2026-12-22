/**
 * @file src/storage/providers/postgres-kysely/methods/board-threads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The replies that go with deleted board posts, for the Postgres backend: the replies to
 *   them, the replies to those, and so on. Used by the delete of one post and by the erasure of an
 *   identity, whose posts others have answered. SQLite does the same in one recursive statement
 *   (methods/boards.ts deletePostThread, methods/owner-cascade.ts).
 *
 *   ONE STATEMENT PER LEVEL, inside the caller's transaction. createReply locks the post it answers, so
 *   a delete of that post waits for the reply to be stored, and only a statement started after the
 *   wait sees it. One recursive statement reads the thread before it waits, and left such a reply.
 * @structure deleteRepliesUnderDb(db, posts)
 * @usage await deleteRepliesUnderDb(this.db, deletedPosts);   // inside a transaction
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';

export interface PostRef { boardId: string; postId: string }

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
