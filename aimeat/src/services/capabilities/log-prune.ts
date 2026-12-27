/**
 * @file src/services/capabilities/log-prune.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The nightly sweep that keeps the capability call log to its retention window.
 *
 *   Every call through the capability registry writes one line: who called, with which input, and
 *   what went wrong. Nothing removed one until 2026-12-22, so the log only grew and kept each
 *   caller's input without an end. A line older than `capabilityLogRetentionDays` (a year by
 *   default) is deleted, whoever it belongs to. 0 keeps every line. The capability's own counters
 *   (calls, errors, average time) are on its record and stay as they are.
 * @structure runCapabilityLogPrune(config, storage)
 * @usage registered as the `capability-log-prune` core handler (services/core-jobs/core-jobs.ts)
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33, F-c9e676a2bc).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';

export async function runCapabilityLogPrune(config: AimeatConfig, storage: Storage): Promise<number> {
  const days = config.capabilityLogRetentionDays;
  if (!days || days <= 0) return 0;
  const removed = await storage.deleteCapabilityLogsBefore(new Date(Date.now() - days * 86_400_000).toISOString());
  if (removed > 0) logger.info(`[capabilities] pruned ${removed} call log line(s) older than ${days} days`);
  return removed;
}
