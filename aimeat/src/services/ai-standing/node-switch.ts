/**
 * @file src/services/ai-standing/node-switch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's side of "Allow always": when the node stops letting a word stand
 *   (scopes.standing_enabled, standing_money, standing_delete, or the ceiling scopes.max_agent_scopes),
 *   the word leaves every agent that got it from an owner's setting, and when the node lets it stand
 *   again, those agents get it back. The words are on the agents' own lists, so without this the switch
 *   changed only what an owner could tick next (security review portion 38, F-d6e7f90c41).
 *
 *   WHEN. After a change of one of the settings, in the request that changed it, as the store place's
 *   default and the operator services do (services/config/apply.ts), and once at start, which covers a
 *   setting changed in the environment or a file and an agent an earlier sync could not write. A word
 *   the owner gave an agent on its own page is not touched (settings.ts planFor).
 * @structure STANDING_PATHS · syncStandingAccounts(deps) · standingAfterSettings(deps, paths)
 * @usage await standingAfterSettings({ storage, config }, appliedPaths);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38, F-d6e7f90c41).
 */
import { emitChange } from '../event-bus.js';
import { ownerOfServiceNamespace } from '../service-records.js';
import { logger } from '../../utils/logger.js';
import { STANDING_KEY, parseStanding, syncStandingAgents, type Deps, type SyncResult } from './settings.js';

/** The settings that decide which words the node lets stand (words.ts standingRefusal). */
export const STANDING_PATHS: readonly string[] = [
  'scopes.standing_enabled', 'scopes.standing_money', 'scopes.standing_delete', 'scopes.max_agent_scopes',
];

/**
 * Bring the agents of every account with an "Allow always" setting in line with what the node lets
 * stand now. An account that fails is logged and does not stop the others; the next start goes on.
 */
export async function syncStandingAccounts(deps: Deps): Promise<SyncResult> {
  const total: SyncResult = { changed: [], failed: [] };
  const { items } = await deps.storage.listAllMemory({ prefix: STANDING_KEY, archived: 'include' });
  for (const row of items) {
    const ownerGhii = ownerOfServiceNamespace(row.ownerGaii);
    const rec = parseStanding(row.value);
    if (!ownerGhii || row.key !== STANDING_KEY || ![rec.given, rec.had, rec.paused].some(m => Object.keys(m).length)) continue;
    try {
      const { changed, failed } = await syncStandingAgents(deps, ownerGhii, 'node');
      total.changed.push(...changed);
      total.failed.push(...failed);
      if (changed.length) emitChange('agents', ownerGhii);
    } catch (err) {
      logger.error('[ai-standing] an account\'s agents were not brought in line with the node\'s settings; the next start tries again', { owner: ownerGhii, error: String(err) });
    }
  }
  if (total.changed.length || total.failed.length) {
    logger.info(`[ai-standing] the node's settings reached the agents: ${total.changed.length} changed, ${total.failed.length} could not be written`);
  }
  return total;
}

/** The settings hook: runs the sync when one of STANDING_PATHS changed. Never throws. */
export async function standingAfterSettings(deps: Deps, paths: readonly string[]): Promise<void> {
  if (!paths.some(p => STANDING_PATHS.includes(p))) return;
  await syncStandingAccounts(deps).catch((err: unknown) =>
    logger.error('[ai-standing] the agents were not brought in line with the node\'s settings; the next start tries again', { error: String(err) }));
}
