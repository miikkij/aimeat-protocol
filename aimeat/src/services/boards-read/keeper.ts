/**
 * @file src/services/boards-read/keeper.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who keeps a board, asked by every action the keeper alone may take.
 *
 *   THE RULE (2026-09-08): a person sees and manages what their own agents hold. So the keeper is the
 *   exact identity that made the board, or the person whose agent made it. One direction: another
 *   agent of the same person is not the keeper, and an agent is not the keeper of its person's board.
 *   The keeper is what the READS ask: a private board is read by its keeper alone.
 *
 *   WHO MANAGES IT (Jouni, 2026-12-24). Changing a board's rules or visibility, moderating its posts and
 *   deleting it is done by the keeper and by any agent of the same person that holds social:write, the
 *   permission those acts ask on every surface. An app, an ecosystem app and another person's agent get
 *   nothing from it.
 *
 *   Each action wrote its own test before 2026-12-22, and only the read and the reader list had the
 *   person in it: a person could add readers to a board their agent made and was refused when they
 *   changed its visibility or deleted it (security review portion 32, coherence C2).
 *
 *   THE OPERATOR is not the keeper. operatorActsOnBoard() asks operatorOverride, which writes the act
 *   to the operator trail before it happens; it is asked after managesBoard has said no.
 * @structure BoardSessionAuth · keepsBoard(board, identity) · managesBoard(board, caller) ·
 *   wrotePost(post, identity) · boardListReader(storage, caller) · operatorActsOnBoard(deps, auth, board, action)
 * @usage
 *   if (!managesBoard(board, caller) && !(await operatorActsOnBoard(deps, caller.auth, board, 'delete'))) return refuse();
 * @version-history
 *   v1.2.0 — 2026-12-24 — boardListReader: who is given a board's reader list, for REST and MCP (security
 *     review, item 32.5; Jouni, 2026-12-24).
 *   v1.1.0 — 2026-12-24 — managesBoard: any agent of the board's owner holding social:write changes,
 *     moderates and deletes the board (security review, item 32.6; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32, C2, F-19c95a291d).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, BoardPostRecord, BoardRecord } from '../../storage/interface.js';
import { isSameOwner, parseGAII, personOwnsPrincipal } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import type { AudienceAuth } from '../audience.js';
import { isOperatorCaller, operatorOverride } from '../operator/override.js';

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

/** May this caller change, moderate and delete the board: its keeper, or the same person's agent holding social:write? */
export function managesBoard(
    board: Pick<BoardRecord, 'ownerGaii'>, caller: { gaii: string | undefined; auth?: BoardSessionAuth | null },
): boolean {
    if (keepsBoard(board, caller.gaii)) return true;
    // parseGAII knows an agent's identity only: an ecosystem app is of the same person and is no agent.
    return !!caller.gaii && parseGAII(caller.gaii) !== null && isSameOwner(caller.gaii, board.ownerGaii)
        && scopeIsCovered(caller.auth?.scopes ?? [], 'social:write');
}

/** Did `identity` write this post: the author, or the person whose agent is the author? */
export function wrotePost(post: Pick<BoardPostRecord, 'authorGaii'>, identity: string | undefined): boolean {
    return isOrOwns(identity, post.authorGaii);
}

/**
 * A board's reader list for this caller, asked per board: the list, or undefined for a caller it is not
 * shown to. It names accounts and agents, so it goes to the keeper's own person and everything that acts
 * for them, to whoever is on it (the person of an agent on it too) and to the node's operator; GET
 * /v1/boards and aimeat_board_list leave the field out for everybody else (security review, item 32.5;
 * Jouni, 2026-12-24). A read, so the operator's leaves no line in the trail.
 */
export async function boardListReader(
    storage: Storage, caller: { gaii: string | undefined; auth?: BoardSessionAuth | null },
): Promise<(board: Pick<BoardRecord, 'ownerGaii' | 'allowedGaiis'>) => string[] | undefined> {
    const { gaii, auth } = caller;
    if (!gaii) return () => undefined;
    const operator = auth?.sub ? await isOperatorCaller(storage, { ...auth, sub: auth.sub }) : false;
    return (board) => (operator || isSameOwner(gaii, board.ownerGaii) || board.allowedGaiis.some(g => isOrOwns(gaii, g))
        ? board.allowedGaiis : undefined);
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
