/**
 * @file src/services/boards/board-rules.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Setting a board's own rules as a caller: the board read, the keeper rule (keeper.ts
 *   keepsBoard: the identity that created the board or the person whose agent did; or an operator, whose
 *   act is on the operator trail) and the write (setBoardRules, services/boards/write.ts). PATCH
 *   /v1/boards/:boardId/rules and aimeat_board_rules_set both call it, so the keeper rule is written
 *   once (structure programme 2026-11, unit 2b).
 *
 *   Another agent of the same owner is refused. Whether a same-owner principal should pass is open;
 *   until it is decided, both surfaces give the same answer because they ask this function.
 * @structure setBoardRulesAs(deps, who, boardId, rules) → { ok, board } | refusal
 * @usage const out = await setBoardRulesAs({ storage, config }, { gaii, auth: req.auth }, boardId, rules);
 * @version-history
 *   2026-12-22 — The person sets the rules of a board their agent keeps (security review portion 32, C2).
 *   v1.0.0 — 2026-11-13 — Moved from routes/boards.ts and mcp/boards.ts, which each held a copy of the
 *     keeper rule (structure programme 2026-11, unit 2b).
 */
import { keepsBoard, operatorActsOnBoard, type BoardSessionAuth } from './keeper.js';
import { setBoardRules, type BoardRulesResult, type BoardWriteDeps } from './write.js';

/** Replace the board's rules when this caller keeps the board, or say why not. */
export async function setBoardRulesAs(
    deps: BoardWriteDeps,
    who: { gaii: string; auth: BoardSessionAuth | null | undefined },
    boardId: string,
    rules: unknown,
): Promise<BoardRulesResult> {
    const board = await deps.storage.getBoard(boardId);
    if (!board) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${boardId}` };
    if (!keepsBoard(board, who.gaii) && !(await operatorActsOnBoard(deps, who.auth, board, 'rules'))) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the keeper of this board sets its rules. Ask them, or open a board of your own.' };
    }
    // The shape check, the write and the change event are services/boards/write.ts.
    return setBoardRules(deps, board, rules);
}
