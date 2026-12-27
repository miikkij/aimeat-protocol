/**
 * @file src/services/boards/board-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Setting a board's own rules as a caller: the board read, the keeper rule (keeper.ts
 *   managesBoard: the identity that created the board, the person whose agent did, or another agent of
 *   that person holding social:write; or an operator, whose act is on the operator trail) and the write
 *   (setBoardRules, services/boards/write.ts). PATCH /v1/boards/:boardId/rules and
 *   aimeat_board_rules_set both call it, so the keeper rule is written once (structure programme
 *   2026-11, unit 2b).
 * @structure setBoardRulesAs(deps, who, boardId, rules) → { ok, board } | refusal
 * @usage const out = await setBoardRulesAs({ storage, config }, { gaii, auth: req.auth }, boardId, rules);
 * @version-history
 *   2026-12-25 — A board the caller has no relation to answers as a missing one (known-to.ts; consumer
 *     accounts phase 1, row 7).
 *   2026-12-24 — Another agent of the same person holding social:write sets the rules (security review,
 *     item 32.6; Jouni, 2026-12-24).
 *   2026-12-22 — The person sets the rules of a board their agent keeps (security review portion 32, C2).
 *   v1.0.0 — 2026-11-13 — Moved from routes/boards.ts and mcp/boards.ts, which each held a copy of the
 *     keeper rule (structure programme 2026-11, unit 2b).
 */
import { managesBoard, operatorActsOnBoard, type BoardSessionAuth } from '../boards-read/keeper.js';
import { knowsBoard } from '../boards-read/known-to.js';
import { setBoardRules, type BoardRulesResult, type BoardWriteDeps } from './write.js';

/** Replace the board's rules when this caller manages the board, or say why not. */
export async function setBoardRulesAs(
    deps: BoardWriteDeps,
    who: { gaii: string; auth: BoardSessionAuth | null | undefined },
    boardId: string,
    rules: unknown,
): Promise<BoardRulesResult> {
    const board = await deps.storage.getBoard(boardId);
    if (!board || !(await knowsBoard(deps, board, who))) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${boardId}` };
    if (!managesBoard(board, who) && !(await operatorActsOnBoard(deps, who.auth, board, 'rules'))) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the keeper of this board sets its rules. Ask them, or open a board of your own.' };
    }
    // The shape check, the write and the change event are services/boards/write.ts.
    return setBoardRules(deps, board, rules);
}
