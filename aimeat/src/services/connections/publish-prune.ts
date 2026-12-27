/**
 * @file src/services/connections/publish-prune.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The nightly sweep that keeps the publish history of outbound connections to its
 *   retention window.
 *
 *   A publish attempt is written for every post, video and calendar event an AI sends through a
 *   connection. It is the idempotency guard, the quota ledger and the person's history, and a
 *   calendar event's row holds the event's title and time. Until 2026-12-11 nothing removed one, so
 *   the history only grew. A finished attempt (done, failed, rejected, unconfirmed or refused) last updated more than
 *   `connectPublishHistoryRetentionDays` ago (a year by default) is deleted with its metric samples.
 *   An attempt still held or queued stays until it finishes. The quota windows are hours or days,
 *   far inside the 30-day minimum, so the sweep never lowers a count a gate reads.
 * @structure runPublishHistoryPrune(config, storage)
 * @usage registered as the `publish-history-prune` core handler (services/core-jobs/core-jobs.ts)
 * @version-history
 *   2026-12-25 — An unconfirmed attempt is a finished one (security review portion 54), and so is a post
 *     the account's owner refused (security review, decisions of portions 53 and 54).
 *   v1.0.0 — 2026-12-11 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { PUBLISH_HISTORY_RETENTION } from '../../config/load-connections.js';
import { logger } from '../../utils/logger.js';

export async function runPublishHistoryPrune(config: AimeatConfig, storage: Storage): Promise<number> {
  const days = Math.max(PUBLISH_HISTORY_RETENTION.min, config.connectPublishHistoryRetentionDays);
  const before = new Date(Date.now() - days * 86_400_000).toISOString();
  const removed = await storage.deletePublishAttemptsBefore(before);
  if (removed > 0) logger.info(`[connections] pruned ${removed} publish attempt(s) older than ${days} days`);
  return removed;
}
