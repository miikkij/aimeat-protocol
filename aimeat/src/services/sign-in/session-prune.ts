/**
 * @file src/services/sign-in/session-prune.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The nightly removal of sessions that ended long ago.
 *
 *   Every sign-in and every token writes one session row: who signed in, when, and the browser's own
 *   description of itself. Until 2027-01-02 only the erasure of the account removed one, so a node
 *   kept each person's sign-in history without an end. A row is deleted 30 days after the session
 *   could last be used.
 *
 *   WHY NOT AT ONCE. isSessionRevoked() answers false for a session that has no row, so the row of a
 *   revoked session is what refuses its token. The storage method compares the time the session ends
 *   and never the revocation, so a revoked session whose token is still within its life stays. The
 *   30 days also keep a recent session readable for the person who asks when they last signed in.
 *
 *   NO SETTING. The sign-in history an operator keeps for a longer time is the account events
 *   (services/account/events.ts), which have a window of their own.
 * @structure SESSION_KEEP_DAYS · runSessionPrune(storage, now?)
 * @usage registered as the `session-prune` core handler (services/core-jobs/core-jobs.ts)
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';

/** How long a session's row stays after the session ended. */
export const SESSION_KEEP_DAYS = 30;

export async function runSessionPrune(storage: Pick<Storage, 'deleteSessionsEndedBefore'>, now = Date.now()): Promise<number> {
    const removed = await storage.deleteSessionsEndedBefore(new Date(now - SESSION_KEEP_DAYS * 86_400_000).toISOString());
    if (removed > 0) logger.info(`[sessions] removed ${removed} session(s) that ended more than ${SESSION_KEEP_DAYS} days ago`);
    return removed;
}
