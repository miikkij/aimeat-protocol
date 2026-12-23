/**
 * @file src/services/usage/archive-job.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Moves raw usage rows past the hot window into the archive tables, and prunes the
 *   hour-grain rollups the live dashboards no longer need.
 *   Design: docs/internal/telemetria/02-design.md
 *
 *   WHY MOVE RATHER THAN DELETE. A usage row can become a billing question or a legal one, and the
 *   operator carries liability for both, so nothing here deletes a call record. The hot tables stay
 *   small enough to query fast; the archive keeps everything. Pruning the archive is a deliberate
 *   operator action with an explicit before-date, never a scheduled job — a cron that quietly
 *   destroys evidence is a cron nobody remembers approving.
 *
 *   WHY IT LOOPS. One sweep is bounded so a single transaction stays short. The loop is bounded too:
 *   after a long outage the backlog is worked off across runs rather than in one pass that holds
 *   locks for minutes.
 * @structure
 *   - runUsageArchiveJob(storage) -- one bounded sweep loop; returns totals
 * @usage
 *   scheduler.registerCoreHandler('usage-archive', () => runUsageArchiveJob(storage));
 * @version-history
 *   v1.3.0 — 2026-12-23 — A row is moved after the rollup has counted it, never before (security review
 *     portion 49).
 *   v1.2.0 — 2026-10-25 — The windows and the batch come from the config on each run (usage-settings.ts),
 *     so the admin Config tab shows and changes them; they were read from process.env at import.
 *   v1.1.0 — 2026-09-08 — AIMEAT_USAGE_HOT_DAYS=0 means zero, not ninety: the windows no longer fall
 *     through `|| default` on a falsy zero.
 *   v1.0.0 — 2026-08-14 — Initial: the 90-day hot window becomes enforceable.
 */
import type { Storage, UsageArchiveResult } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { usageSettings } from './usage-settings.js';

/** Sweeps per run. Bounded so one run cannot occupy the database for an unbounded time. */
const MAX_SWEEPS = 50;

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

export async function runUsageArchiveJob(storage: Storage): Promise<UsageArchiveResult> {
  // The windows come from the config each run (usage.hot_days, usage.hour_rollup_days,
  // usage.archive_batch). Zero is a value: "keep nothing hot".
  const { usageHotDays, usageHourRollupDays, usageArchiveBatch: BATCH } = usageSettings();
  const before = daysAgo(usageHotDays);
  const pruneHourBefore = daysAgo(usageHourRollupDays).slice(0, 13);
  const total: UsageArchiveResult = { usageCalls: 0, usageEvents: 0, hourRollupsPruned: 0 };

  for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
    // Only what the rollup has counted: the fold and a rebuild read the hot tables alone, so an old
    // row that waits for a stopped fold stays here until it is counted.
    const moved = await storage.archiveUsageRows({ before, pruneHourBefore, batch: BATCH, countedOnly: true });
    total.usageCalls += moved.usageCalls;
    total.usageEvents += moved.usageEvents;
    total.hourRollupsPruned += moved.hourRollupsPruned;
    // Nothing left to move. The hour prune is a single statement that runs on every sweep and is
    // idempotent, so it is not part of the stop condition.
    if (moved.usageCalls === 0 && moved.usageEvents === 0) break;
  }

  if (total.usageCalls > 0 || total.usageEvents > 0 || total.hourRollupsPruned > 0) {
    logger.info('usage-archive: swept', {
      hotDays: usageHotDays,
      calls: total.usageCalls,
      events: total.usageEvents,
      hourRollupsPruned: total.hourRollupsPruned,
    });
  }
  return total;
}
