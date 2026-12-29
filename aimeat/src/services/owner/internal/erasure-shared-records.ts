/**
 * @file src/services/owner/internal/erasure-shared-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account erasure's step for records that belong to other people, to an app or to the
 *   node and name the erased person or an agent of theirs. No deletion by owner reaches them, and a
 *   deleted account name is released for reuse:
 *     - the roles in services an app calls: the claim already refused them for a newer account; the
 *       record kept the name
 *     - the node's workflow lists: refused triggers, installed workspace workflows, drafts and who an open
 *       run asks (services/workflow/erased-holder.ts); the other lists go with the runs (index-erasure.ts)
 *     - the lock record of an app move: the name only
 *     - the node's records of which apps wait for an answer about a library's new holder
 *       (services/cortex/holder-change.ts): the name goes, the wait of other people's apps stays
 *     - another person's answer that a living document they own may use their AI for the changes the
 *       erased person, an agent or an app of theirs published (services/living/pulse-spend.ts)
 *     - another person's grant on an MCP server, written for one of the same three (mcp-client/grants.ts)
 *     - the records an extension of another person keeps: a role, an offer, any mention (erasure-extension-records.ts)
 *   What else a removed agent's clearing takes (services/agent-record/clearing.ts REMOVAL_STEPS) stands in the
 *   person's own records, which the erasure removes, or has a step of its own there: AI functions
 *   (services/ai-functions/), the stop lists and the place default (erasure-agent-records.ts).
 *   Group conversations are cleared in the erasure's own transaction (storage/erased-account-records.ts).
 * @structure forgetAccountInSharedRecords(deps, name, pseudonym) → what named the person
 * @usage const n = await forgetAccountInSharedRecords({ storage, config }, name, pseudonym);   // services/owner/erasure.ts
 * @version-history
 *   v1.5.1 — 2026-12-29 — The lock of an app move goes for good, not to the bin (security review portion 92, part K).
 *   v1.5.0 — 2026-12-28 — The records of a library address's holders (security review portions 85 and 86, F-4).
 *   v1.4.0 — 2026-12-27 — The records extensions keep in their own namespace (security review portion 84).
 *   v1.3.0 — 2026-12-24 — The person's uses in the records of other makers' material, and the records of
 *     their own (services/reuse/receipts.ts).
 *   v1.2.0 — 2026-12-23 — Every workflow list of the node, not the refused triggers alone (security
 *     review portion 39, F-3af283db3b).
 *   v1.1.0 — 2026-12-22 — The answers on living documents and the MCP grants in other people's accounts
 *     (security review portion 31, round 11).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { forgetAccountMscRoles } from '../../app-record/msc-roles-records.js';
import { moveLockKey } from '../../app/move-ops.js';
import { forgetAccountInHolderChanges } from '../../cortex/holder-change.js';
import { forgetLivingSpenders } from '../../living/pulse-spend.js';
import { removeMcpGrantsForAccount } from '../../mcp-client/grants.js';
import { forgetReuseOf } from '../../reuse/receipts.js';
import { forgetWorkflowHolder } from '../../workflow/erased-holder.js';
import { eraseExtensionRecordsOf } from './erasure-extension-records.js';

/** Answers how many of these records named the person. Throws when one could not be cleared. */
export async function forgetAccountInSharedRecords(
  deps: { storage: Storage; config: AimeatConfig }, name: string, pseudonym: string,
): Promise<number> {
  const { storage, config } = deps;
  const { nodeId } = config;
  const ghii = `${name}@${nodeId}`;
  let n = await forgetAccountMscRoles(storage, name, ghii);
  n += await forgetLivingSpenders(deps, who => who === ghii || who.endsWith(`#${ghii}`));
  n += await removeMcpGrantsForAccount(storage, ghii);
  n += await forgetWorkflowHolder(storage, nodeId, ghii);
  n += await forgetReuseOf(storage, nodeId, ghii);
  n += await forgetAccountInHolderChanges(storage, nodeId, name);
  n += await eraseExtensionRecordsOf(storage, name, ghii, pseudonym);
  // For good, not to the bin: the key holds the name.
  n += await storage.bulkDeleteMemory([{ ownerGaii: `system@${nodeId}`, key: moveLockKey(name) }]);
  return n;
}
