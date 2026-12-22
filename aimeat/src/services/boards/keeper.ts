/**
 * @file src/services/boards/keeper.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who keeps a board, asked by every action the keeper alone may take.
 *
 *   THE RULE (2026-09-08): a person sees and manages what their own agents hold. So the keeper is the
 *   exact identity that made the board, or the person whose agent made it. One direction: another
 *   agent of the same person is not the keeper, and an agent is not the keeper of its person's board.
 *
 *   Each action wrote its own test before 2026-12-22, and only the read and the reader list had the
 *   person in it: a person could add readers to a board their agent made and was refused when they
 *   changed its visibility or deleted it (security review portion 32, coherence C2).
 *
 *   THE OPERATOR is not the keeper. operatorActsOnBoard() asks operatorOverride, which writes the act
 *   to the operator trail before it happens; it is asked after keepsBoard has said no.
 * @structure BoardSessionAuth · keepsBoard(board, identity) · wrotePost(post, identity) ·
 *   operatorActsOnBoard(deps, auth, board, action)
 * @usage
 *   if (!keepsBoard(board, caller.gaii) && !(await operatorActsOnBoard(deps, caller.auth, board, 'delete'))) return refuse();
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32, C2, F-19c95a291d).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, BoardPostRecord, BoardRecord } from '../../storage/interface.js';
import { personOwnsPrincipal } from '../../utils/gaii.js';
import type { AudienceAuth } from '../audience.js';
import { operatorOverride } from '../operator/override.js';

/** The session's facts a board service decides on: req.auth, or an MCP session's caller().auth. */
export type BoardSessionAuth = AudienceAuth & {
    roles?: readonly string[];
    scopes?: readonly string[];
    app_grant?: string;
};

const isOrOwns = (identity: string | undefined, holder: string): boolean =>
    !!identity && (identity === holder || personOwnsPrincipal(identity, holder));

/** Is `identity` this board's keeper: the identity that made it, or the person whose agent did? */
export function keepsBoard(board: Pick<BoardRecord, 'ownerGaii'>, identity: string | undefined): boolean {
    return isOrOwns(identity, board.ownerGaii);
}

/** Did `identity` write this post: the author, or the person whose agent is the author? */
export function wrotePost(post: Pick<BoardPostRecord, 'authorGaii'>, identity: string | undefined): boolean {
    return isOrOwns(identity, post.authorGaii);
}

/** May the operator act on this board? A yes is already a line in the operator trail. */
export async function operatorActsOnBoard(
    deps: { storage: Storage; config: AimeatConfig },
    auth: BoardSessionAuth | null | undefined,
    board: Pick<BoardRecord, 'ownerGaii' | 'name'>,
    action: string,
): Promise<boolean> {
    if (!auth?.sub) return false;
    return operatorOverride(deps.storage, deps.config, { ...auth, sub: auth.sub },
        { ownerOf: board.ownerGaii, area: 'board', action, subject: board.name });
}
