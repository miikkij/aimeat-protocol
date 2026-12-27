/**
 * @file src/services/workflow/erased-holder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an erased account leaves in the workflow engine outside its own keyspace. Its
 *   definitions, runs and run logs go with the keyspace and the run rows (services/owner/erasure.ts);
 *   three things do not:
 *     - THE NODE'S LISTS. Records of system@<node> name every holder: the installed workspace workflows,
 *       the drafts, the refused triggers, and who the questions of the open runs are put to. The name is
 *       released for reuse, so an entry that stays is the next holder's. The person's own lines in the
 *       indexes of open runs, waiting events and triggers go with the run rows (index-erasure.ts).
 *     - THE CHILD RUNS OTHERS HOLD. A step of the person's run may have started a workflow another
 *       member holds. What the tree may spend on AI is kept on the root's row (tree-ledger.ts), and no
 *       row means no limit, so such a child went on with nothing to hold it to the limit and nobody to
 *       read its result. It is cancelled, as the engine cancels every child nothing waits for
 *       (engine-child.ts orphanChildren), and its own children with it.
 *     - THE QUESTIONS PUT TO THE PERSON. An open run of a workspace workflow another member holds names
 *       who may answer its waiting questions, and each save writes the node's list of open runs from
 *       those names. The name is taken out of the run itself, under the run's lock.
 * @structure forgetWorkflowHolder(storage, nodeId, ownerGhii) · forgetAskedInOpenRuns(storage, nodeId, ownerGhii, line)
 *   · cancelRunsWithoutParent(storage, nodeId, ownerGhii) · endRunsOfGoneHolder(deps, prior, scope): the same for a holder
 *   who left the workspace, called by the publish of the next one (team-store.ts)
 * @usage n += await forgetWorkflowHolder(storage, nodeId, ghii);      // erasure-shared-records.ts
 *   await forgetAskedInOpenRuns(storage, nodeId, ghii, line);         // erasure-sweeps.ts, after the commit
 *   await cancelRunsWithoutParent(storage, nodeId, ghii);             // erasure-sweeps.ts, after the commit
 * @version-history
 *   v1.3.0 — 2026-12-25 — A run that ended while branches of it go on is reached too (lifecycle.ts readWatchedRuns).
 *   v1.2.0 — 2026-12-23 — endRunsOfGoneHolder (security review portion 40, F-37fd79ebfb).
 *   v1.1.0 — 2026-12-23 — forgetAskedInOpenRuns: a run's next save put the erased name back into the list of
 *     open runs (security review portion 39, change prover round 1).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 39, F-3af283db3b).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { WorkflowScope } from '../../models/workflow-schemas.js';
import { localAccountName } from '../../utils/gaii.js';
import { nodeContext } from '../node/context.js';
import { forgetAskedInIndex, readActiveRuns, readWatchedRuns } from './lifecycle.js';
import { readRun } from '../workflow-authority/run-store.js';
import { holderReads } from './team-holder.js';
import { forgetTeamHolder, type TeamEntry } from './team-registry.js';
import { forgetRefusalsOf } from '../workflow-authority/trigger-authority.js';

/** Take an erased account out of the node's workflow lists. Answers in how many of them it was. */
export async function forgetWorkflowHolder(storage: Storage, nodeId: string, ownerGhii: string): Promise<number> {
  let n = await forgetTeamHolder(storage, nodeId, ownerGhii);
  if (await forgetAskedInIndex(storage, nodeId, ownerGhii)) n++;
  if (await forgetRefusalsOf(storage, nodeId, ownerGhii)) n++;
  return n;
}

/**
 * Take an erased account's name out of the waiting questions of every open run another member holds,
 * child runs included: each is in the list of open runs by itself. Every run of a workspace workflow is
 * read, since the list no longer says which of them asked the person (forgetAskedInIndex). Called
 * after the erasure has committed, when no question can be put to the account any more; `line` keeps the
 * questions of an account that took the name since. Answers how many runs named the person.
 */
export async function forgetAskedInOpenRuns(storage: Storage, nodeId: string, ownerGhii: string, line: string): Promise<number> {
  const engine = nodeContext().workflow;
  if (!engine) return 0;
  const name = localAccountName(ownerGhii);
  let n = 0;
  for (const open of await readActiveRuns(storage, nodeId)) {
    if (!open.asks || open.ownerGhii === ownerGhii) continue;
    if (await engine.forgetAsked(open.ownerGhii, open.workflowId, open.runId, name, line)) n++;
  }
  return n;
}

/**
 * Another member published the workflow of a holder who no longer reads its workspace: the runs that holder's
 * copy has in flight are cancelled. Their steps wait for a holder who is gone, and no member's request reaches
 * them, because the workspace's workflow is the new copy. A holder who still reads the workspace keeps theirs.
 */
export async function endRunsOfGoneHolder(deps: { storage: Storage; config: AimeatConfig }, prior: TeamEntry, scope: WorkflowScope): Promise<number> {
  const engine = nodeContext().workflow;
  if (!engine || await holderReads(deps, prior.holderGhii, scope)) return 0;
  let n = 0;
  for (const open of await readWatchedRuns(deps.storage, deps.config.nodeId)) {
    if (open.ownerGhii !== prior.holderGhii || open.workflowId !== prior.installedId) continue;
    if (await engine.cancelRun(open.ownerGhii, open.workflowId, open.runId)) n++;
  }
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
  for (const open of await readWatchedRuns(storage, nodeId)) {
    if (open.ownerGhii === ownerGhii) continue;
    const parent = (await readRun(storage, open.ownerGhii, open.workflowId, open.runId))?.parent;
    if (!parent) continue;
    const above = [parent, parent.root].find(r => r.holderGhii === ownerGhii);
    if (!above || await readRun(storage, above.holderGhii, above.workflowId, above.runId)) continue;
    if (await engine.cancelRun(open.ownerGhii, open.workflowId, open.runId)) n++;
  }
  return n;
}
