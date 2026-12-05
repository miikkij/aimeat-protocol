/**
 * @file src/services/workflow/team-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace workflow's group doer and its named owner. A question step may be put to a
 *   group of the organism (services/organism/groups.ts): it then goes to the members of the group who
 *   are active members of the organism AND read the workflow's workspace, the people `groupAskees`
 *   answers. The save (store.ts validateWorkflow) refuses a group the organism does not hold and an
 *   owner who is no active member reading the workspace. Also whom the notice that a step waits for
 *   its doer goes to: the named owner while they are an active member, else the member who holds
 *   the installed copy.
 * @structure memberReadsWorkspace · groupAskees · teamGroupErrors · teamOwnerError · noticeRecipient
 * @usage import { groupAskees, teamGroupErrors } from './team-groups.js';
 * @version-history
 *   v1.0.1 -- 2026-12-05 -- A group's members are read with { storage, config }, so a group linked to a directory
 *     group asks its directory members; the save's check reads the group ids only.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { WorkflowDefInput, WorkflowScope } from '../../models/workflow-schemas.js';
import { decideWorkspaceRead } from '../access-guard.js';
import { groupMembersNow, storedGroupIds } from '../organism/groups.js';
import type { TeamWhere } from './team-rules.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Whether this member (an account name) is an active member of the organism who reads the workspace. */
export async function memberReadsWorkspace(deps: Deps, where: TeamWhere, name: string): Promise<boolean> {
  const organism = await deps.storage.getOrganism(where.organism);
  if (!organism) return false;
  // The rule every workspace read asks, for the member in person (as services/agent/ties.ts asks it).
  const d = await decideWorkspaceRead(deps.storage, deps.config, organism, name, name, `${name}@${deps.config.nodeId}`, where.ws);
  return d.member && d.canRead;
}

/** The members of a group a workspace workflow's question goes to now: active, and reading the workspace. */
export async function groupAskees(deps: Deps, where: TeamWhere, groupId: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await groupMembersNow(deps, where.organism, groupId)) {
    if (await memberReadsWorkspace(deps, where, name)) out.push(name);
  }
  return out;
}

/** Every group a workspace workflow names (a question's doer, an escalation's target) exists in its organism. */
export async function teamGroupErrors(storage: Storage, input: WorkflowDefInput, where: TeamWhere): Promise<string[]> {
  const named: Array<{ step: string; group: string }> = [];
  for (const step of input.steps) {
    if (step.by?.group) named.push({ step: step.id, group: step.by.group });
    const esc = step.action?.kind === 'human-input' ? step.action.escalate : undefined;
    if (esc?.to.group) named.push({ step: step.id, group: esc.to.group });
  }
  if (named.length === 0) return [];
  const have = await storedGroupIds(storage, where.organism);
  return named.filter(n => !have.has(n.group))
    .map(n => `step "${n.step}": the organism has no group "${n.group}". Make it first (PUT /v1/organisms/${where.organism}/groups/${n.group}, tool aimeat_organism_group_save), or name a member or a role`);
}

/** A named owner is an active member of the organism who reads the workspace. Null when it holds. */
export async function teamOwnerError(deps: Deps, owner: string, where: TeamWhere): Promise<string | null> {
  return (await memberReadsWorkspace(deps, where, owner)) ? null
    : `owner: "${owner}" is not an active member of the organism who reads this workspace. A workspace workflow's owner is one`;
}

/** Whom the notice that a step waits for its doer goes to: the named owner, while they are an active member. */
export async function noticeRecipient(deps: Deps, scope: WorkflowScope, holderGhii: string): Promise<string> {
  if (!scope.owner) return holderGhii;
  const m = await deps.storage.getMembership(scope.organism, scope.owner);
  return m?.status === 'active' ? `${scope.owner}@${deps.config.nodeId}` : holderGhii;
}
