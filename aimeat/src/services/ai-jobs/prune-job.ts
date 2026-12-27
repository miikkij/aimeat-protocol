/**
 * @file src/services/ai-jobs/prune-job.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The nightly sweep that keeps the folded AI-job logs to their retention window.
 *
 *   The fold is what stops a key per run filling the 1000-key ceiling; this is what stops the DAY
 *   records doing the same thing more slowly. Thirty days of them is thirty keys, which is a shape
 *   that can run for years.
 *
 *   It walks the owners and, for each, every identity that may keep jobs in a namespace of its own: the
 *   owner's agents and ecosystem apps. A job started over REST by one of those is stored under that
 *   identity. Cheap: one prefix listing per identity, once a night, and it deletes only whole day
 *   records that are already outside the window.
 * @structure runAiJobLogPrune(config, storage)
 * @usage registered as the `ai-job-log-prune` core handler (services/core-jobs/core-jobs.ts)
 * @version-history
 *   v1.1.0 — 2026-12-22 — The day logs of the owner's agents and ecosystem apps are pruned too; only the
 *     owner's own were (security review portion 33, F-f8bf8ad559).
 *   v1.0.0 — 2026-08-31 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { resolveOwnerIdentities } from '../owner-scope/owner-identity.js';
import { pruneLogs } from './internal/store.js';

export async function runAiJobLogPrune(config: AimeatConfig, storage: Storage): Promise<void> {
    const owners = await storage.listOwners();
    let removed = 0;
    for (const owner of owners) {
        try {
            for (const identity of await resolveOwnerIdentities(storage, config.nodeId, owner.name)) {
                removed += await pruneLogs(storage, identity, config.aiJobLogRetentionDays);
            }
        } catch (err) {
            // One owner's failure must not stop the sweep for everyone else, and it is logged rather
            // than swallowed: an operator seeing this knows a namespace is accumulating.
            logger.warn('[ai-jobs] log prune failed for one owner', { owner: owner.name, error: String(err) });
        }
    }
    if (removed > 0) {
        logger.info(`[ai-jobs] pruned ${removed} day log(s) older than ${config.aiJobLogRetentionDays} days`);
    }
}
