/**
 * @file src/services/boards-read/moderation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which board posts are hidden by flags, and who may still see them. RFC v4.0 §27 and
 *   §29 say a post past the auto-hide threshold is left out of listings; until 2026-08-30 the
 *   threshold was computed in two places (the flag write and the flag summary) and enforced in
 *   none, so a flagged post stayed visible to every reader, anonymous ones included. Both the HTTP
 *   listing and aimeat_board_read call this, so the rule has one home.
 *
 * @version-history
 *   2026-12-27 — postWithheld: on an open board a closed account's post is hidden too, and a withheld post
 *     is one its address does not name (consumer accounts phase 5).
 *   2026-12-27 — A flag a moderator actioned hides the post alone (hiddenByFlags).
 *   2026-12-22 — The person sees a hidden post their own agent wrote, or one on a board their agent
 *     keeps (keepsBoard; security review portion 32, C2).
 *   2026-10-31 — The threshold counts reporting accounts, not flags: one person and their own agents
 *     are one reporter (secaudit2026oct31w2 round 10, W2-8).
 *   v1.0.0 — 2026-08-30 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import type { BoardPostRecord, BoardRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config-types.js';
import { countingFlags, hiddenByFlags } from '../moderation/flags.js';
import { contentWithheld } from '../../storage/withheld.js';
import { keepsBoard, wrotePost } from './keeper.js';

export type BoardModerationDeps = { storage: Storage; config: AimeatConfig };

/**
 * The ids among `postIds` that a moderator decided against, or whose active flag count has reached the
 * node's auto-hide threshold.
 * One flag query per post; a page is at most 100 posts and flags on a board post are rare, so
 * the cost is the page size, not the board size.
 */
export async function hiddenBoardPostIds(deps: BoardModerationDeps, postIds: string[]): Promise<Set<string>> {
    const { storage, config } = deps;
    const hidden = new Set<string>();
    const threshold = config.autoHideThreshold;
    // One reporting account is one vote: a person's session and their own agents count once
    // (services/moderation/flags.ts hiddenByFlags).
    await Promise.all(postIds.map(async id => {
        const flags = await countingFlags(storage, config, await storage.getFlagsByTarget('board_post', id));
        if (hiddenByFlags(flags, threshold, config.nodeId)) hidden.add(id);
    }));
    return hidden;
}

/** The author of a hidden post and the board's keeper still see it (keeper.ts: the person behind either
 *  included); everyone else does not. */
export function maySeeHiddenPost(post: Pick<BoardPostRecord, 'authorGaii'>, board: Pick<BoardRecord, 'ownerGaii'>, viewer: string | undefined): boolean {
    return wrotePost(post, viewer) || keepsBoard(board, viewer);
}

/**
 * Is this post withheld, so its address answers as one that names nothing: a moderator decided against it, or
 * its author's account is closed and the board is open to everyone? No with moderation.hide_closed_content off.
 */
export function postWithheld(post: Pick<BoardPostRecord, 'id' | 'authorGaii'>, board: Pick<BoardRecord, 'visibility'>): boolean {
    const open = board.visibility === 'public' || board.visibility === 'system';
    return contentWithheld(open ? post.authorGaii : null, 'board_post', post.id);
}

/** `posts` minus the ones hidden from this viewer, by flags or withheld. */
export async function withoutHiddenPosts<T extends Pick<BoardPostRecord, 'id' | 'authorGaii'>>(
    deps: BoardModerationDeps,
    board: Pick<BoardRecord, 'ownerGaii' | 'visibility'>,
    viewer: string | undefined,
    posts: T[],
): Promise<T[]> {
    if (posts.length === 0) return posts;
    const hidden = await hiddenBoardPostIds(deps, posts.map(p => p.id));
    for (const p of posts) if (postWithheld(p, board)) hidden.add(p.id);
    if (hidden.size === 0) return posts;
    return posts.filter(p => !hidden.has(p.id) || maySeeHiddenPost(p, board, viewer));
}
