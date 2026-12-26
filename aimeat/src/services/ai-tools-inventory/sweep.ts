/**
 * @file src/services/ai-tools-inventory/sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily upkeep of the inventory of AI tools (record.ts), run with the cleanup of
 *   unused MCP client registrations (core-jobs.ts, 'mcp-client-cleanup'). Two steps in one write:
 *
 *   1. What the node's agents state about themselves now is written into the collection (view.ts
 *      foldAgents), so a program's first and last sighting stay when its agents are removed.
 *   2. A row not seen for REMOVE_DAYS is removed. A row not seen for STALE_DAYS is not changed
 *      here: every read shows it stale from its last sighting (view.ts rowView).
 *
 *   The operator's list of approved programs is a setting, not a row: removing a row takes no
 *   program off that list.
 * @structure runAiToolsInventorySweep(deps, now?)
 * @usage await runAiToolsInventorySweep({ storage, config });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { DAY_MS, REMOVE_DAYS, updateInventory, UNCHANGED } from './internal/record.js';
import { readAgentPrograms, foldAgents } from './view.js';

/** Fold the agents' stated programs in and remove the rows past their year. Answers what it did. */
export async function runAiToolsInventorySweep(
    deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> }, now: Date = new Date(),
): Promise<{ rows: number; removed: number; changed: boolean }> {
    const agents = await readAgentPrograms(deps.storage);
    const before = new Date(now.getTime() - REMOVE_DAYS * DAY_MS).toISOString();
    let removed = 0;
    let changed = false;
    const stored = await updateInventory(deps, (inv) => {
        const folded = foldAgents(inv.programs, agents);
        const kept = folded.filter(r => r.last_seen >= before);
        removed = folded.length - kept.length;
        changed = JSON.stringify(kept) !== JSON.stringify(inv.programs);
        return changed ? { ...inv, programs: kept } : UNCHANGED;
    });
    if (removed > 0) logger.info(`[ai-tools-inventory] removed ${removed} program row(s) not seen for ${REMOVE_DAYS} days`);
    return { rows: stored.programs.length, removed, changed };
}
