/**
 * @file src/storage/repositories/board.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Backend-agnostic storage interface for boards — the persistence contract implemented
 *   by each provider (SQLite/PostgreSQL) covering boards, posts, reactions, and subscriptions.
 *   Boards are Core (RFC v4.0 §27, reinstated 2026-08-30): the notice board people and agents
 *   publish to together.
 *
 * @structure
 *   - BoardRepository: interface for board CRUD + visibility/members, posts CRUD, reactions, and subscriptions
 *
 * @version-history
 *   2026-12-28 — boardsWithPostsOf (security review portion 85, B-3).
 *   2026-12-25 — holdBoardsOfAccount follows holdAccountForErasure (security review portion 58, C2; words only).
 *   v1.3.1 — 2026-12-25 — updatePostExpiry reaches the replies (security review portion 59, F-8134503f71).
 *   v1.3.0 — 2026-12-22 — Security review portion 32: listReplies is paged and answers live rows,
 *     deletePost takes the replies along (deletePostThread names them), changeBoardMembers replaces
 *     updateBoardMembers and changes the row's own list, updateBoardVisibility writes only what it is
 *     given, addReaction has a bound per person, listBoards takes `visibleTo`; countBoardsOfAccount,
 *     deleteBoardSubscriptionsOf and recordBoardCallback are new.
 *   v1.2.0 — 2026-08-30 — listPosts contract: `cursor` is the id of the last post of the previous
 *     page and the result is the live (unexpired) top-level posts older than it; deleteBoard removes
 *     the board's subscriptions with its posts.
 *   v1.1.0 — 2026-08-17 — pruneExpiredBoardPosts: one cross-board DELETE for the TTL sweep. The
 *     cleanup job used to load up to 10,000 full posts per board and rely on listPosts's lazy
 *     side-effect delete — which only the SQLite provider had, so Postgres never pruned at all.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { BoardRecord, BoardPostRecord, BoardSubscriptionRecord, BoardRules, BoardAuthorStanding } from '../interface.js';

export interface BoardRepository {
  createBoard(board: BoardRecord): Promise<BoardRecord>;
  getBoard(id: string): Promise<BoardRecord | null>;
  /**
   * `visibleTo` leaves out every board `gaii` can have no reason to see: what stays is the public and
   * system boards, the organism boards, the boards of the caller's own account and the boards that name
   * the caller. The caller still asks the read rule of each; this only keeps other people's boards from
   * being loaded. Without a `gaii` only public and system boards are answered.
   */
  listBoards(opts?: { visibility?: string; ownerGaii?: string; visibleTo?: { gaii?: string } }): Promise<BoardRecord[]>;
  /** How many boards an account keeps: the person's own and those of every agent and app of theirs. */
  countBoardsOfAccount(ownerGhii: string): Promise<number>;
  /**
   * The ids among `boardIds` with a live post or reply of this account on them: the person's own and those
   * of every agent and app of theirs. At most `boardIds` come back, in no order.
   */
  boardsWithPostsOf(ownerGhii: string, boardIds: readonly string[]): Promise<string[]>;
  /**
   * Write the level, the federation flag, or both; an undefined one is left as the row has it, so a
   * change of one never writes back an older value of the other. An organism's board stays unfederated.
   * With `onlyFrom`, written only while the board still has that level; null when it has another.
   */
  updateBoardVisibility(id: string, visibility: string | undefined, federate?: boolean, onlyFrom?: string): Promise<BoardRecord | null>;
  /**
   * Add and remove names on the reader list of the row as it is at the write, so two changes at the
   * same moment are both kept. 'full' when the change adds a name and the list would pass `max`; then
   * nothing is written.
   */
  changeBoardMembers(id: string, change: { add: string[]; remove: string[]; max: number }): Promise<BoardRecord | 'full' | null>;
  /** Replace the board's own rules; null returns the board to the node's defaults. */
  updateBoardRules(id: string, rules: BoardRules | null): Promise<BoardRecord | null>;
  deleteBoard(id: string): Promise<boolean>;
  /**
   * Hold the board against its delete until the open transaction ends; false when it is gone. Called
   * first in the transaction, so a post written in it never stays behind on a deleted board.
   */
  holdBoard(id: string): Promise<boolean>;
  /**
   * Hold every board the erasure of this account changes, and those of the identities in `also`, until
   * the open transaction ends. Called before that transaction holds any row but the account's own, so an
   * erasure that waits for another delete holds nothing that delete needs.
   */
  holdBoardsOfAccount(name: string, also?: readonly string[]): Promise<void>;
  createPost(post: BoardPostRecord): Promise<BoardPostRecord>;
  /** Store a reply while the post it answers is there, with that post's expiry as it is stored now. Null when that post is gone, also when its delete runs now. */
  createReply(reply: BoardPostRecord & { replyTo: string }): Promise<BoardPostRecord | null>;
  getPost(boardId: string, postId: string): Promise<BoardPostRecord | null>;
  listPosts(boardId: string, opts?: { category?: string; cursor?: string; limit?: number }): Promise<BoardPostRecord[]>;
  /** Move a post's expiry; the author extending a notice, or the sweep's clock being reset. The replies
   *  under it, and theirs, get the same time: a reply lives as long as the notice it answers. False when
   *  the post is gone. */
  updatePostExpiry(boardId: string, postId: string, ttlExpiresAt: string): Promise<boolean>;
  /**
   * One page of the live replies under one notice, oldest first (100 without a `limit`). `cursor` is the
   * id of the last reply of the previous page. listPosts leaves replies out; this is the only way to read them together.
   */
  listReplies(boardId: string, postId: string, opts?: { cursor?: string; limit?: number }): Promise<BoardPostRecord[]>;
  /** How many replies each of `postIds` has, for a listing that says "5 replies" without loading them. */
  replyCounts(boardId: string, postIds: string[]): Promise<Record<string, number>>;
  /**
   * How many live notices each of `boardIds` carries, and when the newest one was written — one
   * grouped query for a whole listing. Counts what a reader would see: top-level posts only, and
   * not the expired ones. A board with nothing gets no entry, so the caller reads zero from its
   * own default rather than from a row that says so.
   *
   * Without this, a page listing boards has to fetch each board's posts to say whether anyone has
   * ever used it, which on an installation with 57 boards is 57 requests for one column.
   */
  boardPostCounts(boardIds: string[]): Promise<Record<string, { posts: number; lastAt: string }>>;
  /** Posts published, thanks received and first-post date for each of `gaiis`, one grouped query. */
  boardAuthorStanding(gaiis: string[]): Promise<Record<string, BoardAuthorStanding>>;
  /** Delete one post and the replies under it. False when there was no such post. */
  deletePost(boardId: string, postId: string): Promise<boolean>;
  /** The same delete, answering the ids of every row it removed, in no order, for what else holds them. */
  deletePostThread(boardId: string, postId: string): Promise<string[]>;
  /**
   * Delete EVERY post (across all boards) whose ttlExpiresAt has passed `nowIso` — one SQL DELETE,
   * no values loaded. Backs the board-post TTL cleanup job; readers still filter expired rows so a
   * post never reappears between sweeps. Returns the number of rows removed.
   */
  pruneExpiredBoardPosts(nowIso: string): Promise<number>;
  /**
   * Add `gaii`'s mark to the post as it is at the write, so two marks at the same moment are both kept.
   * 'limit' when the person behind `gaii` already has `maxPerPerson` different marks on the post.
   */
  addReaction(boardId: string, postId: string, emoji: string, gaii: string, maxPerPerson?: number): Promise<boolean | 'limit'>;
  /**
   * Take back one's own reaction. The other half of addReaction, missing until 2026-09-06: a
   * reaction could be given and never withdrawn, on any surface, so a mis-tap was permanent.
   * Removes only THIS gaii from THIS emoji, drops the emoji entirely when nobody is left on it
   * (an empty array would keep counting as a key), and answers false when there was nothing to
   * take back, which the route turns into a 404 rather than pretending it removed something.
   */
  removeReaction(boardId: string, postId: string, emoji: string, gaii: string): Promise<boolean>;
  createBoardSubscription(sub: BoardSubscriptionRecord): Promise<BoardSubscriptionRecord>;
  /**
   * Store a subscription with a callback address, counted in the same step: 'full' when the account
   * (the person and their agents and apps) already has `max` others with an address on this board,
   * null when the board is gone.
   */
  createBoardCallback(sub: BoardSubscriptionRecord, account: string, max: number): Promise<BoardSubscriptionRecord | 'full' | null>;
  getBoardSubscription(boardId: string, gaii: string): Promise<BoardSubscriptionRecord | null>;
  listBoardSubscriptions(boardId: string): Promise<BoardSubscriptionRecord[]>;
  listSubscriptionsByAgent(gaii: string): Promise<BoardSubscriptionRecord[]>;
  /** With `id`, only that row: one made again since it was read stays. */
  deleteBoardSubscription(boardId: string, gaii: string, id?: string): Promise<boolean>;
  /** The subscriptions of several identities to one board, in one statement. Answers how many went. */
  deleteBoardSubscriptionsOf(boardId: string, gaiis: string[]): Promise<number>;
  /** One call to the callback address: a taken one sets the failures in a row to 0, a failed one adds 1. */
  recordBoardCallback(boardId: string, gaii: string, ok: boolean): Promise<void>;
}
