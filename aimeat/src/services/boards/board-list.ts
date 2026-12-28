/**
 * @file src/services/boards/board-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The boards a caller may see: the boards the store has for them, filtered by who may see
 *   each one (boardVisibleToCaller, services/boards/write.ts; an organism board by membership).
 *   GET /v1/boards, aimeat_board_list and the aimeat://boards resource list call it, so the surfaces ask
 *   the same rule around the same read (structure programme 2026-11, unit 2b).
 *
 *   WHO. `gaii` is undefined for an unauthenticated caller or the shared anonymous principal (each
 *   surface works that out itself); such a caller sees public and system boards only. `auth` is the
 *   caller's session, which an organism board is decided on. An app or agent the person did not allow to
 *   read boards sees the open ones (read-scope.ts). A closed account's public board is listed, without
 *   that account's words, for an account that wrote on it (boards-read/author-keeps.ts).
 * @structure boardsVisibleTo(deps, who) → BoardRecord[]
 * @usage const boards = await boardsVisibleTo({ storage, config }, { gaii, auth: req.auth });
 * @version-history
 *   2026-12-28 — An account that wrote on a closed account's public board finds it here (security review
 *     portion 85, B-3).
 *   v1.1.0 — 2026-12-22 — The store selects the boards that can concern the caller, one organism is asked
 *     once for a listing, and a closed board asks social:read of an app or agent (security review
 *     portion 32: F-80bfd9c132, F-6e6b042596).
 *   v1.0.0 — 2026-11-13 — The rule GET /v1/boards wrote inline and the MCP board list asked through
 *     boardVisibleToCaller, in one place (structure programme 2026-11, unit 2b).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, BoardRecord } from '../../storage/interface.js';
import { boardOfClosedAccount, boardsKeptFor } from '../boards-read/author-keeps.js';
import { boardOrganismAudience } from '../boards-read/read-access.js';
import { closedBoardScopeRefusal, isOpenBoard } from '../boards-read/read-scope.js';
import type { BoardSessionAuth } from '../boards-read/keeper.js';
import { boardVisibleToCaller } from './write.js';

interface ListCaller { gaii: string | undefined; auth: BoardSessionAuth | null | undefined }

/** Every board this caller may see, in the store's order. */
export async function boardsVisibleTo(
    deps: { storage: Storage; config: AimeatConfig },
    who: ListCaller,
): Promise<BoardRecord[]> {
    const { storage } = deps;
    const gaii = who.gaii && !(await closedBoardScopeRefusal(deps, who.auth)) ? who.gaii : undefined;
    const boards = await storage.listBoards({ visibleTo: gaii ? { gaii } : {} });
    const kept = await boardsKeptFor(storage, boards, who.gaii);
    /** The boards that `may` admits, and the ones the caller's own posts keep open to it. */
    const answer = (may: (b: BoardRecord, i: number) => boolean): BoardRecord[] =>
        boards.flatMap((b, i) => may(b, i) ? [b] : kept.has(b.id) ? [boardOfClosedAccount(b)] : []);
    if (!gaii) return answer(isOpenBoard);
    // Several boards of one organism ask one membership question.
    const memberships = new Map<string, Promise<boolean>>();
    const seen = await Promise.all(boards.map(b => {
        const ask = () => boardVisibleToCaller(storage, b, { gaii, auth: who.auth });
        if (!boardOrganismAudience(b.visibility) || b.ownerGaii === gaii) return ask();
        const known = memberships.get(b.visibility) ?? ask();
        memberships.set(b.visibility, known);
        return known;
    }));
    return answer((_, i) => seen[i]);
}
