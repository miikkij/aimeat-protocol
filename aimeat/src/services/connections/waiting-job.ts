/**
 * @file src/services/connections/waiting-job.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The round that moves the posts nobody is asking about: what stayed in flight for an
 *   hour becomes `unconfirmed` (abandoned-attempts.ts), what waited for a provider's daily allowance is
 *   sent when there is room again, and a post that can never be sent is closed (waiting-send.ts).
 * @structure runPublishWaitingJob(config, storage)
 * @usage registered as the `publish-waiting` core handler (services/core-jobs/core-jobs.ts)
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { settleAbandonedAttempts } from './internal/abandoned-attempts.js';
import { sendDuePosts } from './waiting-send.js';

export async function runPublishWaitingJob(config: AimeatConfig, storage: Storage): Promise<void> {
  const settled = await settleAbandonedAttempts(storage);
  if (settled > 0) logger.info(`[connections] ${settled} publish attempt(s) nobody finished are unconfirmed`);
  const { sent, ended, toOwner } = await sendDuePosts({ config, storage });
  if (sent + ended + toOwner > 0) {
    logger.info(`[connections] waiting posts: ${sent} sent, ${ended} closed because they can never be sent, ${toOwner} put to the channel owner`);
  }
}
