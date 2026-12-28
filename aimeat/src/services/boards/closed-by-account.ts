/**
 * @file src/services/boards/closed-by-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which boards of a cortex their account closed itself. A cortex's activation and a change of
 *   its visibility close its boards too (services/cortex/parts.ts), and the board's own level does not say
 *   who closed it. A board the account closed stays closed when the cortex goes public.
 *
 *   The mark is written where an account changes a board's level (visibility.ts setBoardVisibility), only
 *   for a board a cortex made, and removed when the account makes the board public. It is a service record
 *   of the board's account, so no memory route writes it. It names the board's created time: a board made
 *   again under the same id is a new board, and no mark of the earlier one holds it.
 *
 *   A board closed before 2026-12-28 has no mark and opens with its cortex, as it did then.
 * @structure noteBoardLevel(storage, nodeId, board, level) · boardClosedByAccount(storage, nodeId, board) ·
 *   forgetBoardClosed(storage, nodeId, board)
 * @usage if (await boardClosedByAccount(storage, config.nodeId, board)) keepClosed(board);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87, C-1).
 */
import type { BoardRecord, Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { serviceRecords } from '../service-records.js';

type Board = Pick<BoardRecord, 'id' | 'ownerGaii' | 'createdAt'>;

const marks = (storage: Storage, nodeId: string) => serviceRecords<{ boardCreatedAt: string }>(storage, 'board-closed.', {
  parse: v => (typeof (v as { boardCreatedAt?: unknown } | null)?.boardCreatedAt === 'string' ? v as { boardCreatedAt: string } : null),
  ownNamespaceWithoutServiceOne: nodeId,
});

/** The board's account as an identity: a cortex board may be kept under the bare account name. */
function accountOf(board: Pick<BoardRecord, 'ownerGaii'>, nodeId: string): string {
  const owner = ownerGhiiOf(board.ownerGaii);
  return owner.includes('@') ? owner : `${owner}@${nodeId}`;
}

/** The ids activation gives a cortex's boards (services/cortex/activation.ts). */
const ofCortex = (board: Pick<BoardRecord, 'id'>): boolean => board.id.startsWith('cortex-');

/** Its account gives the board `level`: anything but public marks it as closed by the account. */
export async function noteBoardLevel(storage: Storage, nodeId: string, board: Board, level: string): Promise<void> {
  if (!ofCortex(board)) return;
  if (level === 'public') await forgetBoardClosed(storage, nodeId, board);
  else await marks(storage, nodeId).put(accountOf(board, nodeId), board.id, { boardCreatedAt: board.createdAt });
}

/** Did its account close this board, and not open it since? */
export async function boardClosedByAccount(storage: Storage, nodeId: string, board: Board): Promise<boolean> {
  return ofCortex(board) && (await marks(storage, nodeId).get(accountOf(board, nodeId), board.id))?.boardCreatedAt === board.createdAt;
}

/** The board is public again, or is deleted. */
export async function forgetBoardClosed(storage: Storage, nodeId: string, board: Board): Promise<void> {
  if (ofCortex(board)) await marks(storage, nodeId).delete(accountOf(board, nodeId), board.id);
}
