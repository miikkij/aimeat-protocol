/**
 * @file src/services/boards-read/author-keeps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who goes on reading a public board while its keeper's account is closed, on a node that
 *   keeps a closed account's content from the public (services/moderation/withheld.ts): an account with a
 *   post or a reply on it, the person and what acts for them alike (Jouni, 2026-12-28). Everybody else
 *   gets the answer of a missing board.
 *
 *   READING ONLY. The closed account's own posts are left out as on every open board (moderation.ts), the
 *   list shows the board without the name, the words and the keeper the closed account gave it, and
 *   nobody posts there. No permission is asked of an app or agent, because none was asked before the
 *   account closed.
 * @structure boardsKeptFor(storage, boards, gaii) → ids · boardOfClosedAccount(board) → BoardRecord
 * @usage if ((await boardsKeptFor(storage, [board], reader)).has(board.id)) …
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, B-3).
 */
import type { Storage, BoardRecord } from '../../storage/interface.js';
import { ownerWithheld } from '../../storage/withheld.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

/** The ids among `boards` that are a closed account's public boards and that this caller's account wrote on. */
export async function boardsKeptFor(
    storage: Pick<Storage, 'boardsWithPostsOf'>,
    boards: readonly Pick<BoardRecord, 'id' | 'visibility' | 'ownerGaii'>[],
    gaii: string | undefined,
): Promise<Set<string>> {
    if (!gaii) return new Set();
    const closed = boards.filter(b => (b.visibility === 'public' || b.visibility === 'system') && ownerWithheld(b.ownerGaii));
    if (!closed.length) return new Set();
    return new Set(await storage.boardsWithPostsOf(ownerGhiiOf(gaii), closed.map(b => b.id)));
}

/**
 * The board as a list shows it to those accounts: its id in place of the name, as a subscription to a
 * board the caller may not read is shown (services/boards/subscriptions.ts), and nobody posts there.
 */
export function boardOfClosedAccount(board: BoardRecord): BoardRecord {
    return { id: board.id, name: board.id, visibility: board.visibility, ownerGaii: '', allowedGaiis: [], createdAt: board.createdAt, rules: { posting: 'owner' } };
}
