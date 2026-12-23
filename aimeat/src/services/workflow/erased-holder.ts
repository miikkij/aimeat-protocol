/**
 * @file src/services/workflow/erased-holder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an erased account leaves in the workflow engine outside its own keyspace. Its
 *   definitions, runs and run logs go with the keyspace and the run rows (services/owner/erasure.ts);
 *   two things do not:
 *     - THE NODE'S LISTS. Records of system@<node> name every holder: the events that wait for a run to
 *       end with what they carried, the two trigger indexes, the open runs, the installed workspace
 *       workflows, the drafts and the refused triggers. The name is released for reuse, so an entry
 *       that stays is the next holder's.
 *     - THE CHILD RUNS OTHERS HOLD. A step of the person's run may have started a workflow another
 *       member holds. What the tree may spend on AI is kept on the root's row (tree-ledger.ts), and no
 *       row means no limit, so such a child went on with nothing to hold it to the limit and nobody to
 *       read its result. It is cancelled, as the engine cancels every child nothing waits for
 *       (engine-child.ts orphanChildren), and its own children with it.
 * @structure forgetWorkflowHolder(storage, nodeId, ownerGhii) · cancelRunsWithoutParent(storage, nodeId, ownerGhii)
 * @usage n += await forgetWorkflowHolder(storage, nodeId, ghii);      // erasure-shared-records.ts
 *   await cancelRunsWithoutParent(storage, nodeId, ghii);             // erasure-sweeps.ts, after the commit
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 39, F-3af283db3b).
 */
import type { Storage } from '../../storage/interface.js';
import { nodeContext } from '../node/context.js';
import { forgetWaitingEventsOf } from './engine-coalesce.js';
import { forgetHolderInIndexes, readActiveRuns } from './lifecycle.js';
import { readRun } from './run-store.js';
import { forgetTeamHolder } from './team-registry.js';
import { forgetRefusalsOf } from './trigger-authority.js';

/** Take an erased account out of the node's workflow lists. Answers in how many of them it was. */
export async function forgetWorkflowHolder(storage: Storage, nodeId: string, ownerGhii: string): Promise<number> {
  let n = await forgetHolderInIndexes(storage, nodeId, ownerGhii);
  n += await forgetTeamHolder(storage, nodeId, ownerGhii);
  if (await forgetWaitingEventsOf(storage, nodeId, ownerGhii)) n++;
  if (await forgetRefusalsOf(storage, nodeId, ownerGhii)) n++;
  return n;
}

/**
 * Cancel the open runs other people hold whose parent run, or the root of their tree, was this erased
 * account's and is gone. Called after the erasure has committed: an erasure that is refused cancels
 * nothing. A parent whose row is there belongs to a new holder of the name, and its child goes on.
 * Answers how many were cancelled.
 */
export async function cancelRunsWithoutParent(storage: Storage, nodeId: string, ownerGhii: string): Promise<number> {
  const engine = nodeContext().workflow;
  if (!engine) return 0;
  let n = 0;
  for (const open of await readActiveRuns(storage, nodeId)) {
    if (open.ownerGhii === ownerGhii) continue;
    const parent = (await readRun(storage, open.ownerGhii, open.workflowId, open.runId))?.parent;
    if (!parent) continue;
    const above = [parent, parent.root].find(r => r.holderGhii === ownerGhii);
    if (!above || await readRun(storage, above.holderGhii, above.workflowId, above.runId)) continue;
    if (await engine.cancelRun(open.ownerGhii, open.workflowId, open.runId)) n++;
  }
  return n;
}
