/**
 * @file src/services/boards-read/known-to.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that a board exists. To everybody else the id of a private, shared or
 *   organisation board answers exactly as an id that names nothing: the same status, code and message
 *   (Jouni, 2026-12-25). Every board service asks this right after it reads the board, before the
 *   permission and the shape of the input, so neither tells the two apart.
 *
 *   KNOWN means any relation, never a right: the board is public or a system board, or the caller is of
 *   the keeper's own account, stands on the reader list (or an agent of theirs does), has a membership
 *   in the organisation the board is for, holds the keeper's consent, or is of the node operator's account. A
 *   known caller meets the board's own refusals as before: the keeper's agent without a permission
 *   still reads which one it needs, and a reader whose board was narrowed still reads that.
 *
 *   An account that wrote on the public board of a closed account goes on reading it: author-keeps.ts
 *   answers that before this question, and only for a read (posts-page.ts).
 *
 *   THE DENIAL ROW. A refused read of a board writes the consent-denial row its keeper can ask about
 *   (read-access.ts boardReadRefusal). A stranger no longer reaches that refusal, so a caller that is
 *   about to read or post passes `denied: true` and the row is written here. It goes to a buffer, so
 *   it adds no time to the answer.
 * @structure knowsBoard(deps, board, who, opts) → a type guard's boolean
 * @usage
 *   const board = await storage.getBoard(id);
 *   if (!board || !(await knowsBoard(deps, board, who))) return notFound();
 * @version-history
 *   2026-12-28 — The header names the read author-keeps.ts admits before this one (security review
 *     portion 85, B-3).
 *   2026-12-27 — A public board of a closed account the node withholds needs a relation too (consumer
 *     accounts phase 5).
 *   2026-12-25 — Initial (consumer accounts phase 1, row 7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, BoardRecord } from '../../storage/interface.js';
import { isSameOwner, localAccountName, personOwnsPrincipal } from '../../utils/gaii.js';
import { checkConsentForRead } from '../consent/consent.js';
import { auditDataAccess } from '../consent-audit/audit.js';
import { actsForOperatorAccount } from '../operator/override.js';
import type { BoardSessionAuth } from './keeper.js';
import { boardOrganismAudience } from './read-access.js';
import { isOpenBoard } from './read-scope.js';
import { ownerWithheld } from '../../storage/withheld.js';

/** May this caller know that the board exists? */
export async function knowsBoard(
    deps: { storage: Storage; config: AimeatConfig },
    board: Pick<BoardRecord, 'id' | 'visibility' | 'ownerGaii' | 'allowedGaiis'>,
    who: { gaii: string | undefined; auth?: BoardSessionAuth | null | undefined },
    opts: { denied?: boolean } = {},
): Promise<boolean> {
    const { storage, config } = deps;
    const { gaii, auth } = who;
    if (isOpenBoard(board)) return true;
    if (!gaii) return false;
    if (isSameOwner(board.ownerGaii, gaii)) return true;
    if (board.allowedGaiis.some(g => g === gaii || personOwnsPrincipal(gaii, g))) return true;

    const audience = boardOrganismAudience(board.visibility);
    if (audience?.organismId && await storage.getMembership(audience.organismId, localAccountName(gaii))) return true;
    if (auth?.sub && await actsForOperatorAccount(storage, { ...auth, sub: auth.sub })) return true;
    // No consent reaches an organisation board (read-access.ts), and none is asked when consent is off.
    if (audience || !config.consentEnabled) return false;

    // A closed keeper's public board is asked about as a private one: a consent by name still opens it.
    const level = ownerWithheld(board.ownerGaii) ? 'private' : board.visibility;
    const consent = await checkConsentForRead(storage, `board:${board.id}`, board.ownerGaii, gaii, level);
    if (consent.allowed) return true;
    if (opts.denied) {
        await auditDataAccess(storage, consent.consentId ?? null, board.ownerGaii, gaii, `board:${board.id}`, 'read', false);
    }
    return false;
}
