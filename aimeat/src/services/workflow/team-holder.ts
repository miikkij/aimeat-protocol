/**
 * @file src/services/workflow/team-holder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The installed copy of a workspace workflow and the member who holds it. The engine keeps the
 *   copy in the keyspace of the member who published it, so without a rule of its own that member would keep
 *   reading and running it after leaving the workspace. THE RULE, written here once: a stored definition with
 *   a scope is judged in that workspace, and its holder must still read it.
 *
 *   Three places ask it:
 *     - a request on the holder's own workflows that names the copy (personalRefusal: the REST routes without
 *       organism and ws, and the MCP tools without organism_id and ws);
 *     - every start in the engine, by hand, by a trigger and as a sub-workflow (refuseHolderStart), which also
 *       refuses a copy the node's index no longer names;
 *     - the turn of every step of a run in flight (team-doer.ts holdForDoer): the step waits, as it waits when
 *       a member's consent ends, and goes on when the holder reads the workspace again.
 *
 *   The workflow itself stays in the workspace. Its managers are told once that it stopped, and one of them
 *   publishes it again to run it in their own name; the runs in flight of a holder who is gone end then
 *   (erased-holder.ts endRunsOfGoneHolder), because no member's request reaches them any more.
 *
 *   This module imports no module of the engine or of the store: services/invitations.ts imports it, and what
 *   the AI calls import reaches that file.
 * @structure holderReads · personalRefusal · usableDefs · refuseHolderStart · holderStopped · tellHolderLeft
 * @usage const refusal = await personalRefusal(deps, ownerGhii, id); if (refusal) return refused(res, refusal);
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40, F-37fd79ebfb).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { WorkflowDef, WorkflowScope } from '../../models/workflow-schemas.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { notify } from '../notify.js';
import { emitChange } from '../event-bus.js';
import { findWorkspaceRegistration } from '../place/meta-read.js';
import { readWorkflow } from '../workflow-record/def-versions.js';
import { listStoredRuns } from '../workflow-authority/run-store.js';
import { loc } from '../workflow-authority/engine-util.js';
import { memberReadsWorkspace, roleHolders, teamLink } from './internal/team-groups.js';
import { listOrganismEntries, markTeamStopped, readTeamEntry, type TeamEntry } from './team-registry.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The refusal of a request, with the status and code its route or tool answers. */
export interface HolderRefusal { ok: false; status: number; code: string; message: string }

/** The id of an installed copy (team-registry.ts installedIdOf). */
const INSTALLED_ID = /^ws-[0-9a-f]{8}-/;

/** Whether the member who holds an installed copy still reads its workspace. */
export const holderReads = (deps: Deps, holderGhii: string, scope: Pick<WorkflowScope, 'organism' | 'ws'>): Promise<boolean> =>
  memberReadsWorkspace(deps, scope, localAccountName(holderGhii));

/**
 * May this account use the workflow `id` of its own keyspace through a request that names no workspace? Null
 * when it may: a personal workflow, or an installed copy whose workspace the account reads. The runs of a copy
 * that is gone are judged by the workspace they ran in.
 */
export async function personalRefusal(deps: Deps, ownerGhii: string, id: string): Promise<HolderRefusal | null> {
  const def = (await readWorkflow(deps.storage, ownerGhii, id))?.def;
  let scope = def?.scope;
  if (!def && INSTALLED_ID.test(id)) scope = (await listStoredRuns(deps.storage, ownerGhii, id)).find(r => r.defSnapshot?.scope)?.defSnapshot.scope;
  if (!scope || await holderReads(deps, ownerGhii, scope)) return null;
  return {
    ok: false, status: 403, code: 'ACCESS_DENIED',
    message: `"${id}" is your installed copy of the workspace workflow "${scope.id}", and you no longer read its workspace. The workflow stays in the workspace, where a manager can publish it again.`,
  };
}

/** An account's stored definitions without the installed copies of workspaces it no longer reads: its list, as each one's read answers. */
export async function usableDefs(deps: Deps, ownerGhii: string, defs: WorkflowDef[]): Promise<WorkflowDef[]> {
  const reads = new Map<string, boolean>();
  const out: WorkflowDef[] = [];
  for (const def of defs) {
    if (def.scope) {
      const ref = `${def.scope.organism}/${def.scope.ws}`;
      if (!reads.has(ref)) reads.set(ref, await holderReads(deps, ownerGhii, def.scope));
      if (!reads.get(ref)) continue;
    }
    out.push(def);
  }
  return out;
}

/**
 * May an installed copy start a run? Null when it may; otherwise why not, in one sentence. The holder must read
 * the workspace, and the index must name this copy: a publish by another member that did not get to remove it,
 * or a publish that lost to another one, leaves a copy that runs nothing.
 */
export async function refuseHolderStart(deps: Deps, holderGhii: string, installedId: string, scope: WorkflowScope, title: unknown): Promise<string | null> {
  const entry = await readTeamEntry(deps.storage, deps.config.nodeId, scope.organism, scope.ws, scope.id);
  if (!await holderReads(deps, holderGhii, scope)) {
    await holderStopped(deps, holderGhii, scope, title, entry);
    return `${localAccountName(holderGhii)} published this workflow and no longer reads its workspace, so it starts no run. A manager of the workspace publishes it again to run it in their own name.`;
  }
  if (!entry || entry.holderGhii !== holderGhii || entry.installedId !== installedId) {
    return `this copy is not the one workspace "${scope.ws}" runs now. Start the workflow "${scope.id}" in its workspace.`;
  }
  // The holder reads the workspace again: the next time it stops is told anew.
  if (entry.stoppedAt) await markTeamStopped(deps.storage, deps.config.nodeId, scope.organism, scope.ws, scope.id, holderGhii, null);
  return null;
}

/** The members who manage a workspace: the organism's creator and admins, and the workspace's own creator. */
async function managersOf(deps: Deps, scope: Pick<WorkflowScope, 'organism' | 'ws'>): Promise<string[]> {
  const names = new Set(await roleHolders(deps, scope, 'admin'));
  const creator = (await findWorkspaceRegistration(deps.storage, scope.organism, scope.ws, { nodeId: deps.config.nodeId }))?.creator;
  if (creator && await memberReadsWorkspace(deps, scope, creator)) names.add(creator);
  return [...names];
}

/** Mark that an installed copy stopped, and tell the workspace's managers the first time (until it runs again or is published again). */
export async function holderStopped(deps: Deps, holderGhii: string, scope: WorkflowScope, title: unknown, entry?: TeamEntry | null): Promise<void> {
  const { storage, config } = deps;
  if (entry?.stoppedAt) return;
  if (!await markTeamStopped(storage, config.nodeId, scope.organism, scope.ws, scope.id, holderGhii, new Date().toISOString())) return;
  emitChange('workflows');
  const name = loc(title as Parameters<typeof loc>[0]) || scope.id;
  const who = localAccountName(holderGhii);
  logger.info(`workspace workflow "${scope.id}" stopped: ${who} published it and no longer reads its workspace`);
  for (const manager of await managersOf(deps, scope)) {
    try {
      await notify(storage, `${manager}@${config.nodeId}`, {
        type: 'workflow_holder_left', wordsBy: holderGhii,
        title: `Workflow "${name}" has stopped`,
        body: `${who} published it and no longer reads its workspace, so it starts no new runs. The workflow is kept. Publish it again to run it in your own name.`,
        link: teamLink(scope),
        i18n: { key: 'workflow_holder_left', vars: { name, who } },
      });
    } catch (err) {
      logger.warn('workspace workflow: a manager was not told that it stopped', { manager, error: String(err) });
    }
  }
}

/** A member left an organism: tell the managers of each workspace whose workflow that member published. */
export async function tellHolderLeft(deps: Deps, organism: string, name: string): Promise<void> {
  const holderGhii = `${name}@${deps.config.nodeId}`;
  for (const entry of await listOrganismEntries(deps.storage, deps.config.nodeId, organism)) {
    if (entry.holderGhii !== holderGhii || await holderReads(deps, holderGhii, { organism, ws: entry.ws })) continue;
    const def = (await readWorkflow(deps.storage, holderGhii, entry.installedId))?.def;
    if (def?.scope) await holderStopped(deps, holderGhii, def.scope, def.title, entry);
  }
}
