/**
 * @file src/services/workflow/team-teardown.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a deleted workspace or organism leaves of its workspace workflows, removed. A
 *   workspace workflow's record goes with the workspace's records, but its installed copy lives in
 *   the publisher's own keyspace (`workflows.def.<installedId>`) with its triggers, and the node's
 *   indexes (team-registry.ts) and each member's consent record name it. Left there, the workflow
 *   would go on running against a workspace that is gone. This removes, for every workflow of the
 *   workspace (or of every workspace of the organism): the installed definition with its triggers
 *   and its open refusal mark, as deleteTeamWorkflow does, its index entry and its drafts entry, and
 *   the members' consent records. The holder's finished runs stay, as deleteTeamWorkflow leaves them
 *   when it is not asked to remove them.
 * @structure dropWorkspaceWorkflows
 * @usage await dropWorkspaceWorkflows({ storage, config }, organismId, ws);   // ws null: every workspace
 * @version-history
 *   v1.1.0 -- 2026-12-05 -- Takes { storage, config }; the members' requests to allow a step that still wait are outdated too (team-consent.ts dropWorkflowConsents).
 *   v1.0.0 -- 2026-12-05 -- Initial: a deleted workspace or organism left its workflows installed and running.
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { nodeContext } from '../node/context.js';
import { logger } from '../../utils/logger.js';
import { deleteWorkflow } from './store.js';
import { removeWorkflowTriggers } from './lifecycle.js';
import { clearRefusal } from './trigger-authority.js';
import { readAllTeamEntries, readTeamDrafts, removeTeamEntry, clearTeamDraft } from './team-registry.js';
import { dropWorkflowConsents } from './team-consent.js';

/**
 * Remove the workspace workflows of one workspace, or of every workspace of the organism when `ws`
 * is null. Answers how many installed workflows were removed. Each one is removed on its own, and a
 * failure is logged and does not stop the others or the delete that called this.
 */
export async function dropWorkspaceWorkflows(deps: { storage: Storage; config: AimeatConfig }, organism: string, ws: string | null): Promise<number> {
  const { storage, config } = deps;
  const nodeId = config.nodeId;
  const head = ws ? `${organism}/${ws}/` : `${organism}/`;
  const split = (ref: string): { ws: string; id: string } => {
    const [, w = '', ...rest] = ref.split('/');
    return { ws: w, id: rest.join('/') };
  };
  const scheduler = nodeContext().scheduler;
  let removed = 0;
  for (const [ref, entry] of Object.entries(await readAllTeamEntries(storage, nodeId))) {
    if (!ref.startsWith(head)) continue;
    const at = split(ref);
    try {
      if (scheduler) await removeWorkflowTriggers(storage, scheduler, nodeId, entry.installedId, entry.holderGhii);
      await clearRefusal(storage, nodeId, entry.holderGhii, entry.installedId);
      await deleteWorkflow(storage, entry.holderGhii, entry.installedId);
      await removeTeamEntry(storage, nodeId, organism, at.ws, at.id);
      removed++;
    } catch (err) {
      logger.warn(`workspace workflow ${ref}: its installed copy was not removed with its workspace`, { error: String(err) });
    }
  }
  for (const ref of Object.keys(await readTeamDrafts(storage, nodeId))) {
    if (!ref.startsWith(head)) continue;
    const at = split(ref);
    await clearTeamDraft(storage, nodeId, organism, at.ws, at.id);
  }
  // Each member's consents to the workspace's steps, and the requests that still wait for one (team-consent.ts).
  await dropWorkflowConsents(deps, organism, ws, null);
  return removed;
}
