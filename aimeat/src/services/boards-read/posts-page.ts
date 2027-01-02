/**
 * @file src/services/boards-read/posts-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a caller may read of a board: a page of its posts, one post, and a page of the
 *   replies under one. The three run the same steps in the same order: the board read, who may read it
 *   (boardReadRefusal), whether an app or agent was allowed to read boards (closedBoardScopeRefusal),
 *   the stored rows, the posts flags have hidden (withoutHiddenPosts) and the board's classification
 *   (classifiedBoardPosts). The REST routes and the MCP tools call them, so every surface asks the same
 *   gate around the same read (structure programme 2026-11, unit 2b).
 *
 *   WHO. `reader` is the identity the read gate asks about, undefined for an unauthenticated caller
 *   or the shared anonymous principal (both surfaces work that out themselves, from req.auth or the
 *   session). `viewer` is the identity the hidden-post rule asks about; REST passes the reader, the
 *   tool its session's GAII, as each did before. `auth` is the caller's session, which an organism
 *   board, the permission and the classification reader are decided on.
 *
 *   A board that does not exist answers `missing`. A page is `limit` live rows and the cursor walks the
 *   whole board: a post flags have hidden is dropped AFTER the page is cut.
 *
 *   A REPLY FOLLOWS ITS POST. The reply list and the read of one reply ask the same of the post above
 *   as a read of that post asks: gone, hidden or kept from this reader there means the same here
 *   (security review portion 32, F-353e343968, F-9b0e5ccff8). createBoardReply asks it too. One case is
 *   read all the same: a person's own reply under a withheld post, for that person alone, with the post
 *   above named as removed (`parentRemoved`; Jouni, 2026-12-28).
 *
 *   A CLOSED ACCOUNT'S BOARD is read by the accounts that wrote on it (author-keeps.ts).
 * @structure POSTS_PAGE · REPLIES_PAGE · writtenByAppFor · boardPostsPage · boardPostForReader · boardRepliesPage · postForReader
 * @usage
 *   const page = await boardPostsPage({ storage, config }, { reader, viewer, auth: req.auth }, boardId, { category, cursor, limit });
 *   if ('missing' in page) …; if ('refusal' in page) refuse(page.refusal);
 * @version-history
 *   2027-01-02 — writtenByAppFor: the app that wrote a post, for its author's own account (Core ID-04).
 *   2026-12-28 — An account that wrote on a closed account's public board reads it, and a person reads their
 *     own reply under a withheld post (security review portion 85, B-3 and C-8).
 *   2026-12-27 — A withheld post answers as missing (consumer accounts phase 5).
 *   2026-12-25 — A closed board and a missing one are one answer to a caller with no relation to the
 *     board (known-to.ts), and one 401 to a signed-out one (consumer accounts phase 1, row 7).
 *   v1.1.0 — 2026-12-22 — One post and the reply list run here instead of in routes/boards.ts; the reply
 *     list has a page; the limit is held to 1-100 for every caller; a closed board asks social:read of
 *     an app or agent (security review portion 32: F-ea477821ed, F-c533ab8e8f, F-6e6b042596).
 *   v1.0.0 — 2026-11-13 — Moved from routes/boards.ts and mcp/core-boards.ts, which each held a copy
 *     (structure programme 2026-11, unit 2b).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, BoardRecord, BoardPostRecord } from '../../storage/interface.js';
import type { ReaderAuth } from '../classification/reader.js';
import { readerFor } from '../classification/reader.js';
import { boardReadRefusal, classifiedBoardPosts, type BoardReadRefusal } from './read-access.js';
import { hiddenBoardPostIds, maySeeHiddenPost, postWithheld, withoutHiddenPosts } from './moderation.js';
import { closedBoardScopeRefusal, isOpenBoard } from './read-scope.js';
import { boardsKeptFor } from './author-keeps.js';
import { isSameOwner } from '../../utils/gaii.js';
import type { BoardSessionAuth } from './keeper.js';
import { knowsBoard } from './known-to.js';

/** The posts of one page: what a caller that names no limit gets, and the most one may ask. */
export const POSTS_PAGE = { default: 20, max: 100 } as const;
/** The replies of one page. The default is the most, so a thread read whole before the pages is read whole. */
export const REPLIES_PAGE = { default: 100, max: 100 } as const;
/** How far up a reply to a reply is followed: two agents that answer each other's last reply go one deeper each turn. */
export const THREAD_DEPTH_MAX = 200;

/**
 * `written_by_app` of a post as one reader gets it: the app's stable id, or null when no app wrote it,
 * and nothing at all for a reader outside the author's account. Which app a person used is theirs to know.
 */
export function writtenByAppFor(reader: string | undefined, post: Pick<BoardPostRecord, 'authorGaii' | 'writtenByApp'>): { written_by_app?: string | null } {
    return reader && isSameOwner(reader, post.authorGaii) ? { written_by_app: post.writtenByApp ?? null } : {};
}

export interface BoardPostsCaller {
    /** The identity the read gate asks about; undefined for an unauthenticated or anonymous caller. */
    reader: string | undefined;
    /** The identity the hidden-post rule asks about (the author or the board's keeper sees a hidden post). */
    viewer: string | undefined;
    /** The caller's session: req.auth, or an MCP session's caller().auth. */
    auth: BoardSessionAuth | null | undefined;
}

interface Deps { storage: Storage; config: AimeatConfig }
type NotReadable = { missing: true } | { refusal: BoardReadRefusal };

export type BoardPostsPage =
    | NotReadable
    /** `cursor` names the last post of a full page, cut before the flags and the classification. */
    | { board: BoardRecord; posts: BoardPostRecord[]; cursor?: string };

/** The limit as a whole number from 1 to `max`; the default when the caller named none that is one. */
function pageLimit(asked: unknown, page: { default: number; max: number }): number {
    const n = Math.trunc(Number(asked));
    if (asked === undefined || asked === null || asked === '' || !Number.isFinite(n)) return page.default;
    return Math.min(Math.max(n, 1), page.max);
}

/** The session as the classification reader takes it; null for a caller with no session. */
function readerAuth(auth: BoardSessionAuth | null | undefined): ReaderAuth | null {
    if (!auth?.sub) return null;
    return { ...auth, sub: auth.sub, owner: auth.owner ?? '', roles: [...(auth.roles ?? [])], scopes: [...(auth.scopes ?? [])] };
}

const SIGN_IN: BoardReadRefusal = { status: 401, code: 'AUTH_REQUIRED', message: 'Authentication required for non-public boards' };

/** The board when this caller may read it, or why not. */
async function readableBoard(deps: Deps, who: BoardPostsCaller, boardId: string): Promise<NotReadable | { board: BoardRecord }> {
    const board = await deps.storage.getBoard(boardId);
    // Signed out, a closed board and a missing one both ask for a sign-in; signed in, a board the
    // caller has no relation to answers as a missing one (known-to.ts).
    if (!who.reader && !(board && isOpenBoard(board))) return { refusal: SIGN_IN };
    if (board && (await boardsKeptFor(deps.storage, [board], who.reader)).has(board.id)) return { board };
    if (!board || !(await knowsBoard(deps, board, { gaii: who.reader, auth: who.auth }, { denied: true }))) return { missing: true };
    const refusal = await boardReadRefusal(deps, who.reader, board, who.auth)
        ?? (isOpenBoard(board) ? null : await closedBoardScopeRefusal(deps, who.auth));
    return refusal ? { refusal } : { board };
}

/** The posts flags and the board's classification leave for this reader, in the order given. */
async function shownPosts(deps: Deps, who: BoardPostsCaller, board: BoardRecord, posts: BoardPostRecord[]): Promise<BoardPostRecord[]> {
    // A post reads as its board's classification (plan doc-mvdipuyqraas, L1.3), after the flags.
    return classifiedBoardPosts(readerFor(deps, readerAuth(who.auth)), board, await withoutHiddenPosts(deps, board, who.viewer, posts));
}

/** The page of posts the caller may see, or why not. */
export async function boardPostsPage(
    deps: Deps, who: BoardPostsCaller, boardId: string,
    query: { category?: string; cursor?: string; limit?: unknown },
): Promise<BoardPostsPage> {
    const open = await readableBoard(deps, who, boardId);
    if (!('board' in open)) return open;
    const { board } = open;
    const limit = pageLimit(query.limit, POSTS_PAGE);
    const page = await deps.storage.listPosts(boardId, { ...query, limit });
    const cursor = page.length === limit ? page[page.length - 1]?.id : undefined;
    return { board, posts: await shownPosts(deps, who, board, page), ...(cursor ? { cursor } : {}) };
}

const HIDDEN: BoardReadRefusal = {
    status: 403, code: 'HIDDEN',
    message: 'Readers reported this post, so it is hidden until its author or the board owner reviews it. You can still read the other posts on this board.',
};

const TOO_DEEP: BoardReadRefusal = {
    status: 409, code: 'THREAD_DEPTH',
    message: `This reply is ${THREAD_DEPTH_MAX} replies deep, the deepest a thread goes. Answer the first post of the thread, or a reply nearer to it.`,
};

/**
 * One post of a board the caller was admitted to, with the posts above it asked first: `missing` when it
 * or one above it is gone, withheld (moderation.ts) or kept from this reader, HIDDEN when flags have hidden one of them, and
 * THREAD_DEPTH when it has THREAD_DEPTH_MAX posts above it. With `ownReplyOf`, an account's own reply is
 * read although a post above it is withheld, and `parentRemoved` says so.
 */
export async function postForReader(
    deps: Deps, who: Pick<BoardPostsCaller, 'viewer' | 'auth'>, board: BoardRecord, postId: string, opts: { ownReplyOf?: string } = {},
): Promise<{ missing: true } | { refusal: BoardReadRefusal } | { post: BoardPostRecord; parentRemoved?: true }> {
    const thread: BoardPostRecord[] = [];
    for (let id: string | undefined = postId; id; id = thread[thread.length - 1].replyTo) {
        if (thread.length === THREAD_DEPTH_MAX) return { refusal: TOO_DEEP };
        const post = await deps.storage.getPost(board.id, id);
        if (!post) return { missing: true };
        thread.push(post);
    }
    // A post the board's classification keeps from this reader reads as absent (plan doc-mvdipuyqraas, L1.3).
    const shown = await classifiedBoardPosts(readerFor(deps, readerAuth(who.auth)), board, thread);
    if (shown.length < thread.length) return { missing: true };
    // A post flags have hidden is refused to everyone but its author and the board's keeper, who are the
    // two who can appeal or remove it.
    const asked = thread.filter(p => !maySeeHiddenPost(p, board, who.viewer));
    const withheld = asked.filter(p => postWithheld(p, board));
    const own = !!opts.ownReplyOf && isSameOwner(thread[0].authorGaii, opts.ownReplyOf) && !withheld.includes(thread[0]);
    if (withheld.length && !own) return { missing: true };
    if ((await hiddenBoardPostIds(deps, asked.filter(p => !withheld.includes(p)).map(p => p.id))).size) return { refusal: HIDDEN };
    return { post: thread[0], ...(withheld.length ? { parentRemoved: true as const } : {}) };
}

/**
 * One post, or why not: `missing` says whether the board or the post is not there. `parentRemoved` stands
 * on the caller's own reply to a withheld post.
 */
export async function boardPostForReader(
    deps: Deps, who: BoardPostsCaller, boardId: string, postId: string,
): Promise<{ missing: 'board' | 'post' } | { refusal: BoardReadRefusal } | { board: BoardRecord; post: BoardPostRecord; parentRemoved?: true }> {
    const open = await readableBoard(deps, who, boardId);
    if ('missing' in open) return { missing: 'board' };
    if ('refusal' in open) return open;
    const found = await postForReader(deps, who, open.board, postId, who.reader ? { ownReplyOf: who.reader } : {});
    if ('missing' in found) return { missing: 'post' };
    return 'refusal' in found ? found : { board: open.board, ...found };
}

/**
 * One page of the replies under a post, oldest first. `cursor` is there when more replies follow. For the
 * caller's own reply to a withheld post it answers that reply as `ownReply` and no replies: the thread
 * stays closed, and this is the read of one post that the MCP and the CLI have.
 */
export async function boardRepliesPage(
    deps: Deps, who: BoardPostsCaller, boardId: string, postId: string, query: { cursor?: string; limit?: unknown },
): Promise<{ missing: 'board' | 'post' } | { refusal: BoardReadRefusal } | { board: BoardRecord; replies: BoardPostRecord[]; cursor?: string; ownReply?: BoardPostRecord }> {
    const parent = await boardPostForReader(deps, who, boardId, postId);
    if (!('post' in parent)) return parent;
    if (parent.parentRemoved) return { board: parent.board, replies: [], ownReply: parent.post };
    const limit = pageLimit(query.limit, REPLIES_PAGE);
    // One row more than the page says whether another page follows.
    const rows = await deps.storage.listReplies(boardId, postId, { ...(query.cursor ? { cursor: query.cursor } : {}), limit: limit + 1 });
    const page = rows.slice(0, limit);
    const cursor = rows.length > limit ? page[page.length - 1].id : undefined;
    return { board: parent.board, replies: await shownPosts(deps, who, parent.board, page), ...(cursor ? { cursor } : {}) };
}
