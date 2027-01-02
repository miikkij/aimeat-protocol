/**
 * @file src/storage/providers/postgres-kysely/methods/boards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Boards domain for the Postgres+Kysely backend (Board / BoardPost / BoardSubscription).
 *   Each organism owns a board (organism creation calls createBoard), so this unblocks POST /v1/organisms
 *   and the boards API. Translated 1:1 from the Prisma implementation. The business key is `boardId`
 *   (record.id), `postId` for posts.
 * @version-history
 *   2027-01-02 — BoardPost.writtenByApp is stored and read (migration 0212).
 *   2026-12-28 — boardsWithPostsOf (security review portion 85, B-3).
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   v1.5.1 — 2026-12-25 — updatePostExpiry moves the replies too, and createReply takes the end time of the
 *     post it answers as it is stored (security review portion 59, F-8134503f71 and F-8c20e2bf9f).
 *   v1.5.0 — 2026-12-22 — Security review portion 32: listReplies is paged and answers live rows,
 *     deletePost takes the replies along, changeBoardMembers and the reactions change the locked row, the
 *     visibility write keeps what it is not given, listBoards takes visibleTo, countBoardsOfAccount, and
 *     the subscription's grant and failures (migration 0173).
 *   v1.4.0 — 2026-08-30 — Board.rules round-trips (migration 0057); updateBoardRules, updatePostExpiry
 *     and boardAuthorStanding (posts, thanks, first post per author in one grouped query);
 *     listReplies and replyCounts, since listPosts leaves replies out and nothing listed them.
 *   v1.3.0 — 2026-08-30 — listPosts honours the cursor (it was accepted and ignored, so page two was
 *     page one) and filters expiry in SQL rather than after LIMIT; deleteBoard removes the board's
 *     subscriptions with its posts.
 *   v1.2.0 — 2026-08-17 — pruneExpiredBoardPosts: this backend gains its first real TTL delete
 *     (listPosts only filtered, so expired posts accumulated forever).
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 9 step 0: `BoardPost.aiProvenanceId` round-trips
 *     (migration 0020). A post on a public board also satisfies the derived-visibility predicate in
 *     ./ai-provenance.ts, so an anonymous reader of that board can resolve the record behind it.
 *   v1.0.0 — 2026-07-15 — Phase 5: boards on Postgres+Kysely.
 */
import { sql, type Selectable } from 'kysely';
import type { BoardPostRecord, BoardRecord, BoardSubscriptionRecord, BoardRules, BoardAuthorStanding } from '../../../interface.js';
import type { Board, BoardPost, BoardSubscription } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';
import { deleteRepliesUnderDb, lockBoardDb, lockBoardsOfAccountDb } from './board-threads.js';
import { ownerGhiiOf } from '../../../../utils/gaii.js';
import { changedMembers, withReaction, withoutReaction, type Reactions } from '../../../board-changes.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

function toBoard(r: Selectable<Board>): BoardRecord {
  return {
    id: r.boardId, name: r.name, description: r.description ?? undefined, visibility: r.visibility as BoardRecord['visibility'], ownerGaii: r.ownerGaii,
    allowedGaiis: r.allowedGaiis ?? [], federate: r.federate ?? false, createdAt: iso(r.createdAt),
    ...(r.rules ? { rules: r.rules as BoardRules } : {}),
    ...(r.semantic ? { semantic: r.semantic as BoardRecord['semantic'] } : {}),
  };
}
function toPost(r: Selectable<BoardPost>): BoardPostRecord {
  return { id: r.postId, boardId: r.boardId, authorGaii: r.authorGaii, title: r.title, body: r.body, category: r.category ?? undefined, tags: r.tags ?? [], ttlExpiresAt: r.ttlExpiresAt ? iso(r.ttlExpiresAt) : undefined, reactions: (r.reactions ?? {}) as BoardPostRecord['reactions'], replyTo: r.replyTo ?? undefined, createdAt: iso(r.createdAt), aiProvenanceId: r.aiProvenanceId ?? undefined, writtenByApp: r.writtenByApp ?? undefined,
    ...(r.semantic ? { semantic: r.semantic as BoardPostRecord['semantic'] } : {}) };
}
function toSub(r: Selectable<BoardSubscription>): BoardSubscriptionRecord {
  return { id: r.id, boardId: r.boardId, gaii: r.gaii, callbackUrl: r.callbackUrl ?? undefined, filters: (r.filters ?? undefined) as BoardSubscriptionRecord['filters'], createdAt: iso(r.createdAt),
    ...(r.appGrantId ? { appGrantId: r.appGrantId } : {}), ...(r.failureCount ? { failureCount: r.failureCount } : {}) };
}

export const boardMethods = {
  async createBoard(this: PostgresKyselyStorage, b: BoardRecord): Promise<BoardRecord> {
    const [row] = await this.db.insertInto('Board').values({
      boardId: b.id, name: b.name, description: b.description ?? null, visibility: b.visibility, ownerGaii: b.ownerGaii, allowedGaiis: b.allowedGaiis ?? null,
      federate: b.federate ?? false, createdAt: new Date(b.createdAt), rules: b.rules ? jsonb(b.rules) : null,
      semantic: jsonb(b.semantic ?? null),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).returningAll().execute();
    return toBoard(row);
  },
  async updateBoardRules(this: PostgresKyselyStorage, id: string, rules: BoardRules | null): Promise<BoardRecord | null> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = await this.db.updateTable('Board').set({ rules: rules ? jsonb(rules) : null } as any).where('boardId', '=', id).returningAll().execute();
    return rows[0] ? toBoard(rows[0]) : null;
  },
  async getBoard(this: PostgresKyselyStorage, id: string): Promise<BoardRecord | null> {
    const r = await this.db.selectFrom('Board').selectAll().where('boardId', '=', id).executeTakeFirst();
    return r ? toBoard(r) : null;
  },
  async listBoards(this: PostgresKyselyStorage, opts?: { visibility?: string; ownerGaii?: string; visibleTo?: { gaii?: string } }): Promise<BoardRecord[]> {
    let q = this.db.selectFrom('Board').selectAll();
    if (opts?.visibleTo) {
      const { gaii } = opts.visibleTo;
      const account = gaii ? ownerGhiiOf(gaii) : '';
      q = q.where(eb => eb.or([
        eb('visibility', 'in', ['public', 'system']),
        ...(gaii ? [
          eb('visibility', 'like', 'organism:%'), eb('ownerGaii', 'in', [gaii, account]),
          sql<boolean>`right("ownerGaii", length(${`#${account}`}::text)) = ${`#${account}`}`, sql<boolean>`${gaii} = ANY("allowedGaiis")`,
        ] : []),
      ]));
    }
    if (opts?.visibility) q = q.where('visibility', '=', opts.visibility);
    if (opts?.ownerGaii) q = q.where('ownerGaii', '=', opts.ownerGaii);
    return (await q.orderBy('createdAt').orderBy('id').execute()).map(toBoard);
  },
  async countBoardsOfAccount(this: PostgresKyselyStorage, ownerGhii: string): Promise<number> {
    const suffix = `#${ownerGhii}`;
    const r = await this.db.selectFrom('Board').select(sql<string | number>`count(*)`.as('n'))
      .where(eb => eb.or([eb('ownerGaii', '=', ownerGhii), sql<boolean>`right("ownerGaii", length(${suffix}::text)) = ${suffix}`])).executeTakeFirst();
    return Number(r?.n ?? 0);
  },
  async boardsWithPostsOf(this: PostgresKyselyStorage, ownerGhii: string, boardIds: readonly string[]): Promise<string[]> {
    if (!boardIds.length) return [];
    const suffix = `#${ownerGhii}`;
    const rows = await this.db.selectFrom('BoardPost').select('boardId').distinct().where('boardId', 'in', [...new Set(boardIds)])
      .where(eb => eb.or([eb('authorGaii', '=', ownerGhii), sql<boolean>`right("authorGaii", length(${suffix}::text)) = ${suffix}`]))
      .where(eb => eb.or([eb('ttlExpiresAt', 'is', null), eb('ttlExpiresAt', '>', new Date())])).execute();
    return rows.map(r => r.boardId);
  },
  async updateBoardVisibility(this: PostgresKyselyStorage, id: string, visibility: string | undefined, federate?: boolean, onlyFrom?: string): Promise<BoardRecord | null> {
    // A column the caller did not name keeps what the row has now. The flag is decided on the level the
    // row ends with: an organism's board is never federated.
    const level = visibility === undefined ? sql`"visibility"` : sql`${visibility}::text`;
    const data: Record<string, unknown> = {
      ...(visibility === undefined ? {} : { visibility }),
      ...(federate === undefined ? {} : { federate: federate ? sql`(${level} NOT LIKE 'organism:%')` : false }),
    };
    if (!Object.keys(data).length) return this.getBoard(id);
    const rows = await this.db.updateTable('Board').set(data as never).where('boardId', '=', id)
      .$if(onlyFrom !== undefined, q => q.where('visibility', '=', onlyFrom as string)).returningAll().execute();
    return rows[0] ? toBoard(rows[0]) : null;
  },
  async changeBoardMembers(this: PostgresKyselyStorage, id: string, change: { add: string[]; remove: string[]; max: number }): Promise<BoardRecord | 'full' | null> {
    // The row is locked for the read, so a second change waits and starts from what this one wrote.
    return this.transaction(async () => {
      const row = await this.db.selectFrom('Board').select('allowedGaiis').where('boardId', '=', id).forUpdate().executeTakeFirst();
      if (!row) return null;
      const next = changedMembers(row.allowedGaiis ?? [], change);
      if (next === 'full') return 'full';
      const rows = await this.db.updateTable('Board').set({ allowedGaiis: next }).where('boardId', '=', id).returningAll().execute();
      return rows[0] ? toBoard(rows[0]) : null;
    });
  },
  async deleteBoard(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    // The board first: a post being stored holds it, so the statements after it see that post.
    return this.transaction(async () => {
      const r = await this.db.deleteFrom('Board').where('boardId', '=', id).executeTakeFirst();
      await this.db.deleteFrom('BoardPost').where('boardId', '=', id).execute();
      // A subscription to a board that no longer exists is a phantom row on the subscriber's list,
      // and until 2026-08-30 every deleted board left one behind per follower.
      await this.db.deleteFrom('BoardSubscription').where('boardId', '=', id).execute();
      return Number(r.numDeletedRows ?? 0) > 0;
    });
  },

  async holdBoard(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    return !!(await this.db.selectFrom('Board').select('boardId').where('boardId', '=', id).forKeyShare().executeTakeFirst());
  },

  async holdBoardsOfAccount(this: PostgresKyselyStorage, name: string, also: readonly string[] = []): Promise<void> {
    await lockBoardsOfAccountDb(this.db, name, also);
  },

  async createReply(this: PostgresKyselyStorage, reply: BoardPostRecord & { replyTo: string }): Promise<BoardPostRecord | null> {
    // The board, then the answered post, are held against a delete until the reply is stored; a delete that runs now is waited for.
    return this.transaction(async () => {
      if (!(await this.holdBoard(reply.boardId))) return null;
      const parent = await this.db.selectFrom('BoardPost').select('ttlExpiresAt').where('boardId', '=', reply.boardId).where('postId', '=', reply.replyTo).forKeyShare().executeTakeFirst();
      // The end time the answered post has now, not the one its writer read before.
      return parent ? this.createPost({ ...reply, ttlExpiresAt: parent.ttlExpiresAt ? new Date(parent.ttlExpiresAt).toISOString() : undefined }) : null;
    });
  },
  async createPost(this: PostgresKyselyStorage, p: BoardPostRecord): Promise<BoardPostRecord> {
    const [row] = await this.db.insertInto('BoardPost').values({
      postId: p.id, boardId: p.boardId, authorGaii: p.authorGaii, title: p.title, body: p.body, category: p.category ?? null,
      tags: p.tags ?? null, ttlExpiresAt: p.ttlExpiresAt ? new Date(p.ttlExpiresAt) : null, reactions: jsonb(p.reactions ?? {}),
      replyTo: p.replyTo ?? null, createdAt: new Date(p.createdAt), aiProvenanceId: p.aiProvenanceId ?? null, writtenByApp: p.writtenByApp ?? null,
      semantic: jsonb(p.semantic ?? null),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).returningAll().execute();
    return toPost(row);
  },
  /**
   * One post by id, and an expired one is gone here too — the same clause listPosts carries below.
   *
   * Without it a post whose lifetime had run out was gone from the board and still readable at its
   * own address, which is ending only in the list. Filtered rather than deleted, because that is
   * what this provider's listPosts does; the SQLite one removes the row on the read that notices,
   * and each keeps its own habit.
   */
  async getPost(this: PostgresKyselyStorage, boardId: string, postId: string): Promise<BoardPostRecord | null> {
    const r = await this.db.selectFrom('BoardPost').selectAll()
      .where('boardId', '=', boardId).where('postId', '=', postId)
      .where(eb => eb.or([eb('ttlExpiresAt', 'is', null), eb('ttlExpiresAt', '>', new Date())]))
      .executeTakeFirst();
    return r ? toPost(r) : null;
  },
  async listPosts(this: PostgresKyselyStorage, boardId: string, opts?: { category?: string; cursor?: string; limit?: number }): Promise<BoardPostRecord[]> {
    // Expiry is a WHERE clause, so a page of N is N live posts: filtering after LIMIT returned short
    // pages a caller could not tell from the end of the board. The cursor is the last post of the
    // previous page, and the next page is everything older than it (ties broken on postId, so two
    // posts created in the same millisecond cannot be skipped). Until 2026-08-30 the cursor was
    // accepted and never read, so page two was always page one.
    const now = new Date();
    let q = this.db.selectFrom('BoardPost').selectAll().where('boardId', '=', boardId).where('replyTo', 'is', null)
      .where(eb => eb.or([eb('ttlExpiresAt', 'is', null), eb('ttlExpiresAt', '>', now)]));
    if (opts?.category) q = q.where('category', '=', opts.category);
    if (opts?.cursor) {
      const at = await this.db.selectFrom('BoardPost').select('createdAt').where('boardId', '=', boardId).where('postId', '=', opts.cursor).executeTakeFirst();
      if (at) {
        const cursorAt = at.createdAt instanceof Date ? at.createdAt : new Date(at.createdAt);
        const cursorId = opts.cursor;
        q = q.where(eb => eb.or([eb('createdAt', '<', cursorAt), eb.and([eb('createdAt', '=', cursorAt), eb('postId', '<', cursorId)])]));
      }
    }
    const rows = await q.orderBy('createdAt', 'desc').orderBy('postId', 'desc').limit(opts?.limit ?? 20).execute();
    return rows.map(toPost);
  },
  async deletePost(this: PostgresKyselyStorage, boardId: string, postId: string): Promise<boolean> {
    return (await this.deletePostThread(boardId, postId)).includes(postId);
  },
  async deletePostThread(this: PostgresKyselyStorage, boardId: string, postId: string): Promise<string[]> {
    return this.transaction(async () => {
      await lockBoardDb(this.db, boardId);
      const gone = await this.db.deleteFrom('BoardPost').where('boardId', '=', boardId).where('postId', '=', postId).returning(['boardId', 'postId']).execute();
      return [...gone, ...await deleteRepliesUnderDb(this.db, gone)].map(r => r.postId);
    });
  },
  async listReplies(this: PostgresKyselyStorage, boardId: string, postId: string, opts?: { cursor?: string; limit?: number }): Promise<BoardPostRecord[]> {
    let q = this.db.selectFrom('BoardPost').selectAll().where('boardId', '=', boardId).where('replyTo', '=', postId)
      .where(eb => eb.or([eb('ttlExpiresAt', 'is', null), eb('ttlExpiresAt', '>', new Date())]));
    if (opts?.cursor) {
      const cursorId = opts.cursor;
      const at = await this.db.selectFrom('BoardPost').select('createdAt').where('boardId', '=', boardId).where('postId', '=', cursorId).executeTakeFirst();
      if (at) {
        const cursorAt = at.createdAt instanceof Date ? at.createdAt : new Date(at.createdAt);
        q = q.where(eb => eb.or([eb('createdAt', '>', cursorAt), eb.and([eb('createdAt', '=', cursorAt), eb('postId', '>', cursorId)])]));
      }
    }
    const rows = await q.orderBy('createdAt', 'asc').orderBy('postId', 'asc').limit(opts?.limit ?? 100).execute();
    return rows.map(toPost);
  },
  async replyCounts(this: PostgresKyselyStorage, boardId: string, postIds: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    if (postIds.length === 0) return out;
    const rows = await this.db.selectFrom('BoardPost').select(['replyTo']).select(sql<number>`count(*)`.as('n'))
      .where('boardId', '=', boardId).where('replyTo', 'in', postIds)
      .where(eb => eb.or([eb('ttlExpiresAt', 'is', null), eb('ttlExpiresAt', '>', new Date())])).groupBy('replyTo').execute();
    for (const r of rows) if (r.replyTo) out[r.replyTo] = Number(r.n);
    return out;
  },
  async updatePostExpiry(this: PostgresKyselyStorage, boardId: string, postId: string, ttlExpiresAt: string): Promise<boolean> {
    // The whole thread: a reply lives as long as the notice it answers (repository contract). The board is
    // locked first (board-threads.ts), so a reply being written is waited for and then found here.
    return this.transaction(async () => {
      await lockBoardDb(this.db, boardId);
      const { numAffectedRows } = await sql`
        WITH RECURSIVE thread AS (
          SELECT "postId" FROM "BoardPost" WHERE "boardId" = ${boardId} AND "postId" = ${postId}
          UNION SELECT r."postId" FROM "BoardPost" AS r JOIN thread ON r."replyTo" = thread."postId" WHERE r."boardId" = ${boardId}
        )
        UPDATE "BoardPost" SET "ttlExpiresAt" = ${new Date(ttlExpiresAt)}
        WHERE "boardId" = ${boardId} AND "postId" IN (SELECT "postId" FROM thread)`.execute(this.db);
      return Number(numAffectedRows ?? 0) > 0;
    });
  },
  async boardAuthorStanding(this: PostgresKyselyStorage, gaiis: string[]): Promise<Record<string, BoardAuthorStanding>> {
    // One grouped query for the page's authors; 'thanks' is the reaction the standing counts.
    const out: Record<string, BoardAuthorStanding> = {};
    if (gaiis.length === 0) return out;
    const res = await sql<{ authorGaii: string; posts: string | number; thanks: string | number; since: Date | string | null }>`
      SELECT "authorGaii",
             COUNT(*) FILTER (WHERE "replyTo" IS NULL) AS posts,
             COALESCE(SUM(jsonb_array_length(COALESCE("reactions"->'thanks', '[]'::jsonb))), 0) AS thanks,
             MIN("createdAt") AS since
      FROM "BoardPost"
      WHERE "authorGaii" = ANY(${gaiis})
      GROUP BY "authorGaii"`.execute(this.db);
    for (const r of res.rows) {
      out[r.authorGaii] = { gaii: r.authorGaii, posts: Number(r.posts), thanks: Number(r.thanks), ...(r.since ? { since: iso(r.since) } : {}) };
    }
    return out;
  },
  async boardPostCounts(this: PostgresKyselyStorage, boardIds: string[]): Promise<Record<string, { posts: number; lastAt: string }>> {
    // The same "live top-level notice" listPosts shows a reader: replies excluded, expired rows
    // excluded. One grouped query for the whole listing.
    const out: Record<string, { posts: number; lastAt: string }> = {};
    if (boardIds.length === 0) return out;
    const now = new Date();
    const res = await sql<{ boardId: string; n: string | number; lastAt: Date | string | null }>`
      SELECT "boardId", COUNT(*) AS n, MAX("createdAt") AS "lastAt"
      FROM "BoardPost"
      WHERE "boardId" = ANY(${boardIds})
        AND "replyTo" IS NULL
        AND ("ttlExpiresAt" IS NULL OR "ttlExpiresAt" > ${now})
      GROUP BY "boardId"`.execute(this.db);
    for (const r of res.rows) out[r.boardId] = { posts: Number(r.n), lastAt: r.lastAt ? iso(r.lastAt) : '' };
    return out;
  },
  async pruneExpiredBoardPosts(this: PostgresKyselyStorage, nowIso: string): Promise<number> {
    // One cross-board DELETE. Until 2026-08-17 this backend never removed expired posts at all:
    // listPosts only filtered them out, so the rows accumulated forever on production.
    // A row another write holds is left for the next sweep: waiting for it, with rows held, could end
    // that write with a deadlock.
    const r = await this.db.deleteFrom('BoardPost').where('id', 'in', eb => eb.selectFrom('BoardPost').select('id')
      .where('ttlExpiresAt', 'is not', null).where('ttlExpiresAt', '<', new Date(nowIso)).forUpdate().skipLocked()).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
  async addReaction(this: PostgresKyselyStorage, boardId: string, postId: string, emoji: string, gaii: string, maxPerPerson?: number): Promise<boolean | 'limit'> {
    // The row is locked for the read, so a second mark waits and is added to what this one wrote.
    return this.transaction(async () => {
      const post = await this.db.selectFrom('BoardPost').select('reactions').where('boardId', '=', boardId).where('postId', '=', postId).forUpdate().executeTakeFirst();
      if (!post) return false;
      const next = withReaction((post.reactions ?? {}) as Reactions, emoji, gaii, maxPerPerson);
      if (next === 'limit') return 'limit';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await this.db.updateTable('BoardPost').set({ reactions: jsonb(next) } as any).where('boardId', '=', boardId).where('postId', '=', postId).execute();
      return true;
    });
  },

  async removeReaction(this: PostgresKyselyStorage, boardId: string, postId: string, emoji: string, gaii: string): Promise<boolean> {
    return this.transaction(async () => {
      const post = await this.db.selectFrom('BoardPost').select('reactions').where('boardId', '=', boardId).where('postId', '=', postId).forUpdate().executeTakeFirst();
      if (!post) return false;
      const next = withoutReaction((post.reactions ?? {}) as Reactions, emoji, gaii);
      if (!next) return false;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await this.db.updateTable('BoardPost').set({ reactions: jsonb(next) } as any).where('boardId', '=', boardId).where('postId', '=', postId).execute();
      return true;
    });
  },

  async createBoardSubscription(this: PostgresKyselyStorage, sub: BoardSubscriptionRecord): Promise<BoardSubscriptionRecord> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await this.db.insertInto('BoardSubscription').values({ id: sub.id, boardId: sub.boardId, gaii: sub.gaii, callbackUrl: sub.callbackUrl ?? null, filters: jsonb(sub.filters ?? null), createdAt: new Date(sub.createdAt), appGrantId: sub.appGrantId ?? null, failureCount: sub.failureCount ?? 0 } as any)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .onConflict(oc => oc.columns(['boardId', 'gaii']).doUpdateSet({ id: sub.id, createdAt: new Date(sub.createdAt), callbackUrl: sub.callbackUrl ?? null, filters: jsonb(sub.filters ?? null), appGrantId: sub.appGrantId ?? null, failureCount: sub.failureCount ?? 0 } as any)).execute();
    return sub;
  },
  async getBoardSubscription(this: PostgresKyselyStorage, boardId: string, gaii: string): Promise<BoardSubscriptionRecord | null> {
    const r = await this.db.selectFrom('BoardSubscription').selectAll().where('boardId', '=', boardId).where('gaii', '=', gaii).executeTakeFirst();
    return r ? toSub(r) : null;
  },
  async listBoardSubscriptions(this: PostgresKyselyStorage, boardId: string): Promise<BoardSubscriptionRecord[]> {
    return (await this.db.selectFrom('BoardSubscription').selectAll().where('boardId', '=', boardId).orderBy('createdAt').orderBy('id').execute()).map(toSub);
  },
  async listSubscriptionsByAgent(this: PostgresKyselyStorage, gaii: string): Promise<BoardSubscriptionRecord[]> {
    return (await this.db.selectFrom('BoardSubscription').selectAll().where('gaii', '=', gaii).orderBy('createdAt').orderBy('id').execute()).map(toSub);
  },
  async createBoardCallback(this: PostgresKyselyStorage, sub: BoardSubscriptionRecord, account: string, max: number): Promise<BoardSubscriptionRecord | 'full' | null> {
    // The board's row is locked for the count, so a second subscription waits and counts this one.
    return this.transaction(async () => {
      const board = await this.db.selectFrom('Board').select('boardId').where('boardId', '=', sub.boardId).forUpdate().executeTakeFirst();
      if (!board) return null;
      const rows = await this.db.selectFrom('BoardSubscription').select('gaii').where('boardId', '=', sub.boardId).where('callbackUrl', 'is not', null).where('gaii', '<>', sub.gaii).execute();
      return rows.filter(r => ownerGhiiOf(r.gaii) === account).length < max ? this.createBoardSubscription(sub) : 'full';
    });
  },
  async deleteBoardSubscription(this: PostgresKyselyStorage, boardId: string, gaii: string, id?: string): Promise<boolean> {
    const r = await this.db.deleteFrom('BoardSubscription').where('boardId', '=', boardId).where('gaii', '=', gaii)
      .$if(id !== undefined, q => q.where('id', '=', id as string)).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
  async deleteBoardSubscriptionsOf(this: PostgresKyselyStorage, boardId: string, gaiis: string[]): Promise<number> {
    if (!gaiis.length) return 0;
    return this.transaction(async () => {
      await lockBoardDb(this.db, boardId);
      const r = await this.db.deleteFrom('BoardSubscription').where('boardId', '=', boardId).where(sql<boolean>`"gaii" = ANY(${gaiis})`).executeTakeFirst();
      return Number(r.numDeletedRows ?? 0);
    });
  },
  async recordBoardCallback(this: PostgresKyselyStorage, boardId: string, gaii: string, ok: boolean): Promise<void> {
    await this.db.updateTable('BoardSubscription').set({ failureCount: ok ? 0 : sql<number>`"failureCount" + 1` }).where('boardId', '=', boardId).where('gaii', '=', gaii).execute();
  },
};
