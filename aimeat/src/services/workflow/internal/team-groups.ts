/**
 * @file src/services/workflow/internal/team-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace workflow's group doer and its named owner. A question step may be put to a
 *   group of the organism (services/organism-groups/groups.ts): it then goes to the members of the group who
 *   are active members of the organism AND read the workflow's workspace, the people `groupAskees`
 *   answers. The save (store.ts validateWorkflow) refuses a group the organism does not hold and an
 *   owner who is no active member reading the workspace. Also whom the notice that a step waits for
 *   its doer goes to: the named owner while they are an active member, else the member who holds
 *   the installed copy.
 * @structure memberReadsWorkspace · roleHolders · roleMembers · teamLink · groupAskees · teamGroupErrors · teamOwnerError · noticeRecipient
 * @usage import { groupAskees, teamGroupErrors } from './team-groups.js';
 * @version-history
 *   v1.1.0 -- 2026-12-23 -- roleHolders and teamLink moved here from team-doer.ts; a role's holders are those who read the
 *     workspace, as a group's are (security review portion 40, F-c0afb3d73c).
 *   v1.0.1 -- 2026-12-05 -- A group's members are read with { storage, config }, so a group linked to a directory
 *     group asks its directory members; the save's check reads the group ids only.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowDefInput, WorkflowScope } from '../../../models/workflow-schemas.js';
import { decideWorkspaceRead } from '../../access-guard.js';
import { groupMembersNow, storedGroupIds } from '../../organism-groups/groups.js';
import { readWorkspaceMetaRecord } from '../../place/meta-read.js';
import { localAccountName } from '../../../utils/gaii.js';
import type { TeamWhere } from '../team-rules.js';

type Deps = { storage: Storage; config: AimeatConfig };

/**
 * Those of `members` (the account names of active members) who read the workspace. The manifest of an archived
 * organism counts, so its open runs are judged as before; with no manifest at all there is no read rule to ask, and
 * the membership decides.
 */
async function readersAmong(deps: Deps, where: TeamWhere, members: readonly string[]): Promise<string[]> {
  const { storage, config } = deps;
  if (!members.length) return [];
  // Read once for all of them: a role can have every member of the organism.
  const manRec = await readWorkspaceMetaRecord(storage, where.organism, where.ws, 'meta.manifest', config.nodeId, { archived: 'include' });
  if (!manRec) return [...members];
  const organism = await storage.getOrganism(where.organism);
  if (!organism) return [];
  const out: string[] = [];
  for (const name of members) {
    // The rule every workspace read asks, for the member in person (as services/agent/ties.ts asks it).
    const d = await decideWorkspaceRead(storage, config, organism, name, name, `${name}@${config.nodeId}`, where.ws, { manRec });
    if (d.member && d.canRead) out.push(name);
  }
  return out;
}

/** Whether this member (an account name) is an active member of the organism who reads the workspace. */
export async function memberReadsWorkspace(deps: Deps, where: TeamWhere, name: string): Promise<boolean> {
  if ((await deps.storage.getMembership(where.organism, name))?.status !== 'active') return false;
  return (await readersAmong(deps, where, [name])).length > 0;
}

/**
 * The holders of a role in the organism who read the workspace: `admin` is the organism's admins and its
 * creator, `member` is every member. A workspace workflow's question holds the workspace's records, so a
 * member who does not read the workspace is not among those it is put to.
 */
export async function roleHolders(deps: Deps, where: TeamWhere, role: 'admin' | 'member'): Promise<string[]> {
  return readersAmong(deps, where, await roleMembers(deps.storage, where.organism, role));
}

/** The active members who hold a role in the organism, whether or not they read a workspace. */
export async function roleMembers(storage: Storage, organism: string, role: 'admin' | 'member'): Promise<string[]> {
  return (await storage.listMembers(organism, { status: 'active' }))
    .filter(m => role === 'member' || m.role === 'admin' || m.role === 'creator')
    .map(m => localAccountName(m.ghii)).filter(name => !!name);
}

/** Where a member opens a workspace workflow, or one run of it, on the Workflows page. */
export function teamLink(scope: Pick<WorkflowScope, 'organism' | 'ws' | 'id'>, runId?: string): string {
  return `/v1/profile?tab=workflows&org=${encodeURIComponent(scope.organism)}&ws=${encodeURIComponent(scope.ws)}&workflow=${encodeURIComponent(scope.id)}`
    + (runId ? `&run=${encodeURIComponent(runId)}` : '');
}

/** The members of a group a workspace workflow's question goes to now: active, and reading the workspace. */
export async function groupAskees(deps: Deps, where: TeamWhere, groupId: string): Promise<string[]> {
  return readersAmong(deps, where, await groupMembersNow(deps, where.organism, groupId));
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
    : `owner: "${owner}" is not an active member of the organism who reads this workspace. A workspace workflow's owner is one. Save a draft that names another member, or none (then the member who publishes it is the owner), and publish that`;
}

/** Whom the notice that a step waits for its doer goes to: the named owner, while they are an active member. */
export async function noticeRecipient(deps: Deps, scope: WorkflowScope, holderGhii: string): Promise<string> {
  if (!scope.owner) return holderGhii;
  const m = await deps.storage.getMembership(scope.organism, scope.owner);
  return m?.status === 'active' ? `${scope.owner}@${deps.config.nodeId}` : holderGhii;
}
