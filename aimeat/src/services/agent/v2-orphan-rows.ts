/**
 * @file src/services/agent/v2-orphan-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The boot step that clears the Agent v2 rows agents and ecosystem apps deleted before
 *   2026-12-13 left behind.
 *
 *   Until then deleteAgent and an ecosystem app's removal cleared none of the three v2 tables (tasks,
 *   turns, push targets), because those are fenced by account and the identity cascade never reached
 *   them. The rows stayed, and a principal created later under the same name inherited them: the old
 *   push targets (its tasks were posted to the old URL with the old token) and the old open tasks.
 *   The delete paths now clear them (storage clearAgentV2RowsOf); this clears what older deletes left.
 *
 *   POSITIVE EVIDENCE ONLY. A row is cleared when the identity it names is an agent or ecosystem app
 *   of this node and no record of that principal exists. A principal created again under the old
 *   name has a record, and nothing in a row says whether it belonged to the old principal or the new
 *   one, so those rows stay as they are. A person's own identity (no '#') is never touched: an
 *   account's erasure clears its v2 rows by account.
 *
 *   The rule is the delete's own (providers/sqlite/repos/agent-v2-erasure.ts): the push targets and
 *   the tasks assigned to the principal and the turns sent to it go; an open task it asked for is
 *   cancelled and stays; a turn it sent stays.
 *
 *   Once per node (services/once-only-step.ts): a run that throws releases its claim, and the next
 *   start runs it again.
 * @structure V2_ORPHAN_ROWS_KEY · clearRemovedPrincipalsV2Once()
 * @usage await clearRemovedPrincipalsV2Once(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   2026-12-13 — Initial (wish-agentin-poisto-poistaa-sen-v2-teht-v-t-viestit-ja-push-osoit).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { isGEAI, localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';

export const V2_ORPHAN_ROWS_KEY = 'migrations.2026-12-13.v2-rows-of-removed-principals';

const PAGE = 500;

/** Does the agent or ecosystem app `identity` of this node still exist? Undefined for any other identity. */
async function principalExists(storage: Storage, identity: string): Promise<boolean | undefined> {
  if (!identity.includes('#') || !localAccountOf(identity)) return undefined;
  return isGEAI(identity) ? !!(await storage.getEcosystemApp(identity)) : !!(await storage.getAgent(identity));
}

/**
 * Clear the v2 rows of every agent and ecosystem app of this node that no longer exists. Null when
 * the step already ran or another process holds it.
 */
export async function clearRemovedPrincipalsV2Once(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ cleared: string[] } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, V2_ORPHAN_ROWS_KEY);
  if (!claim) return null;
  try {
    const gone: string[] = [];
    let after = '';
    for (;;) {
      const page = await storage.listAgentV2Principals({ after, limit: PAGE });
      for (const identity of page) {
        if ((await principalExists(storage, identity)) === false) gone.push(identity);
      }
      if (page.length < PAGE) break;
      after = page[page.length - 1];
    }
    const at = new Date().toISOString();
    const cleared: string[] = [];
    for (const identity of gone) {
      // Asked again just before the clear: another process of this node may have created a principal
      // under the old name while the scan ran, and its new rows are not this step's to clear.
      if ((await principalExists(storage, identity)) !== false) continue;
      await storage.clearAgentV2RowsOf(identity, at);
      cleared.push(identity);
      logger.info('Cleared the Agent v2 rows of a principal that no longer exists', { identity });
    }
    await claim.finish({ state: 'done', at, cleared: cleared.length });
    return { cleared };
  } catch (err) {
    await claim.release();
    throw err;
  }
}
