/**
 * @file src/services/boards/visibility.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A board's visibility and federation flag, changed: the body of PATCH
 *   /v1/boards/:boardId/visibility, moved here so an approved publish request makes a board public
 *   through the same code the keeper's own change runs (plan doc-mvcn6c7e4e5q, V4).
 *
 *   setBoardVisibilityAs is what the route and the MCP tool aimeat_board_rules_set call: the board read
 *   and who may change it (keeper.ts managesBoard). setBoardVisibility is the change itself, which the
 *   applier runs for the account that approved. It checks the level, the organisation rule, the
 *   federation rule and the public-board ceiling, asks the publish gate when the change makes the
 *   board public, and writes.
 * @structure setBoardVisibilityAs(deps, caller, boardId, input) · setBoardVisibility(deps, caller, board, input) ·
 *   BoardVisibilityResult
 * @usage
 *   const out = await setBoardVisibility({ storage, config }, { gaii, roles }, board, { visibility, federate, publishGate });
 *   if (!out.ok) return res.status(out.status).json(error(nodeId, out.code, out.message));
 * @version-history
 *   2026-12-28 — A cortex's board that its account closes is marked so, and stays closed when the cortex
 *     goes public (closed-by-account.ts; security review portion 87, C-1).
 *   2026-12-25 — A board the caller has no relation to answers as a missing one (known-to.ts; consumer
 *     accounts phase 1, row 7).
 *   v1.2.0 — 2026-12-24 — setBoardVisibilityAs: the route's board read and keeper check, moved here for the
 *     MCP tool; any agent of the board's owner holding social:write passes it (security review, item
 *     32.6; Jouni, 2026-12-24).
 *   2026-12-22 — The level is written only when it was asked for, and the public ceiling is counted again
 *     after the write (security review portion 32, F-1236f8fbfc).
 *   2026-10-31 — The federation flag is written false for an organisation's board by the level that
 *     is written, the board's own when the publish gate kept it; it was decided by the asked level
 *     only, so a kept organisation level was stored federated (secaudit 2026-10-31 inv-13).
 *   v1.1.0 — 2026-10-18 — A level wider than the board's label allows is refused with 409
 *     LABEL_CAPS_AUDIENCE before the publish gate (plan doc-mvdipuyqraas, L3.5).
 *   v1.0.0 — 2026-10-18 — Moved out of routes/boards.ts unchanged, with the publish gate added (plan doc-mvcn6c7e4e5q, V4).
 */
import type { BoardRecord } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { managesBoard } from '../boards-read/keeper.js';
import { knowsBoard } from '../boards-read/known-to.js';
import { boardOrganismAudience } from '../boards-read/read-access.js';
import {
    boardVisibilityRefusal, publicBoardCeiling, fileBoardAsk,
    type BoardWriteCaller, type BoardWriteDeps, type BoardWriteRefusal,
} from './write.js';
import { noteBoardLevel } from './closed-by-account.js';
import { isRaiseToPublic } from '../publishing/publish-gate.js';
import { publishAskOf } from '../publish-requests/ask.js';
import type { DoorAsk, PublishGateInput } from '../publish-requests/door.js';
import { audienceCapOf, audienceOfVisibility, capByOf, capRefusalOf } from '../classification/audience-cap.js';
import { boardTarget } from '../classification/containers.js';

export type BoardVisibilityResult = ({ ok: true; board: BoardRecord } & DoorAsk) | BoardWriteRefusal;

const bad = (message: string): BoardWriteRefusal => ({ ok: false, status: 400, code: 'INVALID_INPUT', message });

/** Change the visibility of board `boardId` when this caller manages it, or say why not. */
export async function setBoardVisibilityAs(
    deps: BoardWriteDeps,
    caller: Pick<BoardWriteCaller, 'gaii' | 'roles' | 'auth'>,
    boardId: string,
    input: { visibility?: unknown; federate?: unknown; publishGate: PublishGateInput },
): Promise<BoardVisibilityResult> {
    const board = await deps.storage.getBoard(boardId);
    if (!board || !(await knowsBoard(deps, board, caller))) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Board not found: ${boardId}` };
    if (!managesBoard(board, caller)) return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'Only the board owner can change visibility' };
    return setBoardVisibility(deps, caller, board, input);
}

/** Change a board's visibility, its federation flag, or both. */
export async function setBoardVisibility(
    deps: BoardWriteDeps,
    caller: Pick<BoardWriteCaller, 'gaii' | 'roles' | 'auth'>,
    board: BoardRecord,
    input: { visibility?: unknown; federate?: unknown; publishGate?: PublishGateInput },
): Promise<BoardVisibilityResult> {
    const { storage } = deps;
    const { visibility: requested, federate } = input;
    if (requested !== undefined && !(['private', 'public', 'shared'].includes(requested as string) || boardOrganismAudience(String(requested)))) {
        return bad('visibility must be "private", "public", "shared" or "organism:<organism id>"');
    }
    if (requested === undefined && typeof federate !== 'boolean') return bad('visibility or federate must be provided');
    // An organisation level names an organism the caller is in, checked before anything is written
    // (boardVisibilityRefusal, the same check create makes).
    let visibility: string | undefined;
    if (requested !== undefined) {
        const level = await boardVisibilityRefusal(storage, requested, { auth: caller.auth ?? null });
        if (!level.ok) return level;
        visibility = level.visibility;
    }
    // An organisation's board is never federated: its readers are the organism's members here.
    if (boardOrganismAudience(visibility ?? board.visibility) && federate === true) {
        return bad('A board shared with an organisation stays on this server, so it cannot be federated.');
    }
    // The board's label caps its level (plan doc-mvdipuyqraas, L3.5), before the publish gate.
    if (input.publishGate && visibility !== undefined) {
        const capped = capRefusalOf(await audienceCapOf(deps, boardTarget(board), audienceOfVisibility(visibility), {
            from: audienceOfVisibility(board.visibility), by: capByOf(input.publishGate.caller), where: 'board visibility',
        }));
        if (capped) return capped;
    }
    // The publish gate (plan doc-mvcn6c7e4e5q, V4): asked by a caller the node asks the owner about,
    // the board keeps its level, the federation flag still applies, and the request is filed.
    const ask = input.publishGate && isRaiseToPublic(board.visibility, visibility)
        ? publishAskOf(deps, input.publishGate.caller, input.publishGate.app) : null;
    if (ask?.kind === 'refused') return { ok: false, status: ask.status, code: ask.code, message: ask.message };
    if (ask?.kind === 'ask') visibility = undefined;
    // Only when this flip is INTO public and the board is not already there: re-saving a board that
    // is public counts itself and would refuse an edit that changes nothing.
    if (visibility === 'public' && board.visibility !== 'public') {
        const ceiling = await publicBoardCeiling(deps, caller, 'public');
        if (ceiling) return ceiling;
    }
    // The level is written only when it was asked for and the gate let it through: a change of the
    // federation flag alone leaves the level the row has at the write, so it never opens again a board
    // that was closed a moment earlier (F-1236f8fbfc). An organisation's board is written never
    // federated, whichever level it is (secaudit 2026-10-31 inv-13).
    const toOrganism = boardOrganismAudience(visibility ?? board.visibility) !== null;
    // Before the level, so a cortex that goes public at this moment leaves the board closed.
    if (visibility !== undefined && visibility !== 'public') await noteBoardLevel(storage, deps.config.nodeId, board, visibility);
    const updated = await storage.updateBoardVisibility(board.id, visibility,
        toOrganism ? false : (typeof federate === 'boolean' ? federate : undefined));
    if (!updated) return { ok: false, status: 500, code: 'INTERNAL', message: 'Failed to update board visibility' };
    // Counted again with this board in it: two changes at the same moment both passed the count above.
    if (visibility === 'public' && board.visibility !== 'public') {
        const over = await publicBoardCeiling(deps, caller, 'public', 0);
        if (over) {
            // Only while it is still public: the keeper may have changed it again since.
            await storage.updateBoardVisibility(board.id, board.visibility, board.federate ?? false, 'public');
            return over;
        }
    }
    if (visibility === 'public') await noteBoardLevel(storage, deps.config.nodeId, board, visibility);
    emitChange('boards');
    if (ask?.kind === 'ask' && input.publishGate) return { ok: true, board: updated, ...(await fileBoardAsk(deps, input.publishGate, ask, updated)) };
    return { ok: true, board: updated };
}
