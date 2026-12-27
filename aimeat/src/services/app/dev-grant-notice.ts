/**
 * @file src/services/app/dev-grant-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notice a person gets when somebody gives them the right to build an app, or any app of
 *   theirs. It is sent when the right is new to them or its level changes; the same right given again
 *   changes nothing for them and sends nothing. Not sent to a person who blocked the one who gives the
 *   right, and at most DEV_GRANT_NOTICE_LIMIT from one account to one person, so that giving a right and
 *   taking it back in turns does not ring each time. The right itself stands in every case.
 * @structure DEV_GRANT_NOTICE_LIMIT · tellBuilder
 * @usage await tellBuilder(storage, { from, to, before, level }, { type: 'app_dev_grant', title, body, link, i18n });
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial, for both ways the right is given (dev-grant-ops.ts and
 *     routes/app-members.ts; security review portion 80).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { accountLimiter } from '../account/limits.js';
import { blockedSenderAccount } from '../contact-record/same-account.js';
import { notify, type NotifyInput } from '../notify.js';

/** Notices one account may cause one person by giving them build rights: as many as the grant notices (membership-notify.ts). */
export const DEV_GRANT_NOTICE_LIMIT = { windowMs: 10 * 60_000, max: 20 };

const noticeLimiter = accountLimiter('limit:dev-grant-notice', DEV_GRANT_NOTICE_LIMIT, (max, s) =>
  `This account has caused ${max} notices to this person in the last 10 minutes; the next goes in ${s} seconds.`, key => key);

/**
 * Tell `to` about the right `from` gave them. `before` is the level they held until now, null for none.
 * Never throws: the right stands whatever happens to the notice.
 */
export async function tellBuilder(
  storage: Storage, given: { from: string; to: string; before: number | null; level: number }, notice: NotifyInput,
): Promise<void> {
  if (given.before === given.level) return;
  try {
    if (await blockedSenderAccount(storage, given.to, given.from)) return;
    const turn = await noticeLimiter(`${given.from} ${given.to}`);
    if (!turn.ok) {
      logger.warn('dev-grant-notice: the notice was left out at the limit, the right itself stands', { from: given.from, to: given.to });
      return;
    }
    await notify(storage, given.to, { ...notice, wordsBy: given.from });
  } catch (err) {
    logger.warn('dev-grant-notice: the notice failed, the right itself stands', { error: String(err) });
  }
}
